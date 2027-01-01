/**
 * The Chats API for a Discord channel: `?host=discord` says whose section a
 * write lands in, the channel id is a string the whole way (the file, the URL
 * and the response), `participation` takes `at_only` where Telegram takes
 * `ask_only`, and deleting a channel clears its data without touching a
 * Telegram chat that happens to carry the same number.
 */
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { MemoPadStore } from '../../src/context/memo-pad/store.ts';
import { allocateDiscordMessageNo, recordDiscordChatGuild } from '../../src/store/discord-numbering.ts';
import {
  chats,
  conversations,
  discordChatState,
  discordMessageNumbers,
  memoPadEntries,
  messages,
} from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { seedDiscordChat, seedDiscordMessage } from '../fixtures/discord-seed.ts';
import { seedMessage } from '../group-memory/fixtures.ts';
import { seedChat } from '../memo/fixtures.ts';
import { fixture } from './chats-fixtures.ts';

/** A second channel, and ids a number would round: the last digits would not survive a float. */
const SECOND_CHANNEL = '1122334455667788991';
const SHARED = BigInt(TEST_DISCORD_CHANNEL_ID);

async function discordPanel() {
  const f = await fixture((config) => withDiscordSection(config));
  const view = async (host = 'discord') => {
    const response = await f.call(`/chats?host=${host}`);
    return (await response.json()) as Record<string, any>;
  };
  const write = async (route: string, method: string, body: unknown, revision?: string) => {
    const current = revision ?? ((await view()).revision as string);
    const response = await f.call(route, {
      method,
      headers: { 'content-type': 'application/json', 'if-match': current },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const file = async () =>
    JSON.parse(await readFile(f.path, 'utf8')) as {
      telegram: { chats: Record<string, unknown>[] };
      discord: { chats: Record<string, any>[] };
    };
  return { f, view, write, file };
}

test('GET /chats lists one host at a time: Discord channels by string id, Telegram by default', async () => {
  const { f, view } = await discordPanel();

  const discord = await view();
  expect(discord).toMatchObject({ host_kind: 'discord', global_participation: null });
  expect(discord.items).toEqual([
    expect.objectContaining({
      host_kind: 'discord',
      id: TEST_DISCORD_CHANNEL_ID,
      runtime_chat_id: TEST_DISCORD_CHANNEL_ID,
      title: null,
      type: null,
    }),
  ]);
  // A channel has no topics, proactive replies or entry gate: those fields are absent, not null.
  const [channel] = discord.items;
  expect(Object.keys(channel.saved).sort()).toEqual(
    [
      'effective',
      'group_memory',
      'language',
      'mcp',
      'model',
      'participation',
      'pause_by_members',
      'provider',
      'thinking_level',
      'timezone',
    ].sort(),
  );
  expect(Object.keys(channel.active)).toEqual(Object.keys(channel.saved));

  const legacy = (await (await f.call('/chats')).json()) as Record<string, any>;
  expect(legacy.host_kind).toBe('telegram');
  expect(legacy.items.map((item: { id: string; host_kind: string }) => [item.host_kind, item.id])).toEqual([
    ['telegram', '123456789'],
    ['telegram', '-100100'],
  ]);
  expect((await f.call('/chats?host=playground')).status).toBe(400);
});

test('POST, PUT and DELETE write the discord section with string ids and hot-apply them', async () => {
  const { f, view, write, file } = await discordPanel();

  const created = await write('/chats?host=discord', 'POST', {
    id: SECOND_CHANNEL,
    provider: null,
    model: null,
    thinking_level: null,
  });
  expect(created.status).toBe(200);
  expect(created.body.items.map((item: { id: string }) => item.id)).toEqual([TEST_DISCORD_CHANNEL_ID, SECOND_CHANNEL]);
  // The id is the exact string in the file; Telegram's section was not touched.
  const afterCreate = await file();
  expect(afterCreate.discord.chats.map((chat) => chat.id)).toEqual([TEST_DISCORD_CHANNEL_ID, SECOND_CHANNEL]);
  expect(afterCreate.telegram.chats.map((chat) => chat.id)).toEqual([123456789, -100100]);
  // Hot: the running configuration lists the new channel at once.
  expect(f.configStore.current().config.discord.chats.map((chat) => chat.id)).toEqual([
    TEST_DISCORD_CHANNEL_ID,
    SECOND_CHANNEL,
  ]);

  // A duplicate, a number, a topic list or a malformed id never reaches the file.
  const text = await readFile(f.path, 'utf8');
  const bad = (body: unknown) => write('/chats?host=discord', 'POST', body);
  const nulls = { provider: null, model: null, thinking_level: null };
  expect((await bad({ id: SECOND_CHANNEL, ...nulls })).body.error).toBe('chat_exists');
  // A JSON number is refused whatever its value: written as a literal it would already have rounded.
  expect((await bad({ id: 1_122_334_455_667_788, ...nulls })).body.error).toBe('invalid_body');
  expect((await bad({ id: '123', ...nulls })).body.error).toBe('invalid_body');
  expect((await bad({ id: '1122334455667788993', topic_ids: null, ...nulls })).body.error).toBe('invalid_body');
  expect(await readFile(f.path, 'utf8')).toBe(text);

  // A model override is written on the channel's own entry; null inherits again.
  const override = await write(`/chats/${SECOND_CHANNEL}?host=discord`, 'PUT', {
    provider: 'agent',
    model: 'agent-model',
    thinking_level: 'low',
  });
  expect(override.status, JSON.stringify(override.body)).toBe(200);
  expect((await file()).discord.chats[1]).toMatchObject({
    id: SECOND_CHANNEL,
    provider: 'agent',
    model: 'agent-model',
    thinking_level: 'low',
  });
  expect((await write(`/chats/${SECOND_CHANNEL}?host=discord`, 'PUT', { ...nulls, topic_ids: null })).body.error).toBe(
    'invalid_body',
  );
  expect(
    (
      await write(`/chats/${SECOND_CHANNEL}?host=discord`, 'PUT', {
        provider: 'agent',
        model: null,
        thinking_level: null,
      })
    ).body.error,
  ).toBe('invalid_model_reference');
  const cleared = await write(`/chats/${SECOND_CHANNEL}?host=discord`, 'PUT', nulls);
  expect(cleared.status).toBe(200);
  expect((await file()).discord.chats[1]).toEqual({ id: SECOND_CHANNEL });

  // The id of another host's chat is not found in this host's section, whatever its number.
  const wrongHost = await write(`/chats/${SECOND_CHANNEL}`, 'PUT', {
    topic_ids: null,
    ...nulls,
  });
  expect(wrongHost.status).toBe(400);
  expect(wrongHost.body.error).toBe('invalid_chat_id');
  expect((await write('/chats/123456789?host=discord', 'PUT', nulls)).status).toBe(400);
  expect((await write(`/chats/${SECOND_CHANNEL}?host=discord`, 'DELETE', undefined)).status).toBe(200);
  expect((await file()).discord.chats.map((chat) => chat.id)).toEqual([TEST_DISCORD_CHANNEL_ID]);
  expect((await view()).items.map((item: { id: string }) => item.id)).toEqual([TEST_DISCORD_CHANNEL_ID]);
});

test('participation takes at_only for a Discord channel and ask_only for a Telegram chat, never the other', async () => {
  const { write, file } = await discordPanel();
  const path = `/chats/${TEST_DISCORD_CHANNEL_ID}/participation?host=discord`;

  const accepted = await write(path, 'PUT', {
    at_only: true,
    active_windows: [{ start: '09:00', end: '18:00', days: [1, 2, 3] }],
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await file()).discord.chats[0]?.participation).toEqual({
    at_only: true,
    active_windows: [{ start: '09:00', end: '18:00', days: [1, 2, 3] }],
  });
  expect((await write(path, 'PUT', { ask_only: true })).body.error).toBe('invalid_body');
  expect((await write('/chats/-100100/participation', 'PUT', { at_only: true })).body.error).toBe('invalid_body');
  expect((await write('/chats/-100100/participation', 'PUT', { ask_only: true })).status).toBe(200);

  const keywords = await write(path, 'PUT', { trigger_keywords: ['  Hello ', 'hello', 'WORLD'] });
  expect(keywords.status).toBe(200);
  expect((await file()).discord.chats[0]?.participation?.trigger_keywords).toEqual(['Hello', 'WORLD']);

  // `null` removes the override; the empty remainder removes the whole block.
  expect((await write(path, 'PUT', { at_only: null, active_windows: null, trigger_keywords: null })).status).toBe(200);
  expect((await file()).discord.chats[0]).not.toHaveProperty('participation');
  const telegram = (await file()).telegram.chats.find((chat) => chat.id === -100100);
  expect(telegram?.participation).toEqual({ ask_only: true });
});

test('mcp and group-memory writes land in the Discord entry, and the Telegram-only routes refuse a Discord channel', async () => {
  const { f, write, file } = await discordPanel();

  expect((await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/mcp?host=discord`, 'PUT', { mode: 'none' })).status).toBe(200);
  expect((await file()).discord.chats[0]?.mcp).toEqual([]);
  expect(f.configStore.current().config.discord.chats[0]?.mcp).toEqual([]);
  expect((await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/mcp?host=discord`, 'PUT', { mode: 'inherit' })).status).toBe(
    200,
  );
  expect((await file()).discord.chats[0]).not.toHaveProperty('mcp');
  // An alias nothing configures is the file's own semantic error, not a failed apply.
  const unknown = await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/mcp?host=discord`, 'PUT', {
    mode: 'explicit',
    bindings: [{ server: 'nope' }],
  });
  expect(unknown.status).toBeGreaterThanOrEqual(400);
  expect((await file()).discord.chats[0]).not.toHaveProperty('mcp');

  const memory = await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/group-memory?host=discord`, 'PUT', { enabled: true });
  expect(memory.status).toBe(200);
  expect((await file()).discord.chats[0]?.group_memory).toEqual({ enabled: true });
  expect((await file()).telegram.chats.every((chat) => chat.group_memory === undefined)).toBe(true);
  // The list reports the switch under the channel, so the Chats dialog can show it.
  const listed = (await (await f.call('/chats?host=discord')).json()) as Record<string, any>;
  expect(listed.items[0].saved.group_memory).toEqual({ enabled: true });

  for (const route of ['decision-gate', 'proactive-reply']) {
    const refused = await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/${route}?host=discord`, 'PUT', { mode: 'inherit' });
    expect({ route, status: refused.status, error: refused.body.error }).toEqual({
      route,
      status: 400,
      error: 'invalid_host',
    });
  }
  // The host is judged before the id: a Telegram-shaped id under another host is the wrong host, not a bad id.
  for (const route of ['decision-gate', 'proactive-reply']) {
    for (const id of ['-1001234567890', '0', 'not-an-id']) {
      const refused = await write(`/chats/${id}/${route}?host=discord`, 'PUT', { mode: 'inherit' });
      expect({ route, id, status: refused.status, error: refused.body.error }).toEqual({
        route,
        id,
        status: 400,
        error: 'invalid_host',
      });
    }
  }
  // Telegram's Snowflake-shaped misuse: a Snowflake is not a Telegram chat id.
  expect((await write(`/chats/${TEST_DISCORD_CHANNEL_ID}/group-memory`, 'PUT', { enabled: true })).body.error).toBe(
    'invalid_chat_id',
  );
});

test('deleting a Discord channel clears its data and leaves a Telegram chat with the same number alone', async () => {
  const { f, write, file } = await discordPanel();
  const discord = seedDiscordChat(f.store.orm, SHARED, 'general');
  recordDiscordChatGuild(f.store.orm, discord.chatId, 1100000000000000001n);
  const { messageNo } = allocateDiscordMessageNo(f.store.orm, discord.chatId, 1200000000000000001n);
  seedDiscordMessage(f.store.orm, discord, {
    messageNo,
    userId: 987654321098765001n,
    name: 'Alice',
    text: 'about to go',
    at: new Date(),
  });
  const gone = new MemoPadStore(f.store.orm).create(discord.chatId, { summary: 'goes with the channel', detail: 'd' });
  // A Telegram chat that is numerically the same, with the same kinds of rows.
  const telegram = seedChat(f.store, SHARED);
  seedMessage(f.store, telegram, { telegramMessageId: 1, date: new Date(), text: 'stays', senderName: 'Tel' });
  const stays = new MemoPadStore(f.store.orm).create(telegram.chatId, { summary: 'stays', detail: 'd' });

  const removed = await write(`/chats/${TEST_DISCORD_CHANNEL_ID}?host=discord`, 'DELETE', undefined);
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);

  // Configuration first: the channel is out of the file and out of the running configuration.
  expect((await file()).discord.chats).toEqual([]);
  expect(f.configStore.current().config.discord.chats).toEqual([]);
  // Then its data, row by row, including the numbering that belongs to the Chat.
  expect(f.store.orm.select().from(chats).where(eq(chats.id, discord.chatId)).all()).toEqual([]);
  expect(f.store.orm.select().from(conversations).where(eq(conversations.chatId, discord.chatId)).all()).toEqual([]);
  expect(f.store.orm.select().from(messages).where(eq(messages.chatId, discord.chatId)).all()).toEqual([]);
  expect(f.store.orm.select().from(discordChatState).where(eq(discordChatState.chatId, discord.chatId)).all()).toEqual(
    [],
  );
  expect(
    f.store.orm.select().from(discordMessageNumbers).where(eq(discordMessageNumbers.chatId, discord.chatId)).all(),
  ).toEqual([]);
  expect(f.store.orm.select().from(memoPadEntries).where(eq(memoPadEntries.id, gone.id)).all()).toEqual([]);
  // The Telegram chat with the same number kept everything.
  expect(f.store.orm.select().from(chats).where(eq(chats.id, telegram.chatId)).all()).toHaveLength(1);
  expect(f.store.orm.select().from(messages).where(eq(messages.chatId, telegram.chatId)).all()).toHaveLength(1);
  expect(f.store.orm.select().from(memoPadEntries).where(eq(memoPadEntries.id, stays.id)).all()).toHaveLength(1);

  // Deleting a channel the file no longer lists is a no-op that still answers (the data is already gone).
  const again = await write(`/chats/${TEST_DISCORD_CHANNEL_ID}?host=discord`, 'DELETE', undefined);
  expect(again.status).toBe(200);
});

test('a provider, a model and an MCP server that only a Discord channel uses cannot be deleted from under it', async () => {
  const f = await fixture((config) => {
    withDiscordSection(config, (section) => {
      section.chats = [
        {
          id: TEST_DISCORD_CHANNEL_ID,
          provider: 'extra',
          model: 'extra-model',
          thinking_level: 'low',
          mcp: [{ server: 'remote' }],
        },
      ];
    });
    config.providers.extra = {
      kind: 'custom',
      base_url: 'https://example.test/v1',
      api: 'openai-responses',
      api_key: { jar: 'agent' },
      models: [
        {
          id: 'extra-model',
          name: 'Extra',
          reasoning: true,
          compat: { supports_developer_role: false },
          input: ['text'],
          context_window: 100_000,
          max_tokens: 8_192,
          cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
        },
      ],
    };
    config.mcp = {
      servers: [
        {
          alias: 'remote',
          transport: 'streamable_http',
          url: 'https://example.test/mcp',
          follow_redirects: false,
          tools: [],
          payload_max_bytes: 1024,
          result_max_bytes: 1024,
        },
      ],
    };
  });
  const revision = async () => ((await (await f.call('/chats?host=discord')).json()) as { revision: string }).revision;
  const remove = async (route: string) => {
    const response = await f.call(route, { method: 'DELETE', headers: { 'if-match': await revision() } });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  expect(await remove('/providers/extra')).toMatchObject({ status: 409, body: { error: 'provider_in_use' } });
  expect(await remove('/providers/extra/models/extra-model')).toMatchObject({
    status: 409,
    body: { error: 'model_in_use' },
  });
  const server = await remove('/mcp-servers/remote');
  expect(server).toMatchObject({ status: 409, body: { error: 'mcp_server_in_use' } });
  expect(server.body.message).toContain(TEST_DISCORD_CHANNEL_ID);
  // Nothing was written: the channel still has what it asked for.
  const text = await readFile(f.path, 'utf8');
  expect(text).toContain('extra-model');
  expect(text).toContain('"remote"');
});
