/**
 * How the Discord ingestion edge numbers, stores and drops what the Gateway
 * delivers. Every case runs through the real connection (a Gateway dispatch),
 * the real edge and the real store, and asserts rows: which messages exist,
 * what number each got, which revisions and buckets followed.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import {
  bucketMessages,
  buckets,
  chats,
  discordChatState,
  messageRevisions,
  messages,
} from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  BOT_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  MESSAGE_ID,
  numbersOf,
  revisionsOf,
  GUILD_ID,
  openChain,
  OTHER_CHANNEL_ID,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

test('the bot’s own echo is dropped before a number is spent on it', async () => {
  const chain = await openChain();
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'my own words', author: { id: BOT_ID, username: 'bot', bot: true } }),
  );
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  expect(numbersOf(chain)).toEqual([]);

  // The next real message gets number 1: the echo left no hole.
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'a person' }));
  expect(numbersOf(chain)).toEqual([{ no: 1n, id: BigInt(MESSAGE_ID(2)) }]);
  await chain.closeChain();
});

test('a replayed Gateway event stores nothing a second time', async () => {
  const chain = await openChain();
  const message = discordMessage({ id: MESSAGE_ID(1), content: 'once' });
  await chain.create(message);
  await chain.create(message);
  await chain.create(message);
  expect(numbersOf(chain)).toEqual([{ no: 1n, id: BigInt(MESSAGE_ID(1)) }]);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(1);
  expect(revisionsOf(chain, 1n)).toHaveLength(1);
  expect(chain.store.orm.select().from(bucketMessages).all()).toHaveLength(1);
  expect(chain.store.orm.select().from(discordChatState).all()[0]?.nextMessageNo).toBe(2n);
  await chain.closeChain();
});

test('an update that is only an embed resolving makes no revision; a real edit makes exactly one', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'see https://example.test' }));
  const bucketsBefore = chain.store.orm.select().from(buckets).all();

  // The link preview resolves: Discord sends an update with no edit timestamp.
  await chain.update(discordMessage({ id: MESSAGE_ID(1), content: 'see https://example.test', editedTimestamp: null }));
  // Another shape of the same event: a partial payload with only the embeds.
  await chain.update({
    id: MESSAGE_ID(1),
    channel_id: CHANNEL_ID,
    guild_id: GUILD_ID,
    embeds: [{ title: 'Example' }],
  } as never);
  expect(revisionsOf(chain, 1n)).toHaveLength(1);

  // The author edits it.
  const edited = '2026-12-04T10:00:00.000000+00:00';
  await chain.update(discordMessage({ id: MESSAGE_ID(1), content: 'see this instead', editedTimestamp: edited }));
  const revisions = revisionsOf(chain, 1n);
  expect(revisions.map((revision) => [revision.no, revision.text])).toEqual([
    [1n, 'see https://example.test'],
    [2n, 'see this instead'],
  ]);
  // The same edit delivered again, or an embed update that follows it, adds nothing.
  await chain.update(discordMessage({ id: MESSAGE_ID(1), content: 'see this instead', editedTimestamp: edited }));
  expect(revisionsOf(chain, 1n)).toHaveLength(2);
  // The number is unchanged and the edit did not open or grow a bucket.
  expect(numbersOf(chain)).toEqual([{ no: 1n, id: BigInt(MESSAGE_ID(1)) }]);
  expect(chain.store.orm.select().from(buckets).all()).toEqual(bucketsBefore);
  expect(chain.store.orm.select().from(bucketMessages).all()).toHaveLength(1);
  // The current revision is the edit.
  expect(
    chain.store.orm
      .select({ text: messageRevisions.text })
      .from(messages)
      .innerJoin(messageRevisions, eq(messageRevisions.id, messages.currentRevisionId))
      .all(),
  ).toEqual([{ text: 'see this instead' }]);
  await chain.closeChain();
});

test('an edit of a message the process never saw gets a new number and opens no bucket', async () => {
  const chain = await openChain();
  // Someone else's message arrives first, so number 1 is taken.
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'earlier' }));
  const bucketsBefore = chain.store.orm.select().from(buckets).all();

  // A message sent while the process was down is edited now.
  await chain.update(
    discordMessage({
      id: MESSAGE_ID(5),
      content: 'sent while offline, edited now',
      author: { id: BOB_ID, username: 'bob', globalName: 'Bob' },
      editedTimestamp: '2026-12-04T10:00:00.000000+00:00',
    }),
  );
  expect(numbersOf(chain)).toEqual([
    { no: 1n, id: BigInt(MESSAGE_ID(1)) },
    { no: 2n, id: BigInt(MESSAGE_ID(5)) },
  ]);
  expect(revisionsOf(chain, 2n).map((revision) => revision.no)).toEqual([1n]);
  // Stored, but never a trigger: no bucket was opened and nothing was appended.
  expect(chain.store.orm.select().from(buckets).all()).toEqual(bucketsBefore);
  expect(chain.store.orm.select().from(bucketMessages).all()).toHaveLength(1);
  await chain.closeChain();
});

test('only configured channels are stored: a direct message, a thread and another channel are not', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'in a DM', guildId: null }));
  // A thread is a channel of its own, with an id nobody configured.
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'in a thread', channelId: '1122334455667788777' }));
  await chain.create(discordMessage({ id: MESSAGE_ID(3), content: 'elsewhere', channelId: OTHER_CHANNEL_ID }));
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  expect(numbersOf(chain)).toEqual([]);
  await chain.closeChain();
});

test('only plain messages and replies are conversation: a system message is dropped', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: '', type: 7 }));
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'pinned something', type: 6 }));
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  await chain.create(
    discordMessage({ id: MESSAGE_ID(3), content: 'a reply', type: 19, reference: { messageId: MESSAGE_ID(1) } }),
  );
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(1);
  await chain.closeChain();
});

test('a reply maps to the number of its target, and a target the Chat never saw is just no reference', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'the question' }));
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(2),
      content: 'the answer',
      author: { id: BOB_ID, username: 'bob', globalName: 'Bob' },
      reference: { messageId: MESSAGE_ID(1) },
      referencedMessage: { id: MESSAGE_ID(1), content: 'the question', author: { id: ALICE_ID, username: 'alice' } },
    }),
  );
  // A reply to a message from before the process was running.
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(3),
      content: 'late reply',
      reference: { messageId: MESSAGE_ID(900) },
      referencedMessage: { id: MESSAGE_ID(900), content: 'ancient', author: { id: BOB_ID, username: 'bob' } },
    }),
  );
  const rows = chain.store.orm
    .select({
      no: messages.messageNo,
      replyTo: messageRevisions.replyToMessageId,
      snapshot: messageRevisions.replySnapshotJson,
    })
    .from(messages)
    .innerJoin(messageRevisions, eq(messageRevisions.id, messages.currentRevisionId))
    .orderBy(messages.messageNo)
    .all();
  expect(rows[0]).toMatchObject({ no: 1n, replyTo: null, snapshot: null });
  expect(rows[1]?.replyTo).toBe(1n);
  // The snapshot keeps what existing readers need: strings under `sender` and `content`.
  expect(JSON.parse(rows[1]?.snapshot ?? 'null')).toMatchObject({ sender: 'alice', content: 'the question' });
  // No number, no error: the quote alone stays on the row.
  expect(rows[2]?.replyTo).toBeNull();
  expect(JSON.parse(rows[2]?.snapshot ?? 'null')).toMatchObject({ sender: 'bob', content: 'ancient' });
  await chain.closeChain();
});
