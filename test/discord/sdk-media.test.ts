/**
 * The real SDK adapter's media half, exercised without Discord: the REST client
 * itself makes the requests against a loopback server, so what is pinned is the
 * wire — a multipart upload that still carries the locked mentions, a message
 * read back by id, and a guild member lookup whose 404 is an answer, not a failure.
 */
import { DiscordAPIError } from '@discordjs/rest';
import { Hono } from 'hono';
import { afterEach, expect, test } from 'vitest';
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

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly contentType: string | null;
  readonly text: string;
  readonly form: FormData | null;
}

async function discordApi(handler: (request: Request) => Response | Promise<Response>) {
  const requests: Seen[] = [];
  const app = new Hono();
  app.all('*', async (context) => {
    const contentType = context.req.header('content-type') ?? null;
    const form =
      contentType?.startsWith('multipart/form-data') === true ? await context.req.raw.clone().formData() : null;
    requests.push({
      method: context.req.method,
      url: new URL(context.req.url).pathname,
      authorization: context.req.header('authorization') ?? null,
      contentType,
      text: form === null ? await context.req.raw.clone().text() : '',
      form,
    });
    return await handler(context.req.raw);
  });
  const { server, port } = await startFixtureServer((request) => app.fetch(request));
  servers.push(server);
  return { api: `http://127.0.0.1:${port}/api`, requests };
}

const ACCEPTED = {
  id: '1300000000000000001',
  timestamp: '2026-12-04T10:00:00.123000+00:00',
  attachments: [
    { id: '1400000000000000001', filename: 'a.png', content_type: 'image/png', width: 64, height: 48, size: 3 },
    { id: '1400000000000000002', filename: 'b.png', content_type: 'image/png', width: null, height: null },
    // An entry that cannot be read keeps its slot, empty; the message is still numbered.
    { id: 5, filename: 'bad' },
  ],
};

test('an upload is one multipart POST: the locked message as payload_json, each file under its own part', async () => {
  const { api, requests } = await discordApi(() => Response.json(ACCEPTED));
  const link = createDiscordLink('token', { rest: { api } });

  const created = await link.transport.createMessage(
    '1122334455667788990',
    {
      content: '@everyone look',
      allowed_mentions: { parse: [], replied_user: true },
      message_reference: { message_id: '1200000000000000001', fail_if_not_exists: false },
    },
    new AbortController().signal,
    [
      { name: 'a.png', data: new Uint8Array([1, 2, 3]), contentType: 'image/png' },
      { name: 'b.png', data: new Uint8Array([4, 5]), contentType: 'image/png' },
    ],
  );

  expect(created).toEqual({
    id: '1300000000000000001',
    timestamp: '2026-12-04T10:00:00.123000+00:00',
    attachments: [
      { id: '1400000000000000001', width: 64, height: 48, contentType: 'image/png' },
      { id: '1400000000000000002', width: null, height: null, contentType: 'image/png' },
      null,
    ],
  });
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.method).toBe('POST');
  expect(request?.url).toBe('/api/v10/channels/1122334455667788990/messages');
  expect(request?.contentType).toMatch(/^multipart\/form-data/);
  const form = request?.form;
  expect(JSON.parse(String(form?.get('payload_json')))).toEqual({
    content: '@everyone look',
    allowed_mentions: { parse: [], replied_user: true },
    message_reference: { message_id: '1200000000000000001', fail_if_not_exists: false },
  });
  const first = form?.get('files[0]');
  const second = form?.get('files[1]');
  expect(first).toBeInstanceOf(File);
  expect([(first as File).name, (first as File).type]).toEqual(['a.png', 'image/png']);
  expect(new Uint8Array(await (first as File).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect((second as File).name).toBe('b.png');
  expect(new Uint8Array(await (second as File).arrayBuffer())).toEqual(new Uint8Array([4, 5]));
});

test('a message that is only files has no content field at all', async () => {
  const { api, requests } = await discordApi(() => Response.json(ACCEPTED));
  const link = createDiscordLink('token', { rest: { api } });

  await link.transport.createMessage(
    '1122334455667788990',
    { content: '', allowed_mentions: { parse: [] } },
    undefined,
    [{ name: 'a.png', data: new Uint8Array([1]) }],
  );

  const payload = JSON.parse(String(requests[0]?.form?.get('payload_json'))) as Record<string, unknown>;
  expect(payload).toEqual({ allowed_mentions: { parse: [] } });
});

test('a message read back by id carries its attachments with freshly signed addresses', async () => {
  const { api, requests } = await discordApi(() =>
    Response.json({
      id: '1200000000000000001',
      attachments: [
        {
          id: '1300000000000000777',
          url: 'https://cdn.discordapp.com/attachments/1/2/cat.png?ex=a&is=b&hm=c',
          size: 123,
        },
        { id: '1300000000000000778', url: 'https://cdn.discordapp.com/attachments/1/2/dog.png?ex=a&is=b&hm=c' },
        // Unreadable entries are dropped one by one.
        { id: 7, url: 'https://cdn.discordapp.com/x' },
        { id: '1300000000000000779' },
      ],
    }),
  );
  const link = createDiscordLink('secret-token', { rest: { api } });

  const message = await link.transport.getMessage(
    '1122334455667788990',
    '1200000000000000001',
    new AbortController().signal,
  );

  expect(message).toEqual({
    id: '1200000000000000001',
    attachments: [
      {
        id: '1300000000000000777',
        url: 'https://cdn.discordapp.com/attachments/1/2/cat.png?ex=a&is=b&hm=c',
        size: 123,
      },
      {
        id: '1300000000000000778',
        url: 'https://cdn.discordapp.com/attachments/1/2/dog.png?ex=a&is=b&hm=c',
        size: null,
      },
    ],
  });
  expect(requests.map((request) => [request.method, request.url, request.authorization])).toEqual([
    ['GET', '/api/v10/channels/1122334455667788990/messages/1200000000000000001', 'Bot secret-token'],
  ]);
});

test('a message answer that is not a message is an unreadable payload', async () => {
  const { api } = await discordApi(() => Response.json({ id: 12, attachments: [] }));
  const link = createDiscordLink('token', { rest: { api } });

  await expect(link.transport.getMessage('1', '2', new AbortController().signal)).rejects.toBeInstanceOf(
    DiscordPayloadError,
  );
});

const MEMBER = {
  user: { id: '987654321098765001', username: 'alice', global_name: 'Alice', bot: false, avatar: 'abc123' },
  nick: 'Ali',
  avatar: null,
  joined_at: '2024-05-01T08:00:00.000000+00:00',
  roles: [],
};

test('a guild member is read by guild and user id, the user id kept above 2^53', async () => {
  const { api, requests } = await discordApi(() => Response.json(MEMBER));
  const link = createDiscordLink('token', { rest: { api } });

  const member = await link.transport.getGuildMember(
    '1100000000000000001',
    '987654321098765001',
    new AbortController().signal,
  );

  expect(member).toEqual({
    user: { id: '987654321098765001', username: 'alice', globalName: 'Alice', bot: false, avatar: 'abc123' },
    nick: 'Ali',
    avatar: null,
    joinedAt: '2024-05-01T08:00:00.000000+00:00',
  });
  expect(requests.map((request) => [request.method, request.url])).toEqual([
    ['GET', '/api/v10/guilds/1100000000000000001/members/987654321098765001'],
  ]);
});

test('Discord’s 404 for a member is an answer; any other failure is still a failure', async () => {
  const responses = [
    Response.json({ message: 'Unknown Member', code: 10007 }, { status: 404 }),
    Response.json({ message: 'Missing Access', code: 50001 }, { status: 403 }),
    Response.json({ user: { id: 'x' } }),
  ];
  const { api } = await discordApi(() => responses.shift() ?? new Response(null, { status: 500 }));
  const link = createDiscordLink('token', { rest: { api } });
  const signal = new AbortController().signal;

  expect(await link.transport.getGuildMember('1', '2', signal)).toBeNull();
  await expect(link.transport.getGuildMember('1', '2', signal)).rejects.toBeInstanceOf(DiscordAPIError);
  await expect(link.transport.getGuildMember('1', '2', signal)).rejects.toBeInstanceOf(DiscordPayloadError);
});

const accepted = (attachments: unknown) => ({
  id: '1300000000000000001',
  timestamp: '2026-12-04T10:00:00Z',
  attachments,
});
const upload = [{ name: 'a.png', data: new Uint8Array([1]), contentType: 'image/png' }];
const channelMessage = { content: '', allowed_mentions: { parse: [] } } as const;

test('an unreadable first attachment keeps its place, so a later one is never taken for the first upload', async () => {
  const { api } = await discordApi(() =>
    Response.json(
      accepted([{ id: 'nope' }, { id: '1400000000000000002', width: 4, height: 3, content_type: 'image/jpeg' }]),
    ),
  );
  const link = createDiscordLink('token', { rest: { api } });

  const created = await link.transport.createMessage('1', channelMessage, undefined, upload);

  expect(created.attachments).toEqual([
    null,
    { id: '1400000000000000002', width: 4, height: 3, contentType: 'image/jpeg' },
  ]);
});

test('a malformed attachments field does not make an accepted message unreadable', async () => {
  const { api } = await discordApi(() => Response.json(accepted({ not: 'a list' })));
  const link = createDiscordLink('token', { rest: { api } });

  const created = await link.transport.createMessage(
    '1',
    { content: 'hi', allowed_mentions: { parse: [] } },
    undefined,
  );

  expect(created).toEqual({ id: '1300000000000000001', timestamp: '2026-12-04T10:00:00Z', attachments: [] });
});

test('a message without a usable id or time is still an unreadable payload, whatever its attachments say', async () => {
  const { api } = await discordApi(() =>
    Response.json({ id: '1300000000000000001', timestamp: 'never', attachments: [] }),
  );
  const link = createDiscordLink('token', { rest: { api } });

  await expect(link.transport.createMessage('1', channelMessage, undefined, upload)).rejects.toBeInstanceOf(
    DiscordPayloadError,
  );
});

// The widest id the wire can carry: twenty digits, above the signed 64-bit range a stored row number must fit.
const WIDE_ATTACHMENT_ID = '18446744073709551615';

test('an attachment id is a decimal Snowflake on the wire, whatever the store could hold as a number', async () => {
  const { api } = await discordApi((request) =>
    new URL(request.url).pathname.endsWith('/messages')
      ? Response.json(accepted([{ id: WIDE_ATTACHMENT_ID, width: 2, height: 2 }]))
      : Response.json({
          id: '1200000000000000001',
          attachments: [{ id: WIDE_ATTACHMENT_ID, url: 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=a' }],
        }),
  );
  const link = createDiscordLink('token', { rest: { api } });

  const created = await link.transport.createMessage('1', channelMessage, undefined, upload);
  const fetched = await link.transport.getMessage('1', '1200000000000000001', new AbortController().signal);

  expect(created.attachments?.map((attachment) => attachment?.id)).toEqual([WIDE_ATTACHMENT_ID]);
  expect(fetched?.attachments.map((attachment) => attachment.id)).toEqual([WIDE_ATTACHMENT_ID]);
});

test('a message Discord no longer has is an answer (null), and any other failure is still a failure', async () => {
  const responses = [
    Response.json({ message: 'Unknown Message', code: 10008 }, { status: 404 }),
    Response.json({ message: 'Unknown Channel', code: 10003 }, { status: 404 }),
    Response.json({ message: 'Missing Access', code: 50001 }, { status: 403 }),
  ];
  const { api } = await discordApi(() => responses.shift() ?? new Response(null, { status: 500 }));
  const link = createDiscordLink('token', { rest: { api } });
  const signal = new AbortController().signal;

  expect(await link.transport.getMessage('1', '2', signal)).toBeNull();
  expect(await link.transport.getMessage('1', '2', signal)).toBeNull();
  await expect(link.transport.getMessage('1', '2', signal)).rejects.toBeInstanceOf(DiscordAPIError);
});

test('an unknown guild is not an unknown member: only code 10007 is the member answer', async () => {
  const { api } = await discordApi(() => Response.json({ message: 'Unknown Guild', code: 10004 }, { status: 404 }));
  const link = createDiscordLink('token', { rest: { api } });

  await expect(link.transport.getGuildMember('1', '2', new AbortController().signal)).rejects.toMatchObject({
    name: 'DiscordAPIError[10004]',
    code: 10004,
  });
});
