/**
 * The Discord main chain, end to end: a Gateway event enters the connection,
 * `DiscordIngestion` numbers and stores it, the bucket settles into an
 * invocation, the faux model calls `send`, and the REST request leaves with the
 * numbers, rows and audit records a Telegram message would also have left.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { DISCORD_SNAPSHOT_FORMAT } from '../../src/platform/host-profile.ts';
import {
  buckets,
  chats,
  discordChatState,
  discordMessageNumbers,
  hostSends,
  invocationMessages,
  invocations,
  messageRevisions,
  messages,
  senders,
  toolCalls,
} from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  BOT_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  OTHER_CHANNEL_ID,
  openChain,
  sendCall,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const FIRST = '1200000000000000001';
const SECOND = '1200000000000000002';

test('a Gateway message becomes a numbered row, a bucket, an invocation, a REST request and audited rows', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(discordMessage({ id: FIRST, content: 'hello bot', timestamp: received }));

  // Stored: the Snowflake maps to number 1, and the sender keeps a user id above 2^53 exactly.
  const [chat] = chain.store.orm.select().from(chats).all();
  expect(chat).toMatchObject({ hostKind: 'discord', hostChatId: BigInt(CHANNEL_ID), type: 'group' });
  expect(chain.store.orm.select().from(discordChatState).all()).toEqual([
    expect.objectContaining({ chatId: chat?.id, guildId: BigInt('1100000000000000001'), nextMessageNo: 2n }),
  ]);
  expect(chain.store.orm.select().from(discordMessageNumbers).all()).toEqual([
    { chatId: chat?.id, messageNo: 1n, discordMessageId: BigInt(FIRST) },
  ]);
  const [alice] = chain.store.orm.select().from(senders).all();
  expect(alice).toMatchObject({
    hostKind: 'discord',
    hostSenderType: 'user',
    hostSenderId: BigInt(ALICE_ID),
    displayName: 'Alice',
    username: 'alice',
    isBot: false,
  });
  expect(chain.store.orm.select().from(buckets).all()).toEqual([expect.objectContaining({ state: 'collecting' })]);

  const [invocationId] = chain.due(received);
  expect(invocationId).toBeDefined();
  if (invocationId === undefined) {
    throw new Error('the bucket did not become an invocation');
  }
  // The frozen snapshot carries Discord's own format, never the column default.
  expect(chain.store.orm.select({ format: invocationMessages.snapshotFormat }).from(invocationMessages).all()).toEqual([
    { format: DISCORD_SNAPSHOT_FORMAT },
  ]);

  const outcome = await chain.run(invocationId, [sendCall({ text: 'hi there', reply_to_message_id: '1' }), finish()]);
  expect(outcome).toEqual({ state: 'completed', reason: 'completed' });

  // The wire: one request, to the channel, replying to Alice's Snowflake, pinging only her.
  expect(chain.rest.sent).toHaveLength(1);
  expect(chain.rest.sent[0]).toMatchObject({
    channelId: CHANNEL_ID,
    body: {
      content: 'hi there',
      allowed_mentions: { parse: [], replied_user: true },
      message_reference: { message_id: FIRST, fail_if_not_exists: false },
    },
  });

  // The bot's own message took the next number and is mapped to the Snowflake Discord assigned.
  const sentSnowflake = chain.rest.snowflakeOfSent(1);
  expect(chain.store.orm.select().from(discordMessageNumbers).orderBy(discordMessageNumbers.messageNo).all()).toEqual([
    { chatId: chat?.id, messageNo: 1n, discordMessageId: BigInt(FIRST) },
    { chatId: chat?.id, messageNo: 2n, discordMessageId: BigInt(sentSnowflake) },
  ]);
  const stored = chain.store.orm.select().from(messages).orderBy(messages.messageNo).all();
  expect(stored.map((row) => [row.messageNo, row.sentByBot, row.hostKind])).toEqual([
    [1n, false, 'discord'],
    [2n, true, 'discord'],
  ]);
  const [botSender] = chain.store.orm.select().from(senders).where(eq(senders.isBot, true)).all();
  expect(botSender).toMatchObject({ hostKind: 'discord', hostSenderId: BigInt(BOT_ID), displayName: 'Surowan' });
  const outgoing = chain.store.orm
    .select({ text: messageRevisions.text, replyTo: messageRevisions.replyToMessageId })
    .from(messageRevisions)
    .innerJoin(messages, eq(messages.id, messageRevisions.messageId))
    .where(eq(messages.messageNo, 2n))
    .all();
  expect(outgoing).toEqual([{ text: 'hi there', replyTo: 1n }]);

  // The audit: the host send finished with the sequence number, the tool call reports it.
  const [send] = chain.store.orm.select().from(hostSends).all();
  expect(send).toMatchObject({ kind: 'text', state: 'success', messageNo: 2n, errorCode: null });
  expect(chain.store.orm.select().from(toolCalls).where(eq(toolCalls.toolName, 'send')).all()).toEqual([
    expect.objectContaining({ state: 'success', resultText: 'message_id=2', sideEffect: true }),
  ]);
  expect(chain.store.orm.select().from(invocations).all()).toEqual([expect.objectContaining({ sendsUsed: 1n })]);
  await chain.closeChain();
});

test('inbound and outbound messages of one channel share one contiguous, unique numbering', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(discordMessage({ id: FIRST, content: 'first', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  // The model replies twice; a person speaks between the two replies.
  await chain.run(invocationId, [
    sendCall({ text: 'reply one' }),
    async () => {
      await chain.create(
        discordMessage({
          id: SECOND,
          content: 'between',
          author: { id: BOB_ID, username: 'bob', globalName: 'Bob' },
          timestamp: new Date(),
        }),
      );
      return sendCall({ text: 'reply two' });
    },
    finish(),
  ] as never);

  const numbers = chain.store.orm
    .select({ no: discordMessageNumbers.messageNo, id: discordMessageNumbers.discordMessageId })
    .from(discordMessageNumbers)
    .orderBy(discordMessageNumbers.messageNo)
    .all();
  // 1 Alice, 2 the first reply, 3 Bob, 4 the second reply: no gap, no repeat.
  expect(numbers.map((row) => row.no)).toEqual([1n, 2n, 3n, 4n]);
  expect(new Set(numbers.map((row) => row.id)).size).toBe(4);
  expect(chain.store.orm.select({ no: messages.messageNo }).from(messages).orderBy(messages.messageNo).all()).toEqual([
    { no: 1n },
    { no: 2n },
    { no: 3n },
    { no: 4n },
  ]);
  expect(chain.store.orm.select().from(discordChatState).all()[0]?.nextMessageNo).toBe(5n);
  await chain.closeChain();
});

test('a message of a channel that is not configured is not stored, and a configured one added later is', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: FIRST, channelId: OTHER_CHANNEL_ID, content: 'not here' }));
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  expect(chain.store.orm.select().from(discordMessageNumbers).all()).toEqual([]);

  // A hot configuration publish adds the channel; the next message is received end to end.
  const current = chain.configStore.current();
  const added = structuredClone(current.config);
  added.discord.chats = [...added.discord.chats, { id: OTHER_CHANNEL_ID, instructions: '' }];
  chain.configStore.publish({ ...current, config: added });
  const received = new Date();
  await chain.create(
    discordMessage({ id: SECOND, channelId: OTHER_CHANNEL_ID, content: 'now it is', timestamp: received }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the hot-added channel did not open a bucket');
  }
  await chain.run(invocationId, [sendCall({ text: 'welcome' }), finish()]);
  expect(chain.rest.sent.map((request) => request.channelId)).toEqual([OTHER_CHANNEL_ID]);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(2);
  await chain.closeChain();
});
