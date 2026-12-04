/**
 * What a live Discord connection hands to the rest of the process, and what it
 * keeps for itself.
 *
 * Messages, edits and interactions reach the event handler of the instance that
 * produced them, one at a time and in order; a handler failure never costs the
 * connection; and nothing from a stopped or replaced instance is delivered.
 * Guild listings feed the Chat rows (guild and title) but never create a Chat.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { discordGuildOf } from '../../src/store/discord-numbering.ts';
import { chats, discordChatState } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import {
  BOT_USER_ID,
  closeConnectionFixtures,
  DISCORD_TOKEN,
  type ConnectionFixture,
  openConnectionFixture,
  userOf,
} from './connection-fixtures.ts';
import type { DiscordGatewayEvent } from '../../src/adapters/local-monolith/discord/transport.ts';
import type { DiscordEventHandler } from '../../src/adapters/local-monolith/discord/events.ts';

afterEach(closeConnectionFixtures);

const GUILD_ID = '1100000000000000777';
const OTHER_CHANNEL_ID = '1122334455667788991';

/** A dispatch the way the SDK reports it; only the fields the connection reads are present. */
function dispatch(t: string, d: Record<string, unknown>): DiscordGatewayEvent {
  return { kind: 'dispatch', payload: { op: 0, s: 1, t, d } as never };
}

const message = (id: string) => dispatch('MESSAGE_CREATE', { id, channel_id: TEST_DISCORD_CHANNEL_ID });
const guild = (channels: readonly { id: string; name: string }[]) =>
  dispatch('GUILD_CREATE', {
    id: GUILD_ID,
    name: 'Test Guild',
    // Discord always says what kind of channel each one is.
    channels: channels.map((channel) => ({ ...channel, type: 0 })),
  });

function recorder(): { handler: DiscordEventHandler; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    handler: {
      messageCreate: (m) => void calls.push(`create:${m.id}`),
      messageUpdate: (m) => void calls.push(`update:${m.id}`),
      interactionCreate: (i) => void calls.push(`interaction:${i.id}`),
    },
  };
}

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

test('messages, edits and interactions reach the handler of the connected identity, in order', async () => {
  const { handler, calls } = recorder();
  const f = await openConnectionFixture({ createEvents: () => handler });
  await f.manager.start(f.hooks);
  const gateway = f.links[0]?.gateway;

  gateway?.emit(message('1'));
  gateway?.emit(dispatch('MESSAGE_UPDATE', { id: '1' }));
  gateway?.emit(dispatch('INTERACTION_CREATE', { id: '9' }));
  gateway?.emit(message('2'));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(calls).toEqual(['create:1', 'update:1', 'interaction:9', 'create:2']);
  // The handler was built once, for the identity the session reported.
  expect(f.identities).toHaveLength(1);
  expect(f.identities[0]?.id).toBe(BOT_USER_ID);
});

test('event kinds the process does not use are ignored', async () => {
  const { handler, calls } = recorder();
  const f = await openConnectionFixture({ createEvents: () => handler });
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(dispatch('MESSAGE_DELETE', { id: '1' }));
  f.links[0]?.gateway.emit(dispatch('TYPING_START', { channel_id: '1' }));
  f.links[0]?.gateway.emit(dispatch('PRESENCE_UPDATE', {}));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(calls).toEqual([]);
  expect(f.status().status).toBe('connected');
});

test('an asynchronous handler never interleaves: the next event waits for the previous one', async () => {
  const order: string[] = [];
  const f = await openConnectionFixture({
    createEvents: () => ({
      messageCreate: async (m) => {
        order.push(`start:${m.id}`);
        await new Promise((resolve) => setTimeout(resolve, m.id === '1' ? 40 : 1));
        order.push(`end:${m.id}`);
      },
      messageUpdate: () => undefined,
      interactionCreate: () => undefined,
    }),
  });
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(message('1'));
  f.links[0]?.gateway.emit(message('2'));
  await new Promise((resolve) => setTimeout(resolve, 120));

  expect(order).toEqual(['start:1', 'end:1', 'start:2', 'end:2']);
});

test('a handler that throws is logged redacted and costs neither the connection nor the next event', async () => {
  const calls: string[] = [];
  const f = await openConnectionFixture({
    createEvents: () => ({
      messageCreate: (m) => {
        calls.push(m.id);
        if (m.id === '1') {
          throw new Error(`boom with ${DISCORD_TOKEN}`);
        }
      },
      messageUpdate: () => undefined,
      interactionCreate: () => undefined,
    }),
  });
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(message('1'));
  f.links[0]?.gateway.emit(message('2'));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(calls).toEqual(['1', '2']);
  expect(f.logged('discord_event_failed')).toHaveLength(1);
  expect(JSON.stringify(f.logged('discord_event_failed'))).not.toContain(DISCORD_TOKEN);
  expect(f.status().status).toBe('connected');
});

test('nothing from a stopped or replaced instance reaches a handler', async () => {
  const { handler, calls } = recorder();
  const f = await openConnectionFixture({ createEvents: () => handler });
  await f.manager.start(f.hooks);
  // The listener the first session registered, kept past its end like a straggling SDK callback would.
  const stale = f.links[0]?.gateway.listener;
  expect(stale).toBeDefined();

  f.manager.applyToken({ kind: 'token', token: 'rotated-token' });
  await f.manager.whenIdle();
  stale?.(message('from-the-old-bot'));
  f.links[1]?.gateway.emit(message('from-the-new-bot'));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(calls).toEqual(['create:from-the-new-bot']);
  expect(f.identities.map((identity) => identity.id)).toEqual([BOT_USER_ID, userOf('rotated-token').id]);

  f.manager.applyToken({ kind: 'disabled' });
  await f.manager.whenIdle();
  f.links[1]?.gateway.listener?.(message('after-the-stop'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toEqual(['create:from-the-new-bot']);
});

test('a guild listing writes the guild and title of a configured channel that already has a Chat', async () => {
  const f = await openConnectionFixture();
  const chatId = insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(
    guild([
      { id: TEST_DISCORD_CHANNEL_ID, name: 'general' },
      { id: OTHER_CHANNEL_ID, name: 'not-configured' },
    ]),
  );

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');
  expect(discordGuildOf(f.store.orm, chatId)).toBe(BigInt(GUILD_ID));
  // A channel nobody configured is not a Chat, and the listing did not make it one.
  expect(chatRow(f, OTHER_CHANNEL_ID)).toBeUndefined();
  expect(f.store.orm.select().from(discordChatState).all()).toHaveLength(1);
});

test('a guild listing creates no Chat; the title is applied once the Chat exists', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(guild([{ id: TEST_DISCORD_CHANNEL_ID, name: 'general' }]));
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)).toBeUndefined();
  expect(f.store.orm.select().from(discordChatState).all()).toEqual([]);

  // The first message creates the row (ingestion's job); the directory then catches up.
  const chatId = insertChat(f, TEST_DISCORD_CHANNEL_ID);
  f.manager.syncChannels();

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('general');
  expect(discordGuildOf(f.store.orm, chatId)).toBe(BigInt(GUILD_ID));
});

test('a channel added to the configuration after the listing gets its title on the next sync', async () => {
  const f = await openConnectionFixture();
  const second = insertChat(f, OTHER_CHANNEL_ID);
  await f.manager.start(f.hooks);
  f.links[0]?.gateway.emit(
    guild([
      { id: TEST_DISCORD_CHANNEL_ID, name: 'general' },
      { id: OTHER_CHANNEL_ID, name: 'later' },
    ]),
  );
  expect(chatRow(f, OTHER_CHANNEL_ID)?.title).toBeNull();

  const current = f.configStore.current();
  f.configStore.publish({
    config: {
      ...current.config,
      discord: {
        ...current.config.discord,
        chats: [...current.config.discord.chats, { id: OTHER_CHANNEL_ID, instructions: '' }],
      },
    },
    hash: 'with-second-channel',
    models: current.models,
    visionModel: current.visionModel,
  });
  f.manager.syncChannels();

  expect(chatRow(f, OTHER_CHANNEL_ID)?.title).toBe('later');
  expect(discordGuildOf(f.store.orm, second)).toBe(BigInt(GUILD_ID));
});

test('a renamed channel updates its title on the next listing, and a second listing is harmless', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID, 'old-name');
  await f.manager.start(f.hooks);

  f.links[0]?.gateway.emit(guild([{ id: TEST_DISCORD_CHANNEL_ID, name: 'new-name' }]));
  f.links[0]?.gateway.emit(guild([{ id: TEST_DISCORD_CHANNEL_ID, name: 'new-name' }]));

  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('new-name');
  expect(f.store.orm.select().from(discordChatState).all()).toHaveLength(1);
});

test('the channel directory of a replaced token does not leak into the new one', async () => {
  const f = await openConnectionFixture();
  insertChat(f, TEST_DISCORD_CHANNEL_ID);
  await f.manager.start(f.hooks);
  f.links[0]?.gateway.emit(guild([{ id: TEST_DISCORD_CHANNEL_ID, name: 'old-bot-view' }]));
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBe('old-bot-view');

  f.store.orm.update(chats).set({ title: null }).run();
  f.manager.applyToken({ kind: 'token', token: 'rotated-token' });
  await f.manager.whenIdle();
  // The new session has heard of no guild yet, so syncing writes nothing.
  f.manager.syncChannels();
  expect(chatRow(f, TEST_DISCORD_CHANNEL_ID)?.title).toBeNull();
});
