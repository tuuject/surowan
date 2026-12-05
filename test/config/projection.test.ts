/**
 * IMH-04 behavior tests for the configuration projection and the A8 identity
 * split: a room never sees a Telegram chat entry's settings — even when its
 * internal chat id numerically equals a configured Telegram chat id — and a
 * migrated group keeps resolving the entry authored for its predecessor.
 */
import { describe, expect, test } from 'vitest';
import {
  allConfiguredChats,
  configuredChats,
  hostIntakeSettings,
  mapConfiguredChats,
  type RawConfig,
  resolveChatConfig,
  storedChatsForConfig,
} from '../../src/platform/config/index.ts';
import { resolveBucketTiming } from '../../src/platform/config/resolve.ts';
import { resolveDecisionGate } from '../../src/platform/decision-gate.ts';
import { invocationGateKey, resolveInvocationPolicy } from '../../src/platform/invocation-policy.ts';
import { modelsForChats } from '../../src/platform/providers.ts';
import { chatMigrations, chats } from '../../src/store/schema/index.ts';
import { openTestStore, seedPlaygroundConversation, seedTelegramConversation } from '../im/fixtures.ts';

const OLD_CHAT = -100_111_222_333;
const NEW_CHAT = -100_444_555_666;

function configWith(
  telegramChats: { id: number; [key: string]: unknown }[],
  discordChats: { id: string; [key: string]: unknown }[] = [],
): RawConfig {
  return {
    telegram: { chats: telegramChats },
    discord: { chats: discordChats },
    timezone: 'UTC',
    agent: { provider: 'agent-provider', model: 'agent-model' },
  } as unknown as RawConfig;
}

/** A Snowflake past 2^53, so any conversion through a number is visible. */
const DISCORD_CHANNEL = '1122334455667788990';
const DISCORD_USER = '987654321098765432';

describe('resolveChatConfig', () => {
  test('a migrated group resolves the entry authored for its predecessor id', async () => {
    const { store } = await openTestStore();
    store.orm
      .insert(chatMigrations)
      .values({ oldChatId: BigInt(OLD_CHAT), newChatId: BigInt(NEW_CHAT), receivedAt: '2025-01-01T00:00:00.000Z' })
      .run();
    const config = configWith([{ id: OLD_CHAT, provider: 'chat-provider', model: 'chat-model' }]);
    // The bot must not go silent after a group migration: the new id finds
    // the predecessor's entry.
    expect(resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: BigInt(NEW_CHAT) })?.id).toBe(
      OLD_CHAT,
    );
    expect(resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: BigInt(OLD_CHAT) })?.id).toBe(
      OLD_CHAT,
    );
  });

  test('a resolved Chat entry carries its decision_gate override', async () => {
    const { store } = await openTestStore();
    const config = configWith([{ id: OLD_CHAT, decision_gate: { threshold: 0.9, mode: 'enforce' } }]);
    const entry = resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: BigInt(OLD_CHAT) });
    // The override travels on the resolved entry, exactly like proactive_reply,
    // so the gate resolves its settings from the object it already has.
    expect(entry?.decision_gate).toEqual({ threshold: 0.9, mode: 'enforce' });
    const settings = resolveDecisionGate({}, entry);
    expect(settings.threshold).toBe(0.9);
    expect(settings.mode).toBe('enforce');
    expect(settings.enabled).toBe(false);
  });

  test('a room never resolves a Telegram chat entry, even on a colliding id', async () => {
    const { store } = await openTestStore();
    const config = configWith([{ id: 7, provider: 'chat-provider', model: 'chat-model' }]);
    expect(resolveChatConfig(config, store.orm, { hostKind: 'playground', hostChatId: null })).toBeUndefined();
    // A room whose internal chat id equals a configured Telegram chat id
    // still resolves nothing: the entry belongs to Telegram, not to the room.
    expect(resolveChatConfig(config, store.orm, { hostKind: 'playground', hostChatId: 7n })).toBeUndefined();
    // A Telegram chat missing from the file is unconfigured by definition.
    expect(resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: 999n })).toBeUndefined();
  });
});

describe('configured chat enumeration', () => {
  test('configuredChats scopes entries to their host; a room host has none', () => {
    const config = configWith([{ id: 1 }, { id: 2 }]);
    expect(configuredChats(config, 'telegram').map((chat) => chat.id)).toEqual([1, 2]);
    expect(configuredChats(config, 'playground')).toEqual([]);
    expect(allConfiguredChats(config).map((entry) => [entry.host, entry.chat.id])).toEqual([
      ['telegram', 1],
      ['telegram', 2],
    ]);
  });

  test('mapConfiguredChats rewrites only chat entries and shares every other field', () => {
    const config = configWith([{ id: 1 }, { id: 2 }]);
    const next = mapConfiguredChats(config, (chat) => ({ ...chat, model: 'switched' }));
    expect(next.telegram.chats.map((chat) => chat.model)).toEqual(['switched', 'switched']);
    expect(next.agent).toBe(config.agent);
    expect(next.timezone).toBe('UTC');
    expect(config.telegram.chats[0]?.model).toBeUndefined();
  });
});

describe('hostIntakeSettings', () => {
  test('telegram reads its own section; a room gets neutral values', () => {
    const config = {
      telegram: {
        chats: [],
        process_bot_messages: true,
        admins: [42],
        participation: { ask_only: true },
        proactive_reply: { enabled: true },
        decision_gate: { enabled: true, mode: 'enforce' },
      },
      timezone: 'UTC',
      agent: { provider: 'agent-provider', model: 'agent-model' },
    } as unknown as RawConfig;
    const telegram = hostIntakeSettings(config, 'telegram');
    expect(telegram.process_bot_messages).toBe(true);
    expect(telegram.admins).toEqual([42n]);
    expect(telegram.participation?.ask_only).toBe(true);
    expect(telegram.proactive_reply?.enabled).toBe(true);
    expect(telegram.decision_gate?.enabled).toBe(true);
    expect(telegram.decision_gate?.mode).toBe('enforce');
    const room = hostIntakeSettings(config, 'playground');
    expect(room.process_bot_messages).toBe(false);
    expect(room.admins).toEqual([]);
    expect(room.participation).toBeUndefined();
    expect(room.proactive_reply).toBeUndefined();
    // A room never runs the entry gate: its batches are released explicitly.
    expect(room.decision_gate).toBeUndefined();
  });

  test('discord reads its own section: exact admin ids, its own timing, and no Telegram-only settings', () => {
    const config = {
      telegram: {
        chats: [],
        process_bot_messages: false,
        bucket_window_seconds: 10,
        mention_typing_enabled: false,
        sticker_trigger_enabled: true,
        admins: [42],
        participation: { ask_only: true },
        proactive_reply: { enabled: true },
        decision_gate: { enabled: true },
      },
      discord: {
        chats: [],
        process_bot_messages: true,
        bucket_window_seconds: 30,
        bucket_max_seconds: 60,
        bucket_bump_seconds: 5,
        mention_typing_enabled: true,
        admins: [DISCORD_USER],
        participation: { at_only: true },
      },
      timezone: 'UTC',
      agent: { provider: 'agent-provider', model: 'agent-model' },
    } as unknown as RawConfig;
    const discord = hostIntakeSettings(config, 'discord');
    expect(discord.process_bot_messages).toBe(true);
    expect(discord.mention_typing_enabled).toBe(true);
    expect(discord.admins).toEqual([987654321098765432n]);
    expect(discord.participation).toEqual({ at_only: true });
    expect(discord.bucketTiming).toEqual({ windowSeconds: 30, maxSeconds: 60, bumpSeconds: 5 });
    // The Telegram-only settings are absent rather than inherited from Telegram's section.
    expect(discord.sticker_trigger_enabled).toBeUndefined();
    expect(discord.proactive_reply).toBeUndefined();
    expect(discord.decision_gate).toBeUndefined();
    // And the other way: Telegram never sees a Discord setting.
    const telegram = hostIntakeSettings(config, 'telegram');
    expect(telegram.process_bot_messages).toBe(false);
    expect(telegram.admins).toEqual([42n]);
    expect(telegram.participation).toEqual({ ask_only: true });
    expect(telegram.bucketTiming).toEqual({ windowSeconds: 10, maxSeconds: 10, bumpSeconds: 0 });
  });

  test('a section with no admins lists none', () => {
    const config = {
      telegram: { chats: [], bucket_window_seconds: 10 },
      discord: { chats: [], bucket_window_seconds: 15 },
    } as unknown as RawConfig;
    expect(hostIntakeSettings(config, 'discord').admins).toEqual([]);
    expect(hostIntakeSettings(config, 'telegram').admins).toEqual([]);
  });

  test('bucket timing is resolved per host from the host’s own section', () => {
    const config = {
      telegram: { bucket_window_seconds: 10 },
      discord: { bucket_window_seconds: 30, bucket_bump_seconds: 4 },
    };
    expect(resolveBucketTiming(config, 'telegram')).toEqual({ windowSeconds: 10, maxSeconds: 10, bumpSeconds: 0 });
    // bucket_max_seconds follows the window when omitted, exactly like Telegram's.
    expect(resolveBucketTiming(config, 'discord')).toEqual({ windowSeconds: 30, maxSeconds: 30, bumpSeconds: 4 });
    expect(resolveBucketTiming(config, 'playground')).toEqual({ windowSeconds: 0, maxSeconds: 0, bumpSeconds: 0 });
  });
});

describe('discord configured chats', () => {
  test('entries enumerate per host, tagged with their owner, ids as the file writes them', () => {
    const config = configWith([{ id: 1 }], [{ id: DISCORD_CHANNEL }, { id: '1122334455667788991' }]);
    expect(configuredChats(config, 'discord').map((chat) => chat.id)).toEqual([DISCORD_CHANNEL, '1122334455667788991']);
    expect(configuredChats(config, 'telegram').map((chat) => chat.id)).toEqual([1]);
    expect(allConfiguredChats(config).map((entry) => [entry.host, entry.chat.id])).toEqual([
      ['telegram', 1],
      ['discord', DISCORD_CHANNEL],
      ['discord', '1122334455667788991'],
    ]);
  });

  test('mapConfiguredChats rewrites each host’s entries in place and tells the callback which host it is on', () => {
    const config = configWith([{ id: 1 }], [{ id: DISCORD_CHANNEL }]);
    const seen: string[] = [];
    const next = mapConfiguredChats(config, (chat, host) => {
      seen.push(`${host}:${chat.id}`);
      return { ...chat, model: `${host}-model` };
    });
    expect(seen).toEqual(['telegram:1', `discord:${DISCORD_CHANNEL}`]);
    expect(next.telegram.chats[0]?.model).toBe('telegram-model');
    expect(next.discord.chats[0]).toMatchObject({ id: DISCORD_CHANNEL, model: 'discord-model' });
    // Only chat entries change; the rest of both sections is shared.
    expect(next.agent).toBe(config.agent);
    expect(config.discord.chats[0]?.model).toBeUndefined();
  });

  test('resolution is by host and exact id: equal numbers on two hosts never share an entry', async () => {
    const { store } = await openTestStore();
    // Telegram chat 7 and Discord channel "7" are the same number to a bigint
    // comparison; only the host tells them apart.
    const config = configWith(
      [{ id: 7, model: 'telegram-model', instructions: 'telegram entry' }],
      [{ id: '7', model: 'discord-model', instructions: 'discord entry' }],
    );
    expect(resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: 7n })).toMatchObject({
      model: 'telegram-model',
      instructions: 'telegram entry',
    });
    expect(resolveChatConfig(config, store.orm, { hostKind: 'discord', hostChatId: 7n })).toMatchObject({
      model: 'discord-model',
      instructions: 'discord entry',
    });
    // A channel only one host lists resolves on that host alone.
    const telegramOnly = configWith([{ id: 8 }], [{ id: '9' }]);
    expect(resolveChatConfig(telegramOnly, store.orm, { hostKind: 'discord', hostChatId: 8n })).toBeUndefined();
    expect(resolveChatConfig(telegramOnly, store.orm, { hostKind: 'telegram', hostChatId: 9n })).toBeUndefined();
    expect(resolveChatConfig(telegramOnly, store.orm, { hostKind: 'discord', hostChatId: null })).toBeUndefined();
  });

  test('a Snowflake past 2^53 resolves exactly, and its float neighbour does not', async () => {
    const { store } = await openTestStore();
    const config = configWith([], [{ id: DISCORD_CHANNEL, model: 'm' }]);
    expect(resolveChatConfig(config, store.orm, { hostKind: 'discord', hostChatId: 1122334455667788990n })?.model).toBe(
      'm',
    );
    // 1122334455667788800 is what the literal would have become as a JS number.
    expect(
      resolveChatConfig(config, store.orm, { hostKind: 'discord', hostChatId: 1122334455667788800n }),
    ).toBeUndefined();
  });

  test('a Telegram migration never redirects a Discord channel', async () => {
    const { store } = await openTestStore();
    store.orm
      .insert(chatMigrations)
      .values({ oldChatId: 7n, newChatId: 8n, receivedAt: '2025-01-01T00:00:00.000Z' })
      .run();
    const config = configWith([{ id: 7, model: 'telegram-model' }], [{ id: '7', model: 'discord-model' }]);
    // Telegram's new id follows the alias to the predecessor's entry...
    expect(resolveChatConfig(config, store.orm, { hostKind: 'telegram', hostChatId: 8n })?.model).toBe(
      'telegram-model',
    );
    // ...a Discord channel 8 is just an unlisted channel.
    expect(resolveChatConfig(config, store.orm, { hostKind: 'discord', hostChatId: 8n })).toBeUndefined();
  });

  test('stored rows resolve per host, so equal native ids never mix', async () => {
    const { store } = await openTestStore();
    const now = '2025-01-01T00:00:00.000Z';
    store.orm
      .insert(chats)
      .values([
        { id: 1n, hostKind: 'telegram', hostChatId: 77n, canonicalChatId: 77n, type: 'supergroup', updatedAt: now },
        { id: 2n, hostKind: 'discord', hostChatId: 77n, canonicalChatId: null, type: 'group', updatedAt: now },
        {
          id: 3n,
          hostKind: 'discord',
          hostChatId: 1122334455667788990n,
          canonicalChatId: null,
          type: 'group',
          updatedAt: now,
        },
      ])
      .run();
    expect(storedChatsForConfig(store, 'discord', 77n)).toEqual([{ id: 2n, hostChatId: 77n }]);
    expect(storedChatsForConfig(store, 'telegram', 77n)).toEqual([{ id: 1n, hostChatId: 77n }]);
    expect(storedChatsForConfig(store, 'discord', 1122334455667788990n)).toEqual([
      { id: 3n, hostChatId: 1122334455667788990n },
    ]);
    expect(storedChatsForConfig(store, 'discord', 1122334455667788800n)).toEqual([]);
    expect(storedChatsForConfig(store, 'playground', 77n)).toEqual([]);
  });
});

describe('invocation scope identity', () => {
  test('a room policy uses the global agent even when its chat id collides with a configured chat', async () => {
    const { store } = await openTestStore();
    // Seed a room whose internal chat id numerically equals a configured
    // Telegram chat id — the collision the split exists to defuse. The
    // Telegram row itself keeps a different internal id; only its native id
    // matches the file entry.
    const telegram = seedTelegramConversation(store, { chatId: 8n, telegramChatId: 9n });
    const room = seedPlaygroundConversation(store, { chatId: 9n, conversationId: 90n });
    const config = configWith([
      { id: 9, provider: 'chat-provider', model: 'chat-model', instructions: 'telegram only' },
    ]);
    const policy = resolveInvocationPolicy(config, store.orm, {
      hostKind: 'playground',
      chatId: room.chatId,
      hostChatId: null,
      chatType: 'group',
    });
    expect(policy.agent).toEqual({ provider: 'agent-provider', model: 'agent-model' });
    expect(policy.instructions).toBe('');
    expect(policy.gateKey).toBe('playground:9');
    const telegramPolicy = resolveInvocationPolicy(config, store.orm, {
      hostKind: 'telegram',
      chatId: telegram.chatId,
      hostChatId: 9n,
      chatType: 'supergroup',
    });
    expect(telegramPolicy.agent).toEqual({ provider: 'chat-provider', model: 'chat-model' });
    expect(telegramPolicy.instructions).toBe('telegram only');
    expect(telegramPolicy.gateKey).toBe('telegram:9');
  });

  test('an unconfigured Telegram chat cannot resolve a policy at all', async () => {
    const { store } = await openTestStore();
    const config = configWith([{ id: 1 }]);
    expect(() =>
      resolveInvocationPolicy(config, store.orm, {
        hostKind: 'telegram',
        chatId: 1n,
        hostChatId: 999n,
        chatType: 'supergroup',
      }),
    ).toThrow(/no longer configured/);
  });

  test('the gate key is host-prefixed so equal ids on two hosts never share a gate', () => {
    expect(invocationGateKey('telegram', 9n)).toBe('telegram:9');
    expect(invocationGateKey('playground', 9n)).toBe('playground:9');
    expect(invocationGateKey('discord', 9n)).toBe('discord:9');
  });
});

describe('modelsForChats', () => {
  test('chat-scoped model selection never leaks across hosts', () => {
    const config = configWith([{ id: 9, provider: 'agent-provider', model: 'chat-model', thinking_level: 'low' }]);
    const models = [
      { provider: 'agent-provider', id: 'agent-model' },
      { provider: 'agent-provider', id: 'chat-model' },
    ] as unknown as Parameters<typeof modelsForChats>[1];
    expect(modelsForChats(config, models, [9], 'telegram').map((model) => model.id)).toEqual(['chat-model']);
    // A room has no configured entries: the same numeric id resolves nothing.
    expect(modelsForChats(config, models, [9], 'playground')).toEqual([]);
    // Nor does it reach a Discord channel: the entry is Telegram's, and a
    // Discord id is matched as the exact string the file wrote.
    expect(modelsForChats(config, models, [9], 'discord')).toEqual([]);
    const discordConfig = configWith(
      [],
      [{ id: DISCORD_CHANNEL, provider: 'agent-provider', model: 'chat-model', thinking_level: 'low' }],
    );
    expect(modelsForChats(discordConfig, models, [DISCORD_CHANNEL], 'discord').map((model) => model.id)).toEqual([
      'chat-model',
    ]);
    expect(modelsForChats(discordConfig, models, [DISCORD_CHANNEL], 'telegram')).toEqual([]);
  });
});
