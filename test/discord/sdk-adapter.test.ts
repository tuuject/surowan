/**
 * The real SDK adapter's REST half, exercised without Discord.
 *
 * REST runs against a loopback server that speaks the endpoints the connection
 * lifecycle uses, so the actual `@discordjs/rest` client is what makes the
 * requests: the test pins how a rejected token, a rate limit, a server error
 * and an unreachable host come back, and how an answer that cannot be read is
 * told apart from one that can. The Gateway half is in `sdk-gateway.test.ts`.
 */
import { DiscordAPIError, HTTPError, RateLimitError } from '@discordjs/rest';
import { Hono } from 'hono';
import { afterEach, expect, test } from 'vitest';
import {
  classifyDiscordDeliveryError,
  discordConfigFailure,
  discordRetryDelayMs,
} from '../../src/adapters/local-monolith/discord/failures.ts';
import { DiscordPayloadError } from '../../src/adapters/local-monolith/discord/payloads.ts';
import { createDiscordLink } from '../../src/adapters/local-monolith/discord/transport.ts';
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
  // The call returns at once instead of waiting out Discord's 3 s Retry-After;
  // the bound is widened to 2.5 s for parallel-worker scheduling jitter while
  // staying below the delay it must not wait for.
  expect(Date.now() - started).toBeLessThan(2_500);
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

  expect(created).toEqual({
    id: '1300000000000000001',
    timestamp: '2026-12-04T10:00:00.123000+00:00',
    attachments: [],
  });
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

test.each([
  ['an empty object', {}],
  ['a numeric id', { id: Number('1300000000000000001'), timestamp: '2026-12-04T10:00:00.123000+00:00' }],
  ['no timestamp', { id: '1300000000000000001' }],
  ['a timestamp that does not parse', { id: '1300000000000000001', timestamp: 'not a time' }],
  ['an id beyond the 64-bit range', { id: '99999999999999999999', timestamp: '2026-12-04T10:00:00.123000+00:00' }],
])('an accepted message whose answer has %s is an unreadable answer, not a numbered message', async (_label, body) => {
  const { api } = await discordApiRecordingBodies(() => Response.json(body));
  const link = createDiscordLink('token', { rest: { api } });

  const failure = await link.transport
    .createMessage('1122334455667788990', { content: 'x', allowed_mentions: { parse: [] } }, undefined)
    .catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(DiscordPayloadError);
  // The message may exist, so the send's outcome is unknown rather than a safe failure.
  expect(classifyDiscordDeliveryError(failure)).toMatchObject({
    reason: 'transient',
    code: 'discord_response_unreadable',
    outcomeUnknown: true,
  });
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

test('the interaction routes are authorized by the interaction token in the URL, never by the bot token', async () => {
  const requests: { method: string; url: string; authorization: string | null; body: unknown }[] = [];
  const app = new Hono();
  app.all('*', async (context) => {
    const text = await context.req.raw.clone().text();
    requests.push({
      method: context.req.method,
      url: new URL(context.req.url).pathname,
      authorization: context.req.header('authorization') ?? null,
      body: text.length === 0 ? null : JSON.parse(text),
    });
    return new Response(null, { status: 204 });
  });
  const { server, port } = await startFixtureServer((request) => app.fetch(request));
  servers.push(server);
  const link = createDiscordLink('bot-token-value', { rest: { api: `http://127.0.0.1:${port}/api` } });
  const lock = { parse: [] } as const;

  await link.transport.respondToInteraction('77', 'tok-1', { type: 5 }, undefined);
  await link.transport.editInteractionResponse('55', 'tok-1', { content: 'answer', allowed_mentions: lock }, undefined);
  await link.transport.deleteInteractionResponse('55', 'tok-1', undefined);
  await link.transport.createInteractionFollowup(
    '55',
    'tok-1',
    { content: 'private', flags: 64, allowed_mentions: lock },
    undefined,
  );

  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'POST /api/v10/interactions/77/tok-1/callback',
    'PATCH /api/v10/webhooks/55/tok-1/messages/%40original',
    'DELETE /api/v10/webhooks/55/tok-1/messages/%40original',
    'POST /api/v10/webhooks/55/tok-1',
  ]);
  expect(requests.every((request) => request.authorization === null)).toBe(true);
  expect(requests[3]?.body).toEqual({ content: 'private', flags: 64, allowed_mentions: { parse: [] } });
});
