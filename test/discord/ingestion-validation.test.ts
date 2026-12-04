/**
 * What the Discord ingestion edge refuses to believe.
 *
 * A Gateway message is data from outside the process: a payload that does not
 * have the shape the edge reads is ignored and logged without its content (it
 * must not throw from inside the ingestion transaction), a replayed or stale
 * event changes nothing, and only channels Discord itself says are guild text
 * channels become conversations (a configured thread id is not one).
 */
import { afterEach, expect, test } from 'vitest';
import { conversations, messages, senders } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  GUILD_ID,
  MESSAGE_ID,
  numbersOf,
  openChain,
  revisionsOf,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const SECRET_BODY = 'a body that must never reach a log line';

const withFields = (fields: Record<string, unknown>) => ({
  ...discordMessage({ id: MESSAGE_ID(1), content: SECRET_BODY, timestamp: new Date() }),
  ...fields,
});

test.each([
  ['an unparseable timestamp', withFields({ timestamp: 'not a date' })],
  ['no timestamp', withFields({ timestamp: undefined })],
  ['a guild id that is not a number', withFields({ guild_id: 'abc' })],
  ['a numeric channel id', withFields({ channel_id: Number('1122334455667788990') })],
  ['a message id beyond the 64-bit range', withFields({ id: '99999999999999999999' })],
  ['a numeric author id', withFields({ author: { id: 5, username: 'alice' } })],
  ['an author without a name', withFields({ author: { id: ALICE_ID } })],
  ['mentions that are not a list', withFields({ mentions: 'everyone' })],
  ['attachments that are null', withFields({ attachments: null })],
  ['a referenced message without an author', withFields({ referenced_message: { id: MESSAGE_ID(9), content: 'x' } })],
  ['a message type that is not a number', withFields({ type: 'default' })],
  ['an attachment without a size', withFields({ attachments: [{ id: '1', filename: 'a.png' }] })],
])('a message with %s is ignored with a sanitized log and leaves nothing behind', async (_label, payload) => {
  const chain = await openChain();

  await chain.create(payload as never);

  expect(numbersOf(chain)).toEqual([]);
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  expect(chain.store.orm.select().from(conversations).all()).toEqual([]);
  expect(chain.logged('discord_event_failed')).toEqual([]);
  expect(chain.logged('discord_event_malformed')).toEqual([expect.objectContaining({ dispatch: 'MESSAGE_CREATE' })]);
  expect(JSON.stringify(chain.events)).not.toContain(SECRET_BODY);
  expect(chain.status().status).toBe('connected');
  await chain.closeChain();
});

test('an update that is not a whole message (a link preview resolving) is ignored without a log line', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: new Date() }));

  await chain.update({ id: MESSAGE_ID(1), channel_id: CHANNEL_ID, guild_id: GUILD_ID, embeds: [] } as never);
  await chain.update({ ...withFields({ timestamp: undefined }), id: MESSAGE_ID(1), content: undefined } as never);

  expect(revisionsOf(chain, 1n)).toHaveLength(1);
  expect(chain.logged('discord_event_malformed')).toEqual([]);
  await chain.closeChain();
});

test('an update that claims to be a whole message but carries a bad field is malformed', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: new Date() }));

  await chain.update({ ...withFields({ edited_timestamp: 'yesterday-ish' }), content: SECRET_BODY } as never);

  expect(revisionsOf(chain, 1n)).toHaveLength(1);
  expect(chain.logged('discord_event_malformed')).toEqual([expect.objectContaining({ dispatch: 'MESSAGE_UPDATE' })]);
  expect(JSON.stringify(chain.events)).not.toContain(SECRET_BODY);
  await chain.closeChain();
});

test('a valid message for a channel nobody configured is not malformed, just not ours', async () => {
  const chain = await openChain();

  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      channelId: '1122334455667788991',
      content: 'elsewhere',
      timestamp: new Date(),
    }),
  );

  expect(numbersOf(chain)).toEqual([]);
  expect(chain.logged('discord_event_malformed')).toEqual([]);
  await chain.closeChain();
});

const EDIT_A = '2025-01-01T10:00:01.000000+00:00';
const EDIT_B = '2025-01-01T10:00:02.000000+00:00';

test('a replayed older edit never becomes the current revision again, and edits never open a bucket', async () => {
  const chain = await openChain();
  const sent = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'v0', timestamp: sent }));
  const edit = (content: string, editedTimestamp: string) =>
    discordMessage({ id: MESSAGE_ID(1), content, timestamp: sent, editedTimestamp });

  await chain.update(edit('A', EDIT_A));
  await chain.update(edit('B', EDIT_B));
  // An event Discord (or a reconnect) delivers again: A is older than the stored B.
  await chain.update(edit('A', EDIT_A));
  // So is an edit nobody saw before that is older than the latest one.
  await chain.update(edit('older', '2025-01-01T10:00:00.500000+00:00'));
  // And the one that is really newer still lands.
  await chain.update(edit('C', '2025-01-01T10:00:03.000000+00:00'));

  expect(revisionsOf(chain, 1n).map((revision) => revision.text)).toEqual(['v0', 'A', 'B', 'C']);
  const current = chain.store.orm.select({ current: messages.currentRevisionId }).from(messages).get();
  const revisions = revisionsOf(chain, 1n);
  expect(revisions.at(-1)?.text).toBe('C');
  expect(current?.current).toBeDefined();
  await chain.closeChain();
});

test('replaying a known MESSAGE_CREATE changes no sender and no conversation row', async () => {
  const chain = await openChain();
  const sent = new Date();
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'first', author: { globalName: 'Alice' }, timestamp: sent }),
  );
  await chain.create(
    discordMessage({ id: MESSAGE_ID(2), content: 'second', author: { globalName: 'Alice Renamed' }, timestamp: sent }),
  );
  const nameOfAlice = () => chain.store.orm.select({ name: senders.displayName }).from(senders).get()?.name;
  expect(nameOfAlice()).toBe('Alice Renamed');
  const conversationBefore = chain.store.orm.select().from(conversations).all();
  const numbersBefore = numbersOf(chain);

  // An old event comes round again with the name the author had then.
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'first', author: { globalName: 'Alice' }, timestamp: sent }),
  );

  expect(nameOfAlice()).toBe('Alice Renamed');
  expect(chain.store.orm.select().from(conversations).all()).toEqual(conversationBefore);
  expect(numbersOf(chain)).toEqual(numbersBefore);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(2);
  await chain.closeChain();
});

test.each([
  ['a guild text channel', 0, true],
  ['an announcement channel', 5, true],
  ['a public thread', 11, false],
  ['a private thread', 12, false],
  ['an announcement thread', 10, false],
  ['a forum channel', 15, false],
  ['a voice channel', 2, false],
])('a configured channel that Discord says is %s (type %i) is ingested: %s', async (_label, type, ingested) => {
  const chain = await openChain({}, { channels: [{ id: CHANNEL_ID, type }] });

  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: new Date() }));

  expect(numbersOf(chain)).toHaveLength(ingested ? 1 : 0);
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(ingested ? 1 : 0);
  await chain.closeChain();
});

test('a configured channel Discord has not listed yet is not stored, and is once its listing arrives', async () => {
  const chain = await openChain({}, { channels: [] });

  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'too early', timestamp: new Date() }));
  expect(numbersOf(chain)).toEqual([]);

  chain.gateway.emit({
    kind: 'dispatch',
    payload: {
      op: 0,
      s: 100,
      t: 'GUILD_CREATE',
      d: { id: GUILD_ID, name: 'Guild', channels: [{ id: CHANNEL_ID, name: 'general', type: 0 }] },
    } as never,
  });
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'now', timestamp: new Date() }));
  expect(numbersOf(chain)).toHaveLength(1);
  await chain.closeChain();
});

test('a channel that turns into a thread-like type is no longer ingested', async () => {
  const chain = await openChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'one', timestamp: new Date() }));
  expect(numbersOf(chain)).toHaveLength(1);

  chain.gateway.emit({
    kind: 'dispatch',
    payload: {
      op: 0,
      s: 101,
      t: 'CHANNEL_UPDATE',
      d: { id: CHANNEL_ID, guild_id: GUILD_ID, type: 15, name: 'x' },
    } as never,
  });
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'two', timestamp: new Date() }));

  expect(numbersOf(chain)).toHaveLength(1);
  await chain.closeChain();
});
