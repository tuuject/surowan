import { sql } from 'drizzle-orm';
import { check, primaryKey, sqliteTable, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { chats } from './core.ts';
import { sqliteBigInt, sqliteBigIntId } from './shared.ts';

/**
 * The per-Chat counter of Discord message numbers, and the guild its channel
 * belongs to. One row per Discord channel Chat; the counter is a row of its own
 * because the bot's outgoing messages are recorded in a later transaction than
 * the inbound ones, so `MAX(message_no) + 1` would race.
 */
export const discordChatState = sqliteTable(
  'discord_chat_state',
  {
    chatId: sqliteBigIntId('chat_id')
      .primaryKey()
      .references(() => chats.id, { onDelete: 'cascade' }),
    guildId: sqliteBigInt('guild_id').notNull(),
    nextMessageNo: sqliteBigInt('next_message_no').notNull().default(1n),
  },
  () => [check('discord_chat_state_next_message_no_check', sql`next_message_no >= 1`)],
);

/** Snowflake ↔ per-Chat message number, in both directions. */
export const discordMessageNumbers = sqliteTable(
  'discord_message_numbers',
  {
    chatId: sqliteBigInt('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    messageNo: sqliteBigInt('message_no').notNull(),
    discordMessageId: sqliteBigInt('discord_message_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.messageNo] }),
    check('discord_message_numbers_message_no_check', sql`message_no >= 1`),
    uniqueIndex('discord_message_numbers_snowflake_key').on(t.chatId, t.discordMessageId),
  ],
);
