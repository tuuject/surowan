/**
 * The real `@discordjs/ws` manager under teardown.
 *
 * The SDK's `connect()` cannot be cancelled while it is still asking Discord for
 * the Gateway address, and a shard that lost its socket waits 500 ms before it
 * dials again. Both are windows in which the application has already dropped the
 * session: a replaced or removed token must never open a socket afterwards. The
 * Gateway address is served by a loopback Discord and the "Gateway" is a bare TCP
 * listener that counts the connections made to it, so the proof is the number of
 * sockets the real SDK actually opened.
 */
import { createServer, type Server as TcpServer, type Socket } from 'node:net';
import { Hono } from 'hono';
import { afterEach, expect, test } from 'vitest';
import { createDiscordLink } from '../../src/adapters/local-monolith/discord/transport.ts';
import { startFixtureServer, stopFixtureServer } from '../helpers.ts';
import { waitUntil } from './connection-fixtures.ts';

type Server = Awaited<ReturnType<typeof startFixtureServer>>['server'];
const servers: Server[] = [];
const listeners: TcpServer[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.destroy();
  }
  for (const listener of listeners.splice(0)) {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
  for (const server of servers.splice(0)) {
    await stopFixtureServer(server);
  }
});

/** A "Gateway" that only counts who dials it and hangs up at once, like a network that keeps dropping. */
async function countingGateway(): Promise<{ port: number; connections(): number }> {
  let count = 0;
  const listener = createServer((socket) => {
    count += 1;
    sockets.push(socket);
    socket.on('error', () => undefined);
    socket.destroy();
  });
  listeners.push(listener);
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the counting gateway did not report a port');
  }
  return { port: address.port, connections: () => count };
}

/** A loopback Discord whose `/gateway/bot` answer is held until the test releases it. */
async function heldDiscord(gatewayPort: number) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked: string[] = [];
  const app = new Hono();
  app.all('*', async (context) => {
    asked.push(new URL(context.req.url).pathname);
    await gate;
    return Response.json({
      url: `ws://127.0.0.1:${gatewayPort}`,
      shards: 1,
      session_start_limit: { total: 1000, remaining: 1000, reset_after: 14_400_000, max_concurrency: 1 },
    });
  });
  const { server, port } = await startFixtureServer((request) => app.fetch(request));
  servers.push(server);
  return { api: `http://127.0.0.1:${port}/api`, asked, release };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('a session destroyed while the Gateway address is still being looked up never opens a socket', async () => {
  const gateway = await countingGateway();
  const discord = await heldDiscord(gateway.port);
  const link = createDiscordLink('outgoing-token', { rest: { api: discord.api } });
  link.gateway.subscribe(() => undefined);

  // Whether the abandoned connect ever settles is the SDK's business; what it opened is ours.
  void link.gateway.connect().catch(() => undefined);
  await waitUntil(() => discord.asked.length === 1);
  await link.gateway.destroy();
  // Discord answers after the application already gave the session up.
  discord.release();
  await pause(600);

  expect(gateway.connections()).toBe(0);
});

test('a session destroyed inside the SDK reconnect delay never dials again', async () => {
  const gateway = await countingGateway();
  const discord = await heldDiscord(gateway.port);
  discord.release();
  const link = createDiscordLink('outgoing-token', { rest: { api: discord.api } });
  const closes: number[] = [];
  link.gateway.subscribe((event) => {
    if (event.kind === 'closed') {
      closes.push(event.code);
    }
  });

  void link.gateway.connect().catch(() => undefined);
  // The first dial is dropped by the "network": the shard now waits 500 ms before it recovers.
  await waitUntil(() => closes.length === 1);
  expect(gateway.connections()).toBe(1);
  await link.gateway.destroy();
  await pause(1_300);

  expect(gateway.connections()).toBe(1);
});
