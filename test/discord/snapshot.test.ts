/**
 * What the model reads of a Discord channel: the frozen snapshot rows, the
 * message headers rendered from them (a username with a dot included), the
 * history of an earlier batch and the bot's own `[you]` messages — plus the
 * Discord bucket timing, read from `discord.*` alone.
 */
import { afterEach, expect, test } from 'vitest';
import {
  DISCORD_USERNAME,
  formatSnapshot,
  parseSnapshotLines,
  TELEGRAM_USERNAME,
} from '../../src/context/builder/format.ts';
import type { PreparedSnapshot } from '../../src/context/builder/schema.ts';
import { DISCORD_SNAPSHOT_FORMAT } from '../../src/platform/host-profile.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { buckets, invocationMessages, invocations } from '../../src/store/schema/index.ts';
import { renderInvocationContext } from '../helpers.ts';
import {
  ALICE_ID,
  BOT_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  openChain,
  sendCall,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const ID = (n: number): string => (1_200_000_000_000_000_000n + BigInt(n)).toString();

const snapshot = (username: string | null): PreparedSnapshot => ({
  message_id: '1',
  telegram_date: '2026-12-04T10:00:00.000Z',
  sent_by_bot: false,
  sender: { id: ALICE_ID, name: 'John', username },
  senderRef: null,
  kind: 'text',
  text: 'hi',
  caption: null,
  reply_to_message_id: null,
  reply_snapshot: null,
  forward_origin: null,
  media_group_id: null,
  media: [],
});

const options = { timezone: 'UTC', now: new Date('2026-12-04T12:00:00.000Z'), inlineReplies: new Set<string>() };

test('a Discord username with a dot reaches the header and reads back; Telegram keeps its own rule', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(
    discordMessage({
      id: ID(1),
      content: 'hello',
      author: { username: 'john.doe', globalName: 'John' },
      timestamp: received,
    }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  const context = renderInvocationContext(chain.store, chain.configStore.current().config, invocationId);
  expect(context.userPrompt).toMatch(new RegExp(`\\[1 [0-9:]+ uid:${ALICE_ID} @john\\.doe\\] John\\n {2}hello`));
  // The retained transcript is parsed back for visible members: the dotted name survives the round trip.
  expect(parseSnapshotLines(context.userPrompt)).toEqual([
    { message_id: '1', sender: { id: ALICE_ID, name: 'John', username: 'john.doe' } },
  ]);

  // The same row under Telegram's rule shows no username, exactly as before.
  expect(formatSnapshot(snapshot('john.doe'), options)).toBe(`[1 10:00:00 uid:${ALICE_ID}] John\n  hi`);
  expect(formatSnapshot(snapshot('john_doe'), options)).toBe(`[1 10:00:00 uid:${ALICE_ID} @john_doe] John\n  hi`);
  expect(formatSnapshot(snapshot('john.doe'), { ...options, usernamePattern: DISCORD_USERNAME })).toBe(
    `[1 10:00:00 uid:${ALICE_ID} @john.doe] John\n  hi`,
  );
  await chain.closeChain();
});

test('only a real Discord username may reach a header: 2 to 32 lowercase letters, digits, underscores and dots', () => {
  for (const good of ['ab', 'john.doe', 'a_b.c9', 'x'.repeat(32), '..']) {
    expect(DISCORD_USERNAME.test(good), good).toBe(true);
  }
  for (const bad of ['a', 'John', 'x'.repeat(33), 'a b', 'a]b', '<b>', 'a\nb', 'a-b', '']) {
    expect(DISCORD_USERNAME.test(bad), JSON.stringify(bad)).toBe(false);
  }
  // Telegram's rule is untouched: letters of either case, digits and underscores, no dot.
  expect(TELEGRAM_USERNAME.test('John_Doe9')).toBe(true);
  expect(TELEGRAM_USERNAME.test('john.doe')).toBe(false);
});

test('an earlier batch and the bot’s own message are history of the next one, frozen under Discord’s format', async () => {
  const chain = await openChain();
  const first = new Date();
  await chain.create(discordMessage({ id: ID(1), content: 'first question', timestamp: first }));
  const [firstInvocation] = chain.due(first);
  if (firstInvocation === undefined) {
    throw new Error('expected an invocation');
  }
  await chain.run(firstInvocation, [sendCall({ text: 'first answer', reply_to_message_id: '1' }), finish()]);
  // Settle the first batch the way the Scheduler does, so a second can open.
  chain.store.orm.update(buckets).set({ state: 'completed' }).run();
  chain.store.orm.update(invocations).set({ state: 'completed', finishedAt: new Date().toISOString() }).run();

  const second = new Date();
  await chain.create(discordMessage({ id: ID(2), content: 'second question', timestamp: second }));
  const [secondInvocation] = chain.due(second);
  if (secondInvocation === undefined) {
    throw new Error('expected a second invocation');
  }
  const rows = chain.store.orm
    .select({
      section: invocationMessages.section,
      format: invocationMessages.snapshotFormat,
      json: invocationMessages.snapshotJson,
    })
    .from(invocationMessages)
    .all()
    .filter((row) => (JSON.parse(row.json) as { message_id: string }).message_id !== undefined);
  expect(new Set(rows.map((row) => row.format))).toEqual(new Set([DISCORD_SNAPSHOT_FORMAT]));
  const context = renderInvocationContext(chain.store, chain.configStore.current().config, secondInvocation);
  expect(context.userPrompt).toContain('<untrusted_discord_history>');
  // Message 2 is the bot's reply, marked as its own and attached to message 1; message 3 is new.
  expect(context.userPrompt).toMatch(/\[1 [0-9:]+ uid:\d+ @alice\] Alice\n {2}first question/);
  expect(context.userPrompt).toMatch(
    new RegExp(`\\[2 [0-9:]+ you re:1 uid:${BOT_ID}[^\\]]*\\] Surowan\\n {2}first answer`),
  );
  expect(context.userPrompt).toMatch(/\[3 [0-9:]+ uid:\d+ @alice\] Alice\n {2}second question/);
  // Visible senders (what an alarm may address) are the people of the batch, by Discord user id.
  expect(context.visibleSenders.get(ALICE_ID)).toMatchObject({ displayName: 'Alice', username: 'alice' });
  expect(context.callerUserId).toBe(BigInt(ALICE_ID));
  await chain.closeChain();
});

test('Discord’s bucket window, maximum and bump come from discord.* and leave Telegram’s alone', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.bucket_window_seconds = 5;
      config.discord.bucket_max_seconds = 30;
      config.discord.bucket_bump_seconds = 4;
      config.telegram = {
        token: { jar: 'telegram' },
        process_bot_messages: false,
        bucket_window_seconds: 20,
        bucket_max_seconds: 90,
        bucket_bump_seconds: 9,
        chats: [{ id: 123456789, instructions_file: 'chat-instructions.md' }],
      };
    },
  });
  const t0 = new Date();
  chain.ingestion.ingest(discordMessage({ id: ID(1), content: 'one', timestamp: t0 }), t0);
  const telegram = new TelegramIngestion(chain.store, chain.configStore, { id: 999 });
  telegram.ingest(
    {
      update_id: 1,
      message: {
        message_id: 10,
        date: Math.floor(t0.getTime() / 1000),
        chat: { id: 123456789, type: 'private', first_name: 'Owner' },
        from: { id: 42, is_bot: false, first_name: 'Alice' },
        text: 'telegram hello',
      },
    },
    t0,
  );
  const timing = () =>
    chain.store.orm
      .select({
        window: buckets.windowSeconds,
        max: buckets.maxSeconds,
        bump: buckets.bumpSeconds,
        deadline: buckets.deadlineAt,
      })
      .from(buckets)
      .orderBy(buckets.id)
      .all();
  const [discordBucket, telegramBucket] = timing();
  expect(discordBucket).toMatchObject({ window: 5n, max: 30n, bump: 4n });
  expect(telegramBucket).toMatchObject({ window: 20n, max: 90n, bump: 9n });
  expect(discordBucket?.deadline).toBe(new Date(t0.getTime() + 5_000).toISOString());

  // A message three seconds in holds the Discord batch open to three seconds plus its own bump…
  const t3 = new Date(t0.getTime() + 3_000);
  chain.ingestion.ingest(discordMessage({ id: ID(2), content: 'two', timestamp: t3 }), t3);
  expect(timing()[0]?.deadline).toBe(new Date(t3.getTime() + 4_000).toISOString());
  // …and a steady stream still settles at the maximum, not later.
  const t29 = new Date(t0.getTime() + 29_000);
  chain.ingestion.ingest(discordMessage({ id: ID(3), content: 'three', timestamp: t29 }), t29);
  expect(timing()[0]?.deadline).toBe(new Date(t0.getTime() + 30_000).toISOString());
  // Telegram's own batch did not move.
  expect(timing()[1]?.deadline).toBe(telegramBucket?.deadline);
  await chain.closeChain();
});

test('without a Telegram section the Discord bucket still opens with its own window', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.bucket_window_seconds = 7;
    },
  });
  await chain.create(discordMessage({ id: ID(1), content: 'only discord' }));
  expect(chain.store.orm.select({ window: buckets.windowSeconds }).from(buckets).all()).toEqual([{ window: 7n }]);
  await chain.closeChain();
});

const unnumberedReply = (): PreparedSnapshot => ({
  ...snapshot('alice'),
  reply_to_message_id: null,
  reply_snapshot: { message_id: '1200000000000000900', sender: 'Bob', content: 'the original words' },
});

test('a quote whose target has no number renders as a quote only, where the host asks for it', () => {
  expect(formatSnapshot(unnumberedReply(), { ...options, quoteUnnumberedReplies: true })).toBe(
    `[1 10:00:00 uid:${ALICE_ID} @alice] John\n  > Bob: the original words\n  hi`,
  );
  // Telegram's and the rooms' rule is unchanged: no number, no quote.
  expect(formatSnapshot(unnumberedReply(), options)).toBe(`[1 10:00:00 uid:${ALICE_ID} @alice] John\n  hi`);
  // A numbered reply still shows its token, and still skips the quote of a message in the same batch.
  const numbered = { ...unnumberedReply(), reply_to_message_id: '7' };
  expect(formatSnapshot(numbered, { ...options, quoteUnnumberedReplies: true })).toContain(' re:7 ');
  expect(
    formatSnapshot(numbered, { ...options, quoteUnnumberedReplies: true, inlineReplies: new Set(['7']) }),
  ).not.toContain('> Bob');
});

test('a reply to a message the bot never saw keeps its quote in what the model reads, without a re: token', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(
    discordMessage({
      id: ID(2),
      content: 'what about this one?',
      timestamp: received,
      // Sent while the bot was offline: the Chat never numbered it.
      reference: { messageId: ID(900) },
      referencedMessage: {
        id: ID(900),
        content: 'the message from before',
        author: { id: '987654321098765009', username: 'bob' },
      },
    }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }

  const context = renderInvocationContext(chain.store, chain.configStore.current().config, invocationId);

  expect(context.userPrompt).toContain('> bob: the message from before');
  expect(context.userPrompt).not.toMatch(/\[1 [0-9:]+ re:/);
  expect(context.userPrompt).toContain('what about this one?');
  await chain.closeChain();
});
