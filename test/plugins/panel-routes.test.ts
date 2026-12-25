import { ADMIN_SURFACE_SPECS } from '@surowan/admin-surface';
import { afterEach, expect, test } from 'vitest';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginPanel, type PanelHost, type PanelRequest } from '../../src/plugins/panel.ts';
import { definePlugin, loadPlugins } from '../../src/plugins/plugin.ts';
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

/** Stands in for the running services; `test/plugins/service.test.ts` covers the real ones. */
const services = {
  panel: () => undefined,
  handleRequest: async (pluginId: string, call: PluginRequest): Promise<Response | undefined> => {
    seen.push({ pluginId, call });
    if (pluginId !== 'worker') {
      return undefined;
    }
    if (call.path[0] === 'boom') {
      throw new Error('worker exploded');
    }
    return Response.json({ method: call.request.method, path: call.path, query: call.url.search });
  },
};
const pluginPanel = createPluginPanel([], services, () => []);

test('the panel hands a signed-in request below /api/plugins/<id> to that plugin', async () => {
  const { store, server } = await fixture(undefined, { pluginPanel });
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
  const { store, server } = await fixture(undefined, { pluginPanel });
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

test('a plugin answers the root it claimed, even while it contributes nothing to invocations', async () => {
  const calls: PanelRequest[] = [];
  let host: PanelHost | undefined;
  const reports = definePlugin({
    id: 'reports',
    hosts: ['telegram'],
    available: () => false,
    panel: {
      root: 'reports',
      create: (given) => {
        host = given;
        return async (call) => {
          calls.push(call);
          return call.request.method === 'GET' ? Response.json({ segments: call.segments }) : undefined;
        };
      },
    },
  });
  const { store, server } = await fixture(undefined, { pluginPanel: loadPlugins([reports]).panel });
  try {
    const cookie = await setupAdmin(store, server);
    const read = await server.handle(request('/api/reports/a%2Fb', { headers: { cookie } }));
    expect(await readJson(read)).toEqual({ segments: ['reports', 'a%2Fb'] });
    expect(calls[0]).toMatchObject({ actor: 'owner', caller: 'session' });
    // A path the plugin does not know ends like any other unknown panel path.
    expect((await server.handle(post('/api/reports', {}, { cookie }))).status).toBe(405);
    // The task service arrives narrowed: it settles this plugin's tasks and creates none.
    expect(Object.keys(host?.tasks ?? {})).toEqual(['waiting', 'inConversation']);
    // Without a row in the access table no programmatic credential gets in.
    const key = await createKey(server, cookie, 'everything', 'all');
    expect((await server.handle(request('/api/reports', { headers: bearer(key.key) }))).status).toBe(403);
    expect(calls).toHaveLength(2);
  } finally {
    store.close();
  }
});

test('a panel root is well-formed and has exactly one owner', () => {
  const claiming = (id: string, root: string) =>
    definePlugin({ id, hosts: ['telegram'], panel: { root, create: () => async () => undefined } });
  expect(() => loadPlugins([claiming('one', 'reports'), claiming('two', 'reports')])).toThrow(
    'Duplicate panel root reports: claimed by one and two',
  );
  for (const root of ['plugins', 'a/b', '', 'Reports']) {
    expect(() => loadPlugins([claiming('one', root)]), root).toThrow('invalid panel root');
  }
});

test('every root a built-in plugin claims is published in the access table', () => {
  const roots = BUILTIN_PLUGINS.flatMap((plugin) => (plugin.panel === undefined ? [] : [plugin.panel.root]));
  expect(roots.sort()).toEqual(['alarms', 'dictionary', 'image', 'search']);
  const published = new Set(ADMIN_SURFACE_SPECS.map((spec) => spec.path.split('/')[0]));
  expect(roots.filter((root) => !published.has(root))).toEqual([]);
});
