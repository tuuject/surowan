import { imageSchema } from '@surowan/image-service';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { longTasks } from '../../src/store/schema/index.ts';
import { fixture, installAdminServerHooks } from '../image/admin-server-fixtures.ts';

installAdminServerHooks();

async function imageAdminFixture() {
  const providerPrompts: string[] = [];
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#101010' } })
    .png()
    .toBuffer();
  const app = await fixture(undefined, {
    providerFetch: async (_input, init) => {
      providerPrompts.push((JSON.parse(String(init?.body)) as { prompt: string }).prompt);
      return Response.json({ data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }] });
    },
  });
  const request = (method: string, path: string, body: unknown, origin = 'http://admin.test') =>
    app.server.handle(
      new Request(`http://admin.test/api/image/${path}`, {
        method,
        headers: { cookie: app.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const configured = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { cookie: app.cookie, origin: 'http://admin.test', 'if-match': await app.revision() },
      body: JSON.stringify({
        enabled: true,
        credentials: { openrouter: 'sk-or-test' },
        models: [
          {
            id: 'image',
            name: 'Image',
            provider: 'openrouter',
            upstreamModel: 'openai/gpt-image-1',
            credentialRef: 'openrouter',
            providerTag: 'openai',
            capabilities: {
              imageInput: false,
              maxInputImages: 0,
              maxOutputs: 1,
              aspectRatios: ['auto'],
              resolutionClasses: ['auto'],
            },
          },
        ],
      }),
    }),
  );
  expect(configured.status).toBe(200);
  return { app, request, providerPrompts };
}

test('the admin can edit and share prompts with a same-origin request and generate using a private prompt', async () => {
  const { app, request, providerPrompts } = await imageAdminFixture();
  expect((await request('POST', 'prompts', { name: '风格', body: '初稿', agentVisible: true })).status).toBe(400);
  const created = await request('POST', 'prompts', { name: '风格', body: '初稿' });
  expect(created.status).toBe(201);
  const asset = (await created.json()) as { id: string; agentVisible: boolean };
  expect(asset.agentVisible).toBe(false);
  const path = `prompts/${asset.id}`;
  const promptRow = () => app.store.orm.select().from(imageSchema.prompts).get();
  const patch = { name: '画风', body: '柔和的水彩', agentVisible: true };
  expect((await request('PUT', path, patch, 'http://other.test')).status).toBe(403);
  expect((await request('PUT', path, { agentVisible: 'true' })).status).toBe(400);
  expect(promptRow()).toMatchObject({ name: '风格', body: '初稿', agentVisible: false });

  const updated = await request('PUT', path, patch);
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject(patch);
  expect(promptRow()).toMatchObject(patch);
  expect((await request('PUT', path, { agentVisible: false })).status).toBe(200);
  expect(promptRow()).toMatchObject({ name: '画风', body: '柔和的水彩', agentVisible: false });

  const submitted = await request('POST', 'generations', {
    prompt: `灯塔，画风：{{prompt:${asset.id}}}`,
    model_id: 'image',
    idempotency_key: 'private-prompt',
  });
  expect(submitted.status).toBe(201);
  await expect.poll(() => app.store.orm.select().from(imageSchema.generations).get()?.status).toBe('succeeded');
  expect(app.store.orm.select().from(imageSchema.generations).all()).toMatchObject([
    {
      source: 'admin',
      actorId: 'admin:ops',
      snapshot: {
        finalPrompt: '灯塔，画风：柔和的水彩',
        promptAssets: [{ id: asset.id, body: '柔和的水彩' }],
      },
    },
  ]);
  expect(providerPrompts).toEqual(['灯塔，画风：柔和的水彩']);
});

test('the Admin API refuses expansions over 32,000 characters and submits an expansion of exactly 32,000', async () => {
  const { app, request, providerPrompts } = await imageAdminFixture();
  const body = '淡彩'.repeat(8_000);
  const response = await request('POST', 'prompts', { name: '长提示词', body });
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  const prompt = `{{prompt:${id}}}`.repeat(2);
  const submit = (path: string, text: string) =>
    request('POST', path, {
      prompt: text,
      model_id: 'image',
      idempotency_key: 'expanded-prompt',
    });
  for (const path of ['generations/resolve', 'generations']) {
    const rejected = await submit(path, `${prompt}。`);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: 'prompt_too_long' });
  }
  expect(app.store.orm.select().from(imageSchema.generations).all()).toEqual([]);
  expect(app.store.orm.select().from(imageSchema.idempotencyKeys).all()).toEqual([]);
  expect(app.store.orm.select().from(longTasks).all()).toEqual([]);
  expect(providerPrompts).toEqual([]);

  expect((await submit('generations', prompt)).status).toBe(201);
  await expect.poll(() => app.store.orm.select().from(imageSchema.generations).get()?.status).toBe('succeeded');
  expect(app.store.orm.select().from(imageSchema.generations).get()?.snapshot.finalPrompt).toBe(body.repeat(2));
  expect(providerPrompts).toEqual([body.repeat(2)]);
  expect(app.store.orm.select().from(longTasks).all()).toEqual([]);
});
