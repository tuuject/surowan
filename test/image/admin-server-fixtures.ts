import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpenRouterAdapter } from '@surowan/image-service';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { imageGenerationService, prepareImageConfig } from '../../src/plugins/image/background.ts';
import { createImageBridge } from '../../src/plugins/image/bridge/index.ts';
import { createImageService } from '../../src/plugins/image/service.ts';
import { pluginTasks } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { noToolImages, startImagePlugins } from '../fixtures/image-plugin.ts';
import {
  type FixtureConfig,
  testConfigJsonc,
  testConfigStore,
  writeTestConfig,
  writeTestKeychain,
} from '../helpers.ts';

/**
 * Shared fixture for the Admin image API suites: one temp directory per test, a
 * real `AdminServer` over a real `SqliteStore`, config reloader and image
 * service, plus a logged-in panel session. Call `installAdminServerHooks()` once
 * at module top level, then open one fixture per test.
 */

const PASSWORD = 'correct-horse-battery';
const cleanup: Array<() => void | Promise<void>> = [];
let directory: string;

/** Registers the shared temp-directory lifecycle; call once at module top level. */
export function installAdminServerHooks(): void {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'surowan-image-admin-server-'));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Teardown runs LIFO: fixture resources (worker, connection) release before the
    // temp directory is removed. Deleting first would fail with EBUSY on Windows
    // while SQLite still holds the database file. Every step still runs when an
    // earlier one fails, and the first failure is rethrown.
    let failure: unknown;
    for (const close of cleanup.splice(0).reverse()) {
      try {
        await close();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) {
      throw failure;
    }
  });
}

export interface Fixture {
  readonly server: AdminServer;
  readonly store: SqliteStore;
  readonly cookie: string;
  readonly configPath: string;
  revision(): Promise<string>;
}

export async function fixture(
  transform?: (config: FixtureConfig) => void,
  options: { readonly providerFetch?: typeof fetch } = {},
): Promise<Fixture> {
  const configPath = join(directory, 'config.jsonc');
  const staticDir = join(directory, 'bundle');
  await mkdir(join(staticDir, 'static'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>admin</title>');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.admin = {
        enabled: true,
        host: '127.0.0.1',
        port: 8899,
        session_ttl_hours: 12,
        static_dir: staticDir.replaceAll('\\', '/'),
      };
      config.providers['saved-router'] = {
        kind: 'builtin',
        provider: 'openrouter',
        api_key: { jar: 'agent' },
        models: config.providers.agent!.models,
      };
      transform?.(config);
    }),
  );
  await writeTestKeychain(directory, {});
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  cleanup.push(() => store.close());
  const storeForConfig = await testConfigStore(loaded);
  const service = createImageService(store, loaded.config, {
    providerAdapter: createOpenRouterAdapter({
      fetchImpl:
        options.providerFetch ??
        (async () =>
          new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'AAAA', media_type: 'image/png' }] }), {
            status: 200,
          })),
    }),
    // The same live switch serve wires: the Developer page's PUT applies here.
    recordPayloads: () => storeForConfig.current().config.developer.record_model_payloads,
  });
  cleanup.push(() => service.stop());
  const reloader = new ConfigReloader({
    loaded,
    store: storeForConfig,
    modelSwitcher: new AgentModelSwitcher(storeForConfig),
    secrets: new SecretStore(keychainPath(configPath)),
    pluginConfig: {
      prepareConfig: (candidate) => prepareImageConfig(service, candidate, new SecretStore(keychainPath(configPath))),
    },
    validateAgentModel: () => undefined,
    onPublished: () => undefined,
  });
  const tasks = new LongTaskService(store.orm, () => undefined);
  const bridge = createImageBridge({
    service,
    orm: store.orm,
    tasks: pluginTasks(tasks, 'image'),
    toolImages: noToolImages,
  });
  cleanup.push(() => bridge.stop());
  const plugins = await startImagePlugins(
    imageGenerationService({ service, bridge, secrets: new SecretStore(keychainPath(configPath)) }),
    { store, configStore: storeForConfig, tasks },
  );
  const server = new AdminServer({
    store,
    configStore: storeForConfig,
    configReloader: reloader,
    secrets: new SecretStore(keychainPath(configPath)),
    pluginPanel: plugins.panel,
  });
  await createAdminAccount(store.orm, { username: 'ops', password: PASSWORD });
  const setup = await server.handle(
    new Request('http://admin.test/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: PASSWORD }),
    }),
  );
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  expect(setup.status).toBe(200);
  return {
    server,
    store,
    cookie,
    configPath,
    revision: async () => {
      const res = await server.handle(new Request('http://admin.test/api/providers', { headers: { cookie } }));
      const body = (await res.json()) as { revision: string };
      return body.revision;
    },
  };
}
