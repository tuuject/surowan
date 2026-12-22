/**
 * Behaviour of the port helper, over real loopback sockets: the retry has to
 * fire on a genuine bind collision and stay out of the way of every other
 * startup failure. These are the cases the source-scanning convention test
 * cannot see.
 */
import { type Server, createServer } from 'node:net';
import { expect, test } from 'vitest';
import { isPortTaken, reservePort, withPortRetry } from './port.ts';

interface Address {
  readonly port: number;
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function occupy(): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer();
  await listen(server, 0);
  return { server, port: (server.address() as Address).port };
}

test('reservePort hands out a port a real listener can bind', async () => {
  const port = await reservePort();
  const server = createServer();
  await listen(server, port);
  expect((server.address() as Address).port).toBe(port);
  await close(server);
});

test('a real bind collision is recognised, and only for the port it names', async () => {
  const { server, port } = await occupy();
  try {
    const clash = createServer();
    const error: unknown = await listen(clash, port).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(Error);
    expect(isPortTaken(error, port)).toBe(true);
    expect(isPortTaken(error, port === 1 ? 2 : 1)).toBe(false);
  } finally {
    await close(server);
  }
});

test('a real collision retries once and the second attempt binds a fresh port', async () => {
  let calls = 0;
  let blocker: Server | undefined;
  const result = await withPortRetry(async (port) => {
    calls += 1;
    if (calls === 1) {
      // Take the port the helper just reserved, so this attempt's own bind is
      // the collision the retry exists for.
      blocker = createServer();
      await listen(blocker, port);
    }
    const server = createServer();
    await listen(server, port);
    return { port, server };
  });
  try {
    expect(calls).toBe(2);
    expect(result.port).not.toBe((blocker?.address() as Address | null)?.port);
    await close(result.server);
  } finally {
    if (blocker !== undefined) {
      await close(blocker);
    }
  }
});

test('a second collision is propagated instead of retried forever', async () => {
  const blockers: Server[] = [];
  const ports: number[] = [];
  let calls = 0;
  const error: unknown = await withPortRetry(async (port) => {
    calls += 1;
    ports.push(port);
    const blocker = createServer();
    blockers.push(blocker);
    await listen(blocker, port);
    await listen(createServer(), port);
  }).catch((cause: unknown) => cause);
  try {
    expect(calls).toBe(2);
    expect(isPortTaken(error, ports[1] ?? -1)).toBe(true);
  } finally {
    for (const blocker of blockers) {
      await close(blocker);
    }
  }
});

test('a non-port error is not retried and propagates unchanged', async () => {
  const failure = new Error('some other startup failure');
  let calls = 0;
  await expect(
    withPortRetry(async () => {
      calls += 1;
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(calls).toBe(1);
});

test('only the diagnostic that names this port counts as a collision', () => {
  expect(isPortTaken(new Error('an unrelated log line said EADDRINUSE once'), 8080)).toBe(false);
  expect(isPortTaken(new Error('listen EADDRINUSE: address already in use 127.0.0.1:9999'), 8080)).toBe(false);
  // A diagnostic for another port, then an unrelated line that mentions this
  // one: the two must not be combined into a match.
  expect(
    isPortTaken(
      new Error('listen EADDRINUSE: address already in use :::9999\nrequest to http://127.0.0.1:8080 failed'),
      8080,
    ),
  ).toBe(false);
});

test('a diagnostic wrapped in a child process JSON line is recognised', () => {
  const line = '{"status":"error","error":"listen EADDRINUSE: address already in use :::46421"}\n';
  expect(isPortTaken(new Error(line), 46421)).toBe(true);
  expect(isPortTaken(new Error(line), 8080)).toBe(false);
});
