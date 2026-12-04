/**
 * Discord message numbering against a real store.
 *
 * A Snowflake is not a usable `message_no`: the edge numbers each Chat's
 * messages 1, 2, 3 and keeps the mapping. These tests pin the allocator's
 * contract: consecutive numbers per Chat, idempotent replays, exact 64-bit
 * round trips, no number lost to a rolled-back message, and removal with the
 * Chat.
 */
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import {
  allocateDiscordMessageNo,
  discordGuildOf,
  discordMessageIdOf,
  discordMessageNoOf,
  recordDiscordChatGuild,
} from '../../src/store/discord-numbering.ts';
import * as schema from '../../src/store/schema/index.ts';
import { chats, discordChatState, discordMessageNumbers } from '../../src/store/schema/index.ts';
import { type DiscordStoreFixture, openDiscordStore } from './store-fixtures.ts';

const GUILD = 987654321098765432n;
const CHANNEL_A = 1122334455667788990n;
const CHANNEL_B = 1122334455667788991n;
/** Above 2^53: a float round trip would corrupt it. */
const SNOWFLAKE_1 = 1234567890123456789n;
const SNOWFLAKE_2 = 1234567890123456790n;
const SNOWFLAKE_3 = 1234567890129999999n;

const open: DiscordStoreFixture[] = [];
afterEach(async () => {
  for (const fixture of open.splice(0)) {
    await fixture.close();
  }
});

async function fixture(): Promise<DiscordStoreFixture> {
  const value = await openDiscordStore();
  open.push(value);
  return value;
}

const counter = (f: DiscordStoreFixture, chatId: bigint) =>
  f.store.orm.select().from(discordChatState).where(eq(discordChatState.chatId, chatId)).get();

test('numbers are consecutive from 1 per Chat and independent between Chats', async () => {
  const f = await fixture();
  const a = f.chat(CHANNEL_A);
  const b = f.chat(CHANNEL_B);
  recordDiscordChatGuild(f.store.orm, a, GUILD);
  recordDiscordChatGuild(f.store.orm, b, GUILD);

  expect(allocateDiscordMessageNo(f.store.orm, a, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: true });
  expect(allocateDiscordMessageNo(f.store.orm, a, SNOWFLAKE_2)).toEqual({ messageNo: 2n, created: true });
  // The same Snowflake in another Chat numbers on its own counter.
  expect(allocateDiscordMessageNo(f.store.orm, b, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: true });
  expect(allocateDiscordMessageNo(f.store.orm, a, SNOWFLAKE_3)).toEqual({ messageNo: 3n, created: true });

  expect(counter(f, a)?.nextMessageNo).toBe(4n);
  expect(counter(f, b)?.nextMessageNo).toBe(2n);
});

test('a replayed Snowflake keeps its number and does not spend the counter', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);

  expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: true });
  expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: false });
  expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_2)).toEqual({ messageNo: 2n, created: true });
  expect(counter(f, chat)?.nextMessageNo).toBe(3n);
  expect(f.store.orm.select().from(discordMessageNumbers).all()).toHaveLength(2);
});

test('inbound and outbound allocations interleave without a gap or a duplicate', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);
  // The bot's own reply is numbered after REST confirms it; a user message
  // arrives in between. Both draw from the one counter row.
  const inbound = allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1);
  const outbound = allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_2);
  const nextInbound = allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_3);
  expect([inbound.messageNo, outbound.messageNo, nextInbound.messageNo]).toEqual([1n, 2n, 3n]);
});

test('lookups work in both directions and 64-bit Snowflakes round-trip exactly', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);
  allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1);
  allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_2);

  expect(discordMessageNoOf(f.store.orm, chat, SNOWFLAKE_2)).toBe(2n);
  expect(discordMessageIdOf(f.store.orm, chat, 1n)).toBe(SNOWFLAKE_1);
  expect(discordMessageIdOf(f.store.orm, chat, 2n)).toBe(SNOWFLAKE_2);
  // Unknown on either side is `undefined`, never a guess.
  expect(discordMessageNoOf(f.store.orm, chat, SNOWFLAKE_3)).toBeUndefined();
  expect(discordMessageIdOf(f.store.orm, chat, 3n)).toBeUndefined();
  // A Snowflake known in one Chat is unknown in another.
  const other = f.chat(CHANNEL_B);
  recordDiscordChatGuild(f.store.orm, other, GUILD);
  expect(discordMessageNoOf(f.store.orm, other, SNOWFLAKE_1)).toBeUndefined();
});

test('a message that rolls back gives its number back', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);
  allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1);

  expect(() =>
    f.store.transaction(() => {
      expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_2).messageNo).toBe(2n);
      throw new Error('the message write failed');
    }),
  ).toThrow('the message write failed');

  expect(discordMessageNoOf(f.store.orm, chat, SNOWFLAKE_2)).toBeUndefined();
  expect(counter(f, chat)?.nextMessageNo).toBe(2n);
  // The next message takes the number the failed one never kept.
  expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_3)).toEqual({ messageNo: 2n, created: true });
});

test('numbering a Chat that has no counter row is refused, not silently started', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  expect(() => allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1)).toThrow(/no Discord counter row/);
  expect(f.store.orm.select().from(discordMessageNumbers).all()).toHaveLength(0);
});

test('recording the guild again moves the guild but never resets the counter', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);
  allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1);
  allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_2);

  recordDiscordChatGuild(f.store.orm, chat, GUILD + 1n);

  expect(discordGuildOf(f.store.orm, chat)).toBe(GUILD + 1n);
  expect(counter(f, chat)?.nextMessageNo).toBe(3n);
  expect(discordMessageNoOf(f.store.orm, chat, SNOWFLAKE_2)).toBe(2n);
});

test('deleting a Chat removes its counter and every mapping, and only its own', async () => {
  const f = await fixture();
  const a = f.chat(CHANNEL_A);
  const b = f.chat(CHANNEL_B);
  recordDiscordChatGuild(f.store.orm, a, GUILD);
  recordDiscordChatGuild(f.store.orm, b, GUILD);
  allocateDiscordMessageNo(f.store.orm, a, SNOWFLAKE_1);
  allocateDiscordMessageNo(f.store.orm, b, SNOWFLAKE_1);

  f.store.orm.delete(chats).where(eq(chats.id, a)).run();

  expect(counter(f, a)).toBeUndefined();
  expect(f.store.orm.select().from(discordMessageNumbers).where(eq(discordMessageNumbers.chatId, a)).all()).toEqual([]);
  expect(discordMessageNoOf(f.store.orm, b, SNOWFLAKE_1)).toBe(1n);
  expect(counter(f, b)?.nextMessageNo).toBe(2n);
});

test('a standalone allocation takes the write lock up front, so a rival writer cannot strand it on a stale snapshot', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);
  const rival = new Database(f.store.db.name);
  rival.pragma('busy_timeout = 0');
  const allocator = new Database(f.store.db.name);
  allocator.pragma('busy_timeout = 2000');
  const rivalWrites: string[] = [];
  // Another connection writes the very moment the allocation is about to bump
  // its counter: after the lookup took its read snapshot, before the update.
  const orm = drizzle(allocator, {
    schema,
    logger: {
      logQuery: (query) => {
        if (!query.startsWith('update "discord_chat_state"')) {
          return;
        }
        try {
          rival.prepare('UPDATE discord_chat_state SET guild_id = guild_id + 1 WHERE chat_id = ?').run(chat);
          rivalWrites.push('committed');
        } catch {
          rivalWrites.push('blocked');
        }
      },
    },
  });
  try {
    expect(allocateDiscordMessageNo(orm, chat, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: true });
    // The rival could not slip in: the allocation already held the write lock.
    expect(rivalWrites).toEqual(['blocked']);
    expect(counter(f, chat)?.nextMessageNo).toBe(2n);
  } finally {
    rival.close();
    allocator.close();
  }
});

test('an allocation inside a caller transaction rolls back with it', async () => {
  const f = await fixture();
  const chat = f.chat(CHANNEL_A);
  recordDiscordChatGuild(f.store.orm, chat, GUILD);

  expect(() =>
    f.store.transaction(() => {
      expect(allocateDiscordMessageNo(f.store.orm, chat, SNOWFLAKE_1)).toEqual({ messageNo: 1n, created: true });
      throw new Error('the message write failed');
    }),
  ).toThrow('the message write failed');

  expect(discordMessageNoOf(f.store.orm, chat, SNOWFLAKE_1)).toBeUndefined();
  expect(counter(f, chat)?.nextMessageNo).toBe(1n);
});
