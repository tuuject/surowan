/**
 * Message numbers for a Chat whose platform ids are not small dense integers.
 *
 * A Discord message id is a Snowflake: its high 42 bits are a timestamp, so two
 * consecutive messages can be millions apart. Core code reads
 * `messages.message_no` as the small per-Chat number the model sees and the
 * group-memory tools range over. This module is the one allocator: it hands out
 * consecutive numbers from 1 per Chat and keeps the Snowflake mapping in both
 * directions.
 *
 * Every function works inside the transaction its caller already holds. The
 * allocator never opens one that could outlive the caller's write of the
 * message it numbers: an inbound message and its number commit together, and a
 * rolled-back message gives its number back with it. Called with no
 * transaction open (a test, a tool), the allocation opens its own *immediate*
 * one: a deferred transaction would read first, and a writer on another
 * connection that commits before the counter update would leave it holding a
 * stale snapshot (`SQLITE_BUSY_SNAPSHOT`) that waiting cannot fix.
 */

import { and, eq, sql } from 'drizzle-orm';
import { discordChatState, discordMessageNumbers } from './schema/index.ts';
import type { Orm } from './store.ts';

export interface AllocatedMessageNo {
  readonly messageNo: bigint;
  /** False when the Snowflake already had a number: a replay, or the bot's own echo. */
  readonly created: boolean;
}

/**
 * Makes sure the Chat has its counter row and records the guild its channel
 * belongs to. Idempotent: the counter of an existing row is never reset.
 */
export function recordDiscordChatGuild(orm: Orm, chatId: bigint, guildId: bigint): void {
  orm
    .insert(discordChatState)
    .values({ chatId, guildId })
    .onConflictDoUpdate({ target: discordChatState.chatId, set: { guildId } })
    .run();
}

/** The guild a Chat's channel belongs to, once it is known. */
export function discordGuildOf(orm: Orm, chatId: bigint): bigint | undefined {
  return orm
    .select({ guildId: discordChatState.guildId })
    .from(discordChatState)
    .where(eq(discordChatState.chatId, chatId))
    .get()?.guildId;
}

/**
 * The number of a Snowflake in its Chat, allocating the next one when it has
 * none. Numbers are consecutive per Chat and never reused; two Chats number the
 * same Snowflake independently.
 *
 * The counter is read and bumped by one statement, so no other writer can take
 * the same number between the read and the write. The Chat needs its counter
 * row first (`recordDiscordChatGuild`).
 */
export function allocateDiscordMessageNo(orm: Orm, chatId: bigint, discordMessageId: bigint): AllocatedMessageNo {
  return orm.transaction(
    () => {
      const existing = discordMessageNoOf(orm, chatId, discordMessageId);
      if (existing !== undefined) {
        return { messageNo: existing, created: false };
      }
      const bumped = orm
        .update(discordChatState)
        .set({ nextMessageNo: sql`${discordChatState.nextMessageNo} + 1` })
        .where(eq(discordChatState.chatId, chatId))
        .returning({ next: discordChatState.nextMessageNo })
        .get();
      if (bumped === undefined) {
        throw new Error(`Chat ${chatId} has no Discord counter row; record its guild before numbering messages`);
      }
      const messageNo = bumped.next - 1n;
      orm.insert(discordMessageNumbers).values({ chatId, messageNo, discordMessageId }).run();
      return { messageNo, created: true };
    },
    { behavior: 'immediate' },
  );
}

/** The number a Snowflake has in its Chat, if it has one. */
export function discordMessageNoOf(orm: Orm, chatId: bigint, discordMessageId: bigint): bigint | undefined {
  return orm
    .select({ messageNo: discordMessageNumbers.messageNo })
    .from(discordMessageNumbers)
    .where(and(eq(discordMessageNumbers.chatId, chatId), eq(discordMessageNumbers.discordMessageId, discordMessageId)))
    .get()?.messageNo;
}

/** The Snowflake behind a number in its Chat, if the number was ever allocated. */
export function discordMessageIdOf(orm: Orm, chatId: bigint, messageNo: bigint): bigint | undefined {
  return orm
    .select({ discordMessageId: discordMessageNumbers.discordMessageId })
    .from(discordMessageNumbers)
    .where(and(eq(discordMessageNumbers.chatId, chatId), eq(discordMessageNumbers.messageNo, messageNo)))
    .get()?.discordMessageId;
}

/**
 * The highest number the Chat has handed out so far, `0` when it has handed out
 * none. A Discord slash command is not a message, so `/cut_topic` cuts at this:
 * everything up to the present, and nothing that arrives after.
 */
export function latestDiscordMessageNo(orm: Orm, chatId: bigint): bigint {
  const next = orm
    .select({ next: discordChatState.nextMessageNo })
    .from(discordChatState)
    .where(eq(discordChatState.chatId, chatId))
    .get()?.next;
  return next === undefined ? 0n : next - 1n;
}
