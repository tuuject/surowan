import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';

import { PROACTIVE_REPLY_DEFAULTS, resolveProactiveReply } from '../../src/platform/proactive-reply.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { type FixtureConfig, testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';
import { AGENT_DEFAULTS } from '../../src/platform/config/resolve.ts';
import type { HarnessSettings } from '../../apps/admin-next/src/lib/api/config.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) {
    await close();
  }
});

async function fixture(transform?: (config: FixtureConfig) => void) {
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
    request(route, { ...init, headers: { cookie, origin: 'http://127.0.0.1:8899', ...init.headers } });
  const view = async (): Promise<HarnessSettings> => (await (await call('/harness')).json()) as HarnessSettings;
  const update = (values: Record<string, unknown>, revision: string) =>
    call('/harness', { method: 'PUT', headers: { 'if-match': revision }, body: JSON.stringify({ values }) });
  return { loaded, path, configStore, store, reloader, call, view, update };
}

test('a write hot-applies every changed field, including the ones that used to need a restart', async () => {
  const f = await fixture();
  seedAdminFixture(f.store);
  const response = await f.update(
    {
      'context.ref_ttl_hours': 24,
      'context.agent_cache_size': 2,
      'context.retained_sends_target': 1,
      'context.hard_token_ratio': 0.5,
      history_messages: 9,
      send_nudge_enabled: true,
      send_duplicate_guard_enabled: false,
      send_max_text_length: null,
    },
    (await f.view()).revision,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & { apply: { applied: string[]; restart_required: [] } };
  expect(body.apply.restart_required).toEqual([]);
  expect(body.apply.applied).toEqual(
    expect.arrayContaining([
      'agent.context.ref_ttl_hours',
      'agent.context.agent_cache_size',
      'agent.send_max_text_length',
      'agent.send_duplicate_guard_enabled',
    ]),
  );
  expect(body.active).toEqual(body.saved);
  expect(body.saved).toMatchObject({ 'context.ref_ttl_hours': 24, send_max_text_length: null });
  const active = f.configStore.current().config.agent;
  expect(active.context).toMatchObject({ ref_ttl_hours: 24, agent_cache_size: 2, retained_sends_target: 1 });
  expect(active.send_duplicate_guard_enabled).toBe(false);
  expect(active.send_max_text_length).toBeUndefined();
  expect(f.reloader.status().restartRequired).toEqual([]);
  // The removed optional field is gone from the file, not written as null.
  const file = (await loadConfig(f.path)).fileConfig.agent;
  expect(Object.hasOwn(file ?? {}, 'send_max_text_length')).toBe(false);
  expect(file?.provider).toBe(f.loaded.fileConfig.agent!.provider);
});

test('rate limits, ref TTL, agent cache and hard pity accept values above their former caps', async () => {
  const f = await fixture();
  // Each value is past the old maximum (100, 86_400, 100, 720, 1_024, 100).
  const raised = {
    'rate_limits.sends_per_window': 1_000,
    'rate_limits.window_seconds': 172_800,
    'rate_limits.turns_per_injection': 500,
    'context.ref_ttl_hours': 8_760,
    'context.agent_cache_size': 4_096,
    'proactive_reply.hard_pity': 1_000,
  };
  const response = await f.update(raised, (await f.view()).revision);
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & { apply: { applied: string[] } };
  expect(body.apply.applied).toEqual(
    expect.arrayContaining([
      'agent.rate_limits.sends_per_window',
      'agent.rate_limits.window_seconds',
      'agent.rate_limits.turns_per_injection',
      'agent.context.ref_ttl_hours',
      'agent.context.agent_cache_size',
      'telegram.proactive_reply',
    ]),
  );
  expect(body.saved).toMatchObject(raised);
  expect(body.active).toEqual(body.saved);
  const active = f.configStore.current().config;
  expect(active.agent.rate_limits).toEqual({
    sends_per_window: 1_000,
    window_seconds: 172_800,
    turns_per_injection: 500,
  });
  expect(active.agent.context).toMatchObject({ ref_ttl_hours: 8_760, agent_cache_size: 4_096 });
  expect(resolveProactiveReply({ proactive_reply: active.telegram?.proactive_reply }).hard_pity).toBe(1_000);
  // The file written to disk must load again on the next start.
  const reloaded = await loadConfig(f.path);
  expect(reloaded.fileConfig.agent?.rate_limits).toEqual({
    sends_per_window: 1_000,
    window_seconds: 172_800,
    turns_per_injection: 500,
  });
  expect(reloaded.fileConfig.agent?.context).toMatchObject({ ref_ttl_hours: 8_760, agent_cache_size: 4_096 });
  expect(reloaded.fileConfig.telegram?.proactive_reply?.hard_pity).toBe(1_000);
});

test('the empty-text strategy and fallback list are written, hot-applied and compared by content', async () => {
  const f = await fixture();
  const response = await f.update(
    { send_empty_text_strategy: 'random_text', send_empty_text_fallback_texts: ['嗯', '……'] },
    (await f.view()).revision,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & { apply: { applied: string[] } };
  expect(body.apply.applied).toEqual(
    expect.arrayContaining(['agent.send_empty_text_strategy', 'agent.send_empty_text_fallback_texts']),
  );
  expect(body.active).toEqual(body.saved);
  expect(body.saved).toMatchObject({
    send_empty_text_strategy: 'random_text',
    send_empty_text_fallback_texts: ['嗯', '……'],
  });
  const active = f.configStore.current().config.agent;
  expect(active.send_empty_text_strategy).toBe('random_text');
  expect(active.send_empty_text_fallback_texts).toEqual(['嗯', '……']);
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('random_text');
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_fallback_texts).toEqual(['嗯', '……']);

  // An equal list read back from the client is a different array, not a change.
  const before = await readFile(f.path, 'utf8');
  const same = await f.update({ send_empty_text_fallback_texts: ['嗯', '……'] }, body.revision);
  expect(same.status).toBe(200);
  expect(await same.json()).toMatchObject({ revision: body.revision, apply: { applied: [] } });
  expect(await readFile(f.path, 'utf8')).toBe(before);

  // null removes the list again, back to the default.
  const reset = await f.update({ send_empty_text_fallback_texts: null }, body.revision);
  expect(((await reset.json()) as HarnessSettings).saved.send_empty_text_fallback_texts).toEqual(['……']);
  expect(Object.hasOwn((await loadConfig(f.path)).fileConfig.agent ?? {}, 'send_empty_text_fallback_texts')).toBe(
    false,
  );
});

test('the empty-text strategy round-trips, and resetting to the default removes the field', async () => {
  const f = await fixture();
  const initial = await f.view();
  expect(initial.saved.send_empty_text_strategy).toBe('reject');

  const response = await f.update({ send_empty_text_strategy: 'silent_success' }, initial.revision);
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings;
  expect(body.saved.send_empty_text_strategy).toBe('silent_success');
  expect(f.configStore.current().config.agent.send_empty_text_strategy).toBe('silent_success');
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('silent_success');

  // Switching back to the default removes the explicit strategy.
  const reset = await f.update({ send_empty_text_strategy: 'reject' }, body.revision);
  expect(((await reset.json()) as HarnessSettings).saved.send_empty_text_strategy).toBe('reject');
  expect(Object.hasOwn((await loadConfig(f.path)).fileConfig.agent ?? {}, 'send_empty_text_strategy')).toBe(false);
});

test('saving an unchanged explicit reject strategy writes nothing and survives other edits', async () => {
  const f = await fixture((config) => {
    config.agent!.send_empty_text_strategy = 'reject';
  });
  const before = await readFile(f.path, 'utf8');
  const { revision } = await f.view();

  // `reject` is already the value the file pins: saving it again is a no-op,
  // not a request to delete the key.
  const same = await f.update({ send_empty_text_strategy: 'reject' }, revision);
  expect(same.status).toBe(200);
  expect(await same.json()).toMatchObject({ revision, apply: { applied: [] } });
  expect(await readFile(f.path, 'utf8')).toBe(before);

  // A page save that carries the unchanged strategy alongside a real change
  // keeps the key in the file.
  const next = await f.update({ send_empty_text_strategy: 'reject', send_nudge_enabled: false }, revision);
  expect(next.status).toBe(200);
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('reject');
});

test('a harness save keeps a deprecated flag in the file and writes no unchosen strategy', async () => {
  const f = await fixture((config) => {
    (config.agent as Record<string, unknown>).send_empty_text_fallback_enabled = true;
  });
  const { revision, saved } = await f.view();
  // The deprecated field never reaches the page's values at all.
  expect(Object.hasOwn(saved, 'send_empty_text_fallback_enabled')).toBe(false);

  const response = await f.update({ send_nudge_enabled: false }, revision);
  expect(response.status).toBe(200);
  const file = (await loadConfig(f.path)).fileConfig.agent;
  // The deprecated key survives the targeted edit; no strategy is invented.
  expect(file?.send_empty_text_fallback_enabled).toBe(true);
  expect(Object.hasOwn(file ?? {}, 'send_empty_text_strategy')).toBe(false);
  // And it stays inert: the resolved runtime config never carries it.
  const active = f.configStore.current().config;
  expect(active.agent.send_empty_text_strategy).toBe('reject');
  expect(Object.hasOwn(active.agent, 'send_empty_text_fallback_enabled')).toBe(false);
  expect(active.deprecated_fields).toEqual(['agent.send_empty_text_fallback_enabled']);
});

test('a value equal to the file, or to an absent default, writes nothing', async () => {
  const f = await fixture();
  const before = await readFile(f.path, 'utf8');
  const { revision } = await f.view();
  const response = await f.update(
    {
      history_messages: f.loaded.config.agent!.history_messages,
      send_duplicate_guard_enabled: true,
      send_empty_text_fallback_texts: ['……'],
    },
    revision,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ revision, apply: { applied: [] } });
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test.each([
  [{ provider: 'other' }, 'invalid_body'],
  [{ 'context.ref_ttl_hours': 0 }, 'invalid_harness_value'],
  [{ 'context.ref_ttl_hours': 1.5 }, 'invalid_harness_value'],
  [{ 'context.agent_cache_size': 0 }, 'invalid_harness_value'],
  [{ 'rate_limits.sends_per_window': 0 }, 'invalid_harness_value'],
  [{ 'rate_limits.window_seconds': 0 }, 'invalid_harness_value'],
  [{ 'rate_limits.turns_per_injection': 0 }, 'invalid_harness_value'],
  [{ context_stop_ratio: 0.9 }, 'invalid_harness_value'],
  [{ send_nudge_enabled: 'yes' }, 'invalid_harness_value'],
  [{ send_empty_text_strategy: 'sometimes' }, 'invalid_harness_value'],
  // Every field accepts null (remove → back to default); a wrong type is rejected.
  [{ history_messages: 'many' }, 'invalid_harness_value'],
  [{ 'proactive_reply.base_probability': 1.5 }, 'invalid_harness_value'],
  [{ 'proactive_reply.hard_pity': 0 }, 'invalid_harness_value'],
  [{ send_empty_text_fallback_texts: [] }, 'invalid_harness_value'],
  [{ send_empty_text_fallback_texts: ['   '] }, 'invalid_harness_value'],
  [{ send_empty_text_fallback_texts: ['two\nlines'] }, 'invalid_harness_value'],
  [{ send_empty_text_fallback_texts: '……' }, 'invalid_harness_value'],
  [{}, 'invalid_body'],
])('rejects %j before touching the file', async (values, error) => {
  const f = await fixture();
  const before = await readFile(f.path, 'utf8');
  const response = await f.update(values, (await f.view()).revision);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error });
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('cross-field rules are checked against the whole configuration', async () => {
  const f = await fixture();
  const before = await readFile(f.path, 'utf8');
  const response = await f.update(
    { 'context.retained_sends_target': f.loaded.config.agent!.context!.retained_sends_max },
    (await f.view()).revision,
  );
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: 'config_invalid' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  expect(f.configStore.current().config.agent).toEqual(f.loaded.config.agent);
});

test('a stale or missing revision is refused', async () => {
  const f = await fixture();
  expect((await f.update({ history_messages: 3 }, 'stale')).status).toBe(409);
  const missing = await f.call('/harness', {
    method: 'PUT',
    body: JSON.stringify({ values: { history_messages: 3 } }),
  });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ error: 'revision_required' });
  expect(f.configStore.current().config.agent!.history_messages).toBe(f.loaded.config.agent!.history_messages);
});

test('resetting the only daily budget field falls back to the default budget', async () => {
  const f = await fixture((config) => {
    config.agent!.daily_budget = { max_tokens: 400_000 };
  });
  const response = await f.update({ 'daily_budget.max_tokens': null }, (await f.view()).revision);
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings;
  expect(body.saved['daily_budget.max_tokens']).toBe(AGENT_DEFAULTS.daily_budget.max_tokens);
  expect(f.configStore.current().config.agent.daily_budget.max_tokens).toBe(AGENT_DEFAULTS.daily_budget.max_tokens);
  expect((await loadConfig(f.path)).fileConfig.agent?.daily_budget?.max_tokens).toBeUndefined();
});

test('edits the global proactive reply defaults under telegram and hot-applies them', async () => {
  const f = await fixture();
  expect((await f.view()).saved).toMatchObject({
    'proactive_reply.enabled': PROACTIVE_REPLY_DEFAULTS.enabled,
    'proactive_reply.base_probability': PROACTIVE_REPLY_DEFAULTS.base_probability,
    'proactive_reply.increment': PROACTIVE_REPLY_DEFAULTS.increment,
    'proactive_reply.hard_pity': PROACTIVE_REPLY_DEFAULTS.hard_pity,
  });
  const response = await f.update(
    {
      'proactive_reply.enabled': true,
      'proactive_reply.base_probability': 0.35,
      // Equal to the absent default: stays out of the file.
      'proactive_reply.increment': PROACTIVE_REPLY_DEFAULTS.increment,
      'proactive_reply.hard_pity': 5,
    },
    (await f.view()).revision,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & { apply: { applied: string[]; restart_required: [] } };
  expect(body.apply.restart_required).toEqual([]);
  // The section did not exist yet, so the diff reports it as one hot change.
  expect(body.apply.applied).toEqual(['telegram.proactive_reply']);
  expect(body.active).toEqual(body.saved);
  expect(resolveProactiveReply({ proactive_reply: f.configStore.current().config.telegram?.proactive_reply })).toEqual({
    enabled: true,
    base_probability: 0.35,
    increment: PROACTIVE_REPLY_DEFAULTS.increment,
    hard_pity: 5,
  });
  const file = (await loadConfig(f.path)).fileConfig;
  expect(file.telegram?.proactive_reply).toEqual({ enabled: true, base_probability: 0.35, hard_pity: 5 });
  // Nothing leaked into the agent section.
  expect(Object.hasOwn(file.agent ?? {}, 'proactive_reply')).toBe(false);

  // null removes a field again, back to its default.
  const reset = await f.update({ 'proactive_reply.hard_pity': null }, body.revision);
  expect(reset.status).toBe(200);
  expect((await loadConfig(f.path)).fileConfig.telegram?.proactive_reply).toEqual({
    enabled: true,
    base_probability: 0.35,
  });
});

test('a write against agent: null creates the section', async () => {
  const f = await fixture((config) => {
    (config as unknown as Record<string, unknown>).agent = null;
  });
  const response = await f.update({ history_messages: 9 }, (await f.view()).revision);
  expect(response.status).toBe(200);
  expect(f.configStore.current().config.agent.history_messages).toBe(9);
  expect((await loadConfig(f.path)).fileConfig.agent).toEqual({ history_messages: 9 });
});
