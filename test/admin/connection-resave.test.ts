/**
 * An explicit token save on the connection page is the documented way to retry a
 * connection a configuration error stopped: the operator fixes the Developer
 * Portal setting, then saves the token again. The token did not change, so the
 * apply would otherwise publish nothing and the manager (which never retries a
 * configuration error by itself) would stay stopped. These cases drive the real
 * reloader, AdminServer and, for Discord, the real connection manager over a
 * fake link, and assert the connection that results.
 */
import { expect, test } from 'vitest';
import { resolveDiscordTokenSource } from '../../src/adapters/local-monolith/discord/connection-token.ts';
import { resolveTelegramTokenSource } from '../../src/adapters/local-monolith/telegram/connection-token.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { keychainPath, updateKeychain } from '../../src/platform/keychain.ts';
import type { SecretStore } from '../../src/platform/secrets.ts';
import { setup } from '../config/reload-fixtures.ts';
import { buildManagerHarness, connectsAtOnce, type ManagerHarness } from '../discord/connection-fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { afterThisTest } from '../helpers.ts';
import { DISCORD_SECTION, putToken, started } from './discord-fixtures.ts';
import { PASSWORD, post, readJson, request, sessionCookie } from './fixtures.ts';

/** A Gateway that never identifies, the way a session stuck in its handshake behaves. */
const hangs = (): Promise<void> => new Promise(() => undefined);

const closesWith = (code: number) => async (gateway: Parameters<typeof connectsAtOnce>[0]) => {
  gateway.emit({ kind: 'closed', code });
  await hangs();
};

test('saving the same token again reconnects a Discord connection the missing intent stopped', async () => {
  const delegate: { manager?: ManagerHarness['manager'] } = {};
  let secrets: SecretStore | undefined;
  const fixture = await setup({
    transform: (config) => {
      config.discord = structuredClone(DISCORD_SECTION);
    },
    discordConfig: {
      prepare: async (candidate) => await resolveDiscordTokenSource(candidate, secrets as SecretStore),
      publish: (source) => delegate.manager?.applyToken(source),
    },
  });
  secrets = fixture.secrets;
  await updateKeychain(keychainPath(fixture.configPath), { add: { discord: 'discord-secret' } });
  // The process has applied its configuration once already (the first apply
  // publishes every token whatever it is); the save below is a later one.
  expect((await fixture.reloader.reloadFromFile()).ok).toBe(true);
  // The first session is closed with 4014 (Message Content intent off); the portal is fixed before the second.
  const harness = buildManagerHarness(
    { store: fixture.store, configStore: fixture.configStore, secrets: fixture.secrets },
    { connect: [closesWith(4014), connectsAtOnce] },
  );
  delegate.manager = harness.manager;
  const server = new AdminServer({
    store: fixture.store,
    configStore: fixture.configStore,
    configReloader: fixture.reloader,
    secrets: fixture.secrets,
    connections: harness.connections,
  });
  afterThisTest(
    async () => {
      harness.release();
      await harness.manager.shutdown();
      await server.stop();
      fixture.store.close();
    },
    () => undefined,
  );
  await harness.manager.start(harness.hooks);
  expect(harness.status()).toMatchObject({ status: 'config_error', reason: 'intent_missing' });
  expect(harness.links).toHaveLength(1);

  await createAdminAccount(fixture.store.orm, { username: 'owner', password: PASSWORD });
  const cookie = sessionCookie(await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })));
  const call = (path: string, init: RequestInit = {}) =>
    server.handle(
      request(`/api${path}`, {
        ...init,
        headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
      }),
    );

  const before = await readJson(await call('/discord'));
  const saved = await call('/discord', putToken(before.revision, { entry: 'discord' }));
  expect(saved.status).toBe(200);
  await harness.waitForStatus((state) => state.status === 'connected');

  // One new attempt with the same token, and the file stayed as it was.
  expect(harness.links.map((link) => link.token)).toEqual(['discord-secret', 'discord-secret']);
  expect(harness.status()).toMatchObject({ status: 'connected', bot: { id: expect.any(String) } });
  expect((await readJson(await call('/discord'))).revision).toBe(before.revision);

  // Healthy now: another explicit save of the same token is still nothing to do.
  const again = await call('/discord', putToken(before.revision, { entry: 'discord' }));
  expect(again.status).toBe(200);
  await harness.manager.whenIdle();
  expect(harness.links).toHaveLength(2);
  expect(harness.status().status).toBe('connected');
});

test('an explicit save of an unchanged token hands the gateway one source only while the connection is a configuration error', async () => {
  const p = await started();
  // The first apply after startup publishes every token; prime it so the saves below are later ones.
  expect((await p.fixture.reloader.reloadFromFile()).ok).toBe(true);
  p.published.length = 0;
  const view = await readJson(await p.call('/discord'));

  // Connected (or network trouble the manager retries by itself): nothing is published.
  p.connections.set('discord', {
    status: 'connected',
    since: '2026-01-01T00:00:00.000Z',
    bot: { id: '1100000000000000042', username: 'surowan' },
  });
  expect((await p.call('/discord', putToken(view.revision, { entry: 'discord' }))).status).toBe(200);
  p.connections.set('discord', { status: 'network_error', since: '2026-01-01T00:00:00.000Z' });
  expect((await p.call('/discord', putToken(view.revision, { entry: 'discord' }))).status).toBe(200);
  expect(p.published).toEqual([]);

  for (const reason of ['intent_missing', 'gateway_refused', 'unauthorized'] as const) {
    p.connections.set('discord', { status: 'config_error', reason, since: '2026-01-01T00:00:00.000Z' });
    expect((await p.call('/discord', putToken(view.revision, { entry: 'discord' }))).status).toBe(200);
  }
  expect(p.published).toEqual(Array.from({ length: 3 }, () => ({ kind: 'token', token: 'discord-secret' })));

  // The retry is one-shot: a later apply that has nothing to do with the token does not repeat it.
  p.connections.set('discord', { status: 'config_error', reason: 'intent_missing', since: '2026-01-01T00:00:00.000Z' });
  expect((await p.fixture.reloader.reloadFromFile()).ok).toBe(true);
  expect(p.published).toHaveLength(3);
});

test('an explicit save of an unchanged Telegram token retries a configuration error the same way', async () => {
  const published: unknown[] = [];
  let secrets: SecretStore | undefined;
  const fixture = await setup({
    telegramConfig: {
      prepare: async (candidate) => await resolveTelegramTokenSource(candidate, secrets as SecretStore),
      publish: (source) => published.push(source),
    },
  });
  secrets = fixture.secrets;
  expect((await fixture.reloader.reloadFromFile()).ok).toBe(true);
  published.length = 0;
  const connections = new ImConnectionRegistry();
  const server = new AdminServer({
    store: fixture.store,
    configStore: fixture.configStore,
    configReloader: fixture.reloader,
    secrets: fixture.secrets,
    connections,
  });
  afterThisTest(
    async () => {
      await server.stop();
      fixture.store.close();
    },
    () => undefined,
  );
  await createAdminAccount(fixture.store.orm, { username: 'owner', password: PASSWORD });
  const cookie = sessionCookie(await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })));
  const call = (path: string, init: RequestInit = {}) =>
    server.handle(
      request(`/api${path}`, {
        ...init,
        headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
      }),
    );
  const view = await readJson(await call('/telegram'));
  const entry = (view.token_source as { name: string }).name;

  connections.set('telegram', { status: 'network_error', since: '2026-01-01T00:00:00.000Z' });
  expect((await call('/telegram', putToken(view.revision, { entry }))).status).toBe(200);
  expect(published).toEqual([]);

  connections.set('telegram', { status: 'config_error', reason: 'conflict', since: '2026-01-01T00:00:00.000Z' });
  expect((await call('/telegram', putToken(view.revision, { entry }))).status).toBe(200);
  expect(published).toHaveLength(1);
  expect(published[0]).toMatchObject({ kind: 'token' });
});
