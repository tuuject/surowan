/**
 * The real SDK adapter, exercised without Discord.
 *
 * REST runs against a loopback server that speaks the endpoints the connection
 * lifecycle uses, so the actual `@discordjs/rest` client is what makes the
 * requests: the test pins how a rejected token, a rate limit, a server error
 * and an unreachable host come back. The Gateway side substitutes only the
 * `WebSocketManager` (a socket is the one thing a unit test cannot open) and
 * pins what the adapter asks of it and how it maps what it reports.
 */
import { EventEmitter } from 'node:events';
import { DiscordAPIError, HTTPError, RateLimitError } from '@discordjs/rest';
import type { CreateWebSocketManagerOptions, WebSocketManager } from '@discordjs/ws';
import { GatewayIntentBits } from 'discord-api-types/v10';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import {
  classifyDiscordDeliveryError,
  discordConfigFailure,
  discordRetryDelayMs,
  gatewayConfigFailure,
} from '../../src/adapters/local-monolith/discord/failures.ts';
import { DiscordPayloadError } from '../../src/adapters/local-monolith/discord/payloads.ts';
import {
  createDiscordLink,
  DISCORD_INTENTS,
  type DiscordGatewayEvent,
} from '../../src/adapters/local-monolith/discord/transport.ts';
import { startFixtureServer, stopFixtureServer } from '../helpers.ts';

type Server = Awaited<ReturnType<typeof startFixtureServer>>['server'];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await stopFixtureServer(server);
  }
});

async function discordApi(handler: (request: Request) => Response | Promise<Response>) {
  const requests: { url: string; authorization: string | null }[] = [];
  const app = new Hono();
  app.all('*', async (context) => {
    requests.push({
      url: new URL(context.req.url).pathname,
      authorization: context.req.header('authorization') ?? null,
    });
    return await handler(context.req.raw);
  });
  const { server, port } = await startFixtureServer((request) => app.fetch(request));
  servers.push(server);
  return { api: `http://127.0.0.1:${port}/api`, requests };
}

test('the token check sends the bot credential and returns the bot user', async () => {
  const { api, requests } = await discordApi(() => Response.json({ id: '1100000000000000042', username: 'surowan' }));
  const link = createDiscordLink('secret-token', { rest: { api } });

  const user = await link.transport.getCurrentUser(new AbortController().signal);

  expect(user).toEqual({ id: '1100000000000000042', username: 'surowan' });
  expect(requests).toEqual([{ url: '/api/v10/users/%40me', authorization: 'Bot secret-token' }]);
});

test.each([
  ['an empty object', {}],
  ['a numeric id', { id: Number('1100000000000000042'), username: 'surowan' }],
  ['no username', { id: '1100000000000000042' }],
  ['an id beyond the 64-bit range', { id: '99999999999999999999', username: 'surowan' }],
])('a 200 answer with %s is not proof the token works', async (_label, body) => {
  const { api } = await discordApi(() => Response.json(body));
  const link = createDiscordLink('secret-token', { rest: { api } });

  const failure = await link.transport.getCurrentUser(new AbortController().signal).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(DiscordPayloadError);
  // A network-class failure the manager retries, with a message that carries nothing of the body.
  expect(discordConfigFailure(failure)).toBeUndefined();
  expect((failure as Error).message).toBe('Discord sent an account this client cannot read');
});

test('a rejected token comes back as a configuration failure, not a network one', async () => {
  const { api } = await discordApi(() => Response.json({ message: '401: Unauthorized', code: 0 }, { status: 401 }));
  const link = createDiscordLink('wrong-token', { rest: { api } });

  const failure = await link.transport.getCurrentUser(new AbortController().signal).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(DiscordAPIError);
  expect(discordConfigFailure(failure)).toBe('unauthorized');
});

test("a rate limit surfaces at once with Discord's delay instead of being waited out inside the SDK", async () => {
  const { api, requests } = await discordApi(
    () =>
      new Response(JSON.stringify({ message: 'You are being rate limited.', retry_after: 3, global: false }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '3', 'x-ratelimit-scope': 'user' },
      }),
  );
  const link = createDiscordLink('token', { rest: { api } });
  const started = Date.now();

  const failure = await link.transport.getCurrentUser(new AbortController().signal).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimitError);
  // Discord's `Retry-After` plus the small safety offset the SDK adds to it.
  expect(discordRetryDelayMs(failure)).toBeGreaterThanOrEqual(3_000);
  expect(discordRetryDelayMs(failure)).toBeLessThan(3_500);
  expect(discordConfigFailure(failure)).toBeUndefined();
  expect(Date.now() - started).toBeLessThan(2_000);
  // No hidden retry: the caller owns the policy.
  expect(requests).toHaveLength(1);
});

test("a server error is not retried behind the caller's back and is not a configuration failure", async () => {
  const { api, requests } = await discordApi(() => new Response('upstream broke', { status: 502 }));
  const link = createDiscordLink('token', { rest: { api } });

  const failure = await link.transport.getCurrentUser(new AbortController().signal).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(HTTPError);
  expect((failure as HTTPError).status).toBe(502);
  expect(discordConfigFailure(failure)).toBeUndefined();
  expect(discordRetryDelayMs(failure)).toBeUndefined();
  expect(requests).toHaveLength(1);
});

test('an unreachable Discord is neither a configuration failure nor a rate limit', async () => {
  // Port 1 refuses connections on every platform the tests run on.
  const link = createDiscordLink('token', { rest: { api: 'http://127.0.0.1:1/api' } });

  const failure = await link.transport.getCurrentUser(new AbortController().signal).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(Error);
  expect(discordConfigFailure(failure)).toBeUndefined();
  expect(discordRetryDelayMs(failure)).toBeUndefined();
});

test('aborting the signal cancels a token check that Discord never answers', async () => {
  const { api } = await discordApi(() => new Promise<Response>(() => undefined));
  const link = createDiscordLink('token', { rest: { api } });
  const controller = new AbortController();

  const pending = link.transport.getCurrentUser(controller.signal).catch((error: unknown) => error);
  setTimeout(() => controller.abort(), 20);

  expect(await pending).toBeInstanceOf(Error);
});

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

test('only the two fatal close codes are configuration failures', () => {
  expect(gatewayConfigFailure(4004)).toBe('unauthorized');
  expect(gatewayConfigFailure(4014)).toBe('intent_missing');
  for (const code of [1000, 1006, 4000, 4001, 4002, 4003, 4005, 4007, 4008, 4009, 4200]) {
    expect(gatewayConfigFailure(code), `close code ${code}`).toBeUndefined();
  }
});

/** A loopback Discord that also keeps the method and JSON body of every request. */
async function discordApiRecordingBodies(handler: (request: Request) => Response | Promise<Response>) {
  const requests: { method: string; url: string; body: unknown; contentType: string | null }[] = [];
  const app = new Hono();
  app.all('*', async (context) => {
    const text = await context.req.raw.clone().text();
    requests.push({
      method: context.req.method,
      url: new URL(context.req.url).pathname,
      body: text.length === 0 ? null : JSON.parse(text),
      contentType: context.req.header('content-type') ?? null,
    });
    return await handler(context.req.raw);
  });
  const { server, port } = await startFixtureServer((request) => app.fetch(request));
  servers.push(server);
  return { api: `http://127.0.0.1:${port}/api`, requests };
}

test('a message goes out as one JSON POST that carries the locked mentions and the reply reference', async () => {
  const { api, requests } = await discordApiRecordingBodies(() =>
    Response.json({ id: '1300000000000000001', timestamp: '2026-12-04T10:00:00.123000+00:00', content: 'hi' }),
  );
  const link = createDiscordLink('token', { rest: { api } });

  const created = await link.transport.createMessage(
    '1122334455667788990',
    {
      content: '@everyone <@&5> hi',
      allowed_mentions: { parse: [], users: ['987654321098765001'], replied_user: true },
      message_reference: { message_id: '1200000000000000001', fail_if_not_exists: false },
    },
    new AbortController().signal,
  );

  expect(created).toEqual({ id: '1300000000000000001', timestamp: '2026-12-04T10:00:00.123000+00:00' });
  expect(requests).toEqual([
    {
      method: 'POST',
      url: '/api/v10/channels/1122334455667788990/messages',
      contentType: 'application/json',
      body: {
        content: '@everyone <@&5> hi',
        allowed_mentions: { parse: [], users: ['987654321098765001'], replied_user: true },
        message_reference: { message_id: '1200000000000000001', fail_if_not_exists: false },
      },
    },
  ]);
});

test('the typing indicator is one POST to the channel and sends no body', async () => {
  const { api, requests } = await discordApiRecordingBodies(() => new Response(null, { status: 204 }));
  const link = createDiscordLink('token', { rest: { api } });

  await link.transport.sendTyping('1122334455667788990', new AbortController().signal);

  expect(requests).toEqual([
    { method: 'POST', url: '/api/v10/channels/1122334455667788990/typing', body: null, contentType: null },
  ]);
});

test('a message POST that Discord rate limits or fails is classified from what the real client threw', async () => {
  const message = { content: 'x', allowed_mentions: { parse: [] } } as const;
  const send = async (response: () => Response) => {
    const { api, requests } = await discordApiRecordingBodies(response);
    const link = createDiscordLink('token', { rest: { api } });
    const failure = await link.transport
      .createMessage('1122334455667788990', message, undefined)
      .catch((error: unknown) => error);
    return { failure: classifyDiscordDeliveryError(failure), attempts: requests.length };
  };

  // 429: not retried inside the SDK, classified with Discord's wait in whole seconds.
  const limited = await send(
    () =>
      new Response(JSON.stringify({ message: 'You are being rate limited.', retry_after: 2, global: false }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '2', 'x-ratelimit-scope': 'user' },
      }),
  );
  expect(limited.attempts).toBe(1);
  expect(limited.failure).toMatchObject({ reason: 'rate_limited', code: 'discord_429', outcomeUnknown: false });
  expect(limited.failure.retryAfterSeconds).toBeGreaterThanOrEqual(2);
  expect(limited.failure.retryAfterSeconds).toBeLessThanOrEqual(3);

  // 5xx: one attempt only (a repeat could send the message twice), outcome unknown.
  const broken = await send(() => new Response('upstream broke', { status: 502 }));
  expect(broken.attempts).toBe(1);
  expect(broken.failure).toMatchObject({ reason: 'transient', code: 'discord_502', outcomeUnknown: true });

  // 403 with Discord's own error body: a refusal that names why.
  const forbidden = await send(() => Response.json({ message: 'Missing Permissions', code: 50013 }, { status: 403 }));
  expect(forbidden.failure).toMatchObject({ reason: 'permanent', code: 'discord_403', outcomeUnknown: false });
  expect(forbidden.failure.description).toContain('Missing Permissions');
});

test('a message POST aborted in flight, or to an unreachable Discord, is classified as such', async () => {
  const { api } = await discordApiRecordingBodies(() => new Promise<Response>(() => undefined));
  const link = createDiscordLink('token', { rest: { api } });
  const controller = new AbortController();
  const pending = link.transport
    .createMessage('1122334455667788990', { content: 'x', allowed_mentions: { parse: [] } }, controller.signal)
    .catch((error: unknown) => error);
  setTimeout(() => controller.abort(), 20);
  expect(classifyDiscordDeliveryError(await pending)).toMatchObject({ reason: 'aborted', outcomeUnknown: true });

  const unreachable = createDiscordLink('token', { rest: { api: 'http://127.0.0.1:1/api' } });
  const failure = await unreachable.transport
    .createMessage('1122334455667788990', { content: 'x', allowed_mentions: { parse: [] } }, undefined)
    .catch((error: unknown) => error);
  expect(classifyDiscordDeliveryError(failure)).toMatchObject({
    reason: 'network',
    code: 'discord_network',
    outcomeUnknown: true,
  });
});
