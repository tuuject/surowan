import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import Type from 'typebox';
import { afterEach, describe, expect, test } from 'vitest';
import { SecretStore } from '../../src/platform/secrets.ts';
import { definePlugin, loadPlugins } from '../../src/plugins/plugin.ts';
import { simulated } from '../../src/plugins/replay.ts';
import type { PluginHost, PluginService } from '../../src/plugins/service.ts';
import { ctx } from '../tasks/fixtures.ts';
import { cleanupTaskRuntime, setup } from '../tasks/runtime-fixtures.ts';
import { createWorkerPlugin } from './worker-fixture.ts';

afterEach(cleanupTaskRuntime);

type LogLine = Readonly<Record<string, unknown>>;

async function environment(plugins: Record<string, object> = {}) {
  const f = await setup((config) => {
    Object.assign(config, { plugins });
  });
  const lines: LogLine[] = [];
  return {
    ...f,
    lines,
    env: {
      store: f.store,
      configStore: f.configStore,
      secrets: new SecretStore(),
      tasks: f.tasks,
      isHostReady: () => true,
      log: (event: string, fields: LogLine) => lines.push({ event, ...fields }),
    },
  };
}

/** A plugin whose service is whatever the test needs. */
function servicePlugin(id: string, service: (host: PluginHost) => PluginService | Promise<PluginService>) {
  return definePlugin({ id, hosts: ['telegram'], skills: [`/skills/${id}-skill`], service });
}

describe('plugin services', () => {
  test('a plugin contributes nothing until its service runs, and nothing after it stops', async () => {
    const f = await environment();
    const { plugin, probe } = createWorkerPlugin();
    const loaded = loadPlugins([{ ...plugin, skills: ['/skills/worker-skill'] }]);
    const config = f.configStore.current().config;
    const tools = () =>
      loaded.capabilities(f.store, config, ctx(1n, { invocationId: 0n }), 0, f.tasks).map((entry) => entry.tool.name);
    expect(tools()).toEqual([]);
    expect(loaded.skillAvailable('worker-skill', config, 1n)).toBe(false);

    await loaded.services.start(f.env);
    expect(tools()).toEqual(['delegate_work']);
    expect(loaded.skillAvailable('worker-skill', config, 1n)).toBe(true);
    expect(f.lines).toEqual([{ event: 'plugin_service_started', plugin_id: 'worker' }]);

    await loaded.services.stop(1_000);
    await loaded.services.stop(1_000);
    expect(probe.stopped).toBe(1);
    expect(tools()).toEqual([]);
    expect(loaded.skillAvailable('worker-skill', config, 1n)).toBe(false);
  });

  test('a service that cannot start disables itself only, and its error is redacted', async () => {
    const f = await environment();
    f.env.secrets.remember('sandbox-secret-token');
    const { plugin } = createWorkerPlugin();
    const loaded = loadPlugins([
      servicePlugin('broken', () => {
        throw new Error('rejected sandbox-secret-token');
      }),
      plugin,
    ]);
    await loaded.services.start(f.env);
    const config = f.configStore.current().config;
    expect(loaded.skillAvailable('broken-skill', config, 1n)).toBe(false);
    expect(await loaded.services.handleRequest('broken', panelRequest('jobs'))).toBeUndefined();
    expect((await loaded.services.handleRequest('worker', panelRequest('jobs')))?.status).toBe(200);
    expect(f.lines[0]).toMatchObject({ event: 'plugin_service_failed', plugin_id: 'broken', phase: 'start' });
    expect(JSON.stringify(f.lines)).not.toContain('sandbox-secret-token');
    await loaded.services.stop(1_000);
  });

  test('a service that hangs or fails on stop does not hold up the others', async () => {
    const f = await environment();
    let stopped = false;
    const loaded = loadPlugins([
      servicePlugin('hanging', () => ({ stop: () => new Promise<void>(() => undefined) })),
      servicePlugin('failing', () => ({
        stop: () => {
          throw new Error('stop failed');
        },
      })),
      servicePlugin('good', () => ({
        stop: async () => {
          stopped = true;
        },
      })),
    ]);
    await loaded.services.start(f.env);
    await loaded.services.stop(20);
    expect(stopped).toBe(true);
    expect(f.lines.filter((line) => line.phase === 'stop').map((line) => [line.plugin_id, line.error])).toEqual(
      expect.arrayContaining([
        ['failing', expect.stringContaining('stop failed')],
        ['hanging', expect.stringContaining('did not stop within 20 ms')],
      ]),
    );
  });

  test('the host exposes neither the configuration nor the database', async () => {
    const f = await environment({ worker: { max_jobs: 2 }, removed: { left: 'behind' } });
    const { plugin, probe } = createWorkerPlugin();
    const loaded = loadPlugins([plugin]);
    await loaded.services.start(f.env);
    const host = probe.host!;
    expect(Object.keys(host).sort()).toEqual(['dataDir', 'log', 'models', 'secrets', 'settings', 'tasks']);
    expect(Object.keys(host.secrets).sort()).toEqual(['redact', 'redactError', 'resolve']);
    expect(host.settings()).toEqual({ max_jobs: 2 });
    expect(host.dataDir).toBe(join(f.configStore.current().config.data_dir, 'plugins', 'worker'));
    expect((await stat(host.dataDir)).isDirectory()).toBe(true);

    loaded.capabilities(f.store, f.configStore.current().config, ctx(1n, { invocationId: 0n }), 0, f.tasks, () => 1n, {
      steer: () => undefined,
      readImage: async () => undefined,
      secrets: f.env.secrets,
    });
    expect(Object.keys(probe.scope!).sort()).toEqual([
      'audit',
      'context',
      'deadline',
      'readImage',
      'resolveMedia',
      'steer',
      'tasks',
    ]);
  });

  test('only a plugin that sets coreData sees the core data, and only through `core`', async () => {
    const f = await environment();
    const hosts = new Map<string, PluginHost>();
    const keeping = (id: string) =>
      servicePlugin(id, (host) => {
        hosts.set(id, host);
        return { stop: () => undefined };
      });
    await loadPlugins([keeping('plain'), { ...keeping('bundled'), coreData: true }]).services.start(f.env);
    expect(hosts.get('plain')).not.toHaveProperty('core');
    const core = hosts.get('bundled')?.core;
    expect(Object.keys(core ?? {}).sort()).toEqual(['config', 'db', 'isHostReady', 'orm']);
    f.configStore.publish({
      ...f.configStore.current(),
      config: { ...f.configStore.current().config, timezone: 'UTC' },
    });
    expect(core?.config().timezone).toBe('UTC');
  });

  test('a service decides per conversation whether its tools and skills are there', async () => {
    const f = await environment();
    const { plugin } = createWorkerPlugin();
    const only = definePlugin({
      ...plugin,
      skills: ['/skills/worker-skill'],
      service: async (host) => ({ ...(await plugin.service(host)), enabledFor: (id) => id === 1n }),
    });
    const loaded = loadPlugins([only]);
    await loaded.services.start(f.env);
    const config = f.configStore.current().config;
    const seenBy = (conversationId: bigint) => ({
      tools: loaded.capabilities(f.store, config, ctx(conversationId, { invocationId: 0n }), 0, f.tasks).length,
      skill: loaded.skillAvailable('worker-skill', config, conversationId),
    });
    expect(seenBy(1n)).toEqual({ tools: 1, skill: true });
    expect(seenBy(2n)).toEqual({ tools: 0, skill: false });
  });

  test('a candidate configuration is adopted by every service or by none', async () => {
    const f = await environment();
    const adopted: string[] = [];
    let refuse = false;
    const following = (id: string) =>
      servicePlugin(id, () => ({
        prepareConfig: async (candidate) => {
          if (refuse && id === 'second') {
            throw new Error('second refuses');
          }
          return { version: candidate.timezone, publish: () => adopted.push(`${id} ${candidate.timezone}`) };
        },
        stop: () => undefined,
      }));
    const { services } = loadPlugins([
      following('first'),
      servicePlugin('still', () => ({ stop: () => undefined })),
      following('second'),
    ]);
    await services.start(f.env);
    const config = f.configStore.current().config;
    const prepared = await services.prepareConfig({ ...config, timezone: 'UTC' });
    expect(adopted).toEqual([]);
    prepared.publish();
    expect(adopted).toEqual(['first UTC', 'second UTC']);
    // The version is what the reloader compares, so it follows the content.
    expect((await services.prepareConfig({ ...config, timezone: 'UTC' })).version).toBe(prepared.version);
    expect((await services.prepareConfig({ ...config, timezone: 'Asia/Tokyo' })).version).not.toBe(prepared.version);

    refuse = true;
    await expect(services.prepareConfig(config)).rejects.toThrow('second refuses');
    expect(adopted).toHaveLength(2);
  });

  test('generated pictures come from the service that knows the generation', async () => {
    const f = await environment();
    const drawing = (id: string) =>
      servicePlugin(id, () => ({
        pictures: (generationId, conversationId) => (generationId === id && conversationId === 1n ? [] : undefined),
        stop: () => undefined,
      }));
    const { services } = loadPlugins([drawing('first'), drawing('second')]);
    expect(services.pictures('second', 1n)).toBeUndefined();
    await services.start(f.env);
    expect(services.pictures('second', 1n)).toEqual([]);
    expect(services.pictures('second', 2n)).toBeUndefined();
    expect(services.pictures('other', 1n)).toBeUndefined();
  });

  test('a running service answers the panel and a replay in place of the plugin itself', async () => {
    const f = await environment();
    const answer = (from: string) => () => ({ probe: simulated(Type.Object({}), () => ({ text: from, details: {} })) });
    const panel = (from: string) => () => async () => Response.json({ from });
    const plugin = definePlugin({
      ...servicePlugin('probe', () => ({
        panel: panel('service'),
        simulate: answer('service'),
        stop: () => undefined,
      })),
      panel: { root: 'probe', create: panel('plugin') },
      simulate: answer('plugin'),
    });
    const loaded = loadPlugins([plugin]);
    const config = f.configStore.current().config;
    const answers = async () => {
      const handler = loaded.panel({ ...f.env, orm: f.store.orm, configReloader: undefined });
      const url = new URL('http://panel.test/api/probe');
      const call = { request: new Request(url), url, segments: ['probe'], actor: 'owner', caller: 'session' } as const;
      return {
        panel: await (await handler(call))?.json(),
        replay: loaded
          .simulate(config, new Set(['probe']))
          .get('probe')
          ?.run({} as never).text,
      };
    };
    expect(await answers()).toEqual({ panel: { from: 'plugin' }, replay: 'plugin' });
    await loaded.services.start(f.env);
    expect(await answers()).toEqual({ panel: { from: 'service' }, replay: 'service' });
  });

  test('settings follow the published configuration', async () => {
    const f = await environment({ worker: { max_jobs: 2 } });
    const { plugin, probe } = createWorkerPlugin();
    await loadPlugins([plugin]).services.start(f.env);
    const current = f.configStore.current();
    f.configStore.publish({ ...current, config: { ...current.config, plugins: { worker: { max_jobs: 5 } } } });
    expect(probe.host!.settings()).toEqual({ max_jobs: 5 });
    const { plugins: _plugins, ...without } = f.configStore.current().config;
    f.configStore.publish({ ...current, config: without });
    expect(probe.host!.settings()).toBeUndefined();
  });
});

function panelRequest(path: string) {
  const url = new URL(`http://panel.test/api/plugins/worker/${path}`);
  return { request: new Request(url), url, path: path.split('/'), actor: 'owner' };
}
