import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { writeConfigEdits } from '../../src/adapters/local-monolith/config/file.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';

import { AdminServer } from '../../src/ingress/admin/index.ts';
import type { FileConfig } from '../../src/platform/config/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { modelCalls } from '../../src/store/schema/index.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';
import { getInvocation } from '../../src/ingress/admin/audit/invocation-detail.ts';
import { listInvocations } from '../../src/ingress/admin/audit/invocations.ts';
import type { DeveloperSettings } from '../../apps/admin-next/src/lib/api/config.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) {
    await close();
  }
});

async function fixture(developer?: FileConfig['developer']) {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-developer-'));
  const path = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    path,
    testConfigJsonc(directory, (config) => {
      config.admin = { enabled: true, host: '127.0.0.1', port: 8899, session_ttl_hours: 12 };
      if (developer !== undefined) {
        config.developer = developer;
      }
    }),
  );
  const loaded = await loadConfig(path);
  const configStore = await testConfigStore(loaded);
  const store = await SqliteStore.open(loaded.config);
  const secrets = new SecretStore(keychainPath(path));
  const validate = vi.fn();
  const reloader = new ConfigReloader({
    loaded,
    store: configStore,
    secrets,
    validateAgentModel: validate,
    modelSwitcher: new AgentModelSwitcher(configStore),
    onPublished: () => undefined,
  });
  const server = new AdminServer({ store, configStore, configReloader: reloader, secrets });
  cleanup.push(async () => {
    await server.stop();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const request = (route: string, init: RequestInit = {}) =>
    server.handle(new Request(`http://127.0.0.1:8899/api${route}`, init));
  await createAdminAccount(store.orm, { username: 'owner', password: 'test-correct-horse-battery' });
  const setup = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'owner', password: 'test-correct-horse-battery' }),
  });
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const call = (route: string, init: RequestInit = {}) =>
    request(route, {
      ...init,
      headers: { cookie, origin: 'http://127.0.0.1:8899', ...init.headers },
    });
  const view = async (): Promise<DeveloperSettings> => (await (await call('/developer')).json()) as DeveloperSettings;
  const update = (enabled: boolean, revision: string) =>
    call('/developer', {
      method: 'PUT',
      headers: { 'if-match': revision },
      body: JSON.stringify({ record_model_payloads: enabled }),
    });
  return { path, configStore, store, reloader, request, call, view, update };
}

test('removing developer configuration hot-applies false without deleting historical payloads', async () => {
  const f = await fixture({ record_model_payloads: true });
  seedAdminFixture(f.store);
  const before = f.store.db.prepare('SELECT * FROM model_calls ORDER BY id').all();
  await writeConfigEdits(f.path, [{ path: ['developer'], value: undefined }]);
  expect(await f.reloader.reloadFromFile()).toMatchObject({ ok: true, restartRequired: [] });
  expect(await f.view()).toMatchObject({ record_model_payloads: false, active_record_model_payloads: false });
  expect(f.store.db.prepare('SELECT * FROM model_calls ORDER BY id').all()).toEqual(before);
});

test('record_agent_thinking defaults to off and updates independently of payloads', async () => {
  const f = await fixture();
  const initial = await f.view();
  expect(initial.record_agent_thinking).toBe(false);
  expect(initial.active_record_agent_thinking).toBe(false);
  // The omit check is on the raw file: the section does not exist yet.
  expect(JSON.parse(await readFile(f.path, 'utf8')).developer).toBeUndefined();

  // At least one field must be provided so an empty PUT cannot no-op.
  const empty = await f.call('/developer', {
    method: 'PUT',
    headers: { 'if-match': initial.revision },
    body: JSON.stringify({}),
  });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toMatchObject({ error: 'invalid_body' });

  // Enabling CoT alone leaves payload recording untouched in the file.
  const enabled = await f.call('/developer', {
    method: 'PUT',
    headers: { 'if-match': initial.revision },
    body: JSON.stringify({ record_agent_thinking: true }),
  });
  expect(enabled.status).toBe(200);
  expect(await enabled.json()).toMatchObject({
    record_model_payloads: false,
    active_record_model_payloads: false,
    record_agent_thinking: true,
    active_record_agent_thinking: true,
  });
  expect(JSON.parse(await readFile(f.path, 'utf8')).developer).toEqual({ record_agent_thinking: true });

  // A single-field PUT preserves the other field, then both read back as false.
  const cleared = await f.call('/developer', {
    method: 'PUT',
    headers: { 'if-match': (await f.view()).revision },
    body: JSON.stringify({ record_agent_thinking: false }),
  });
  expect(cleared.status).toBe(200);
  expect(await loadConfig(f.path)).toMatchObject({
    config: { developer: { record_model_payloads: false, record_agent_thinking: false } },
  });
  expect((await f.view()).active_record_agent_thinking).toBe(false);
  expect(f.reloader.status().restartRequired).toEqual([]);
});

test('the Agentation switch defaults off, hot-applies and reaches only signed-in sessions', async () => {
  const f = await fixture({ record_model_payloads: true });
  const session = async (signedIn: boolean) =>
    (await (signedIn ? f.call('/auth/session') : f.request('/auth/session'))).json() as Promise<{
      authenticated: boolean;
      agentation: boolean;
    }>;

  // Off by default: no field in the file and nothing in either session view.
  const initial = await f.view();
  expect(initial).toMatchObject({ agentation: false, active_agentation: false });
  expect(await session(true)).toMatchObject({ authenticated: true, agentation: false });
  expect(await session(false)).toMatchObject({ authenticated: false, agentation: false });

  // The panel write touches only its own field and needs no restart.
  const enabled = await f.call('/developer', {
    method: 'PUT',
    headers: { 'if-match': initial.revision },
    body: JSON.stringify({ agentation: true }),
  });
  expect(enabled.status).toBe(200);
  expect(await enabled.json()).toMatchObject({
    agentation: true,
    active_agentation: true,
    record_model_payloads: true,
    apply: { applied: ['developer.agentation'], restart_required: [] },
  });
  expect(JSON.parse(await readFile(f.path, 'utf8')).developer).toEqual({
    record_model_payloads: true,
    agentation: true,
  });
  expect(f.configStore.current().config.developer.agentation).toBe(true);

  // Only a signed-in administrator is told to load the toolbar: an anonymous
  // visitor (the sign-in page) learns nothing about developer switches.
  expect(await session(true)).toMatchObject({ authenticated: true, agentation: true });
  expect(await session(false)).toEqual({
    authenticated: false,
    username: null,
    expires_at: null,
    passkeys_enabled: false,
    mcp_oauth_enabled: false,
    has_password: null,
    official_docker_image: false,
    agentation: false,
  });

  // A hand edit of the file is applied by the reloader like the other switches.
  await writeConfigEdits(f.path, [{ path: ['developer', 'agentation'], value: undefined }]);
  expect(await f.reloader.reloadFromFile()).toMatchObject({ ok: true, restartRequired: [] });
  expect(await f.view()).toMatchObject({ agentation: false, active_agentation: false, record_model_payloads: true });
  expect(await session(true)).toMatchObject({ agentation: false });

  for (const body of [{ agentation: 'true' }, { agentation: null }]) {
    const response = await f.call('/developer', {
      method: 'PUT',
      headers: { 'if-match': (await f.view()).revision },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_body' });
  }
  const before = await readFile(f.path, 'utf8');
  // The fixture file already carries a developer section; corrupt this field inside it.
  expect(before).toContain('"record_model_payloads": true');
  await writeFile(
    f.path,
    before.replace('"record_model_payloads": true', '"record_model_payloads": true, "agentation": "yes"'),
  );
  await expect(loadConfig(f.path)).rejects.toThrow('Invalid config');
});

test('Developer writes enforce authentication, origin, revision and boolean validation', async () => {
  const f = await fixture();
  for (const [route, method] of [
    ['/developer', 'GET'],
    ['/developer', 'PUT'],
    ['/developer/model-payloads', 'DELETE'],
  ]) {
    expect((await f.request(route!, { method: method! })).status).toBe(401);
    if (method !== 'GET') {
      expect((await f.call(route!, { method: method!, headers: { origin: 'https://other.test' } })).status).toBe(403);
    }
  }
  expect((await f.call('/developer', { method: 'POST' })).status).toBe(405);
  expect((await f.call('/developer', { method: 'PUT', body: '{}' })).status).toBe(400);
  const { revision } = await f.view();
  for (const body of [{}, { record_model_payloads: 'false' }, { record_model_payloads: true, extra: 1 }]) {
    const response = await f.call('/developer', {
      method: 'PUT',
      headers: { 'if-match': revision },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_body' });
  }
  const before = await readFile(f.path, 'utf8');
  await writeFile(f.path, `${before}\n`);
  expect((await f.update(true, revision)).status).toBe(409);
  expect(await readFile(f.path, 'utf8')).toBe(`${before}\n`);
  await writeFile(
    f.path,
    before.replace('"version": 1', '"version": 1, "developer": {"record_model_payloads": "false"}'),
  );
  await expect(loadConfig(f.path)).rejects.toThrow('Invalid config');
});

test('batched payload cleanup preserves audit rows, associations and totals while yielding to new work', async () => {
  const f = await fixture({ record_model_payloads: true });
  const seed = seedAdminFixture(f.store);
  f.store.orm
    .insert(modelCalls)
    .values(
      Array.from({ length: 205 }, (_, index) => ({
        invocationId: index % 2 === 0 ? seed.invocationA : null,
        role: index % 2 === 0 ? 'agent' : 'vision_chat',
        provider: 'fixture',
        model: 'fixture',
        attempt: 1n,
        state: 'error',
        inputTokens: 11n,
        outputTokens: 3n,
        cacheReadTokens: 7n,
        cacheWriteTokens: 2n,
        totalTokens: 23n,
        cost: 0.25,
        errorCode: 'fixture_error',
        errorDetail: 'retain error',
        requestJson: index % 2 === 0 ? '{"large":"request"}' : null,
        responseJson: '{"status":500}',
        createdAt: new Date().toISOString(),
      })),
    )
    .run();
  const before = f.store.orm.select().from(modelCalls).all();
  const snapshot = () => ({
    invocations: f.store.db.prepare('SELECT * FROM invocations ORDER BY id').all(),
    tools: f.store.db.prepare('SELECT * FROM tool_calls ORDER BY id').all(),
    sends: f.store.db.prepare('SELECT * FROM host_sends ORDER BY id').all(),
    usage: f.store.db.prepare('SELECT * FROM daily_usage').all(),
    list: listInvocations(f.store.orm, {}),
  });
  const auditBefore = snapshot();
  const clearing = f.call('/developer/model-payloads', { method: 'DELETE' });
  const duplicate = await f.call('/developer/model-payloads', { method: 'DELETE' });
  expect(duplicate.status).toBe(409);
  const newCall = f.store.orm
    .insert(modelCalls)
    .values({
      role: 'doctor',
      provider: 'fixture',
      model: 'new-call',
      attempt: 1n,
      state: 'success',
      requestJson: '{"new":true}',
      createdAt: new Date().toISOString(),
    })
    .returning({ id: modelCalls.id })
    .get()!;
  const response = await clearing;
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    cleared_model_calls: before.filter((row) => row.requestJson !== null || row.responseJson !== null).length,
    cleared_image_attempts: 0,
  });
  const after = f.store.orm.select().from(modelCalls).all();
  expect(after.filter((row) => row.id !== newCall.id)).toEqual(
    before.map((row) => ({ ...row, requestJson: null, responseJson: null })),
  );
  expect(after.find((row) => row.id === newCall.id)?.requestJson).toBe('{"new":true}');
  // Only the concurrent write keeps its payload: every row the sweep was
  // bounded to — mixed request/response rows included — lost both.
  expect(snapshot()).toEqual(auditBefore);
  expect(f.store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(getInvocation(f.store.orm, seed.invocationA)).toMatchObject({
    model_calls: expect.arrayContaining([expect.objectContaining({ request_json: null, response_json: null })]),
  });
  expect(await (await f.call('/developer/model-payloads', { method: 'DELETE' })).json()).toEqual({
    cleared_model_calls: 1,
    cleared_image_attempts: 0,
  });
  expect(await (await f.call('/developer/model-payloads', { method: 'DELETE' })).json()).toEqual({
    cleared_model_calls: 0,
    cleared_image_attempts: 0,
  });
  expect(await f.view()).toMatchObject({ record_model_payloads: true });
});

test('migration 030 drops the retired replay snapshot column on fresh and upgraded databases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-developer-mig-'));
  const path = join(directory, 'config.jsonc');
  await writeTestConfig(directory, path);
  const loaded = await loadConfig(path);
  try {
    // A fresh database runs 029 (add column) and 030 (drop it) in one open, so
    // the column must be absent and the migration recorded.
    const fresh = await SqliteStore.open(loaded.config);
    try {
      const columns = fresh.db.prepare<[], { name: string }>('PRAGMA table_info(model_calls)').all();
      expect(columns.map((column) => column.name)).not.toContain('replay_input_json');
      expect(fresh.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 30').get()).toEqual({
        n: 1n,
      });
      // Recreate the pre-030 state: the column back with a legacy snapshot and
      // an audit row that must survive the drop, with 030 forgotten.
      fresh.db.exec('ALTER TABLE model_calls ADD COLUMN replay_input_json TEXT');
      fresh.db.prepare('DELETE FROM schema_migrations WHERE version = 30').run();
      fresh.db
        .prepare(
          `INSERT INTO model_calls(id, role, provider, model, attempt, state, created_at, request_json, replay_input_json)
           VALUES (9001, 'doctor', 'fixture', 'fixture', 1, 'success', '2026-01-01T00:00:00.000Z', '{"request":true}', '{"version":2}')`,
        )
        .run();
    } finally {
      fresh.close();
    }
    // Reopening applies the pending 030 against the upgraded database.
    const upgraded = await SqliteStore.open(loaded.config);
    try {
      const columns = upgraded.db.prepare<[], { name: string }>('PRAGMA table_info(model_calls)').all();
      expect(columns.map((column) => column.name)).not.toContain('replay_input_json');
      expect(upgraded.db.prepare('SELECT request_json FROM model_calls WHERE id = 9001').get()).toEqual({
        request_json: '{"request":true}',
      });
      expect(upgraded.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 30').get()).toEqual({
        n: 1n,
      });
    } finally {
      upgraded.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
