import { DISCORD_ID_PATTERN } from '../../platform/config/schema-sections.ts';
import { hostExecutionProfile, hostsWhere, MAX_SQLITE_ROW_ID } from '../../platform/host-profile.ts';
import { HOST_KINDS, type HostKind } from '../../platform/im-host/identity.ts';
import { AdminQueryError, optionalFilter, parseId } from './common.ts';

/** The `?host=` of a query; undefined when absent, `invalid_host` for anything that is no host. */
export function parseHostFilter(value: string | null | undefined): HostKind | undefined {
  const host = optionalFilter(value);
  if (host === undefined) {
    return undefined;
  }
  if (!(HOST_KINDS as readonly string[]).includes(host)) {
    throw new AdminQueryError('invalid_host', `host must be one of ${HOST_KINDS.join(', ')}`);
  }
  return host as HostKind;
}

/**
 * The host an API request means when it names none. Every client written before
 * a second host existed sends no `host`, and its `chat` ids are Telegram's.
 */
export const DEFAULT_ADMIN_HOST: HostKind = 'telegram';

/**
 * The value of the frozen `telegram_chat_id` field every pre-Discord client reads:
 * the chat id of a Telegram chat, null for a chat of any other host, whose id is
 * `host_chat_id`. The field's name is a published contract and is not renamed.
 */
export function telegramChatIdField(hostKind: string, hostChatId: bigint | null): string | null {
  return hostKind === 'telegram' && hostChatId !== null ? hostChatId.toString() : null;
}

/** A chat named the way the API names it: the host and the id that host knows it by. */
export interface HostChatFilter {
  readonly hostKind: HostKind;
  readonly hostChatId: bigint;
}

/**
 * Reads a Discord Snowflake from an API string. It is a decimal string all the
 * way: a number would lose the low digits above 2^53 before this ran.
 */
export function parseSnowflake(value: string, label: string): bigint {
  if (!new RegExp(DISCORD_ID_PATTERN).test(value) || BigInt(value) > MAX_SQLITE_ROW_ID) {
    throw new AdminQueryError(`invalid_${label}`, `${label} must be a Discord ID`);
  }
  return BigInt(value);
}

/**
 * The id one host knows a chat by, in the shape that host spells it. Telegram
 * ids are signed integers (a supergroup is negative), Discord ids are
 * Snowflakes, and a Playground room has no id outside this database.
 */
export function parseHostChatId(host: HostKind, value: string, label: string): bigint {
  switch (host) {
    case 'telegram':
      // A supergroup id is negative; every id Telegram issues is inside the safe integer range.
      if (!/^-?[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new AdminQueryError(`invalid_${label}`, `${label} must be a Telegram chat ID`);
      }
      return BigInt(value);
    case 'discord':
      return parseSnowflake(value, label);
    case 'playground':
      throw new AdminQueryError(`invalid_${label}`, 'A Playground room is addressed by its room id, not a chat id');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * `parseHostChatId` for an endpoint that already read Telegram chat ids before a
 * second host existed: Telegram keeps that endpoint's own grammar and messages
 * (`telegram` parses the id as it always did), every other host is read as its
 * own id. A client written before Discord sees the same answers it always got.
 */
export function parseHostChatIdOr(
  host: HostKind,
  value: string,
  label: string,
  telegram: (value: string) => bigint,
): bigint {
  return host === 'telegram' ? telegram(value) : parseHostChatId(host, value, label);
}

/**
 * The `?chat=` filter of a listing, or undefined without one. A chat id means
 * nothing without its host, so `?host=` names it; Telegram is the default
 * because every client written before a second host existed sends none, and a
 * Telegram id is read the way every listing read it: any signed 64-bit integer.
 */
export function parseChatFilter(query: {
  readonly chat?: string | null | undefined;
  readonly host?: string | null | undefined;
}): HostChatFilter | undefined {
  const chat = optionalFilter(query.chat);
  if (chat === undefined) {
    return undefined;
  }
  const hostKind = parseHostFilter(query.host) ?? DEFAULT_ADMIN_HOST;
  return { hostKind, hostChatId: parseHostChatIdOr(hostKind, chat, 'chat', (value) => parseId(value, 'chat')) };
}

/**
 * `parseChatFilter` for a listing that also covers hosts without chat ids of
 * their own (a Playground room): `?chat=` names a chat of the host it is read
 * under, and a host with no such chats has nothing to match, so the filter
 * selects nothing (undefined) instead of failing. The id is still read as a
 * Telegram id would be, so a malformed one is refused as ever.
 */
export function parseConfiguredChatFilter(query: {
  readonly chat?: string | null | undefined;
  readonly host?: string | null | undefined;
}): HostChatFilter | undefined {
  const host = parseHostFilter(query.host) ?? DEFAULT_ADMIN_HOST;
  if (hostExecutionProfile(host).chatSource !== 'config') {
    parseId(optionalFilter(query.chat) ?? '', 'chat');
    return undefined;
  }
  return parseChatFilter(query);
}

/**
 * The hosts a Telegram-shaped listing can show: those whose chats have an id of
 * their own. `?host=` narrows to one of them, and a Telegram client that names
 * none keeps seeing Telegram's rows, as it did before a second host existed.
 */
export function parseNativeHostScope(query: {
  readonly chat?: string | null | undefined;
  readonly host?: string | null | undefined;
}): HostChatScope {
  // The host is judged before the chat id: an id read under a host that has no
  // chat ids would be refused as a malformed id, hiding that the host is the problem.
  const host = parseHostFilter(query.host) ?? DEFAULT_ADMIN_HOST;
  if (hostExecutionProfile(host).chatSource !== 'config') {
    const hosts = hostsWhere((profile) => profile.chatSource === 'config');
    throw new AdminQueryError('invalid_host', `host must be one of ${hosts.join(', ')}`);
  }
  const scope = parseHostScope(query, DEFAULT_ADMIN_HOST);
  const hostKind = scope.hostKind ?? DEFAULT_ADMIN_HOST;
  return scope.hostChatId === undefined ? { hostKind } : { hostKind, hostChatId: scope.hostChatId };
}

/** A host that has chat ids of its own, and optionally one of its chats. */
export interface HostChatScope {
  readonly hostKind: HostKind;
  readonly hostChatId?: bigint;
}

/**
 * How every row names the chat it belongs to once more than one host can own
 * one: the host, the frozen Telegram name (the chat id of a Telegram chat, null
 * on any other host) and the id as its own host knows it.
 */
export function chatIdentityFields(
  hostKind: string,
  hostChatId: bigint | null,
): {
  readonly host_kind: string;
  readonly telegram_chat_id: string | null;
  readonly host_chat_id: string | null;
} {
  return {
    host_kind: hostKind,
    telegram_chat_id: telegramChatIdField(hostKind, hostChatId),
    host_chat_id: hostChatId === null ? null : hostChatId.toString(),
  };
}

/** Which chats a listing shows: one chat of its host, or every chat of one host, or (no fields) any host. */
export interface HostScope {
  readonly hostKind?: HostKind;
  readonly hostChatId?: bigint;
}

/**
 * The `?host=` / `?chat=` pair of a listing. A chat names its host; `host` alone
 * narrows to that host's chats; naming neither means `fallbackHost` when the
 * listing spoke only that host before a second one existed, and every host
 * otherwise.
 */
export function parseHostScope(
  query: { readonly chat?: string | null | undefined; readonly host?: string | null | undefined },
  fallbackHost?: HostKind,
): HostScope {
  const chat = parseChatFilter(query);
  if (chat !== undefined) {
    return chat;
  }
  const hostKind = parseHostFilter(query.host) ?? fallbackHost;
  return hostKind === undefined ? {} : { hostKind };
}
