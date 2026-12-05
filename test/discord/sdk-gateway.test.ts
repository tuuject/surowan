/**
 * The real SDK adapter's Gateway half, exercised without Discord.
 *
 * Only the `WebSocketManager` is substituted (a socket is the one thing a unit
 * test cannot open): these tests pin what the adapter asks of it, how it maps
 * what it reports onto the narrow event vocabulary, and what it does with a
 * session that was destroyed. The REST half runs against a loopback server in
 * `sdk-adapter.test.ts`; the real manager's teardown windows are in
 * `sdk-lifecycle.test.ts`.
 */
import { EventEmitter } from 'node:events';
import type { CreateWebSocketManagerOptions, WebSocketManager } from '@discordjs/ws';
import { GatewayIntentBits } from 'discord-api-types/v10';
import { expect, test, vi } from 'vitest';
import { gatewayConfigFailure } from '../../src/adapters/local-monolith/discord/failures.ts';
import { DiscordPayloadError } from '../../src/adapters/local-monolith/discord/payloads.ts';
import { createDiscordLink, type DiscordGatewayEvent } from '../../src/adapters/local-monolith/discord/transport.ts';
import { DISCORD_INTENTS } from '../../src/adapters/local-monolith/discord/transport-gateway.ts';

class FakeManager extends EventEmitter {
  readonly options: CreateWebSocketManagerOptions;
  readonly connect: ReturnType<typeof vi.fn<() => Promise<void>>>;
  readonly destroy = vi.fn(async (_options?: unknown): Promise<void> => undefined);

  constructor(options: CreateWebSocketManagerOptions, connect: () => Promise<void>) {
    super();
    this.options = options;
    this.connect = vi.fn(connect);
  }
}

function gatewayOver(manager: { current?: FakeManager }, connect: () => Promise<void> = async () => undefined) {
  const link = createDiscordLink('gateway-token', {
    createManager: (options) => {
      manager.current = new FakeManager(options, connect);
      return manager.current as unknown as WebSocketManager;
    },
  });
  const events: DiscordGatewayEvent[] = [];
  link.gateway.subscribe((event) => events.push(event));
  return { gateway: link.gateway, events };
}

test('the Gateway asks for guilds, guild messages and message content, with the token and REST client', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway } = gatewayOver(manager);

  await gateway.connect();

  expect(DISCORD_INTENTS).toBe(
    GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages | GatewayIntentBits.MessageContent,
  );
  // Nothing else: no members, no presences, no direct messages.
  expect(DISCORD_INTENTS).toBe((1 << 0) | (1 << 9) | (1 << 15));
  expect(manager.current?.options.intents).toBe(DISCORD_INTENTS);
  expect(manager.current?.options.token).toBe('gateway-token');
  expect(manager.current?.options.rest).toBeDefined();
  expect(manager.current?.connect).toHaveBeenCalledTimes(1);
});

test('what the SDK reports is mapped onto the narrow event vocabulary', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway, events } = gatewayOver(manager);
  await gateway.connect();
  const sdk = manager.current;

  sdk?.emit('ready', { user: { id: '11', username: 'bot', extra: 'dropped' }, application: { id: '22' } });
  sdk?.emit('resumed');
  sdk?.emit('closed', 4014);
  sdk?.emit('error', new Error('gateway error'));
  sdk?.emit('socketError', new Error('socket error'));
  sdk?.emit('dispatch', { op: 0, t: 'MESSAGE_CREATE', s: 1, d: { id: '5' } });

  expect(events).toEqual([
    { kind: 'ready', user: { id: '11', username: 'bot' }, applicationId: '22' },
    { kind: 'resumed' },
    { kind: 'closed', code: 4014 },
    { kind: 'error', error: new Error('gateway error') },
    { kind: 'error', error: new Error('socket error') },
    { kind: 'dispatch', payload: { op: 0, t: 'MESSAGE_CREATE', s: 1, d: { id: '5' } } },
  ]);
});

test.each([
  ['no application', { user: { id: '11', username: 'bot' } }],
  ['a numeric user id', { user: { id: 11, username: 'bot' }, application: { id: '22' } }],
  ['no user', { application: { id: '22' } }],
])(
  'a READY event with %s is not delivered as a session and fails the connect with a sanitized error',
  async (_label, data) => {
    const manager: { current?: FakeManager } = {};
    let finish: () => void = () => undefined;
    const { gateway, events } = gatewayOver(
      manager,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const opened = gateway.connect().catch((error: unknown) => error);

    manager.current?.emit('ready', data);
    // The SDK itself is satisfied by the READY it got.
    finish();
    const failure = await opened;

    expect(events.map((event) => event.kind)).toEqual(['error']);
    expect(failure).toBeInstanceOf(DiscordPayloadError);
    expect((failure as Error).message).toBe('Discord sent a READY event this client cannot read');
  },
);

test('a session that cannot be opened rejects connect', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway } = gatewayOver(manager, async () => {
    throw new Error('gateway info unavailable');
  });

  await expect(gateway.connect()).rejects.toThrow('gateway info unavailable');
});

test('destroy ends the session once, however often it is asked, and silences what the SDK still reports', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway, events } = gatewayOver(manager);
  await gateway.connect();
  const sdk = manager.current;

  await gateway.destroy();
  await gateway.destroy();

  expect(sdk?.destroy).toHaveBeenCalledTimes(1);
  expect(sdk?.destroy).toHaveBeenCalledWith(expect.objectContaining({ code: 1000 }));
  // Events the SDK still emits after the session was destroyed are not delivered.
  sdk?.emit('closed', 1000);
  sdk?.emit('dispatch', { op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id: '6' } });
  expect(events).toEqual([]);
});

test('an event from a destroyed session proves the SDK still runs it, so the manager is destroyed again', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway, events } = gatewayOver(manager);
  await gateway.connect();
  const sdk = manager.current;
  await gateway.destroy();
  expect(sdk?.destroy).toHaveBeenCalledTimes(1);

  // A shard that recovered on its own, 500 ms after the destroy it slept through.
  sdk?.emit('ready', { user: { id: '11', username: 'bot' }, application: { id: '22' } });
  await vi.waitFor(() => expect(sdk?.destroy).toHaveBeenCalledTimes(2));

  expect(events).toEqual([]);
});

test('a connect that was abandoned and settles later destroys what it opened, and fails', async () => {
  const manager: { current?: FakeManager } = {};
  let finish: () => void = () => undefined;
  const { gateway, events } = gatewayOver(
    manager,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const opened = gateway.connect().then(
    () => 'resolved',
    (error: unknown) => (error as Error).message,
  );
  await gateway.destroy();
  expect(manager.current?.destroy).toHaveBeenCalledTimes(1);

  // Shard discovery answers after the session was given up, and the SDK spawns.
  finish();

  expect(await opened).toBe('the Gateway session was closed before it opened');
  expect(manager.current?.destroy).toHaveBeenCalledTimes(2);
  expect(events).toEqual([]);
});

test('a destroyed Gateway cannot be connected again', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway } = gatewayOver(manager);
  await gateway.destroy();

  await expect(gateway.connect()).rejects.toThrow('closed before it opened');
  expect(manager.current).toBeUndefined();
});

test('the Gateway runs exactly one shard, so one shard cannot publish recovery for the others', async () => {
  const manager: { current?: FakeManager } = {};
  const { gateway } = gatewayOver(manager);

  await gateway.connect();

  expect(manager.current?.options.shardCount).toBe(1);
});

test('only the close codes the SDK stops reconnecting on are configuration failures', () => {
  expect(gatewayConfigFailure(4004)).toBe('unauthorized');
  expect(gatewayConfigFailure(4014)).toBe('intent_missing');
  // Invalid shard, sharding required, invalid API version, invalid intents: the Gateway refused the
  // shape of the session for good, and the SDK destroys the shard without recovering.
  for (const code of [4010, 4011, 4012, 4013]) {
    expect(gatewayConfigFailure(code), `close code ${code}`).toBe('gateway_refused');
  }
  for (const code of [1000, 1006, 4000, 4001, 4002, 4003, 4005, 4007, 4008, 4009, 4200]) {
    expect(gatewayConfigFailure(code), `close code ${code}`).toBeUndefined();
  }
});
