import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { fixture, installAdminServerHooks } from './admin-server-fixtures.ts';

// ---------------------------------------------------------------------------
// Regression: the image dispatch used `'bytes' in response` to detect the
// binary content record. Node 26 added a `bytes()` method to Response, so the
// flag matched every Response and the enable request's JSON answer was
// rebuilt as a binary record with an undefined content-type, which crashes
// @hono/node-server's writeHead (ERR_HTTP_INVALID_HEADER_VALUE). The dispatch
// must use the explicit `kind` discriminant; this test pins the panel-facing
// behavior through AdminServer.handle, below the HTTP layer.
// ---------------------------------------------------------------------------

installAdminServerHooks();

test('image config enable request answers JSON through the admin dispatch, not a rebuilt binary response', async () => {
  const app = await fixture();
  const models = [
    {
      id: 'gpt-image-1',
      name: 'GPT Image',
      description: '风格偏写实，适合产品图与照片修复',
      provider: 'openrouter',
      upstreamModel: 'openai/gpt-image-1',
      credentialRef: 'openrouter',
      providerTag: 'openrouter',
      capabilities: {
        imageInput: true,
        maxInputImages: 4,
        maxOutputs: 4,
        aspectRatios: ['auto', '1:1'],
        resolutionClasses: ['auto', 'low', 'medium', 'high'],
      },
    },
  ];
  const res = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: app.cookie, 'if-match': await app.revision() },
      body: JSON.stringify({ enabled: true, credentials: { openrouter: 'sk-or-test' }, models }),
    }),
  );
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
  const body = (await res.json()) as { enabled: boolean; apply: { applied: readonly string[] } };
  expect(body.enabled).toBe(true);
  expect(body.apply.applied).toContain('image');

  // The section landed in the file with jar references, never plaintext.
  const file = await (await import('node:fs/promises')).readFile(app.configPath, 'utf8');
  expect(file).toContain('"image":');
  expect(file).toContain('"jar"');
  expect(file).toContain('"openrouter"');
  expect(file).not.toContain('sk-or-test');

  const view = await app.server.handle(
    new Request('http://admin.test/api/image/config', { headers: { cookie: app.cookie } }),
  );
  const config = (await view.json()) as { revision: string; credentials: string[]; models: typeof models };
  expect(config.credentials).toEqual(['openrouter']);
  expect(config.models).toEqual(models);
  expect(JSON.stringify(config)).not.toContain('sk-or-test');

  const update = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { cookie: app.cookie, 'if-match': config.revision },
      body: JSON.stringify({ enabled: true, credentials: {}, models: [{ ...models[0], name: 'Renamed' }] }),
    }),
  );
  expect(update.status).toBe(200);
  expect(((await update.json()) as { enabled: boolean }).enabled).toBe(true);
  expect((await loadConfig(app.configPath)).fileConfig.image?.credentials).toEqual({
    openrouter: { jar: 'openrouter' },
  });

  // The note rides the file roundtrip: view reads the section back from disk.
  const viewAfterUpdate = await app.server.handle(
    new Request('http://admin.test/api/image/config', { headers: { cookie: app.cookie } }),
  );
  expect(((await viewAfterUpdate.json()) as { models: typeof models }).models).toEqual([
    { ...models[0], name: 'Renamed' },
  ]);

  // A bad note is rejected before anything is written: 400 and the file stays.
  const revisionAfterUpdate = await app.revision();
  const beforeBadNote = await readFile(app.configPath, 'utf8');
  for (const bad of [
    { ...models[0], description: 'x'.repeat(1001) },
    { ...models[0], description: 42 },
  ]) {
    const rejected = await app.server.handle(
      new Request('http://admin.test/api/image/config', {
        method: 'PUT',
        headers: { cookie: app.cookie, 'if-match': revisionAfterUpdate },
        body: JSON.stringify({ enabled: true, credentials: {}, models: [bad] }),
      }),
    );
    expect(rejected.status).toBe(400);
    expect(await readFile(app.configPath, 'utf8')).toBe(beforeBadNote);
  }

  const beforeConflict = await readFile(app.configPath, 'utf8');
  const stale = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { cookie: app.cookie, 'if-match': config.revision },
      body: JSON.stringify({ enabled: false }),
    }),
  );
  expect(stale.status).toBe(409);
  expect(await readFile(app.configPath, 'utf8')).toBe(beforeConflict);
});

test('image settings discovery requires auth, supports disabled images and enforces config revision and Origin', async () => {
  const app = await fixture();
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      data: [{ id: 'openai/gpt-image-2', name: 'GPT Image 2', architecture: { output_modalities: ['image'] } }],
    }),
  );
  const request = (path: string, headers: Record<string, string> = {}) =>
    app.server.handle(new Request(`http://admin.test/api/image/${path}`, { headers }));
  expect((await request('models')).status).toBe(401);
  expect((await request('config')).status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
  const catalog = await request('models', { cookie: app.cookie });
  expect(catalog.status).toBe(200);
  expect(await catalog.json()).toEqual({ models: [{ id: 'openai/gpt-image-2', name: 'GPT Image 2' }] });
  const config = await request('config', { cookie: app.cookie });
  expect(await config.json()).toMatchObject({ enabled: false, credentials: [], models: [] });
  expect((await request('models/endpoints?model=bad', { cookie: app.cookie })).status).toBe(400);
  spy.mockResolvedValueOnce(new Response('upstream details', { status: 503 }));
  const failure = await request('models', { cookie: app.cookie });
  expect(failure.status).toBe(502);
  expect(await failure.text()).not.toContain('upstream details');
  for (const [headers, status] of [
    [{ cookie: app.cookie }, 400],
    [{ cookie: app.cookie, 'if-match': await app.revision(), origin: 'http://other.test' }, 403],
  ] as const) {
    const response = await app.server.handle(
      new Request('http://admin.test/api/image/config', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ enabled: false }),
      }),
    );
    expect(response.status).toBe(status);
  }
});

test('rejects invalid image drafts before writing and enables with a submitted credential', async () => {
  const model = {
    id: 'legacy-image',
    name: 'Legacy Image',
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
  };
  const app = await fixture((config) => {
    config.image = { credentials: {}, models: [model, model] };
  });
  const view = await app.server.handle(
    new Request('http://admin.test/api/image/config', { headers: { cookie: app.cookie } }),
  );
  const projection = (await view.json()) as { credentials: string[] };
  expect(projection.credentials).toEqual([]);
  expect(JSON.stringify(projection)).not.toContain('agent-secret');
  expect(JSON.stringify(projection)).not.toContain('jar');
  const request = (body: unknown) =>
    app.server.handle(
      new Request('http://admin.test/api/image/config', {
        method: 'PUT',
        headers: { cookie: app.cookie, 'if-match': revision },
        body: JSON.stringify(body),
      }),
    );
  const revision = await app.revision();
  const before = await readFile(app.configPath, 'utf8');
  for (const body of [
    // A model needs its credential to exist.
    { enabled: true, credentials: {}, models: [model] },
  ]) {
    expect((await request(body)).status).toBe(400);
    expect(await readFile(app.configPath, 'utf8')).toBe(before);
  }
  const saved = await request({
    enabled: true,
    credentials: { openrouter: 'openrouter-secret' },
    models: [model],
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    enabled: true,
    apply: { applied: ['image.credentials.openrouter', 'image.models'] },
  });
  const loaded = await loadConfig(app.configPath);
  expect(loaded.fileConfig.image?.credentials).toEqual({ openrouter: { jar: 'openrouter' } });
  expect(loaded.fileConfig.image?.models).toEqual([model]);
  const keychain = JSON.parse(await readFile(keychainPath(app.configPath), 'utf8')) as {
    entries: Record<string, { value: string }>;
  };
  expect(keychain.entries.openrouter?.value).toBe('openrouter-secret');
  const status = await app.server.handle(
    new Request('http://admin.test/api/image/status', { headers: { cookie: app.cookie } }),
  );
  expect(await status.json()).toMatchObject({ enabled: true, models: [{ id: 'legacy-image' }] });
  expect(await readFile(app.configPath, 'utf8')).not.toContain('agent-secret');
});
