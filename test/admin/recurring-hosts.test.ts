/**
 * Saved recurring alarms name the chat they run in the way their host does: a
 * Telegram alarm keeps the frozen `telegram_chat_id`, a Discord one reports its
 * channel as `host_chat_id` and leaves the Telegram field null, so a Snowflake is
 * never read as a Telegram id. The list's chat filter is read under its host.
 */
import { expect, test } from 'vitest';
import { CronerScheduleEngine } from '../../src/adapters/local-monolith/recurring-schedule.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { RecurringAlarmService } from '../../src/store/recurring-alarms/index.ts';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { seedDiscordChat } from '../fixtures/discord-seed.ts';
import { seedChat } from '../memo/fixtures.ts';
import { draft } from '../recurring-alarms/fixtures.ts';
import { fixture } from './chats-fixtures.ts';

const CHANNEL = BigInt(TEST_DISCORD_CHANNEL_ID);
/** The Telegram chat the fixture configures: an alarm needs a chat its host can deliver to. */
const TELEGRAM_CHAT = 123_456_789n;

async function twoHostAlarms() {
  const f = await fixture((config) => withDiscordSection(config));
  const discord = seedDiscordChat(f.store.orm, CHANNEL, 'general');
  const telegram = seedChat(f.store, TELEGRAM_CHAT);
  const tasks = new LongTaskService(f.store.orm);
  const recurring = new RecurringAlarmService({
    store: f.store,
    engine: new CronerScheduleEngine(),
    tasks,
    config: () => f.configStore.current().config,
  });
  // The shared fixture's panel has no recurring-alarm service wired; this one does.
  const server = new AdminServer({ store: f.store, configStore: f.configStore, tasks, recurringAlarms: recurring });
  const login = await server.handle(
    new Request('http://127.0.0.1:8899/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'test-correct-horse-battery' }),
    }),
  );
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  const call = (path: string) =>
    server.handle(new Request(`http://127.0.0.1:8899/api${path}`, { headers: { cookie } }));
  const now = new Date();
  const discordAlarm = recurring.create(discord.conversationId, draft({ title: 'discord morning' }), 'admin', now);
  recurring.create(telegram.conversationId, draft({ title: 'telegram morning' }), 'admin', now);
  return { call, discordAlarm, discord, telegram };
}

interface AlarmItem {
  title: string;
  target: Record<string, unknown>;
}

test('a saved Discord alarm reports its channel as host_chat_id, never as a Telegram chat id', async () => {
  const { call } = await twoHostAlarms();
  const response = await call('/recurring-alarms');
  expect(response.status).toBe(200);
  const { items } = (await response.json()) as { items: AlarmItem[] };

  const byTitle = new Map(items.map((item) => [item.title, item.target]));
  expect(byTitle.get('discord morning')).toMatchObject({
    host_kind: 'discord',
    telegram_chat_id: null,
    host_chat_id: TEST_DISCORD_CHANNEL_ID,
    chat_title: 'general',
  });
  expect(byTitle.get('telegram morning')).toMatchObject({
    host_kind: 'telegram',
    telegram_chat_id: '123456789',
    host_chat_id: '123456789',
  });
});

test('the alarm list reads ?chat= under its host: a chat id belongs to the host named beside it', async () => {
  const { call } = await twoHostAlarms();
  const titles = async (query: string) =>
    (((await (await call(`/recurring-alarms?${query}`)).json()) as { items: AlarmItem[] }).items ?? []).map(
      (item) => item.title,
    );

  // A client written before Discord names no host: its chat is Telegram's.
  expect(await titles('chat=123456789')).toEqual(['telegram morning']);
  expect(await titles('chat=123456789&host=telegram')).toEqual(['telegram morning']);
  expect(await titles(`chat=${TEST_DISCORD_CHANNEL_ID}`)).toEqual([]);
  expect(await titles(`chat=${TEST_DISCORD_CHANNEL_ID}&host=discord`)).toEqual(['discord morning']);
  expect(await titles('host=discord')).toEqual(['discord morning']);
  expect((await titles('')).sort()).toEqual(['discord morning', 'telegram morning']);
  expect((await call('/recurring-alarms?host=irc')).status).toBe(400);
  // A Snowflake is not a Snowflake of another length: the Discord reading refuses a Telegram-shaped id.
  expect((await call('/recurring-alarms?host=discord&chat=123456789')).status).toBe(400);
});

test('the detail of a Discord alarm names its channel the same way', async () => {
  const { call, discordAlarm } = await twoHostAlarms();
  const detail = (await (await call(`/recurring-alarms/${discordAlarm.id}`)).json()) as {
    target: Record<string, unknown>;
  };
  expect(detail.target).toMatchObject({
    host_kind: 'discord',
    telegram_chat_id: null,
    host_chat_id: TEST_DISCORD_CHANNEL_ID,
  });
});
