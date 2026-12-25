/**
 * The configuration projection: the only place core code learns how a host's
 * configured pieces map onto the file's sections.
 *
 * `config.telegram` stays the file shape and the Admin surface, but nothing
 * outside this module, the configuration adapters, the host's own adapters and
 * the product API may read it. Every core reader goes through the accessors
 * here, so adding a host means adding a section and one branch per accessor
 * rather than auditing a hundred `config.telegram` reads.
 *
 * The projection is deliberately thin: it never merges, defaults or rewrites
 * values. Chat entries come out exactly as the file declares them, and the
 * intake settings are the section's own fields under a host-neutral name.
 */

import { eq, inArray } from 'drizzle-orm';
import { telegramChatIdentity } from '../../store/chat-identity.ts';
import { hostChatScope } from '../../store/host-scope.ts';
import { chatMigrations, chats } from '../../store/schema/index.ts';
import type { BusinessStore, Orm } from '../../store/store.ts';
import { hostExecutionProfile, hostsWhere } from '../host-profile.ts';
import { type HostKind, unreachableHostKind } from '../im-host/identity.ts';
import type {
  ChatConfigEntry,
  DecisionGateConfig,
  DiscordChatEntry,
  FileConfig,
  HostParticipationConfig,
  ProactiveReplyConfig,
  RawConfig,
  TelegramChatEntry,
} from './index.ts';
import { type BucketTiming, resolveBucketTiming } from './resolve.ts';

/** Identity a configured-chat lookup is keyed by: the host plus its own chat id. */
export interface ChatConfigRef {
  readonly hostKind: HostKind;
  /** The host's native chat id; `null` for a chat the host addresses internally. */
  readonly hostChatId: bigint | null;
}

/**
 * The configured chat entries of one host, in file order; a room host has none.
 * A caller that names its host as a literal gets that host's own entry type, so
 * Telegram-only fields stay typed where only Telegram can reach them.
 */
export function configuredChats(config: RawConfig, host: 'telegram'): readonly TelegramChatEntry[];
export function configuredChats(config: RawConfig, host: 'discord'): readonly DiscordChatEntry[];
export function configuredChats(config: RawConfig, host: HostKind): readonly ChatConfigEntry[];
export function configuredChats(config: RawConfig, host: HostKind): readonly ChatConfigEntry[] {
  switch (host) {
    case 'telegram':
      return config.telegram.chats;
    case 'discord':
      return config.discord.chats;
    case 'playground':
      return [];
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * The section of the file that lists one host's chats, with the entries as the
 * file writes them, for an edit that has to land in that host's own section.
 * Undefined for a room host, whose chats are not configured.
 */
export function fileChatSection(
  file: FileConfig,
  host: HostKind,
):
  | {
      readonly section: 'telegram' | 'discord';
      readonly chats: readonly {
        readonly id: number | string;
        readonly dictionary_injection_mode?: string | undefined;
      }[];
    }
  | undefined {
  switch (host) {
    case 'telegram':
      return { section: 'telegram', chats: file.telegram?.chats ?? [] };
    case 'discord':
      return { section: 'discord', chats: file.discord?.chats ?? [] };
    case 'playground':
      return undefined;
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * Whether the deployment uses a host: its section has a token, or channels that
 * only a token could serve. A host with no section of its own (a room) is never
 * "configured": it needs nothing to run.
 */
export function hostConfigured(config: RawConfig, host: HostKind): boolean {
  switch (host) {
    case 'telegram':
      return config.telegram.token !== undefined || config.telegram.chats.length > 0;
    case 'discord':
      return config.discord.token !== undefined || config.discord.chats.length > 0;
    case 'playground':
      return false;
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/** Every configured chat entry across hosts, each tagged with its owning host. */
export function allConfiguredChats(
  config: RawConfig,
): readonly { readonly host: HostKind; readonly chat: ChatConfigEntry }[] {
  return hostsWhere((profile) => profile.chatSource === 'config').flatMap((host) =>
    configuredChats(config, host).map((chat) => ({ host, chat })),
  );
}

/**
 * The dot path an apply report names one configured chat entry by, for example
 * `telegram.chats[-100123]` or `discord.chats[<snowflake>]`. A caller that
 * wrote a field of the entry recognizes its own change by this prefix.
 */
export function configuredChatPath(host: HostKind, configuredChatId: number | string): string {
  switch (host) {
    case 'telegram':
      return `telegram.chats[${configuredChatId}]`;
    case 'discord':
      return `discord.chats[${configuredChatId}]`;
    case 'playground':
      throw new Error('a room has no configured chat entry');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * Maps every configured chat entry through `map` and returns the new config.
 * Only chat entries change; every other field is shared with the input.
 *
 * `map` receives the entry's host and must return an entry of that same host:
 * it rewrites fields, it never turns a Discord entry into a Telegram one. The
 * union return type cannot say so, so each host's branch re-narrows the result
 * here, the one place that knows which section it is writing back.
 */
export function mapConfiguredChats(
  config: RawConfig,
  map: (chat: ChatConfigEntry, host: HostKind) => ChatConfigEntry,
): RawConfig {
  let next = config;
  for (const host of hostsWhere((profile) => profile.chatSource === 'config')) {
    next = mapHostChats(next, host, map);
  }
  return next;
}

function mapHostChats(
  config: RawConfig,
  host: HostKind,
  map: (chat: ChatConfigEntry, host: HostKind) => ChatConfigEntry,
): RawConfig {
  switch (host) {
    case 'telegram':
      return {
        ...config,
        telegram: {
          ...config.telegram,
          chats: config.telegram.chats.map((chat) => map(chat, host) as TelegramChatEntry),
        },
      };
    case 'discord':
      return {
        ...config,
        discord: {
          ...config.discord,
          chats: config.discord.chats.map((chat) => map(chat, host) as DiscordChatEntry),
        },
      };
    case 'playground':
      return config;
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * The intake-facing settings of one host: the knobs a host's own ingestion and
 * intake paths read. They are the section's fields under fixed names — a host
 * without that section (a room) gets the neutral values, never another host's.
 */
export interface HostIntakeSettings {
  readonly bucketTiming: BucketTiming;
  readonly process_bot_messages: boolean;
  readonly sticker_trigger_enabled: boolean | undefined;
  readonly mention_typing_enabled: boolean | undefined;
  readonly participation: HostParticipationConfig | undefined;
  readonly proactive_reply: ProactiveReplyConfig | undefined;
  readonly decision_gate: DecisionGateConfig | undefined;
  /** The host's bot administrators, as the exact native ids the file lists. */
  readonly admins: readonly bigint[];
}

export function hostIntakeSettings(config: RawConfig, host: HostKind): HostIntakeSettings {
  switch (host) {
    case 'telegram':
      return {
        bucketTiming: resolveBucketTiming(config, host),
        process_bot_messages: config.telegram.process_bot_messages,
        sticker_trigger_enabled: config.telegram.sticker_trigger_enabled,
        mention_typing_enabled: config.telegram.mention_typing_enabled,
        participation: config.telegram.participation,
        proactive_reply: config.telegram.proactive_reply,
        decision_gate: config.telegram.decision_gate,
        admins: (config.telegram.admins ?? []).map((id) => BigInt(id)),
      };
    case 'discord':
      return {
        bucketTiming: resolveBucketTiming(config, host),
        process_bot_messages: config.discord.process_bot_messages,
        // Stickers, proactive replies and the entry gate do not exist on Discord.
        sticker_trigger_enabled: undefined,
        mention_typing_enabled: config.discord.mention_typing_enabled,
        participation: config.discord.participation,
        proactive_reply: undefined,
        decision_gate: undefined,
        admins: (config.discord.admins ?? []).map((id) => BigInt(id)),
      };
    case 'playground':
      return {
        bucketTiming: resolveBucketTiming(config, host),
        process_bot_messages: false,
        sticker_trigger_enabled: undefined,
        mention_typing_enabled: undefined,
        participation: undefined,
        proactive_reply: undefined,
        decision_gate: undefined,
        admins: [],
      };
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * The configured chat entry a chat resolves to, or `undefined` when it has
 * none: a `room` chat never has one, and a `config` chat without a host-native
 * id or without a matching entry is unconfigured by definition.
 *
 * The dispatch is by the host's `chatSource` trait; what follows the trait is
 * the host's own branch. Telegram's `chat_migrations` alias resolution lives in
 * its branch: a migrated supergroup resolves the entry authored for the
 * predecessor id, exactly as before.
 */
export function resolveChatConfig(
  config: RawConfig,
  orm: Orm,
  chat: ChatConfigRef & { readonly hostKind: 'telegram' },
): TelegramChatEntry | undefined;
export function resolveChatConfig(
  config: RawConfig,
  orm: Orm,
  chat: ChatConfigRef & { readonly hostKind: 'discord' },
): DiscordChatEntry | undefined;
export function resolveChatConfig(config: RawConfig, orm: Orm, chat: ChatConfigRef): ChatConfigEntry | undefined;
export function resolveChatConfig(config: RawConfig, orm: Orm, chat: ChatConfigRef): ChatConfigEntry | undefined {
  if (hostExecutionProfile(chat.hostKind).chatSource !== 'config' || chat.hostChatId === null) {
    return undefined;
  }
  const hostChatId = chat.hostChatId;
  switch (chat.hostKind) {
    case 'telegram': {
      const direct = config.telegram.chats.find((entry) => BigInt(entry.id) === hostChatId);
      if (direct !== undefined) {
        return direct;
      }
      const migration = orm
        .select({ oldChatId: chatMigrations.oldChatId })
        .from(chatMigrations)
        .where(eq(chatMigrations.newChatId, hostChatId))
        .get();
      return migration === undefined
        ? undefined
        : config.telegram.chats.find((entry) => BigInt(entry.id) === migration.oldChatId);
    }
    case 'discord':
      // A Snowflake never migrates, so there is no alias graph to follow: the
      // entry matches the channel id itself or nothing.
      return config.discord.chats.find((entry) => BigInt(entry.id) === hostChatId);
    case 'playground':
      return undefined;
    default: {
      const unreachable: never = chat.hostKind;
      return unreachable;
    }
  }
}

/**
 * The native chat ids whose data belongs to one chat: the id itself and, on a
 * host whose chats can be renumbered, every predecessor of it. A Telegram group
 * that became a supergroup keeps data authored under its old id, so both ids
 * name one chat; a chain (A to B to C) is followed to its start. A Snowflake
 * never migrates and a room is addressed internally, so for those the chat is
 * its own id and nothing else.
 *
 * The result is only meaningful beside the host: the same number on another
 * host is another chat, and a caller reading by chat id filters on the host too.
 */
export function chatIdAliases(orm: Orm, host: HostKind, hostChatId: bigint): bigint[] {
  switch (host) {
    case 'telegram': {
      const ids = [hostChatId];
      const seen = new Set([hostChatId.toString()]);
      let frontier = [hostChatId];
      while (frontier.length > 0) {
        const rows = orm
          .select({ oldChatId: chatMigrations.oldChatId })
          .from(chatMigrations)
          .where(inArray(chatMigrations.newChatId, frontier))
          .all();
        frontier = [];
        for (const row of rows) {
          const key = row.oldChatId.toString();
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          ids.push(row.oldChatId);
          frontier.push(row.oldChatId);
        }
      }
      return ids;
    }
    case 'discord':
    case 'playground':
      return [hostChatId];
    default:
      return unreachableHostKind(host);
  }
}

/**
 * Stored chat rows one configured Chat entry resolves to, under its host's own
 * identity rule. The per-host dispatch keeps Telegram's `chat_migrations`
 * alias graph at this boundary: a migrated supergroup matches on the
 * predecessor id as well. A `room` host can never be addressed from the file,
 * so it contributes no stored row.
 */
export function storedChatsForConfig(
  store: BusinessStore,
  host: HostKind,
  configuredId: bigint,
): readonly { id: bigint; hostChatId: bigint }[] {
  switch (host) {
    case 'telegram': {
      const nativeIds = telegramChatIdentity(store, [configuredId]);
      return store.orm
        .select({ id: chats.id, hostChatId: chats.hostChatId })
        .from(chats)
        .where(hostChatScope(host, nativeIds))
        .all()
        .map((row) => ({ id: row.id, hostChatId: row.hostChatId as bigint }));
    }
    case 'discord':
      // No migration aliases: the stored row is the configured channel itself.
      return store.orm
        .select({ id: chats.id, hostChatId: chats.hostChatId })
        .from(chats)
        .where(hostChatScope(host, [configuredId]))
        .all()
        .map((row) => ({ id: row.id, hostChatId: row.hostChatId as bigint }));
    case 'playground':
      return [];
    default:
      return unreachableHostKind(host);
  }
}
