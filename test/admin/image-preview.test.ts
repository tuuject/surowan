import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { imageSchema } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { type Fixture, fixture, installAdminServerHooks } from '../image/admin-server-fixtures.ts';

installAdminServerHooks();

async function upload(app: Fixture, original: Buffer) {
  const response = await app.server.handle(
    new Request('http://admin.test/api/image/images', {
      method: 'POST',
      headers: { cookie: app.cookie, origin: 'http://admin.test', 'content-type': 'application/json' },
      body: JSON.stringify({ name: '测试图片', mime: 'image/png', base64: original.toString('base64') }),
    }),
  );
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return { id, original, url: `http://admin.test/api/image/images/${id}/content` };
}

function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#527381' } })
    .png()
    .toBuffer();
}

function getImage(app: Fixture, url: string, headers: Record<string, string> = {}): Promise<Response> {
  return app.server.handle(new Request(url, { headers: { cookie: app.cookie, ...headers } }));
}

async function imagePath(app: Fixture, id: string): Promise<string> {
  const row = app.store.orm.select().from(imageSchema.images).where(eq(imageSchema.images.id, id)).get();
  const { config } = await loadConfig(app.configPath);
  return join(config.data_dir, 'images', row!.fileName);
}

test('the authenticated preview fits inside 640px, requires revalidation, and leaves the original unchanged', async () => {
  const app = await fixture();
  const large = await upload(app, await png(1_600, 900));
  const small = await upload(app, await png(40, 24));
  for (const query of ['?variant=thumbnail', '?variant=', '?variant=preview&variant=preview']) {
    const invalid = await getImage(app, large.url + query);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: 'invalid_query' });
  }
  const tags = new Set<string | null>();
  for (const [asset, width, height] of [
    [large, 640, 360],
    [small, 40, 24],
  ] as const) {
    const preview = await getImage(app, `${asset.url}?variant=preview`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toBe('image/webp');
    expect(preview.headers.get('cache-control')).toBe('private, no-cache');
    expect(preview.headers.get('vary')).toBe('Cookie, Authorization');
    const tag = preview.headers.get('etag');
    expect(tag).toMatch(/^"[^"]+"$/);
    tags.add(tag);
    expect(await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).toMatchObject({
      format: 'webp',
      width,
      height,
    });
    const original = await getImage(app, asset.url, { 'if-none-match': tag! });
    expect(original.status).toBe(200);
    expect(original.headers.get('content-type')).toBe('image/png');
    expect(original.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await original.arrayBuffer())).toEqual(asset.original);
  }
  expect(tags.size).toBe(2);
  expect(app.store.orm.select().from(imageSchema.images).all()).toHaveLength(2);
  expect(app.store.orm.select().from(imageSchema.generations).all()).toEqual([]);
});

test('a matching preview validator skips decoding but never skips authentication or the missing file check', async () => {
  const app = await fixture();
  const asset = await upload(app, await png(40, 24));
  const url = `${asset.url}?variant=preview`;
  const first = await getImage(app, url, { 'if-none-match': '"wrong"' });
  expect(first.status).toBe(200);
  const etag = first.headers.get('etag');
  expect(etag).toMatch(/^"[^"]+"$/);
  await first.arrayBuffer();

  const path = await imagePath(app, asset.id);
  // Damage the payload after the PNG metadata. The 304 path must not decode it.
  await writeFile(path, asset.original.subarray(0, 43));
  for (const validator of [etag!, `"wrong,tag", W/${etag}`]) {
    const cached = await getImage(app, url, { 'if-none-match': validator });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('etag')).toBe(etag);
    expect(cached.headers.get('cache-control')).toBe('private, no-cache');
    expect(cached.headers.get('vary')).toBe('Cookie, Authorization');
    expect((await cached.arrayBuffer()).byteLength).toBe(0);
  }

  const unauthorized = await app.server.handle(new Request(url, { headers: { 'if-none-match': etag! } }));
  expect(unauthorized.status).toBe(401);
  const missing = `${path}.missing`;
  await rename(path, missing);
  expect((await getImage(app, url, { 'if-none-match': etag! })).status).toBe(404);
  await rename(missing, path);
  const logout = await app.server.handle(
    new Request('http://admin.test/api/auth/logout', {
      method: 'POST',
      headers: { cookie: app.cookie, origin: 'http://admin.test' },
    }),
  );
  expect(logout.status).toBe(200);
  expect((await getImage(app, url, { 'if-none-match': etag! })).status).toBe(401);
});

test('existing files that fail decoding or exceed 40 MP are preview errors, not 404s', async () => {
  const app = await fixture();
  const damaged = await upload(app, await png(40, 24));
  const path = await imagePath(app, damaged.id);
  await writeFile(path, damaged.original.subarray(0, 43));
  const overBudget = await upload(app, await png(8_001, 5_000));
  for (const asset of [damaged, overBudget]) {
    const result = await getImage(app, `${asset.url}?variant=preview`);
    expect(result.status).toBe(500);
    expect(await result.json()).toMatchObject({ error: 'image_preview_failed' });
  }
  expect((await getImage(app, overBudget.url)).status).toBe(200);
  await unlink(path);
  expect((await getImage(app, `${damaged.url}?variant=preview`)).status).toBe(404);
});
