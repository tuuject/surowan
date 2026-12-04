/**
 * The alarm admin view across hosts. The frozen `chat.telegram_chat_id` field
 * keeps naming a Telegram chat and is null on every other host, whose chat is
 * named by the new host-neutral `host_kind` and `host_chat_id`; the `chat`
 * filter is the host's own chat id and names its host (Telegram by default, so
 * a client that never sends the host keeps its meaning).
 */
import { afterEach, expect, test } from 'vitest';
import { listAlarms } from '../../src/plugins/alarm/admin.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { conversations } from '../../src/store/schema/index.ts';
import { sql } from 'drizzle-orm';
import { AdminQueryError } from '../../src/ingress/admin/audit/shared.ts';
import {
  ALICE_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  MESSAGE_ID,
} from '../discord/chain-fixtures.ts';
import { openChain } from '../discord/chain-fixtures.ts';

afterEach(closeConnectionFixtures);

/** A Telegram chat whose number equals nothing on Discord, stored next to the Discord channel. */
const TELEGRAM_CHAT = 123456789n;

async function twoHostAlarms() {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: new Date() }));
  const [discord] = chain.store.orm.select({ id: conversations.id }).from(conversations).all();
  const telegram = chain.store.orm.get<{ id: bigint }>(
    sql`INSERT INTO chats (host_kind, host_chat_id, canonical_chat_id, type, title, updated_at)
        VALUES ('telegram', ${TELEGRAM_CHAT}, ${TELEGRAM_CHAT}, 'private', 'Owner', ${new Date().toISOString()})
        RETURNING id`,
  );
  const telegramConversation = chain.store.orm.get<{ id: bigint }>(
    sql`INSERT INTO conversations (chat_id, message_thread_id, created_at, updated_at)
        VALUES (${telegram?.id ?? 0n}, 0, ${new Date().toISOString()}, ${new Date().toISOString()}) RETURNING id`,
  );
  if (discord === undefined || telegramConversation === undefined) {
    throw new Error('expected both conversations');
  }
  const tasks = new LongTaskService(chain.store.orm);
  const when = new Date(Date.now() + 3_600_000).toISOString();
  const create = (conversationId: bigint, userId: bigint, summary: string) => {
    const payload = { target_user_id: userId.toString(), target_display_name: 'Alice', summary };
    return tasks.scoped('alarm', conversationId).create({
      payload,
      scheduledAt: when,
      timerResult: payload,
      delivery: { bypassDailyBudget: true, mentionUser: { userId, displayName: 'Alice' } },
    }).taskId;
  };
  return {
    chain,
    discordAlarm: create(discord.id, BigInt(ALICE_ID), 'discord alarm'),
    telegramAlarm: create(telegramConversation.id, 42n, 'telegram alarm'),
  };
}

test('every alarm item names its host, and only a Telegram chat has a Telegram chat id', async () => {
  const { chain, discordAlarm, telegramAlarm } = await twoHostAlarms();
  const page = listAlarms(chain.store.orm, {});
  const byId = new Map(page.items.map((item) => [item.id, item]));
  expect(byId.get(discordAlarm.toString())?.chat).toEqual({
    host_kind: 'discord',
    telegram_chat_id: null,
    host_chat_id: CHANNEL_ID,
    type: 'group',
    title: 'channel',
    message_thread_id: '0',
  });
  expect(byId.get(discordAlarm.toString())).toMatchObject({ target_user_id: ALICE_ID, summary: 'discord alarm' });
  expect(byId.get(telegramAlarm.toString())?.chat).toEqual({
    host_kind: 'telegram',
    telegram_chat_id: TELEGRAM_CHAT.toString(),
    host_chat_id: TELEGRAM_CHAT.toString(),
    type: 'private',
    title: 'Owner',
    message_thread_id: '0',
  });
  await chain.closeChain();
});

test('the chat filter is host-scoped: Telegram by default, Discord when named', async () => {
  const { chain, discordAlarm, telegramAlarm } = await twoHostAlarms();
  const ids = (query: Record<string, string>) => listAlarms(chain.store.orm, query).items.map((item) => item.id);
  expect(ids({ chat: TELEGRAM_CHAT.toString() })).toEqual([telegramAlarm.toString()]);
  expect(ids({ chat: TELEGRAM_CHAT.toString(), host: 'telegram' })).toEqual([telegramAlarm.toString()]);
  expect(ids({ chat: CHANNEL_ID, host: 'discord' })).toEqual([discordAlarm.toString()]);
  // Read as a Telegram id (as the listing always did) a Snowflake is an id no Telegram chat has: it
  // finds nothing, and never the Discord channel; under Discord the same value must be a Snowflake.
  expect(ids({ chat: CHANNEL_ID })).toEqual([]);
  expect(() => ids({ chat: TELEGRAM_CHAT.toString(), host: 'discord' })).toThrow(AdminQueryError);
  // A host with no filter lists both; an unknown host is refused.
  expect(ids({ host: 'discord' })).toEqual([discordAlarm.toString()]);
  expect(ids({}).sort()).toEqual([discordAlarm.toString(), telegramAlarm.toString()].sort());
  expect(() => listAlarms(chain.store.orm, { host: 'irc' })).toThrow(AdminQueryError);
  await chain.closeChain();
});
