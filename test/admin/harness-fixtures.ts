import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';

import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import type { HarnessSettings } from '../../apps/admin-next/src/lib/api/config.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { afterThisTest, type FixtureConfig, testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';

/**
 * A real AdminServer over a written config file, signed in as the owner, with
 * helpers for `GET`/`PUT /api/harness`. Everything it opens is closed when the
 * calling test finishes.
 */
export async function harnessFixture(transform?: (config: FixtureConfig) => void) {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-harness-'));
  const path = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    path,
    testConfigJsonc(directory, (config) => {
      config.admin = { enabled: true, host: '127.0.0.1', port: 8899, session_ttl_hours: 12 };
      config.agent!.send_max_text_length = 2000;
      transform?.(config);
    }),
  );
  const loaded = await loadConfig(path);
  const configStore = await testConfigStore(loaded);
  const store = await SqliteStore.open(loaded.config);
  const secrets = new SecretStore(keychainPath(path));
  const reloader = new ConfigReloader({
    loaded,
    store: configStore,
    secrets,
    validateAgentModel: vi.fn(),
    modelSwitcher: new AgentModelSwitcher(configStore),
    onPublished: () => undefined,
  });
  const server = new AdminServer({ store, configStore, configReloader: reloader, secrets });
  afterThisTest(
    async () => {
      await server.stop();
      store.close();
      await rm(directory, { recursive: true, force: true });
    },
    () => {
      throw new Error('harnessFixture must be called inside a test');
    },
  );
  const request = (route: string, init: RequestInit = {}) =>
    server.handle(new Request(`http://127.0.0.1:8899/api${route}`, init));
  await createAdminAccount(store.orm, { username: 'owner', password: 'test-correct-horse-battery' });
  const setup = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'owner', password: 'test-correct-horse-battery' }),
  });
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const call = (route: string, init: RequestInit = {}) =>
    request(route, { ...init, headers: { cookie, origin: 'http://127.0.0.1:8899', ...init.headers } });
  const view = async (): Promise<HarnessSettings> => (await (await call('/harness')).json()) as HarnessSettings;
  const update = (values: Record<string, unknown>, revision: string) =>
    call('/harness', { method: 'PUT', headers: { 'if-match': revision }, body: JSON.stringify({ values }) });
  return { loaded, path, configStore, store, reloader, call, view, update };
}
