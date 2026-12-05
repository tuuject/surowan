/**
 * What the Discord ingestion edge makes of a message's content: who is heard,
 * how mentions, emoji, stickers and images are stored, which cues the stored
 * fragment gives back and what each cue opens. Real connection, real edge,
 * real store; every assertion lands on rows.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { cuesFromDiscordFragment } from '../../src/platform/discord-fragment.ts';
import { rawFragmentReader } from '../../src/platform/raw-fragments.ts';
import {
  buckets,
  chats,
  discordChatState,
  media,
  messageRevisions,
  messages,
  senders,
} from '../../src/store/schema/index.ts';
import {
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
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

test('an ignored member is heard only when they mention the bot, and never through an edit', async () => {
  const chain = await openChain({
    config: (config) => {
      const [entry] = config.discord.chats;
      if (entry !== undefined) {
        entry.ignored_user_ids = [BOB_ID];
      }
    },
  });
  const bob = { id: BOB_ID, username: 'bob', globalName: 'Bob' };
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'ignored chatter', author: bob }));
  expect(chain.store.orm.select().from(messages).all()).toEqual([]);
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(2),
      content: `<@${BOT_ID}> are you there`,
      author: bob,
      mentions: [{ id: BOT_ID, username: 'bot' }],
    }),
  );
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(1);
  // An edit of an ignored member's message is dropped even when it mentions the bot.
  await chain.update(
    discordMessage({
      id: MESSAGE_ID(2),
      content: `<@${BOT_ID}> still there`,
      author: bob,
      mentions: [{ id: BOT_ID, username: 'bot' }],
      editedTimestamp: '2026-12-04T10:00:00.000000+00:00',
    }),
  );
  expect(revisionsOf(chain, 1n)).toHaveLength(1);
  await chain.closeChain();
});

test('another bot is dropped without a number unless bot messages are processed, and then it never opens a bucket', async () => {
  const dropped = await openChain();
  await dropped.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'beep', author: { id: BOB_ID, username: 'otherbot', bot: true } }),
  );
  await dropped.create(
    discordMessage({
      id: MESSAGE_ID(2),
      content: 'webhook',
      author: { id: BOB_ID, username: 'hook' },
      webhookId: MESSAGE_ID(77),
    }),
  );
  expect(dropped.store.orm.select().from(messages).all()).toEqual([]);
  expect(numbersOf(dropped)).toEqual([]);
  await dropped.closeChain();
  await closeConnectionFixtures();

  const kept = await openChain({
    config: (config) => {
      config.discord.process_bot_messages = true;
    },
  });
  await kept.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'beep', author: { id: BOB_ID, username: 'otherbot', bot: true } }),
  );
  expect(numbersOf(kept)).toEqual([{ no: 1n, id: BigInt(MESSAGE_ID(1)) }]);
  expect(kept.store.orm.select().from(senders).all()[0]).toMatchObject({ isBot: true, hostSenderId: BigInt(BOB_ID) });
  expect(kept.store.orm.select().from(buckets).all()).toEqual([]);
  await kept.closeChain();
});

test('mentions and custom emoji are written out, a sticker is named, and only readable images become media', async () => {
  const chain = await openChain();
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      content: `<@${BOB_ID}> look <a:party:555> <:wave:444> in <#123> @everyone <@999>`,
      nick: 'Ally',
      mentions: [{ id: BOB_ID, username: 'bob', nick: 'Bobby' }],
      attachments: [
        { id: '7001', filename: 'cat.png', contentType: 'image/png', size: 12_345, width: 640, height: 480 },
        { id: '7002', filename: 'anim.gif', contentType: 'image/gif', size: 5_000, width: 10, height: 10 },
        { id: '7003', filename: 'notes.pdf', contentType: 'application/pdf', size: 99_000 },
        { id: '7004', filename: 'huge.jpg', contentType: 'image/jpeg', size: 30 * 1024 * 1024 },
      ],
    }),
  );
  const [revision] = chain.store.orm.select().from(messageRevisions).all();
  // The mention uses the server nickname, emoji lose their ids, everything else stays as written.
  expect(revision).toMatchObject({
    kind: 'photo',
    text: '@Bobby look :party: :wave: in <#123> @everyone <@999>',
    caption: null,
  });
  // The sender is named by the server nickname.
  expect(chain.store.orm.select().from(senders).all()[0]).toMatchObject({ displayName: 'Ally', username: 'alice' });
  // One media row: the PNG, addressed by message coordinates, never by the signed URL.
  const rows = chain.store.orm.select().from(media).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    kind: 'photo',
    fileId: `${CHANNEL_ID}:${MESSAGE_ID(1)}:7001`,
    fileUniqueId: 'discord:7001',
    mimeType: 'image/png',
    fileSize: 12_345n,
    width: 640n,
    height: 480n,
    hostKind: 'discord',
  });
  expect(rows[0]?.telegramJson).not.toContain('cdn.discordapp.com');
  // The raw fragment keeps all four attachments, without their URLs.
  const fragment = JSON.parse(revision?.rawFragmentJson ?? '{}') as { attachments: { id: string }[]; content: string };
  expect(fragment.attachments.map((attachment) => attachment.id)).toEqual(['7001', '7002', '7003', '7004']);
  expect(fragment.content).toContain(`<@${BOB_ID}>`);
  expect(revision?.rawFragmentJson).not.toContain('cdn.discordapp.com');

  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: '', stickers: ['Hello Wave'] }));
  const sticker = chain.store.orm
    .select({ kind: messageRevisions.kind, text: messageRevisions.text })
    .from(messages)
    .innerJoin(messageRevisions, eq(messageRevisions.id, messages.currentRevisionId))
    .where(and(eq(messages.messageNo, 2n)))
    .get();
  expect(sticker).toEqual({ kind: 'text', text: '[sticker: Hello Wave]' });
  expect(chain.store.orm.select().from(media).all()).toHaveLength(1);
  await chain.closeChain();
});

test('the first message of a channel creates its Chat and gives it the title the Gateway listed', async () => {
  const chain = await openChain();
  // The Gateway lists the guild's channels before anyone speaks.
  chain.gateway.emit({
    kind: 'dispatch',
    payload: {
      t: 'GUILD_CREATE',
      op: 0,
      s: 1,
      d: { id: GUILD_ID, channels: [{ id: CHANNEL_ID, name: 'general', type: 0 }] },
    } as never,
  });
  expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'first words' }));
  expect(chain.store.orm.select({ title: chats.title }).from(chats).all()).toEqual([{ title: 'general' }]);
  expect(chain.store.orm.select().from(discordChatState).all()[0]).toMatchObject({ guildId: BigInt(GUILD_ID) });
  await chain.closeChain();
});

test('the Discord fragment reader finds mentions and replies to the bot, and no ask ever', async () => {
  const chain = await openChain();
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      content: `<@${BOT_ID}> hello`,
      mentions: [{ id: BOT_ID, username: 'surowan' }],
    }),
  );
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(2),
      content: 'agreed',
      reference: { messageId: MESSAGE_ID(77) },
      referencedMessage: {
        id: MESSAGE_ID(77),
        content: 'beep',
        author: { id: BOT_ID, username: 'surowan', bot: true },
      },
    }),
  );
  await chain.create(discordMessage({ id: MESSAGE_ID(3), content: 'nothing special' }));
  const reader = rawFragmentReader('discord');
  const bot = { id: BigInt(BOT_ID), username: 'surowan' };
  const fragments = chain.store.orm
    .select({ no: messages.messageNo, fragment: messageRevisions.rawFragmentJson })
    .from(messages)
    .innerJoin(messageRevisions, eq(messageRevisions.id, messages.currentRevisionId))
    .orderBy(messages.messageNo)
    .all();
  expect(fragments.map((row) => reader.cues(row.fragment, bot))).toEqual([
    { mentionsBot: true, repliesToBot: false, asksBot: false, texts: ['@surowan hello'] },
    { mentionsBot: false, repliesToBot: true, asksBot: false, texts: ['agreed'] },
    { mentionsBot: false, repliesToBot: false, asksBot: false, texts: ['nothing special'] },
  ]);
  expect(fragments.map((row) => reader.asks(row.fragment, bot))).toEqual([false, false, false]);
  // A different bot account sees none of it, and a broken fragment degrades to no cues.
  expect(reader.cues(fragments[0]?.fragment, { id: 1n, username: null }).mentionsBot).toBe(false);
  expect(cuesFromDiscordFragment('not json', bot)).toEqual({
    mentionsBot: false,
    repliesToBot: false,
    asksBot: false,
    texts: [],
  });
  expect(cuesFromDiscordFragment(null, bot).mentionsBot).toBe(false);
  expect(reader.body(fragments[0]?.fragment, { text: 'stored', caption: null, mediaCount: 0 })).toEqual({
    text: 'stored',
    caption: null,
  });
  await chain.closeChain();
});

test('a mention starts the typing indicator unless mention typing is switched off', async () => {
  const on = await openChain();
  await on.create(discordMessage({ id: MESSAGE_ID(1), content: 'plain' }));
  expect(on.rest.typing).toEqual([]);
  await on.create(
    discordMessage({ id: MESSAGE_ID(2), content: `<@${BOT_ID}> hi`, mentions: [{ id: BOT_ID, username: 'bot' }] }),
  );
  expect(on.rest.typing).toEqual([CHANNEL_ID]);
  on.host.activity.stopAll();
  await on.closeChain();
  await closeConnectionFixtures();

  const off = await openChain({
    config: (config) => {
      config.discord.mention_typing_enabled = false;
    },
  });
  await off.create(
    discordMessage({ id: MESSAGE_ID(1), content: `<@${BOT_ID}> hi`, mentions: [{ id: BOT_ID, username: 'bot' }] }),
  );
  expect(off.rest.typing).toEqual([]);
  expect(off.store.orm.select().from(buckets).all()).toHaveLength(1);
  await off.closeChain();
});

test('a channel with no scheduled periods is opened only by a keyword, a mention or a reply to the bot', async () => {
  const chain = await openChain({
    config: (config) => {
      config.discord.participation = { active_windows: [], trigger_keywords: ['surowan'] };
    },
  });
  // Plain chatter is stored as history and opens nothing.
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'just talking' }));
  expect(chain.store.orm.select().from(messages).all()).toHaveLength(1);
  expect(chain.store.orm.select().from(buckets).all()).toEqual([]);

  // Each of the three direct cues opens a bucket (the first one does; the rest join it).
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'hey Surowan, you there?' }));
  expect(chain.store.orm.select().from(buckets).all()).toHaveLength(1);
  await chain.closeChain();
  await closeConnectionFixtures();

  const mention = await openChain({
    config: (config) => {
      config.discord.participation = { active_windows: [] };
    },
  });
  await mention.create(discordMessage({ id: MESSAGE_ID(1), content: 'quiet' }));
  expect(mention.store.orm.select().from(buckets).all()).toEqual([]);
  await mention.create(
    discordMessage({ id: MESSAGE_ID(2), content: `<@${BOT_ID}> ping`, mentions: [{ id: BOT_ID, username: 'bot' }] }),
  );
  expect(mention.store.orm.select().from(buckets).all()).toHaveLength(1);
  await mention.closeChain();
  await closeConnectionFixtures();

  const reply = await openChain({
    config: (config) => {
      config.discord.participation = { active_windows: [] };
    },
  });
  await reply.create(
    discordMessage({
      id: MESSAGE_ID(3),
      content: 'agreed',
      reference: { messageId: MESSAGE_ID(77) },
      referencedMessage: { id: MESSAGE_ID(77), content: 'beep', author: { id: BOT_ID, username: 'bot', bot: true } },
    }),
  );
  expect(reply.store.orm.select().from(buckets).all()).toHaveLength(1);
  await reply.closeChain();
});
