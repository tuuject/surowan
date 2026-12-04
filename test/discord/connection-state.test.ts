/**
 * The Discord connection manager's states and transitions.
 *
 * A process outlives every Gateway session, so the manager owns the whole
 * lifecycle: a token that cannot connect is a state, not a startup failure, and
 * every change of the configured token runs the same fixed sequence. These
 * tests drive the real manager, registry and store over a fake link and assert
 * the registry state, the session bookkeeping and, where work is involved, the
 * stored rows.
 */
import { afterEach, expect, test } from 'vitest';
import type { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { standingWarnings } from '../../src/platform/warning-catalog.ts';
import {
  APPLICATION_ID,
  BOT_USER_ID,
  closeConnectionFixtures,
  connectsAtOnce,
  DISCORD_TOKEN,
  openConnectionFixture,
  restRateLimited,
  restUnauthorized,
  restUnreachable,
  userOf,
  waitsForAbort,
} from './connection-fixtures.ts';
import { bucketState, invocationState, seedWork } from './work-fixtures.ts';

afterEach(closeConnectionFixtures);

/** A Gateway that never identifies, the way a session stuck in its handshake behaves. */
const hangs = (): Promise<void> => new Promise(() => undefined);

test('a configured token connects and publishes the bot identity', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({
    status: 'connected',
    bot: { id: BOT_USER_ID, username: `bot-${DISCORD_TOKEN}` },
  });
  expect(f.holder.current?.me).toEqual({
    id: BOT_USER_ID,
    username: `bot-${DISCORD_TOKEN}`,
    applicationId: APPLICATION_ID,
  });
  expect(f.holder.current?.transport).toBe(f.links[0]?.transport);
  expect(f.links).toHaveLength(1);
  expect(f.links[0]?.tokenChecks).toBe(1);
  expect(f.links[0]?.gateway.connectCalls).toBe(1);
  expect(f.readiness.isReady()).toBe(true);
  expect(f.identities).toEqual([f.holder.current?.me]);
});

test('a token Discord rejects is a configuration state, and nothing is retried', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnauthorized();
      },
    ],
  });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'unauthorized' });
  expect(f.readiness.isReady()).toBe(false);
  // The token check failed first, so no Gateway session was ever opened.
  expect(f.links[0]?.gateway.connectCalls).toBe(0);
  expect(f.sleeps).toEqual([]);
  expect(f.holder.current).toBeUndefined();
});

test('Gateway close 4004 on the first attempt is a rejected token and ends the attempt', async () => {
  const f = await openConnectionFixture({
    connect: [
      async (gateway) => {
        gateway.emit({ kind: 'closed', code: 4004 });
        await hangs();
      },
    ],
  });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'unauthorized' });
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.sleeps).toEqual([]);
  expect(f.holder.current).toBeUndefined();
});

test('Gateway close 4014 on the first attempt names the missing intent and is not retried', async () => {
  const f = await openConnectionFixture({
    connect: [
      async (gateway) => {
        gateway.emit({ kind: 'closed', code: 4014 });
        await hangs();
      },
    ],
  });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'intent_missing' });
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.sleeps).toEqual([]);
  expect(f.readiness.isReady()).toBe(false);
});

test('an unreachable Discord is reported while the first attempt fails, then reconnects on retry', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnreachable();
      },
      async () => {
        throw restUnreachable();
      },
      async (token) => userOf(token),
    ],
  });
  await f.manager.start(f.hooks);
  // `start` returns after the first attempt settled; the retries are background work.
  expect(f.status().status === 'network_error' || f.status().status === 'connected').toBe(true);

  await f.waitForStatus((state) => state.status === 'connected');
  expect(f.sleeps).toEqual([1, 2]);
  expect(f.links).toHaveLength(3);
  expect(f.holder.current?.me.id).toBe(BOT_USER_ID);
});

test('a startup network failure never carries a bot identity, so work cannot start yet', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnreachable();
      },
    ],
    sleep: waitsForAbort,
  });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'network_error' });
  expect(f.status().bot).toBeUndefined();
  expect(f.readiness.isReady()).toBe(false);
});

test('a rate limit waits as long as Discord asked and the backoff is capped at a minute', async () => {
  const failures = Array.from({ length: 17 }, () => async (): Promise<never> => {
    throw restUnreachable();
  });
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restRateLimited(7_000);
      },
      ...failures,
      async (token) => userOf(token),
    ],
  });
  await f.manager.start(f.hooks);
  await f.waitForStatus((state) => state.status === 'connected');

  expect(f.sleeps[0]).toBe(7_000);
  // After a delay Discord dictated, the exponential backoff carries on by attempt number
  // (the rate-limited attempt counts), and never exceeds the cap.
  expect(f.sleeps.slice(1, 6)).toEqual([2, 4, 8, 16, 32]);
  expect(Math.max(...f.sleeps)).toBe(60_000);
  expect(f.sleeps.at(-1)).toBe(60_000);
});

test('a session that never identifies times out as a network error and is retried', async () => {
  const f = await openConnectionFixture({
    connectTimeoutMs: 20,
    connect: [hangs, connectsAtOnce],
  });
  await f.manager.start(f.hooks);
  expect(f.links[0]?.gateway.destroyed).toBe(true);

  await f.waitForStatus((state) => state.status === 'connected');
  expect(f.links).toHaveLength(2);
  expect(f.sleeps).toEqual([1]);
  expect(f.holder.current?.me.id).toBe(BOT_USER_ID);
});

test('a running instance ignores its own token and replaces any other one, stopping the old one first', async () => {
  const stoppedBeforeCheck: boolean[] = [];
  const references: { links?: () => readonly { gateway: { destroyed: boolean } }[] } = {};
  const f = await openConnectionFixture({
    user: [
      async (token) => userOf(token),
      async (token) => {
        stoppedBeforeCheck.push(references.links?.()[0]?.gateway.destroyed ?? false);
        return userOf(token);
      },
    ],
  });
  references.links = () => f.links;
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: DISCORD_TOKEN });
  await f.manager.whenIdle();
  expect(f.links).toHaveLength(1);

  f.manager.applyToken({ kind: 'token', token: 'rotated-token' });
  await f.manager.whenIdle();
  expect(f.links.map((link) => link.token)).toEqual([DISCORD_TOKEN, 'rotated-token']);
  // The old session was gone before the new token was even checked.
  expect(stoppedBeforeCheck).toEqual([true]);
  expect(f.holder.current?.token).toBe('rotated-token');
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('rotated-token').id } });
  expect(f.readiness.isReady()).toBe(true);
});

test('clearing the token disables Discord without a warning, saving one brings it back without a restart', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'disabled' });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'disabled', bot: { id: BOT_USER_ID } });
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.holder.current).toBeUndefined();
  expect(f.activityStops.length).toBeGreaterThan(0);
  expect(f.readiness.isReady()).toBe(false);
  // Disabling is a choice, so the standing warnings stay empty for Discord.
  const warnings = standingWarnings(f.configStore.current().config, f.connections);
  expect(warnings.filter((warning) => warning.code.startsWith('discord_'))).toEqual([]);

  f.manager.applyToken({ kind: 'token', token: DISCORD_TOKEN });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'connected' });
  expect(f.links).toHaveLength(2);
  expect(f.readiness.isReady()).toBe(true);
});

test('the full disabled / configuration-error migration table', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);
  const connected = f.status();
  expect(connected.status).toBe('connected');

  // connected → unreadable: a configuration error that remembers the bot, stops the instance.
  f.manager.applyToken({ kind: 'unreadable', message: 'no such entry' });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'token_unreadable', bot: { id: BOT_USER_ID } });
  expect(f.holder.current).toBeUndefined();
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.readiness.isReady()).toBe(false);

  // unreadable → disabled keeps the remembered bot for the panel but is not an error.
  f.manager.applyToken({ kind: 'disabled' });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'disabled', bot: { id: BOT_USER_ID } });

  // disabled → token connects again, and the new identity replaces the remembered one.
  f.manager.applyToken({ kind: 'token', token: 'second-token' });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('second-token').id } });

  // The configuration-error warning only exists while the state does.
  f.manager.applyToken({ kind: 'unreadable', message: 'no such entry' });
  await f.manager.whenIdle();
  expect(
    standingWarnings(f.configStore.current().config, f.connections).some(
      (warning) => warning.code === 'discord_config_error',
    ),
  ).toBe(true);
});

test('an unreadable configured token starts as a configuration error and nothing connects', async () => {
  const f = await openConnectionFixture({ token: 'unreadable' });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'token_unreadable' });
  expect(f.links).toHaveLength(0);
  expect(f.logged('discord_token_unreadable')).toHaveLength(1);
});

test('no token at startup is disabled without a warning', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'disabled' });
  expect(f.links).toHaveLength(0);
  expect(
    standingWarnings(f.configStore.current().config, f.connections).filter((w) => w.code.startsWith('discord_')),
  ).toEqual([]);
});

test('the session going away is a network error that keeps the bot, and the SDK recovering heals it', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;

  gateway?.emit({ kind: 'closed', code: 1006 });
  expect(f.status()).toMatchObject({ status: 'network_error', bot: { id: BOT_USER_ID } });
  // A network-error instance is still the live one: its conversations may start.
  expect(f.readiness.isReady()).toBe(true);

  gateway?.emit({ kind: 'resumed' });
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: BOT_USER_ID } });

  gateway?.emit({ kind: 'closed', code: 4000 });
  expect(f.status().status).toBe('network_error');
  gateway?.ready();
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: BOT_USER_ID } });
  // Neither a drop nor a recovery opened a second session.
  expect(f.links).toHaveLength(1);
});

test('a session error is logged, redacted, and does not change the state', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit({ kind: 'error', error: new Error(`socket failed with ${DISCORD_TOKEN}`) });

  expect(f.status().status).toBe('connected');
  expect(JSON.stringify(f.logged('discord_gateway_error'))).not.toContain(DISCORD_TOKEN);
  expect(f.logged('discord_gateway_error')).toHaveLength(1);
});

test('4004 and 4014 on a live session stop the instance and invalidate its work', async () => {
  for (const [code, reason] of [
    [4004, 'unauthorized'],
    [4014, 'intent_missing'],
  ] as const) {
    const f = await openConnectionFixture();
    const work = seedWork(f.store);
    await f.manager.start(f.hooks);
    expect(f.status().status).toBe('connected');

    f.links[0]?.gateway.emit({ kind: 'closed', code });
    await f.manager.whenIdle();

    expect(f.status()).toMatchObject({ status: 'config_error', reason, bot: { id: BOT_USER_ID } });
    expect(f.links[0]?.gateway.destroyed).toBe(true);
    expect(f.holder.current).toBeUndefined();
    expect(f.readiness.isReady()).toBe(false);
    expect(bucketState(f.store, work.discord.collectingBucket)).toEqual({
      state: 'expired',
      errorCode: 'discord_stopped',
    });
    expect(invocationState(f.store, work.discord.queuedInvocation)?.completionReason).toBe('discord_stopped');
    // No retry of any kind follows a fatal close.
    expect(f.sleeps).toEqual([]);
    expect(f.links).toHaveLength(1);
    await closeConnectionFixtures();
  }
});

test('a settled transition releases the Scheduler gate, and the gate is closed while one runs', async () => {
  const settled: number[] = [];
  const observed: boolean[] = [];
  const references: { readiness?: () => boolean } = {};
  const f = await openConnectionFixture({
    onSettled: () => settled.push(Date.now()),
    user: [
      async (token) => userOf(token),
      async (token) => {
        // Between "the old instance stopped" and "the new one is ready" no run may start.
        observed.push(references.readiness?.() ?? true);
        return userOf(token);
      },
    ],
  });
  references.readiness = () => f.readiness.isReady();
  await f.manager.start(f.hooks);
  expect(settled).toHaveLength(1);
  expect(f.readiness.isReady()).toBe(true);

  f.manager.applyToken({ kind: 'token', token: 'rotated-token' });
  await f.manager.whenIdle();

  expect(observed).toEqual([false]);
  expect(settled).toHaveLength(2);
  expect(f.readiness.isReady()).toBe(true);
});

test('the gate stays closed across the whole retry period of a connection that is not up yet', async () => {
  const settled: number[] = [];
  const f = await openConnectionFixture({
    onSettled: () => settled.push(Date.now()),
    user: [
      async () => {
        throw restUnreachable();
      },
    ],
    sleep: waitsForAbort,
  });
  await f.manager.start(f.hooks);

  expect(f.status().status).toBe('network_error');
  expect(f.readiness.isReady()).toBe(false);
  // The transition is still open: it ends when the retry settles, not when the first attempt does.
  expect(settled).toEqual([]);
});

test('a newer token aborts the backoff of a connection that never came up', async () => {
  const sleeping: string[] = [];
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnreachable();
      },
      async (token) => userOf(token),
    ],
    sleep: (_ms, signal) =>
      new Promise<void>((resolve) => {
        sleeping.push('waiting');
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
  });
  await f.manager.start(f.hooks);
  await f.waitForStatus((state) => state.status === 'network_error');
  expect(sleeping).toEqual(['waiting']);

  f.manager.applyToken({ kind: 'token', token: 'fixed-token' });
  await f.manager.whenIdle();
  await f.waitForStatus((state) => state.status === 'connected');

  // The abandoned token was checked once and never opened a session.
  expect(f.links.map((link) => [link.token, link.tokenChecks, link.gateway.connectCalls])).toEqual([
    [DISCORD_TOKEN, 1, 0],
    ['fixed-token', 1, 1],
  ]);
  expect(f.holder.current?.token).toBe('fixed-token');
});

test('two applies in a row: the later token wins and the earlier attempt is abandoned', async () => {
  const f = await openConnectionFixture({
    user: [
      async (token) => userOf(token),
      (token, signal) =>
        new Promise((resolve, reject) => {
          if (token === 'second-token') {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            return;
          }
          resolve(userOf(token));
        }),
      async (token) => userOf(token),
    ],
  });
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: 'second-token' });
  f.manager.applyToken({ kind: 'token', token: 'third-token' });
  await f.manager.whenIdle();

  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('third-token').id } });
  expect(f.holder.current?.token).toBe('third-token');
  // The superseded token never opened a session and was not retried.
  const second = f.links.find((link) => link.token === 'second-token');
  expect(second?.gateway.connectCalls ?? 0).toBe(0);
  expect(f.sleeps).toEqual([]);
  expect(f.links.filter((link) => !link.gateway.destroyed).map((link) => link.token)).toEqual(['third-token']);
});

test('logs never contain a plaintext token', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw new Error(`request failed for ${DISCORD_TOKEN}`);
      },
    ],
    sleep: waitsForAbort,
  });
  await f.manager.start(f.hooks);
  f.manager.applyToken({ kind: 'token', token: 'another-secret-token' });
  await f.manager.whenIdle();

  const lines = JSON.stringify(f.events);
  expect(lines).not.toContain(DISCORD_TOKEN);
  expect(lines).not.toContain('another-secret-token');
  expect(lines).toContain('[REDACTED]');
});

test('shutdown ends the retry loop and leaves no timer behind', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnreachable();
      },
    ],
    sleep: (_ms, signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
  });
  await f.manager.start(f.hooks);
  await f.manager.shutdown();

  expect(f.links).toHaveLength(1);
  // Calls after shutdown do nothing instead of opening a connection into a closing process.
  f.manager.applyToken({ kind: 'token', token: 'late-token' });
  await f.manager.whenIdle();
  expect(f.links).toHaveLength(1);
});

test("the registry slot is Discord's own: nothing here touches another host", async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);
  const registry: ImConnectionRegistry = f.connections;

  expect(registry.get('discord').status).toBe('connected');
  expect(registry.get('telegram').status).toBe('disabled');
  expect(registry.isReady('telegram')).toBe(false);
  expect(registry.isReady('discord')).toBe(true);
});

test('a command token whose executable is missing at startup is token_unreadable and the process carries on', async () => {
  const f = await openConnectionFixture({
    config: (config) => {
      config.discord.token = { command: ['surowan-no-such-executable', 'secret-argument'] };
    },
  });

  await f.manager.start(f.hooks);

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'token_unreadable' });
  expect(f.links).toEqual([]);
  expect(f.readiness.isReady()).toBe(false);
  expect(JSON.stringify(f.events)).not.toContain('secret-argument');
});
