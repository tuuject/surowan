/**
 * The Admin surface of group memory and recurring alarms for a deployment that
 * runs Telegram and Discord side by side. Both hosts' rows live in one store,
 * so every list has to say whose row it is, every `?chat=` filter has to name
 * its host, and the panel's switch has to write into the host's own section.
 */
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { GroupMemoryStore } from '../../src/context/group-memory/store.ts';
import { listRecurringTargets } from '../../src/ingress/admin/recurring-alarms/targets.ts';
import { seedMessage } from '../group-memory/fixtures.ts';
import { seedChat } from '../memo/fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { seedDiscordChat, seedDiscordMessage } from '../fixtures/discord-seed.ts';
import { fixture } from './chats-fixtures.ts';

const CHANNEL = BigInt(TEST_DISCORD_CHANNEL_ID);
const ALICE = 987654321098765001n;

async function twoHosts() {
  const f = await fixture((config) => withDiscordSection(config));
  const telegram = seedChat(f.store, 123_456_789n);
  seedMessage(f.store, telegram, {
    telegramMessageId: 900,
    date: new Date('2026-09-10T08:00:00.000Z'),
    text: 'a Telegram line',
    senderName: 'Tel',
  });
  const discord = seedDiscordChat(f.store.orm, CHANNEL, 'general');
  for (const [index, text] of ['first discord line', 'second discord line'].entries()) {
    seedDiscordMessage(f.store.orm, discord, {
      messageNo: BigInt(index + 1),
      userId: ALICE,
      name: 'Alice',
      text,
      at: new Date(`2026-09-10T08:00:0${index}.000Z`),
    });
  }
  const memories = new GroupMemoryStore(f.store.orm);
  memories.record(telegram.chatId, '2026-09-10', [
    { summary: 'telegram event', firstMessageId: 900n, lastMessageId: 900n },
  ]);
  memories.record(discord.chatId, '2026-09-10', [{ summary: 'discord event', firstMessageId: 1n, lastMessageId: 2n }]);
  return { f, telegram, discord, memories };
}

interface MemoryItem {
  id: string;
  summary: string;
  chat: { host_kind: string; telegram_chat_id: string | null; host_chat_id: string; title: string | null };
}

test('the group-memory list names the host of every row and filters a chat within its host', async () => {
  const { f } = await twoHosts();
  const all = (await (await f.call('/group-memories')).json()) as { items: MemoryItem[] };
  const byText = new Map(all.items.map((item) => [item.summary, item.chat]));
  expect(byText.get('telegram event')).toMatchObject({
    host_kind: 'telegram',
    telegram_chat_id: '123456789',
    host_chat_id: '123456789',
  });
  expect(byText.get('discord event')).toMatchObject({
    host_kind: 'discord',
    telegram_chat_id: null,
    host_chat_id: TEST_DISCORD_CHANNEL_ID,
    title: 'general',
  });

  const names = async (query: string) =>
    ((await (await f.call(`/group-memories?${query}`)).json()) as { items: MemoryItem[] }).items.map(
      (item) => item.summary,
    );
  // A legacy client never sends a host: its chat filter keeps meaning a Telegram chat, read as it always was, so
  // a Snowflake is merely a Telegram id nothing has (not an error, and never the Discord channel).
  expect(await names('chat=123456789')).toEqual(['telegram event']);
  expect(await names(`chat=${TEST_DISCORD_CHANNEL_ID}`)).toEqual([]);
  expect(await names(`chat=${TEST_DISCORD_CHANNEL_ID}&host=discord`)).toEqual(['discord event']);
  expect(await names('host=discord')).toEqual(['discord event']);
  expect((await f.call('/group-memories?host=irc')).status).toBe(400);
});

test('a Discord event can be edited, replayed from its numbered range and deleted from the panel', async () => {
  const { f, memories, discord } = await twoHosts();
  const [event] = memories.list(discord.chatId);
  if (event === undefined) {
    throw new Error('expected the seeded event');
  }
  const source = (await (await f.call(`/group-memories/${event.id}/messages`)).json()) as {
    text: string;
    count: number;
    first_message_id: string;
    last_message_id: string;
  };
  expect(source).toMatchObject({ count: 2, first_message_id: '1', last_message_id: '2' });
  // The header carries the member token a Discord message shows, with the Snowflake intact.
  expect(source.text).toMatch(new RegExp(`^\\[1 \\S+ uid:${ALICE}\\] Alice @alice$`, 'm'));
  expect(source.text).toContain('second discord line');

  const edited = await f.call(`/group-memories/${event.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ summary: 'discord event, corrected' }),
  });
  expect(edited.status).toBe(200);
  expect(memories.list(discord.chatId).map((entry) => entry.summary)).toEqual(['discord event, corrected']);

  const deleted = await f.call(`/group-memories/${event.id}`, { method: 'DELETE' });
  expect(deleted.status).toBe(200);
  expect(memories.list(discord.chatId)).toEqual([]);
});

test('consolidation progress and run audit are listed per host', async () => {
  const { f, memories, discord, telegram } = await twoHosts();
  memories.activate(telegram.chatId, 0n);
  memories.activate(discord.chatId, 0n);
  const progress = (await (await f.call('/group-memories/progress')).json()) as {
    items: { chat: MemoryItem['chat']; lanes: { lane: string }[] }[];
  };
  expect(progress.items.map((item) => [item.chat.host_kind, item.chat.host_chat_id]).sort()).toEqual([
    ['discord', TEST_DISCORD_CHANNEL_ID],
    ['telegram', '123456789'],
  ]);
  const runs = memories.startRun(
    { chatId: discord.chatId, lane: 'live', day: '2026-09-10', firstMessageId: 1n, throughMessageId: 2n, messages: 2 },
    new Date(),
  );
  expect(runs).toBeGreaterThan(0n);
  const listed = (await (await f.call('/group-memories/runs?host=discord')).json()) as {
    items: { chat: MemoryItem['chat'] }[];
  };
  expect(listed.items.map((item) => item.chat)).toEqual([
    expect.objectContaining({ host_kind: 'discord', telegram_chat_id: null, host_chat_id: TEST_DISCORD_CHANNEL_ID }),
  ]);
  expect(((await (await f.call('/group-memories/runs')).json()) as { items: unknown[] }).items).toHaveLength(1);
});

test('the panel switch writes the Discord channel in the discord section and leaves Telegram alone', async () => {
  const { f } = await twoHosts();
  const before = await f.view();
  const written = await f.write(
    `/chats/${TEST_DISCORD_CHANNEL_ID}/group-memory?host=discord`,
    'PUT',
    { enabled: true, idle_minutes: 45 },
    before.revision,
  );
  expect(written.status).toBe(200);
  const file = JSON.parse(await readFile(f.path, 'utf8')) as {
    telegram: { chats: { id: number; group_memory?: unknown }[] };
    discord: { chats: { id: string; group_memory?: unknown }[] };
  };
  expect(file.discord.chats[0]).toMatchObject({
    id: TEST_DISCORD_CHANNEL_ID,
    group_memory: { enabled: true, idle_minutes: 45 },
  });
  expect(file.telegram.chats.every((chat) => chat.group_memory === undefined)).toBe(true);
  // The running configuration followed: the id stayed a string all the way through.
  const running = f.configStore.current().config;
  expect(running.discord.chats[0]).toMatchObject({
    id: TEST_DISCORD_CHANNEL_ID,
    group_memory: { enabled: true, idle_minutes: 45 },
  });

  // A channel the file does not list is not found, and an id that is no Snowflake is refused.
  const revision = (await f.view()).revision;
  expect(
    (await f.write('/chats/1122334455667788991/group-memory?host=discord', 'PUT', { enabled: true }, revision)).status,
  ).toBe(404);
  expect((await f.write('/chats/-100100/group-memory?host=discord', 'PUT', { enabled: true }, revision)).status).toBe(
    400,
  );
  // Without a host the id is a Telegram chat, exactly as before.
  const telegramWrite = await f.write('/chats/-100100/group-memory', 'PUT', { enabled: true }, revision);
  expect(telegramWrite.status).toBe(200);
});

test('recurring alarms can target a configured Discord channel and say why one is unavailable', async () => {
  const { f } = await twoHosts();
  const config = f.configStore.current().config;
  const targets = listRecurringTargets(f.store.orm, config);
  const discord = targets.find((target) => target.host_kind === 'discord');
  expect(discord).toMatchObject({
    chat_title: 'general',
    chat_type: 'group',
    message_thread_id: '0',
    available: true,
    reason: null,
  });
  // The host-neutral id is the string a Snowflake needs; the frozen Telegram field stays Telegram's.
  expect(discord).toMatchObject({ telegram_chat_id: null, host_chat_id: TEST_DISCORD_CHANNEL_ID });
  expect(targets.find((target) => target.host_kind === 'telegram')).toMatchObject({
    telegram_chat_id: '123456789',
  });

  // A channel that left the configuration is not offered at all.
  const removed = listRecurringTargets(f.store.orm, { ...config, discord: { ...config.discord, chats: [] } });
  expect(removed.some((target) => target.host_kind === 'discord')).toBe(false);
});
