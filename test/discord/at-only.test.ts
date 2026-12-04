/**
 * `at_only` on Discord, end to end through the Gateway: the one switch that
 * keeps a channel quiet unless somebody @mentions the bot. It copies Telegram's
 * `ask_only` exactly (a new bucket is 0 seconds long, no attention window is
 * left behind, ordinary messages are stored for history and nothing else); only
 * the message that counts as the explicit trigger differs.
 *
 * Every assertion lands on stored rows: the bucket row and its timing, the
 * stored messages, and the attention table.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { toInboundMessage } from '../../src/ingress/discord-ingestion/messages.ts';
import { InboundIntake } from '../../src/ingress/intake/index.ts';
import { allocateDiscordMessageNo } from '../../src/store/discord-numbering.ts';
import { bucketMessages, buckets, chats, conversationAttention, messages } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  BOT_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  OTHER_CHANNEL_ID,
  openChain,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const BOT_MENTION = { id: BOT_ID, username: 'bot' };
const id = (n: number): string => (1_200_000_000_000_000_000n + BigInt(n)).toString();

const bucketRows = (chain: Awaited<ReturnType<typeof openChain>>) => chain.store.orm.select().from(buckets).all();

test('only an @mention of the bot opens a bucket, and that bucket is 0 seconds long', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
    },
  });
  const plain = new Date();
  await chain.create(discordMessage({ id: id(1), content: 'just talking', timestamp: plain }));
  await chain.create(discordMessage({ id: id(2), content: 'more talking', author: { id: BOB_ID, username: 'bob' } }));

  // Stored for history, but nothing opened.
  expect(chain.store.orm.select({ no: messages.messageNo }).from(messages).orderBy(messages.messageNo).all()).toEqual([
    { no: 1n },
    { no: 2n },
  ]);
  expect(bucketRows(chain)).toEqual([]);

  await chain.create(discordMessage({ id: id(3), content: `<@${BOT_ID}> are you there`, mentions: [BOT_MENTION] }));
  const [bucket] = bucketRows(chain);
  expect(bucketRows(chain)).toHaveLength(1);
  // Telegram's `ask_only` shape: a bucket that is due the moment it opens.
  expect(bucket).toMatchObject({ state: 'collecting', windowSeconds: 0n, maxSeconds: 0n, bumpSeconds: 0n });
  expect(Date.parse(bucket?.deadlineAt ?? '')).toBe(Date.parse(bucket?.firstReceivedAt ?? 'x'));
  // No attention window: the next ordinary message is quiet again.
  expect(chain.store.orm.select().from(conversationAttention).all()).toEqual([]);
  await chain.create(discordMessage({ id: id(4), content: 'and after that' }));
  expect(bucketRows(chain)).toHaveLength(1);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(4);

  // The bucket is due at once: no window to wait out.
  expect(chain.due(new Date(), 1_000)).toHaveLength(1);
});

test('a reply without a ping does not open a bucket, a reply with a ping does', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
    },
  });
  // A message of the bot's own that the members reply to (Discord names its author in the reply).
  const botMessage = { id: id(900), content: 'a bot message', author: { id: BOT_ID, username: 'bot' } };

  await chain.create(
    discordMessage({
      id: id(2),
      content: 'replying quietly',
      reference: { messageId: botMessage.id },
      referencedMessage: botMessage,
    }),
  );
  expect(bucketRows(chain)).toEqual([]);

  await chain.create(
    discordMessage({
      id: id(3),
      content: `<@${BOT_ID}> replying loudly`,
      mentions: [BOT_MENTION],
      reference: { messageId: botMessage.id },
      referencedMessage: botMessage,
    }),
  );
  expect(bucketRows(chain)).toHaveLength(1);
});

test('@everyone and a plain text "@bot" are not mentions of the bot', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
    },
  });
  await chain.create(discordMessage({ id: id(1), content: '@everyone look at this' }));
  await chain.create(discordMessage({ id: id(2), content: '@bot are you there' }));
  await chain.create(
    discordMessage({
      id: id(3),
      content: `<@${ALICE_ID}> not the bot`,
      mentions: [{ id: ALICE_ID, username: 'alice' }],
    }),
  );
  expect(bucketRows(chain)).toEqual([]);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(3);
});

test('a member the channel ignores still gets through by mentioning the bot', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
      const channel = config.discord.chats[0];
      if (channel === undefined) {
        throw new Error('the fixture has a channel');
      }
      channel.ignored_user_ids = [ALICE_ID];
    },
  });
  await chain.create(discordMessage({ id: id(1), content: 'ignored chatter' }));
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);

  await chain.create(discordMessage({ id: id(2), content: `<@${BOT_ID}> help`, mentions: [BOT_MENTION] }));
  expect(chain.store.orm.select({ no: messages.messageNo }).from(messages).all()).toEqual([{ no: 1n }]);
  expect(bucketRows(chain)).toHaveLength(1);
});

test('a channel overrides the section default, and an unset channel follows it', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
      config.discord.chats = [
        ...config.discord.chats.map((entry) => ({ ...entry, participation: { at_only: false } })),
        { id: OTHER_CHANNEL_ID },
      ];
    },
  });
  // The first channel opted out of `at_only`: an ordinary bucket with the section's window.
  await chain.create(discordMessage({ id: id(1), content: 'plain, ordinary window' }));
  expect(bucketRows(chain)).toEqual([expect.objectContaining({ windowSeconds: 15n })]);
  // The second inherits `at_only`: a plain message stores and opens nothing.
  await chain.create(discordMessage({ id: id(2), channelId: OTHER_CHANNEL_ID, content: 'plain, quiet channel' }));
  expect(bucketRows(chain)).toHaveLength(1);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(2);
  expect(CHANNEL_ID).not.toBe(OTHER_CHANNEL_ID);
});

test('a catch-up pass over an at_only channel queues the @mention and leaves ordinary backlog as history', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { at_only: true };
    },
  });
  // The first live message only creates the Chat; the backlog below is what a pass would find.
  await chain.create(discordMessage({ id: id(1), content: 'live chatter' }));
  const [chat] = chain.store.orm.select().from(chats).all();
  if (chat === undefined) {
    throw new Error('the live message did not create the Chat');
  }
  const startedAt = new Date(Date.now() - 60_000);
  const intake = new InboundIntake(chain.store, chain.configStore, BigInt(BOT_ID));
  const backlog = [
    discordMessage({ id: id(2), content: 'backlog chatter' }),
    discordMessage({ id: id(3), content: `<@${BOT_ID}> backlog mention`, mentions: [BOT_MENTION] }),
    discordMessage({ id: id(4), content: 'more backlog chatter' }),
  ];
  for (const message of backlog) {
    const numbered = allocateDiscordMessageNo(chain.store.orm, chat.id, BigInt(message.id));
    intake.ingestCatchUp(
      toInboundMessage(message, {
        bot: { id: BOT_ID },
        internalChatId: chat.id,
        hostChatId: BigInt(CHANNEL_ID),
        messageNo: numbered.messageNo,
        replyToMessageNo: undefined,
        replyToBotMessage: false,
        receivedAt: new Date(),
        edited: false,
        ignoredUserIds: new Set(),
      }),
    );
  }
  expect(bucketRows(chain)).toEqual([]);

  const queued = chain.core.scheduler.finishRuntimeCatchUp('discord', startedAt, new Date());
  expect(queued).toHaveLength(1);
  const [bucket] = bucketRows(chain);
  expect(bucket).toMatchObject({ kind: 'startup_catch_up', state: 'queued' });
  // Only the mention is "new"; the rest of the backlog stays history.
  const inBucket = chain.store.orm
    .select({ no: messages.messageNo })
    .from(bucketMessages)
    .innerJoin(messages, eq(messages.id, bucketMessages.messageId))
    .all();
  expect(inBucket).toEqual([{ no: 3n }]);
});
