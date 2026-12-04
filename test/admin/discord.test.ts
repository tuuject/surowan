/**
 * `/api/discord`: the connection page of the Discord section. Every case runs a
 * real configuration file, key jar, reloader and AdminServer, so the assertions
 * cover what lands on disk, what the connection manager is handed and what the
 * response says. The token is write-only, a keychain entry can be reused by a
 * panel session only, and the timing (see `discord-bucket-timing.test.ts`) is hot.
 */
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { resolveDiscordTokenSource } from '../../src/adapters/local-monolith/discord/connection-token.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { keychainPath, readKeychain, updateKeychain } from '../../src/platform/keychain.ts';
import type { SecretStore } from '../../src/platform/secrets.ts';
import { buildManagerHarness, type ManagerHarness } from '../discord/connection-fixtures.ts';
import { logLines, setup } from '../config/reload-fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { DEFAULT_TIMING, DISCORD_SECTION, fileDiscord, put, putToken, started } from './discord-fixtures.ts';
import { PASSWORD, post, readJson, request, sessionCookie } from './fixtures.ts';

test('GET /discord reports the live state, the section, the token and the timing; the source only to a panel session', async () => {
  const p = await started();
  p.connections.set('discord', {
    status: 'config_error',
    reason: 'intent_missing',
    since: '2026-01-01T00:00:00.000Z',
    bot: { id: '1100000000000000099', username: 'surowan' },
  });

  const view = await readJson(await p.call('/discord'));
  expect(view).toMatchObject({
    revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    status: { status: 'config_error', reason: 'intent_missing', bot: { id: '1100000000000000099' } },
    discord_section_present: true,
    token_configured: true,
    token_source: { kind: 'entry', name: 'discord' },
    bucket_timing: { saved: DEFAULT_TIMING, active: DEFAULT_TIMING },
  });
  // The Telegram page is a different host's state: Discord's never leaks into it.
  expect((await readJson(await p.call('/telegram'))).status.status).toBe('disabled');

  const programmatic = await readJson(await p.callWithKey('/discord'));
  expect(programmatic.token_configured).toBe(true);
  expect(programmatic).not.toHaveProperty('token_source');

  // A deployment without the section reads as Discord off, not as an error.
  const bare = await started({ discord: null });
  expect(await readJson(await bare.call('/discord'))).toMatchObject({
    discord_section_present: false,
    token_configured: false,
    status: { status: 'disabled' },
  });
});

test('PUT /discord files the token in the key jar, keeps only a reference in the file and connects hot', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: undefined } as never });
  const before = await readJson(await p.call('/discord'));
  expect(before.token_configured).toBe(false);

  const token = 'MTEwMDAwMDAwMDAwMDAwMDAwMQ.GabCdE.discord-fresh-secret-value';
  const response = await p.call('/discord', putToken(before.revision, token));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body).toMatchObject({
    token_configured: true,
    discord_section_present: true,
    apply: { applied: expect.arrayContaining(['discord.token']), restart_required: [] },
  });

  const text = await p.configText();
  expect(text).not.toContain(token);
  const file = await fileDiscord(p);
  const reference = file.token as { jar: string };
  expect(reference.jar).toEqual(expect.any(String));
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.[reference.jar]?.value).toBe(token);

  // The reloader handed the manager the resolved value, once; the response and the log never name it.
  expect(p.published.at(-1)).toEqual({ kind: 'token', token });
  expect(p.fixture.configStore.current().config.discord.token).toEqual(reference);
  expect(JSON.stringify(body)).not.toContain(token);
  expect(logLines().join('\n')).not.toContain(token);
  // Telegram's token and its source were never touched by a Discord write.
  expect(p.fixture.configStore.current().config.telegram.token).toEqual({ jar: 'telegram' });
});

test('PUT /discord reuses an existing keychain entry for a panel session and refuses it to a programmatic caller', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: undefined } as never });
  const before = await readJson(await p.call('/discord'));

  const refused = await p.callWithKey('/discord', putToken(before.revision, { entry: 'discord-spare' }));
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect((await p.configText()).includes('discord-spare')).toBe(false);

  const reused = await p.call('/discord', putToken(before.revision, { entry: 'discord-spare' }));
  expect(reused.status).toBe(200);
  expect(await fileDiscord(p)).toMatchObject({ token: { jar: 'discord-spare' } });
  expect(p.published.at(-1)).toEqual({ kind: 'token', token: 'discord-spare-secret' });
  expect((await readJson(reused)).token_source).toEqual({ kind: 'entry', name: 'discord-spare' });
});

test('PUT /discord refuses a stale or missing revision and a malformed body without writing or echoing the token', async () => {
  const p = await started();
  const current = await readJson(await p.call('/discord'));
  const textBefore = await p.configText();
  const token = 'stale-revision-discord-secret';

  const stale = await p.call('/discord', putToken('0'.repeat(64), token));
  expect(stale.status).toBe(409);
  const staleBody = await readJson(stale);
  expect(staleBody).toMatchObject({ error: 'config_conflict' });
  expect(JSON.stringify(staleBody)).not.toContain(token);

  const missing = await p.call('/discord', putToken(null, token));
  expect(missing.status).toBe(400);
  expect(await readJson(missing)).toMatchObject({ error: 'revision_required' });

  for (const bad of ['   ', 'has a space', 'tab\there', '', 'x'.repeat(4_097)]) {
    const rejected = await p.call('/discord', putToken(current.revision, bad));
    expect({ status: rejected.status, error: (await readJson(rejected)).error }).toEqual({
      status: 400,
      error: 'invalid_body',
    });
  }
  const extra = await p.call('/discord', {
    ...putToken(current.revision, token),
    body: JSON.stringify({ token, chats: [] }),
  });
  expect(extra.status).toBe(400);
  expect(await p.configText()).toBe(textBefore);
  expect(p.published).toEqual([]);
  expect(logLines().join('\n')).not.toContain(token);
});

test('PUT /discord refuses an entry name that is an Object.prototype key and writes nothing', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: undefined } as never });
  const before = await readJson(await p.call('/discord'));
  const textBefore = await p.configText();
  const jarBefore = await readKeychain(keychainPath(p.fixture.configPath));

  for (const name of ['__proto__', 'constructor', 'prototype']) {
    const refused = await p.call('/discord', putToken(before.revision, { value: 'proto-name-secret', name }));
    expect({ name, status: refused.status, error: (await readJson(refused)).error }).toEqual({
      name,
      status: 400,
      error: 'invalid_body',
    });
  }
  // Nothing moved: the file still has no token, the key jar gained no entry, nothing was handed to the manager.
  expect(await p.configText()).toBe(textBefore);
  expect(await readKeychain(keychainPath(p.fixture.configPath))).toEqual(jarBefore);
  expect(p.published).toEqual([]);
});

test('PUT /discord with the name of the entry the file already references but the key jar lacks files the token there', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: { jar: 'ghost' } } });
  const jarPath = keychainPath(p.fixture.configPath);
  expect((await readKeychain(jarPath))?.ghost).toBeUndefined();
  const before = await readJson(await p.call('/discord'));
  expect(before.token_configured).toBe(true);

  const token = 'dangling-named-discord-secret';
  const response = await p.call('/discord', putToken(before.revision, { value: token, name: 'ghost' }));
  expect(response.status).toBe(200);

  // The answer says 200, so the secret must really be stored and used, not just acknowledged.
  expect((await readKeychain(jarPath))?.ghost?.value).toBe(token);
  expect(await fileDiscord(p)).toMatchObject({ token: { jar: 'ghost' } });
  expect(p.published.at(-1)).toEqual({ kind: 'token', token });
  expect(await p.configText()).not.toContain(token);
  expect(JSON.stringify(await readJson(response))).not.toContain(token);
});

test('PUT /discord with null stops the connection without a warning, and clearing twice is the same success', async () => {
  const p = await started();
  const before = await readJson(await p.call('/discord'));

  const cleared = await p.call('/discord', putToken(before.revision, null));
  expect(cleared.status).toBe(200);
  const body = await readJson(cleared);
  expect(body).toMatchObject({
    token_configured: false,
    apply: { applied: expect.arrayContaining(['discord.token']) },
  });
  const file = await fileDiscord(p);
  expect(file).not.toHaveProperty('token');
  // Nothing is reclaimed: the orphaned entry waits for an explicit purge.
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.discord?.value).toBe('discord-secret');
  expect(p.published.at(-1)).toEqual({ kind: 'disabled' });
  expect(p.fixture.configStore.current().config.discord.token).toBeUndefined();
  // Clearing is a choice: the standing warnings are about a connection that should work.
  const warnings = await readJson(await p.call('/warnings'));
  expect(warnings.standing.map((warning: { code: string }) => warning.code)).not.toContain('discord_config_error');
  expect(warnings.standing.map((warning: { code: string }) => warning.code)).not.toContain('discord_network_error');

  const text = await p.configText();
  const again = await p.call('/discord', putToken(body.revision, null));
  expect(again.status).toBe(200);
  expect(await readJson(again)).toMatchObject({ token_configured: false, apply: { applied: [] } });
  expect(await p.configText()).toBe(text);
});

test('PUT /discord creates a missing discord section from the documented defaults', async () => {
  const p = await started({ discord: null });
  const before = await readJson(await p.call('/discord'));
  expect(before).toMatchObject({ discord_section_present: false, token_configured: false });

  const token = 'section-creating-discord-secret';
  const response = await p.call('/discord', putToken(before.revision, token));
  expect(response.status).toBe(200);
  expect(await readJson(response)).toMatchObject({ discord_section_present: true, token_configured: true });

  const file = (await fileDiscord(p)) as {
    token: { jar: string };
    process_bot_messages: boolean;
    bucket_window_seconds: number;
    chats: unknown[];
  };
  expect(file.process_bot_messages).toBe(false);
  expect(file.bucket_window_seconds).toBe(15);
  expect(file.chats).toEqual([]);
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.[file.token.jar]?.value).toBe(token);
  expect(p.published.at(-1)).toEqual({ kind: 'token', token });
});

test('an unreadable token reference is a connection state, never a failed save', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: { env: 'SUROWAN_TEST_DISCORD_MISSING' } } });
  const view = await readJson(await p.call('/discord'));
  expect(view.token_source).toEqual({ kind: 'env', env: 'SUROWAN_TEST_DISCORD_MISSING' });
  // A timing save applies the whole file; the token that cannot be read is handed over as `unreadable`.
  const response = await p.call('/discord/bucket-timing', put(view.revision, { bucket_bump_seconds: 3 }));
  expect(response.status).toBe(200);
  expect(p.published.at(-1)).toMatchObject({ kind: 'unreadable' });
});

test('with no reloader the Discord page answers 503 config_reload_unavailable on every route', async () => {
  const p = await started({ unwired: true });
  for (const [path, init] of [
    ['/discord', undefined],
    ['/discord', put('0'.repeat(64), { token: 'x' })],
    ['/discord/bucket-timing', put('0'.repeat(64), { bucket_window_seconds: 10 })],
  ] as const) {
    const response = await p.call(path, init);
    expect(response.status, path).toBe(503);
    expect(await readJson(response)).toMatchObject({ error: 'config_reload_unavailable' });
  }
});

test('there is no reconnect endpoint and other methods are refused', async () => {
  const p = await started();
  const { revision } = await readJson(await p.call('/discord'));
  // Saving the token is what connects, so there is nothing to reconnect by hand: no such route exists.
  expect((await p.call('/discord/reconnect')).status).toBe(404);
  expect((await p.call('/discord/reconnect', { method: 'POST' })).status).toBe(405);
  expect((await p.call('/discord', { method: 'POST' })).status).toBe(405);
  expect((await p.call('/discord', { method: 'DELETE' })).status).toBe(405);
  expect((await p.call('/discord/bucket-timing', { method: 'GET' })).status).toBe(405);
  expect(revision).toEqual(expect.any(String));
});

test('a token saved in the panel connects the running manager at once, and clearing it stops the connection', async () => {
  const delegate: { manager?: ManagerHarness['manager'] } = {};
  let secrets: SecretStore | undefined;
  const fixture = await setup({
    transform: (config) => {
      config.discord = { ...structuredClone(DISCORD_SECTION), token: undefined } as never;
    },
    discordConfig: {
      prepare: async (candidate) => await resolveDiscordTokenSource(candidate, secrets as SecretStore),
      publish: (source) => delegate.manager?.applyToken(source),
    },
  });
  secrets = fixture.secrets;
  await updateKeychain(keychainPath(fixture.configPath), { add: { discord: 'discord-secret' } });
  const harness = buildManagerHarness({
    store: fixture.store,
    configStore: fixture.configStore,
    secrets: fixture.secrets,
  });
  delegate.manager = harness.manager;
  await harness.manager.start(harness.hooks);
  expect(harness.status().status).toBe('disabled');

  const server = new AdminServer({
    store: fixture.store,
    configStore: fixture.configStore,
    configReloader: fixture.reloader,
    secrets: fixture.secrets,
    connections: harness.connections,
  });
  await createAdminAccount(fixture.store.orm, { username: 'owner', password: PASSWORD });
  const cookie = sessionCookie(await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })));
  const call = (path: string, init: RequestInit = {}) =>
    server.handle(
      request(`/api${path}`, {
        ...init,
        headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
      }),
    );
  try {
    const before = await readJson(await call('/discord'));
    expect(before.status.status).toBe('disabled');

    // Saving connects without a restart; the answer reports what the apply did, not what the connection did next.
    const saved = await call('/discord', putToken(before.revision, { entry: 'discord' }));
    expect(saved.status).toBe(200);
    await harness.waitForStatus((state) => state.status === 'connected');
    expect(harness.links.map((link) => link.token)).toEqual(['discord-secret']);
    const connected = await readJson(await call('/discord'));
    expect(connected.status).toMatchObject({ status: 'connected', bot: { username: expect.any(String) } });

    // Clearing stops it and reports no warning: a connection nobody asked for is not a problem.
    const cleared = await call('/discord', putToken(connected.revision, null));
    expect(cleared.status).toBe(200);
    await harness.waitForStatus((state) => state.status === 'disabled');
    const standing = (await readJson(await call('/warnings'))).standing as { code: string }[];
    expect(standing.map((warning) => warning.code).filter((code) => code.startsWith('discord_'))).toEqual([]);
  } finally {
    harness.release();
    await harness.manager.shutdown();
    await server.stop();
    fixture.store.close();
  }
});
