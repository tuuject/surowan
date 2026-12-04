/**
 * The audit lists of a deployment that stores more than one host's chats. A
 * Discord invocation runs the whole chain (Gateway event, bucket, faux model,
 * `send`, REST), then the real `AdminServer` reads what it left. Every list says
 * whose rows it shows, a chat id means a chat of the host named by `?host=`
 * (Telegram when none is), the frozen Telegram fields hold Telegram values only,
 * and a Telegram chat that happens to carry the same number as a Discord one never
 * shares a row with it.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { MemoPadStore } from '../../src/context/memo-pad/store.ts';
import { chatPause, chats, invocations } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  openChain,
  sendCall,
} from '../discord/chain-fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { seedChat } from '../memo/fixtures.ts';
import { seedMessage } from '../group-memory/fixtures.ts';
import { PASSWORD, post, readJson, request, sessionCookie } from './fixtures.ts';

afterEach(closeConnectionFixtures);

const FIRST = '1200000000000000001';

/** Every Telegram chat in these tests carries the Discord channel's number, so any host-blind query shows it. */
const SHARED_ID = BigInt(CHANNEL_ID);

async function deployment() {
  const chain = await openChain({
    config: (config) => {
      config.discord.chats = [{ id: CHANNEL_ID, timezone: 'Asia/Shanghai' }];
    },
  });
  const received = new Date();
  await chain.create(discordMessage({ id: FIRST, content: 'hello bot', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the bucket did not become an invocation');
  }
  await chain.run(invocationId, [sendCall({ text: 'hi there', reply_to_message_id: '1' }), finish()]);

  // A Telegram chat that is numerically the same chat id, with a message and a memo of its own.
  const telegram = seedChat(chain.store, SHARED_ID);
  seedMessage(chain.store, telegram, {
    telegramMessageId: 1,
    date: received,
    text: 'a Telegram line with the same numbers',
    senderName: 'Tel',
  });

  const server = new AdminServer({ store: chain.store, configStore: chain.configStore });
  await createAdminAccount(chain.store.orm, { username: 'owner', password: PASSWORD });
  const cookie = sessionCookie(await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })));
  const call = (path: string, init: RequestInit = {}) =>
    server.handle(
      request(`/api${path}`, {
        ...init,
        headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
      }),
    );
  const get = async (path: string) => {
    const response = await call(path);
    return { status: response.status, body: await readJson(response) };
  };
  return { chain, invocationId, received, telegram, call, get };
}

test('messages are listed per host: a Discord row carries its number and Snowflake, never a Telegram id', async () => {
  const { get } = await deployment();

  const legacy = await get('/messages');
  expect(legacy.body.items.map((item: { text: string }) => item.text)).toEqual([
    'a Telegram line with the same numbers',
  ]);
  expect(legacy.body.items[0]).toMatchObject({
    telegram_message_id: '1',
    message_no: '1',
    chat: { host_kind: 'telegram', telegram_chat_id: CHANNEL_ID, host_chat_id: CHANNEL_ID },
  });

  const discord = await get('/messages?host=discord');
  expect(discord.body.items.map((item: { text: string }) => item.text)).toEqual(['hi there', 'hello bot']);
  const [bot, alice] = discord.body.items;
  expect(alice).toMatchObject({
    telegram_message_id: null,
    message_no: '1',
    discord_message_id: FIRST,
    chat: { host_kind: 'discord', telegram_chat_id: null, host_chat_id: CHANNEL_ID },
    sender: {
      telegram_id: null,
      telegram_type: null,
      host_sender_id: ALICE_ID,
      host_sender_type: 'user',
      display_name: 'Alice',
    },
  });
  expect(bot).toMatchObject({ message_no: '2', sent_by_bot: true });
  // The Snowflake of what the bot sent is the one Discord assigned to it.
  expect(bot.discord_message_id).toMatch(/^\d{18,19}$/);

  // The chat filter belongs to the host named beside it: the same number is two different chats.
  const telegramChat = await get(`/messages?chat=${CHANNEL_ID}`);
  expect(telegramChat.body.items.map((item: { text: string }) => item.text)).toEqual([
    'a Telegram line with the same numbers',
  ]);
  const discordChat = await get(`/messages?chat=${CHANNEL_ID}&host=discord`);
  expect(discordChat.body.items.map((item: { text: string }) => item.text)).toEqual(['hi there', 'hello bot']);

  // The detail of a Discord message names its host the same way.
  const detail = await get(`/messages/${alice.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body).toMatchObject({
    telegram_message_id: null,
    message_no: '1',
    discord_message_id: FIRST,
    chat: { host_kind: 'discord', host_chat_id: CHANNEL_ID },
    revisions: [{ sender: { telegram_id: null, host_sender_id: ALICE_ID } }],
  });

  // A host without chat ids of its own is not a message list, and a made-up one is no host at all.
  expect((await get('/messages?host=playground')).status).toBe(400);
  expect((await get('/messages?host=irc')).body.error).toBe('invalid_host');
  expect((await get('/messages?host=discord&chat=123')).body.error).toBe('invalid_chat');
});

test('a host without chat ids of its own is refused as a host, whether or not a chat id comes with it', async () => {
  const { get } = await deployment();

  for (const path of ['/messages', '/contexts', '/memories']) {
    // The chat id is no business of a host that has none: it is the host that is wrong, not the id.
    for (const query of ['host=playground', 'host=playground&chat=123', `host=playground&chat=${CHANNEL_ID}`]) {
      const response = await get(`${path}?${query}`);
      expect({ path, query, status: response.status, error: response.body.error }).toEqual({
        path,
        query,
        status: 400,
        error: 'invalid_host',
      });
    }
  }
});

test('conversation contexts are listed per host and a Discord context opens by its id', async () => {
  const { get, chain } = await deployment();

  expect((await get('/contexts')).body.items).toEqual([]);
  const discord = await get(`/contexts?host=discord&chat=${CHANNEL_ID}`);
  expect(discord.body.items).toHaveLength(1);
  const [context] = discord.body.items;
  expect(context).toMatchObject({
    host_kind: 'discord',
    telegram_chat_id: null,
    host_chat_id: CHANNEL_ID,
    chat_type: 'group',
  });
  // The Telegram reading of the same number finds nothing: there is no Telegram context here.
  expect((await get(`/contexts?chat=${CHANNEL_ID}`)).body.items).toEqual([]);

  const detail = await get(`/contexts/${context.conversation_id}`);
  expect(detail.status).toBe(200);
  expect(detail.body).toMatchObject({ host_kind: 'discord', host_chat_id: CHANNEL_ID });
  expect(detail.body.messages.length).toBeGreaterThan(0);
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
});

test('invocations: a chat filter is read under its host, a Discord channel is never a room, and message ids stay out of Telegram fields', async () => {
  const { get, invocationId, received } = await deployment();

  const all = await get('/invocations');
  expect(all.body.items).toHaveLength(1);
  // A Discord chat is named by the id its host knows it by; `room_id` is a Playground field only.
  expect(all.body.items[0].chat).toEqual({
    host_kind: 'discord',
    telegram_chat_id: null,
    room_id: null,
    host_chat_id: CHANNEL_ID,
    type: 'group',
    title: 'channel',
    username: null,
    message_thread_id: 0,
  });

  const under = async (query: string) =>
    (await get(`/invocations?${query}`)).body.items.map((item: { id: string }) => item.id);
  expect(await under(`host=discord&chat=${CHANNEL_ID}`)).toEqual([invocationId.toString()]);
  // Without a host the chat id is Telegram's (as it was before Discord), and no Telegram chat ran anything.
  expect(await under(`chat=${CHANNEL_ID}`)).toEqual([]);
  expect(await under(`host=telegram&chat=${CHANNEL_ID}`)).toEqual([]);
  expect(await under('host=discord&chat=1122334455667788991')).toEqual([]);
  // A host that has no chat ids of its own matches nothing (it never failed before either).
  expect(await under('host=playground&chat=5')).toEqual([]);

  // Bare times resolve in the timezone of the Discord channel the query names (Asia/Shanghai here), not UTC.
  const shanghai = new Date(received.getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  expect(await under(`host=discord&chat=${CHANNEL_ID}&at=${encodeURIComponent(shanghai)}`)).toEqual([
    invocationId.toString(),
  ]);
  expect(await under(`host=discord&at=${encodeURIComponent(shanghai)}`)).toEqual([]);

  // Matched messages number a Discord message by `message_no`, leaving the frozen Telegram pair empty.
  const matched = await get(`/invocations?host=discord&chat=${CHANNEL_ID}&search=hello`);
  expect(matched.body.items[0].matched_messages).toEqual([
    expect.objectContaining({
      source: 'incoming',
      telegram_message_id: null,
      room_seq: null,
      host_kind: 'discord',
      message_no: '1',
      // The number is the channel's own; the Snowflake behind it and the channel are named beside it.
      discord_message_id: FIRST,
      host_chat_id: CHANNEL_ID,
    }),
  ]);
  const sent = await get(`/invocations?host=discord&chat=${CHANNEL_ID}&search=${encodeURIComponent('hi there')}`);
  expect(sent.body.items[0].matched_messages).toEqual([
    expect.objectContaining({
      source: 'bot',
      telegram_message_id: null,
      room_seq: null,
      host_kind: 'discord',
      message_no: '2',
      discord_message_id: expect.stringMatching(/^\d{18,19}$/),
      host_chat_id: CHANNEL_ID,
    }),
  ]);
  // The bot row names the same Snowflake the invocation detail reports for that send.
  const detail = await get(`/invocations/${invocationId}`);
  expect(sent.body.items[0].matched_messages[0].discord_message_id).toBe(
    detail.body.telegram_sends[0].discord_message_id,
  );
});

test('an invocation detail reports a Discord send by its channel number and Snowflake', async () => {
  const { get, invocationId } = await deployment();

  const detail = await get(`/invocations/${invocationId}`);
  expect(detail.status).toBe(200);
  expect(detail.body.chat).toMatchObject({ host_kind: 'discord', room_id: null, host_chat_id: CHANNEL_ID });
  expect(detail.body.telegram_sends).toHaveLength(1);
  const [send] = detail.body.telegram_sends;
  expect(send).toMatchObject({
    state: 'success',
    host_kind: 'discord',
    telegram_message_id: null,
    room_seq: null,
    message_no: '2',
  });
  expect(send.discord_message_id).toMatch(/^\d{18,19}$/);
});

test('the overview names the host of a paused chat', async () => {
  const { get, chain, telegram } = await deployment();
  const at = new Date().toISOString();
  const [discordChat] = chain.store.orm
    .select()
    .from(chats)
    .all()
    .filter((row) => row.hostKind === 'discord');
  if (discordChat === undefined) {
    throw new Error('expected the Discord chat');
  }
  chain.store.orm
    .insert(chatPause)
    .values([
      { chatId: discordChat.id, pausedAt: at },
      { chatId: telegram.chatId, pausedAt: at },
    ])
    .run();

  const overview = await get('/overview');
  const paused = overview.body.runtime_status.paused_chats as Record<string, unknown>[];
  expect(paused.map((row) => [row.host_kind, row.telegram_chat_id, row.host_chat_id]).sort()).toEqual([
    ['discord', null, CHANNEL_ID],
    ['telegram', CHANNEL_ID, CHANNEL_ID],
  ]);
});

test('Memo Pad entries belong to one host: listing, choosing a chat and creating all name it', async () => {
  const { call, get, telegram, chain } = await deployment();
  const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  // The same number, once per host: a Telegram id this long exists only in the store, so its memo is filed
  // there, and the Discord create lands in the chat of the host it names.
  new MemoPadStore(chain.store.orm).create(telegram.chatId, { summary: 'telegram memo', detail: 'tg' });
  const discordMemo = await readJson(
    await call('/memories', json({ host_kind: 'discord', chat_id: CHANNEL_ID, summary: 'discord memo', detail: 'dc' })),
  );
  expect(discordMemo.chat).toMatchObject({ host_kind: 'discord', telegram_chat_id: null, host_chat_id: CHANNEL_ID });

  const names = async (query: string) =>
    ((await get(`/memories${query}`)).body.items as { summary: string }[]).map((item) => item.summary);
  expect(await names('')).toEqual(['telegram memo']);
  expect(await names(`?chat=${CHANNEL_ID}`)).toEqual(['telegram memo']);
  expect(await names('?host=discord')).toEqual(['discord memo']);
  expect(await names(`?host=discord&chat=${CHANNEL_ID}`)).toEqual(['discord memo']);

  const chatsOf = async (query: string) =>
    ((await get(`/memories/chats${query}`)).body.items as Record<string, unknown>[]).map((item) => [
      item.host_kind,
      item.telegram_chat_id,
      item.host_chat_id,
    ]);
  expect(await chatsOf('')).toEqual([['telegram', CHANNEL_ID, CHANNEL_ID]]);
  expect(await chatsOf('?host=discord')).toEqual([['discord', null, CHANNEL_ID]]);

  // A Discord entry can be edited and removed like any other, through its own id.
  const edited = await call(`/memories/${discordMemo.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ summary: 'discord memo, corrected' }),
  });
  expect(edited.status).toBe(200);
  expect(await names('?host=discord')).toEqual(['discord memo, corrected']);
  expect((await call(`/memories/${discordMemo.id}`, { method: 'DELETE' })).status).toBe(200);
  expect(await names('?host=discord')).toEqual([]);
  expect(await names('')).toEqual(['telegram memo']);

  // A Telegram client sends no host, and a 19-digit id is not a chat it knows: no Discord entry is created through it.
  const unknown = await call('/memories', json({ chat_id: '1122334455667788991', summary: 'nowhere', detail: 'nope' }));
  expect(unknown.status).toBe(400);
});

test('a failed Discord invocation that cannot be resumed names Discord, not Telegram', async () => {
  const { call, chain, invocationId } = await deployment();
  chain.store.orm.update(invocations).set({ state: 'failed' }).where(eq(invocations.id, invocationId)).run();

  // This panel has no live connection registry, so Discord counts as not connected.
  const refused = await call(`/invocations/${invocationId}/resume`, { method: 'POST' });
  expect(refused.status).toBe(409);
  expect(await readJson(refused)).toEqual({
    error: 'resume_host_unavailable',
    message: 'Discord is disabled or not connected, so the run could not start',
  });
});

test('the configuration view shows a Discord section with string ids and no token, and none without Discord', async () => {
  const { get } = await deployment();
  const { body } = await get('/config/view');
  expect(body.config.discord).toMatchObject({
    process_bot_messages: false,
    bucket_window_seconds: 15,
    chats: [{ id: CHANNEL_ID, timezone: 'Asia/Shanghai', group_prompt_configured: expect.any(Boolean) }],
    admins: ['987654321098765432'],
  });
  expect(JSON.stringify(body)).not.toContain('"token"');
  expect(JSON.stringify(body)).not.toContain('discord-secret');
});
