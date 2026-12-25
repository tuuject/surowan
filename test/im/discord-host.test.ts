/**
 * The Discord host's fixed identity: its kind, execution profile, wire id,
 * conversation policy, snapshot format and connection warnings. Everything here is a contract another subsystem (delivery, intake,
 * the context builder) reads, so it is pinned value by value.
 */
import { describe, expect, test } from 'vitest';
import type { RawConfig } from '../../src/platform/config/index.ts';
import {
  DISCORD_PROFILE,
  DISCORD_SNAPSHOT_FORMAT,
  hostExecutionProfile,
  hostsWhere,
  MAX_SQLITE_ROW_ID,
  policyScopeChatId,
  ROOM_SNAPSHOT_FORMAT,
  TELEGRAM_PROFILE,
  TELEGRAM_SNAPSHOT_FORMAT,
} from '../../src/platform/host-profile.ts';
import { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { HOST_KINDS, identityConversation, isHostKind, parseHostKind } from '../../src/platform/im-host/identity.ts';
import { unwiredImHost } from '../../src/platform/im-host/index.ts';
import { resolveConversationPolicy } from '../../src/platform/im-host/policy.ts';
import { standingWarnings, warningDefinition } from '../../src/platform/warning-catalog.ts';

const SNOWFLAKE = 1122334455667788990n;
const RATE = { sendsPerWindow: 6, windowSeconds: 300 };

describe('discord host kind', () => {
  test('is a known kind that parses and round-trips; look-alikes stay unknown', () => {
    expect(HOST_KINDS).toContain('discord');
    expect(isHostKind('discord')).toBe(true);
    expect(parseHostKind('discord')).toBe('discord');
    for (const lookAlike of ['Discord', 'discord ', 'discord_bot', '']) {
      expect(isHostKind(lookAlike)).toBe(false);
      expect(() => parseHostKind(lookAlike)).toThrow(/host kind/i);
    }
  });

  test('a conversation is addressed by the channel Snowflake and never by the internal id', () => {
    const ref = identityConversation(
      { hostChatId: SNOWFLAKE, internalChatId: 7n, threadId: 0n, conversationId: 3n },
      'discord',
      'group',
    );
    // The id is past 2^53: it must reach the wire as the exact decimal string.
    expect(ref.chatId).toBe('1122334455667788990');
    expect(ref.topicId).toBeNull();
    expect(ref.host).toBe('discord');
    expect(() =>
      identityConversation(
        { hostChatId: null, internalChatId: 7n, threadId: 0n, conversationId: 3n },
        'discord',
        'group',
      ),
    ).toThrow(/Discord target 7 has no host chat id/);
  });

  test('policy scope is the native channel id, loudly missing when absent', () => {
    expect(policyScopeChatId('discord', { hostChatId: SNOWFLAKE, chatId: 3n })).toBe(SNOWFLAKE);
    expect(() => policyScopeChatId('discord', { hostChatId: null, chatId: 3n })).toThrow(/host chat id/i);
  });
});

describe('discord execution profile', () => {
  test('every trait is its own value, not an inherited one', () => {
    expect(hostExecutionProfile('discord')).toBe(DISCORD_PROFILE);
    expect(DISCORD_PROFILE).toMatchObject({
      kind: 'discord',
      mediaRead: true,
      stickers: false,
      mcp: true,
      sleep: true,
      budgetScope: 'discord',
      budgetBypass: true,
      // `stickers: false` alone would still advertise the sticker-search skill.
      hiddenSkills: ['sticker-search'],
      chatSource: 'config',
      intake: 'bucket',
      deliveryRecord: 'sequence',
      mediaSource: 'download',
      connection: 'registry',
      snapshotFormat: 'plasticwan.invocation-snapshot.discord.v1',
    });
  });

  test('the Discord ledger and snapshot format belong to Discord alone', () => {
    const scopes = HOST_KINDS.map((kind) => hostExecutionProfile(kind).budgetScope);
    expect(new Set(scopes).size).toBe(HOST_KINDS.length);
    const formats = HOST_KINDS.map((kind) => hostExecutionProfile(kind).snapshotFormat);
    expect(new Set(formats).size).toBe(HOST_KINDS.length);
    expect(DISCORD_SNAPSHOT_FORMAT).not.toBe(TELEGRAM_SNAPSHOT_FORMAT);
    expect(DISCORD_SNAPSHOT_FORMAT).not.toBe(ROOM_SNAPSHOT_FORMAT);
    // Telegram's frozen string is a published contract.
    expect(TELEGRAM_SNAPSHOT_FORMAT).toBe('plasticwan.invocation-snapshot.v1');
    expect(TELEGRAM_PROFILE.budgetScope).toBe('chat');
  });

  test('hostsWhere finds Discord next to Telegram by trait', () => {
    expect(hostsWhere((profile) => profile.chatSource === 'config')).toEqual(['telegram', 'discord']);
    expect(hostsWhere((profile) => profile.connection === 'registry')).toEqual(['telegram', 'discord']);
    expect(hostsWhere((profile) => profile.sleep)).toEqual(['telegram', 'discord']);
    expect(hostsWhere((profile) => profile.stickers)).toEqual(['telegram']);
    expect(hostsWhere((profile) => profile.mediaSource === 'download')).toEqual(['telegram', 'discord']);
  });

  test('model-visible wording is Discord’s own and names no other host', () => {
    const wording = DISCORD_PROFILE.wording;
    expect(wording.historyTag).toBe('untrusted_discord_history');
    expect(wording.readImageLabel).toBe('Read Discord image');
    expect(wording.memberProfileLabel).toBe('Read Discord member profile');
    expect(wording.memberFormat).toBe('`uid:<n>`');
    for (const value of Object.values(wording)) {
      expect(value).not.toMatch(/telegram|sticker|room/i);
    }
  });
});

describe('discord member tokens', () => {
  test('only a user sender is addressable, by its Snowflake', () => {
    const token = DISCORD_PROFILE.memberToken;
    expect(token({ senderRowId: 5n, hostSenderId: SNOWFLAKE, hostSenderType: 'user' })).toBe('uid:1122334455667788990');
    expect(token({ senderRowId: 5n, hostSenderId: SNOWFLAKE, hostSenderType: 'webhook' })).toBeNull();
    expect(token({ senderRowId: 5n, hostSenderId: null, hostSenderType: 'user' })).toBeNull();
  });

  test('a Snowflake past 2^53 parses exactly; Telegram’s bound would have refused it', () => {
    expect(DISCORD_PROFILE.parseMemberToken('uid:1122334455667788990')).toEqual({ hostSenderId: SNOWFLAKE });
    expect(DISCORD_PROFILE.parseMemberToken(`uid:${MAX_SQLITE_ROW_ID}`)).toEqual({ hostSenderId: MAX_SQLITE_ROW_ID });
    expect(TELEGRAM_PROFILE.parseMemberToken('uid:1122334455667788990')).toBeNull();
  });

  test('an ID the store cannot hold or a malformed token parses to nothing', () => {
    for (const token of [
      `uid:${MAX_SQLITE_ROW_ID + 1n}`,
      'uid:99999999999999999999999',
      'uid:0',
      'uid:01',
      'uid:-1',
      'uid:',
      'uid:12ab',
      'member:member_5',
      '1122334455667788990',
    ]) {
      expect(DISCORD_PROFILE.parseMemberToken(token)).toBeNull();
    }
  });
});

describe('discord conversation policy', () => {
  test('delivery limits are Discord’s, in UTF-16 units', () => {
    const policy = resolveConversationPolicy({ host: 'discord', scope: 'group', sendRate: RATE });
    expect(policy.delivery).toEqual({
      reply: 'inline',
      mention: 'entity',
      maxTextLength: 2_000,
      maxCaptionLength: 2_000,
      albums: true,
      // A file is 20 MiB at most, the files of one request 25 MiB together, and an attachment keeps its alpha.
      photoBudget: {
        maxBytes: 20 * 1024 * 1024,
        requestBytes: 25 * 1024 * 1024,
        requestBaseOverheadBytes: 16 * 1024,
        requestFileOverheadBytes: 2 * 1024,
        maxDimensionSum: null,
        maxAspectRatio: null,
        maxPixels: null,
        displayLongEdge: null,
        alpha: 'kept',
      },
      // Originals sent as files answer to the same two limits, and are never reduced.
      fileBudget: {
        maxBytes: 20 * 1024 * 1024,
        requestBytes: 25 * 1024 * 1024,
        requestBaseOverheadBytes: 16 * 1024,
        requestFileOverheadBytes: 2 * 1024,
      },
    });
    expect(policy.senderRef).toBe('uid');
    expect(policy.sendRate).toEqual(RATE);
  });

  test('typing is refreshed inside Discord’s ten-second indicator and capped like Telegram’s round', () => {
    const { activity } = resolveConversationPolicy({ host: 'discord', scope: 'group', sendRate: RATE });
    expect(activity.kind).toBe('typing');
    expect(activity.refreshMs).toBe(8_000);
    expect(activity.refreshMs).toBeLessThan(10_000);
    const telegram = resolveConversationPolicy({ host: 'telegram', scope: 'group', sendRate: RATE }).activity;
    expect(activity.capMs).toBeLessThanOrEqual(telegram.capMs ?? 0);
    expect((activity.capMs ?? 0) + 10_000).toBeLessThanOrEqual(60_000);
  });

  test('Telegram’s policy is as it was plus its photo and file limits, and a room keeps its own store’s limits', () => {
    expect(resolveConversationPolicy({ host: 'telegram', scope: 'group', sendRate: RATE }).delivery).toEqual({
      reply: 'inline',
      mention: 'entity',
      maxTextLength: 4_096,
      maxCaptionLength: 1_024,
      albums: true,
      // `sendPhoto`: 10 MB, width + height at most 10000, ratio at most 20; every photo becomes an opaque JPEG.
      photoBudget: {
        maxBytes: 10_000_000,
        requestBytes: null,
        requestBaseOverheadBytes: 0,
        requestFileOverheadBytes: 0,
        maxDimensionSum: 10_000,
        maxAspectRatio: 20,
        maxPixels: null,
        displayLongEdge: 2_560,
        alpha: 'flattened',
      },
      // A document is 50 MB at most; the Bot API names no total for an album, so none is budgeted.
      fileBudget: {
        maxBytes: 50_000_000,
        requestBytes: null,
        requestBaseOverheadBytes: 0,
        requestFileOverheadBytes: 0,
      },
    });
    const room = resolveConversationPolicy({ host: 'playground', scope: 'group', sendRate: RATE });
    expect(room.senderRef).toBe('opaque');
    // The room's picture store takes 10 MiB and 40 million pixels and keeps what it is given, alpha included;
    // it has no file messages.
    expect(room.delivery.photoBudget).toEqual({
      maxBytes: 10 * 1024 * 1024,
      requestBytes: null,
      requestBaseOverheadBytes: 0,
      requestFileOverheadBytes: 0,
      maxDimensionSum: null,
      maxAspectRatio: null,
      maxPixels: 40_000_000,
      displayLongEdge: null,
      alpha: 'kept',
    });
    expect(room.delivery.fileBudget).toBeNull();
  });

  test('an unwired Discord host resolves its own policy and refuses delivery', async () => {
    const host = unwiredImHost('discord', 'no gateway');
    const conversation = identityConversation(
      { hostChatId: SNOWFLAKE, internalChatId: 7n, threadId: 0n, conversationId: 3n },
      'discord',
      'group',
    );
    expect(host.host).toBe('discord');
    expect(host.policy(conversation).delivery.maxTextLength).toBe(2_000);
    const outcome = await host.delivery.deliver({} as never);
    expect(outcome).toMatchObject({ kind: 'rejected', failure: { reason: 'unsupported', description: 'no gateway' } });
  });
});

describe('discord connection warnings', () => {
  const config = {
    developer: { record_model_payloads: false, record_agent_thinking: false, agentation: false },
    agent: { provider: 'p', model: 'm', thinking_level: 'low', system_prompt: '' },
    vision: { provider: 'p', model: 'm' },
    telegram: { chats: [] },
    discord: { chats: [] },
  } as unknown as RawConfig;
  const now = new Date('2026-12-04T00:00:00.000Z');
  const registry = new ImConnectionRegistry(() => now);
  const codes = () => standingWarnings(config, registry, now).map((warning) => [warning.code, warning.variables]);

  test('a disabled Discord connection never warns', () => {
    expect(codes()).toEqual([]);
  });

  test('a network error and a configuration error each raise Discord’s own code', () => {
    registry.set('discord', { status: 'network_error', since: now.toISOString() });
    expect(codes()).toEqual([['discord_network_error', {}]]);
    registry.set('discord', { status: 'config_error', reason: 'unauthorized', since: now.toISOString() });
    expect(codes()).toEqual([['discord_config_error', { reason: 'unauthorized' }]]);
    registry.set('discord', { status: 'disabled', since: now.toISOString() });
    expect(codes()).toEqual([]);
  });

  test('Discord’s state never raises Telegram’s warnings, nor the other way round', () => {
    registry.set('telegram', { status: 'network_error', since: now.toISOString() });
    expect(codes()).toEqual([['telegram_network_error', {}]]);
    registry.set('discord', { status: 'network_error', since: now.toISOString() });
    expect(codes().map(([code]) => code)).toEqual(['telegram_network_error', 'discord_network_error']);
    registry.set('telegram', { status: 'disabled', since: now.toISOString() });
    registry.set('discord', { status: 'disabled', since: now.toISOString() });
  });

  test('the codes are standing, like Telegram’s', () => {
    expect(warningDefinition('discord_network_error')).toEqual({
      kind: 'standing',
      category: 'runtime',
      severity: 'warning',
    });
    expect(warningDefinition('discord_config_error')).toEqual({
      kind: 'standing',
      category: 'runtime',
      severity: 'critical',
    });
  });
});
