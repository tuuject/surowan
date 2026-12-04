/**
 * `/status` shows two figures read from `daily_usage`: this Chat's spend and
 * the day's global spend. Both belong to one accounting scope, and the scope is
 * the asking host's own (its profile's `budgetScope`), never a hard-coded
 * Telegram one — otherwise a Discord channel would report Telegram's ledger and
 * a host's `/status` would drift from the budget its invocations really draw on.
 */
import { afterAll, expect, test } from 'vitest';
import { FIXED_NOW, setup, ALICE, cleanupDirectories } from './fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';

afterAll(cleanupDirectories);

const TELEGRAM_CHAT = '123456789';

test('each host reports the spend of its own scope, in both the Chat and the global figure', async () => {
  const { store, commands } = await setup((config) => {
    config.telegram.admins = [42];
    config.discord = {
      process_bot_messages: false,
      bucket_window_seconds: 15,
      chats: [{ id: TEST_DISCORD_CHANNEL_ID }],
    };
  });
  try {
    const today = FIXED_NOW.toISOString().slice(0, 10);
    const insert = store.db.prepare(
      "INSERT INTO daily_usage(utc_date, scope, resource, metric, amount, updated_at) VALUES (?, ?, ?, 'model_tokens', ?, ?)",
    );
    const usage = (scope: string, resource: string, amount: number) =>
      insert.run(today, scope, resource, amount, FIXED_NOW.toISOString());
    usage('chat', TELEGRAM_CHAT, 1_234);
    usage('discord', TEST_DISCORD_CHANNEL_ID, 77);
    usage('discord', '1122334455667788991', 23);
    usage('playground', '1', 9_999);

    const telegram = await commands.run(
      { name: 'status' },
      { hostKind: 'telegram', hostChatId: BigInt(TELEGRAM_CHAT) },
      ALICE,
      FIXED_NOW,
    );
    expect(telegram).toContain('本群今日 token 用量: 1,234\n全局今日 token 用量: 1,234 / 300,000 (0.41%)');

    const discord = await commands.run(
      { name: 'status' },
      { hostKind: 'discord', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) },
      ALICE,
      FIXED_NOW,
    );
    // 77 for this channel, 100 across the Discord ledger: nothing of Telegram's 1,234 or the room's 9,999.
    expect(discord).toContain('本群今日 token 用量: 77\n全局今日 token 用量: 100 / 300,000 (0.03%)');
  } finally {
    store.close();
  }
});

test('a Discord channel with no spend of its own still reads a zero, not another host’s figure', async () => {
  const { store, commands } = await setup((config) => {
    config.telegram.admins = [42];
    config.discord = {
      process_bot_messages: false,
      bucket_window_seconds: 15,
      chats: [{ id: TEST_DISCORD_CHANNEL_ID }],
    };
  });
  try {
    store.db
      .prepare(
        "INSERT INTO daily_usage(utc_date, scope, resource, metric, amount, updated_at) VALUES (?, 'chat', ?, 'model_tokens', 5000, ?)",
      )
      .run(FIXED_NOW.toISOString().slice(0, 10), TELEGRAM_CHAT, FIXED_NOW.toISOString());
    const discord = await commands.run(
      { name: 'status' },
      { hostKind: 'discord', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) },
      ALICE,
      FIXED_NOW,
    );
    expect(discord).toContain('本群今日 token 用量: 0\n全局今日 token 用量: 0 / 300,000 (0.00%)');
  } finally {
    store.close();
  }
});
