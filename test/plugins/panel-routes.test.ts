import { afterEach, expect, test } from 'vitest';
import type { PluginRequest } from '../../src/plugins/service.ts';
import {
  bearer,
  createKey,
  fixture,
  installAdminApiKeyHooks,
  post,
  readJson,
  request,
  setupAdmin,
} from '../admin/api-keys-fixtures.ts';

installAdminApiKeyHooks();

const seen: { readonly pluginId: string; readonly call: PluginRequest }[] = [];
afterEach(() => {
  seen.length = 0;
});

const pluginRequest = async (pluginId: string, call: PluginRequest): Promise<Response | undefined> => {
  seen.push({ pluginId, call });
  if (pluginId !== 'worker') {
    return undefined;
  }
  if (call.path[0] === 'boom') {
    throw new Error('worker exploded');
  }
  return Response.json({ method: call.request.method, path: call.path, query: call.url.search });
};

test('the panel hands a signed-in request below /api/plugins/<id> to that plugin', async () => {
  const { store, server } = await fixture(undefined, { pluginRequest });
  try {
    const cookie = await setupAdmin(store, server);
    const read = await server.handle(request('/api/plugins/worker/jobs/7?state=open', { headers: { cookie } }));
    expect(await readJson(read)).toEqual({ method: 'GET', path: ['jobs', '7'], query: '?state=open' });
    const write = await server.handle(post('/api/plugins/worker/jobs', { brief: 'x' }, { cookie }));
    expect(await readJson(write)).toMatchObject({ method: 'POST', path: ['jobs'] });
    expect(seen.map((entry) => entry.call.actor)).toEqual(['owner', 'owner']);

    // A plugin that does not exist, was removed or did not start is a plain 404.
    for (const path of ['/api/plugins/removed/jobs', '/api/plugins']) {
      expect((await server.handle(request(path, { headers: { cookie } }))).status, path).toBe(404);
    }
    const failed = await server.handle(request('/api/plugins/worker/boom', { headers: { cookie } }));
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await readJson(failed))).not.toContain('worker exploded');
  } finally {
    store.close();
  }
});

test('no request reaches a plugin past the panel gates', async () => {
  const { store, server } = await fixture(undefined, { pluginRequest });
  try {
    const cookie = await setupAdmin(store, server);
    const key = await createKey(server, cookie, 'everything', 'all');
    expect((await server.handle(request('/api/plugins/worker/jobs'))).status).toBe(401);
    const foreign = post('/api/plugins/worker/jobs', {}, { cookie, origin: 'https://evil.test' });
    expect((await server.handle(foreign)).status).toBe(403);
    // Plugin routes carry no access spec, so no API key can reach them.
    const programmatic = await server.handle(request('/api/plugins/worker/jobs', { headers: bearer(key.key) }));
    expect(programmatic.status).toBe(403);
    expect(seen).toEqual([]);
  } finally {
    store.close();
  }
});

test('a panel without plugins answers 404', async () => {
  const { store, server } = await fixture();
  try {
    const cookie = await setupAdmin(store, server);
    const response = await server.handle(request('/api/plugins/worker/jobs', { headers: { cookie } }));
    expect(response.status).toBe(404);
  } finally {
    store.close();
  }
});
