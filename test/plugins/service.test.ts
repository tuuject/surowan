import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { SecretStore } from '../../src/platform/secrets.ts';
import { definePlugin, loadPlugins } from '../../src/plugins/plugin.ts';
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
      orm: f.store.orm,
      configStore: f.configStore,
      secrets: new SecretStore(),
      tasks: f.tasks,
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
    expect(loaded.skillAvailable('worker-skill', config)).toBe(false);

    await loaded.services.start(f.env);
    expect(tools()).toEqual(['delegate_work']);
    expect(loaded.skillAvailable('worker-skill', config)).toBe(true);
    expect(f.lines).toEqual([{ event: 'plugin_service_started', plugin_id: 'worker' }]);

    await loaded.services.stop(1_000);
    await loaded.services.stop(1_000);
    expect(probe.stopped).toBe(1);
    expect(tools()).toEqual([]);
    expect(loaded.skillAvailable('worker-skill', config)).toBe(false);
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
    expect(loaded.skillAvailable('broken-skill', config)).toBe(false);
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
