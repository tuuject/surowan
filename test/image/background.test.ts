import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import imagePlugin from '../../src/plugins/image/index.ts';
import * as image from '../../src/plugins/image/service.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';

/** The image plugin started from its own definition; `test/image/startup.test.ts` does the same through `serve`. */
async function environment() {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-image-background-'));
  onTestFinished(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  onTestFinished(() => store.close());
  const events: Record<string, unknown>[] = [];
  const plugins = loadPlugins([imagePlugin]);
  onTestFinished(() => plugins.services.stop(1_000));
  return {
    plugins,
    config: loaded.config,
    events,
    env: {
      store,
      configStore: await testConfigStore(loaded),
      secrets: new SecretStore(),
      tasks: new LongTaskService(store.orm),
      isHostReady: () => true,
      log: (event: string, fields: object) => events.push({ event, ...fields }),
    },
  };
}

async function ask(f: Awaited<ReturnType<typeof environment>>, path: string) {
  const handler = f.plugins.panel({ ...f.env, orm: f.env.store.orm, configReloader: undefined });
  const url = new URL(`http://panel.test/api/${path}`);
  const segments = path.split('/');
  const response = await handler({ request: new Request(url), url, segments, actor: 'ops', caller: 'session' });
  return { status: response?.status, body: await response?.json() };
}

test('the panel only knows the settings until the service runs, whatever the configuration says', async () => {
  const f = await environment();
  expect(await ask(f, 'image/status')).toEqual({
    status: 503,
    body: { error: 'image_unavailable', message: 'Image generation is not wired' },
  });
  expect(await f.plugins.services.prepareConfig(f.config)).toMatchObject({ version: '[]' });

  await f.plugins.services.start(f.env);
  // No `image` section: the service runs, switched off, so the panel can turn it on.
  expect(await ask(f, 'image/status')).toEqual({ status: 200, body: { enabled: false, models: [] } });
  expect(f.plugins.skillAvailable('image-generation', f.config, 1n)).toBe(false);
  expect(await f.plugins.services.prepareConfig(f.config)).toMatchObject({ version: '[["image","disabled"]]' });
  expect(f.events).toContainEqual({
    event: 'image_service_started',
    image_dir: join(f.config.data_dir, 'images'),
    enabled: false,
    plugin_id: 'image',
  });
});

test('a start that fails half-way does not leave the image worker running', async () => {
  const f = await environment();
  const { createImageService } = image;
  const stopped = vi.fn();
  const create = vi.spyOn(image, 'createImageService').mockImplementation((...given) => {
    const service = createImageService(...given);
    return { ...service, stop: async () => stopped(await service.stop()) };
  });
  onTestFinished(() => create.mockRestore());
  // The announcement is the last step of the start, when the worker has been running for a while.
  const log = (event: string, fields: object) => {
    if (event === 'image_service_started') {
      throw new Error('log unwritable');
    }
    f.env.log(event, fields);
  };
  await f.plugins.services.start({ ...f.env, log });
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(f.events).toContainEqual(
    expect.objectContaining({ event: 'plugin_service_failed', plugin_id: 'image', phase: 'start' }),
  );
  expect(await ask(f, 'image/status')).toMatchObject({ status: 503 });
});
