/**
 * Ordering between competing Discord connection requests.
 *
 * Several things can ask the one manager for something at once: a startup token
 * lookup, a live configuration apply, a background retry still unwinding, a
 * session that Discord just closed. The newest configuration must win each
 * time, and nothing that was superseded may publish a state, close a session or
 * discard a request after the fact. Every test here drives the real manager over
 * a fake link and orders the competing events by hand.
 */
import { afterEach, expect, test, vi } from 'vitest';
import {
  BOT_USER_ID,
  closeConnectionFixtures,
  connectsAtOnce,
  DISCORD_TOKEN,
  type FakeGateway,
  openConnectionFixture,
  restRateLimited,
  restUnauthorized,
  restUnreachable,
  userOf,
  waitsForAbort,
} from './connection-fixtures.ts';

afterEach(closeConnectionFixtures);

const hangs = (): Promise<void> => new Promise(() => undefined);
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A Gateway whose close is held until the test lets it finish. */
function slowToClose(gateway: FakeGateway, closing: Promise<void>): void {
  gateway.destroy = async () => {
    gateway.destroyCount += 1;
    gateway.listener = undefined;
    await closing;
  };
}

test.each(['rejected', 'timeout', 'failed'] as const)(
  'a background retry that ends %s after the replacement connected cannot overwrite its state',
  async (ending) => {
    const closing = deferred();
    const retryMayRun = deferred();
    const f = await openConnectionFixture({
      // Link 0 is the unreachable first attempt, link 1 the stale background retry, link 2 the replacement.
      user: [
        async () => {
          throw restUnreachable();
        },
        async (token) => userOf(token),
      ],
      connect: [
        connectsAtOnce,
        async (gateway) => {
          slowToClose(gateway, closing.promise);
          if (ending === 'rejected') {
            gateway.emit({ kind: 'closed', code: 4004 });
          }
          if (ending === 'failed') {
            throw new Error('gateway information is unavailable');
          }
          await hangs();
        },
        connectsAtOnce,
      ],
      sleep: () => retryMayRun.promise,
      stopTimeoutMs: 10_000,
      connectTimeoutMs: 50,
    });
    await f.manager.start(f.hooks);
    expect(f.status().status).toBe('network_error');

    retryMayRun.resolve();
    await vi.waitFor(() => expect(f.links[1]?.gateway.destroyCount).toBe(1));
    // The retry is still waiting for its session to close when the user replaces the token.
    f.manager.applyToken({ kind: 'token', token: 'replacement' });
    await vi.waitFor(() =>
      expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('replacement').id } }),
    );

    closing.resolve();
    await pause(100);

    expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('replacement').id } });
    expect(f.readiness.isReady()).toBe(true);
    expect(f.holder.current?.token).toBe('replacement');
  },
);

test('a fatal close that arrives while a replacement token is queued does not discard the replacement', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: 'replacement' });
  // The old session is still the current one: the queued switch has not started.
  f.links[0]?.gateway.emit({ kind: 'closed', code: 4004 });
  await f.manager.whenIdle();
  await pause(50);

  expect(f.links.map((link) => link.token)).toEqual([DISCORD_TOKEN, 'replacement']);
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('replacement').id } });
  expect(f.holder.current?.token).toBe('replacement');
  expect(f.readiness.isReady()).toBe(true);
});

test('a fatal close of the current session with nothing pending still stops it', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit({ kind: 'closed', code: 4004 });
  await vi.waitFor(() => expect(f.status()).toMatchObject({ status: 'config_error', reason: 'unauthorized' }));

  expect(f.holder.current).toBeUndefined();
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.readiness.isReady()).toBe(false);
});

test('reapplying the installed token while another one is queued leaves the newest configuration in force', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: 'replacement' });
  f.manager.applyToken({ kind: 'token', token: DISCORD_TOKEN });
  await f.manager.whenIdle();
  await pause(50);

  // The newest apply is the installed token again, so the queued switch never ran.
  expect(f.links.map((link) => link.token)).toEqual([DISCORD_TOKEN]);
  expect(f.holder.current?.token).toBe(DISCORD_TOKEN);
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: BOT_USER_ID } });
  expect(f.links[0]?.gateway.destroyed).toBe(false);
  expect(f.readiness.isReady()).toBe(true);
});

test('a startup lookup that resolves after a newer live apply does not replace it', async () => {
  const f = await openConnectionFixture();
  const lookup = deferred();
  vi.spyOn(f.secrets, 'resolve').mockImplementation(async () => {
    await lookup.promise;
    return 'startup-token';
  });

  const starting = f.manager.start(f.hooks);
  // A live command applied a newer file while the startup SecretRef was still being read.
  f.manager.applyToken({ kind: 'token', token: 'newer-token' });
  await f.manager.whenIdle();
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('newer-token').id } });

  lookup.resolve();
  await starting;
  await f.manager.whenIdle();
  await pause(50);

  expect(f.links.map((link) => link.token)).toEqual(['newer-token']);
  expect(f.holder.current?.token).toBe('newer-token');
  expect(f.status()).toMatchObject({ status: 'connected', bot: { id: userOf('newer-token').id } });
});

test('a startup lookup that resolves after shutdown connects nothing', async () => {
  const f = await openConnectionFixture();
  const lookup = deferred();
  vi.spyOn(f.secrets, 'resolve').mockImplementation(async () => {
    await lookup.promise;
    return 'startup-token';
  });

  const starting = f.manager.start(f.hooks);
  await f.manager.shutdown();
  lookup.resolve();
  await starting;
  await pause(50);

  expect(f.links).toEqual([]);
  expect(f.holder.current).toBeUndefined();
  expect(f.status().status).toBe('disabled');
});

test('the first attempt is bounded as a whole: a token check that never answers counts against the deadline', async () => {
  const f = await openConnectionFixture({
    connectTimeoutMs: 100,
    // The REST client's own timeout is 15 s; the attempt must not wait for it.
    user: [
      (_token, signal) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ],
    sleep: waitsForAbort,
  });
  const started = Date.now();

  const outcome = await Promise.race([
    f.manager.start(f.hooks).then(() => 'returned'),
    // The attempt is bounded by a 100 ms connect deadline; the 5 s race only
    // catches a total hang, well short of the 15 s REST timeout it must beat.
    pause(5_000).then(() => 'hung'),
  ]);

  expect(outcome).toBe('returned');
  // The deadline is 100 ms; 4 s leaves room for a worker scheduled late under
  // parallel load while still catching the 15 s REST timeout.
  expect(Date.now() - started).toBeLessThan(4_000);
  // A deadline is a network failure the manager retries, not an operator cancellation.
  expect(f.status()).toMatchObject({ status: 'network_error' });
  expect(f.status().bot).toBeUndefined();
  expect(f.links[0]?.gateway.connectCalls).toBe(0);
  expect(f.logged('discord_connection_retry')).toHaveLength(1);
});

test('the Gateway handshake only gets what is left of the deadline after the token check', async () => {
  // The correct path is the 1.5 s token check plus the remaining 0.5 s of the
  // 2 s deadline; the wrong one is the check plus a fresh full deadline (~3.5 s).
  // The 3 s bound sits between them with room for a worker scheduled late under
  // parallel load.
  const f = await openConnectionFixture({
    connectTimeoutMs: 2_000,
    user: [
      async (token) => {
        await pause(1_500);
        return userOf(token);
      },
    ],
    connect: [hangs],
    sleep: waitsForAbort,
  });
  const started = Date.now();

  await f.manager.start(f.hooks);

  // 1.5 s for the check plus the remaining 0.5 s, not 1.5 s plus a fresh 2 s.
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(f.status().status).toBe('network_error');
  expect(f.links[0]?.gateway.destroyed).toBe(true);
});

test('a cancelled token check is an abort, not a network failure', async () => {
  const f = await openConnectionFixture({
    connectTimeoutMs: 10_000,
    user: [
      (_token, signal) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ],
  });
  const starting = f.manager.start(f.hooks);
  await vi.waitFor(() => expect(f.links).toHaveLength(1));

  f.manager.applyToken({ kind: 'disabled' });
  await starting;
  await f.manager.whenIdle();

  expect(f.status().status).toBe('disabled');
  expect(f.logged('discord_connection_retry')).toEqual([]);
});

test('a server wait longer than the backoff cap is honored; only the generated delay is capped', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restRateLimited(90_000);
      },
      async (token) => userOf(token),
    ],
  });
  await f.manager.start(f.hooks);
  await f.waitForStatus((state) => state.status === 'connected');

  expect(f.sleeps).toEqual([90_000]);
});

test('a failing token check keeps failing for every later attempt, not just the first', async () => {
  const f = await openConnectionFixture({
    user: [
      async () => {
        throw restUnreachable();
      },
    ],
    sleep: async (ms) => {
      f.sleeps.push(ms);
      await pause(1);
    },
  });
  await f.manager.start(f.hooks);

  await vi.waitFor(() => expect(f.links.length).toBeGreaterThanOrEqual(4));

  expect(f.status().status).toBe('network_error');
  expect(f.status().bot).toBeUndefined();
  expect(f.holder.current).toBeUndefined();
});

test.each([4010, 4011, 4012, 4013])(
  'Gateway close %i on the first attempt is a refused session, not a retry',
  async (code) => {
    const f = await openConnectionFixture({
      connect: [
        async (gateway) => {
          gateway.emit({ kind: 'closed', code });
          await hangs();
        },
      ],
    });
    await f.manager.start(f.hooks);

    expect(f.status()).toMatchObject({ status: 'config_error', reason: 'gateway_refused' });
    expect(f.links[0]?.gateway.destroyed).toBe(true);
    expect(f.sleeps).toEqual([]);
    expect(f.readiness.isReady()).toBe(false);
  },
);

test.each([4010, 4011, 4012, 4013])(
  'Gateway close %i of a live session stops it instead of leaving it ready',
  async (code) => {
    const f = await openConnectionFixture();
    await f.manager.start(f.hooks);
    expect(f.readiness.isReady()).toBe(true);

    f.links[0]?.gateway.emit({ kind: 'closed', code });
    await vi.waitFor(() => expect(f.status()).toMatchObject({ status: 'config_error', reason: 'gateway_refused' }));

    expect(f.links[0]?.gateway.destroyed).toBe(true);
    expect(f.holder.current).toBeUndefined();
    expect(f.readiness.isReady()).toBe(false);
  },
);

test('a shutdown inside the Gateway reconnect delay leaves no session and no state change', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;

  // The network drops; the SDK sleeps before it recovers.
  gateway?.emit({ kind: 'closed', code: 1006 });
  expect(f.status().status).toBe('network_error');
  await f.manager.shutdown();
  const final = f.status();
  const linksBefore = f.links.length;

  // Whatever the SDK still does on its own after the shutdown reaches nobody.
  gateway?.emit({ kind: 'ready', user: userOf(DISCORD_TOKEN), applicationId: '1' });
  gateway?.emit({ kind: 'resumed' });
  await pause(50);

  expect(f.status()).toEqual(final);
  expect(f.links).toHaveLength(linksBefore);
  expect(f.holder.current).toBeUndefined();
  expect(f.readiness.isReady()).toBe(false);
});

test('a rejected token check on a replacement does not leave the old session running', async () => {
  const f = await openConnectionFixture({
    user: [
      async (token) => userOf(token),
      async () => {
        throw restUnauthorized();
      },
    ],
  });
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: 'revoked' });
  await f.manager.whenIdle();

  expect(f.status()).toMatchObject({ status: 'config_error', reason: 'unauthorized' });
  expect(f.links[0]?.gateway.destroyed).toBe(true);
  expect(f.holder.current).toBeUndefined();
});
