/**
 * The channel directory of a Gateway session.
 *
 * What the Gateway says about guilds and channels feeds the Chat rows that
 * already exist (guild and title) and tells ingestion what kind of channel an
 * id is. A payload that does not have the documented shape changes nothing and
 * costs the connection nothing; a fresh session starts from an empty directory
 * while a resumed one keeps it; a guild the bot left takes its channels along.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import type { DiscordGatewayEvent } from '../../src/adapters/local-monolith/discord/transport.ts';
import { discordGuildOf } from '../../src/store/discord-numbering.ts';
import { chats, discordChatState } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import {
  closeConnectionFixtures,
  type ConnectionFixture,
  openConnectionFixture,
  userOf,
} from './connection-fixtures.ts';

afterEach(closeConnectionFixtures);

const GUILD_ID = '1100000000000000777';
const OTHER_GUILD_ID = '1100000000000000888';
const OTHER_CHANNEL_ID = '1122334455667788991';

function dispatch(t: string, d: unknown): DiscordGatewayEvent {
  return { kind: 'dispatch', payload: { op: 0, s: 1, t, d } as never };
}

const guild = (channels: unknown[], id: unknown = GUILD_ID) =>
  dispatch('GUILD_CREATE', { id, name: 'Guild', channels });
const channelEvent = (t: string, d: Record<string, unknown>) => dispatch(t, { guild_id: GUILD_ID, type: 0, ...d });

function chatRow(f: ConnectionFixture, channelId: string) {
  return f.store.orm
    .select()
    .from(chats)
    .where(eq(chats.hostChatId, BigInt(channelId)))
    .get();
}

function insertChat(f: ConnectionFixture, channelId: string, title: string | null = null): bigint {
  return f.store.orm
    .insert(chats)
    .values({
      hostKind: 'discord',
      hostChatId: BigInt(channelId),
      canonicalChatId: BigInt(channelId),
      type: 'group',
      title,
      updatedAt: new Date().toISOString(),
    })
    .returning({ id: chats.id })
    .get().id;
}

const text = (id: string, name: string) => ({ id, name, type: 0 });

test.each([
  ['a numeric guild id', guild([text(TEST_DISCORD_CHANNEL_ID, 'general')], Number('1100000000000000777'))],
  [
    'a missing guild id',
    dispatch('GUILD_CREATE', { name: 'Guild', channels: [text(TEST_DISCORD_CHANNEL_ID, 'general')] }),
  ],
  ['a guild id that is not a number', guild([text(TEST_DISCORD_CHANNEL_ID, 'general')], 'not-a-snowflake')],
  ['a guild id beyond the 64-bit range', guild([text(TEST_DISCORD_CHANNEL_ID, 'general')], '99999999999999999999')],
  ['channels that are not a list', dispatch('GUILD_CREATE', { id: GUILD_ID, channels: 'general' })],
  ['no payload at all', dispatch('GUILD_CREATE', null)],
])(
  'a guild listing with %s is ignored without a trace in the rows and without costing the connection',
  async (_label, event) => {
    const f = await openConnectionFixture();
    const chatId = insertChat(f, TEST_DISCORD_CHANNEL_ID);
    await f.manager.start(f.hooks);

    f.links[0]?.gateway.emit(event);
    f.manager.syncChannels();

    expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();
    expect(discordGuildOf(f.store.orm, chatId)).toBeUndefined();
    expect(f.store.orm.select().from(discordChatState).all()).toEqual([]);
    expect(f.logged('discord_payload_ignored')).toHaveLength(1);
    expect(f.logged('discord_channels_failed')).toEqual([]);
    expect(f.status().status).toBe('connected');

    // The next, valid listing is not poisoned by the bad one.
    f.links[0]?.gateway.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));
    expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');
  },
);

test('a channel entry that is malformed is dropped alone and the rest of its guild still counts', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(
    guild([
      { id: Number('1122334455667788990'), name: 'numeric-id', type: 0 },
      text(TEST_DISCORD_CHANNEL_ID, 'general'),
      'junk',
    ]),
  );

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');
  expect(f.logged('discord_payload_ignored')[0]).toMatchObject({ dispatch: 'GUILD_CREATE', channels: 2 });
});

test('a fresh READY drops the guild cache of the previous session; RESUMED keeps it', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;
  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');

  // Resumed: the same session, so the directory is still good.
  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit({ kind: 'resumed' });
  f.manager.syncChannels();
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');

  // A new READY is a new session: nothing the old one said may be applied until the listings come again.
  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit({ kind: 'ready', user: userOf(f.token), applicationId: '1100000000000000099' });
  f.manager.syncChannels();
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();

  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'renamed-while-away')]));
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('renamed-while-away');
});

test('a guild the bot was removed from takes its channels along, one that is only unavailable keeps them', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;
  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));

  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit(dispatch('GUILD_DELETE', { id: GUILD_ID, unavailable: true }));
  f.manager.syncChannels();
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');

  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit(dispatch('GUILD_DELETE', { id: GUILD_ID }));
  f.manager.syncChannels();
  // The bot left: a Chat row for that channel must not keep being decorated from a guild it no longer has.
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();
});

test('a guild listing replaces what an earlier listing of the same guild said, and leaves other guilds alone', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  insertChat(f, OTHER_CHANNEL_ID);
  await f.manager.start(f.hooks);
  const current = f.configStore.current();
  f.configStore.publish({
    config: {
      ...current.config,
      discord: {
        ...current.config.discord,
        chats: [...current.config.discord.chats, { id: OTHER_CHANNEL_ID, instructions: '' }],
      },
    },
    hash: 'two-channels',
    models: current.models,
    visionModel: current.visionModel,
  });
  const gateway = f.links[0]?.gateway;
  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));
  gateway?.emit(guild([text(OTHER_CHANNEL_ID, 'elsewhere')], OTHER_GUILD_ID));

  // The first guild re-lists without the channel: it is gone from the directory, the other guild is not.
  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit(guild([]));
  f.manager.syncChannels();

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();
  expect(chatRow(f, OTHER_CHANNEL_ID)?.title).toBe('elsewhere');
});

test('a renamed channel updates the title of its existing Chat from CHANNEL_UPDATE', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID, 'general');
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;
  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));

  gateway?.emit(channelEvent('CHANNEL_UPDATE', { id: TEST_DISCORD_CHANNEL_ID, name: 'announcements' }));

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('announcements');
});

test('CHANNEL_CREATE and CHANNEL_UPDATE never create a Chat row, configured or not', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;

  gateway?.emit(channelEvent('CHANNEL_CREATE', { id: TEST_DISCORD_CHANNEL_ID, name: 'new-and-configured' }));
  gateway?.emit(channelEvent('CHANNEL_UPDATE', { id: OTHER_CHANNEL_ID, name: 'not-configured' }));

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)).toBeUndefined();
  expect(chatRow(f, OTHER_CHANNEL_ID)).toBeUndefined();
  expect(f.store.orm.select().from(discordChatState).all()).toEqual([]);

  // Once ingestion has made the row, the directory's memory of the new channel applies to it.
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  f.manager.syncChannels();
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('new-and-configured');
});

test.each([
  ['a numeric channel id', { id: Number('1122334455667788990'), name: 'x' }],
  ['no guild', { id: TEST_DISCORD_CHANNEL_ID, name: 'x', guild_id: undefined }],
  ['an id beyond the 64-bit range', { id: '99999999999999999999', name: 'x' }],
])('a channel update with %s is ignored', async (_label, fields) => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID, 'general');
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(channelEvent('CHANNEL_UPDATE', fields));

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');
  expect(f.logged('discord_payload_ignored')).toHaveLength(1);
  expect(f.status().status).toBe('connected');
});

test('a deleted channel is forgotten', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;
  gateway?.emit(guild([text(TEST_DISCORD_CHANNEL_ID, 'general')]));

  f.store.orm.update(chats).set({ title: null }).run();
  gateway?.emit(channelEvent('CHANNEL_DELETE', { id: TEST_DISCORD_CHANNEL_ID }));
  f.manager.syncChannels();

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();
});
