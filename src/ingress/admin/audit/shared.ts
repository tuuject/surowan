import { type SQL, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { DISCORD_ID_PATTERN } from '../../../platform/config/schema-sections.ts';
import { hostExecutionProfile, hostsWhere, MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';
import { HOST_KINDS, type HostKind } from '../../../platform/im-host/identity.ts';
import { MessageTimeError, parseMessageTimeInstant } from '../../../platform/message-time.ts';
import type { Orm } from '../../../store/store.ts';

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;
export const MAX_SEARCH_LENGTH = 100;
/** Payload previews are truncated so one huge transcript row cannot bloat the API response. */
export const MAX_PAYLOAD_PREVIEW_LENGTH = 2_000;
/** The same bound the Playground listings use; deeper pages are a filter's job. */
const OFFSET_PATTERN = /^(0|[1-9][0-9]{0,8})$/;
const AS_OF_ID_PATTERN = /^(0|[1-9][0-9]{0,18})$/;
const AS_OF_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The time token of an empty table: every row written later is newer. */
const EMPTY_TIME_SNAPSHOT = '1970-01-01T00:00:00.000Z';

export const num = (value: unknown): number | null => (value === null ? null : Number(value));
export const bit = (value: unknown): boolean => value === 1n;

/**
 * One page of a snapshot listing. A listing pages one frozen set of rows: the
 * rows that existed when its snapshot was taken. Rows that arrive later only
 * show up in `new_count` until the client takes a new snapshot by omitting
 * `as_of`, so moving between pages never repeats or skips a row because of an
 * insert. Edits, deletions and filter changes of snapshot rows stay live.
 */
export interface Page<T> {
  readonly items: readonly T[];
  /** Snapshot rows matching the filters. */
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** Opaque snapshot token; send it back unchanged to keep paging the same rows. */
  readonly as_of: string;
  /** Rows matching the filters that arrived after the snapshot. */
  readonly new_count: number;
}

export interface PageWindow {
  readonly limit: number;
  readonly offset: number;
}

/**
 * Where a listing's snapshot ends: `within` keeps the rows the snapshot holds,
 * `after` selects the rows that arrived since. Both are bound SQL fragments.
 */
export interface Snapshot {
  readonly token: string;
  readonly within: SQL;
  readonly after: SQL;
}

export interface ListQuery {
  readonly limit?: string | null;
  readonly offset?: string | null;
  readonly as_of?: string | null;
  readonly state?: string | null;
  readonly chat?: string | null;
  readonly set?: string | null;
  /**
   * A host's name. It narrows a listing to that host, and it names the host of
   * `chat`, which is Telegram's when no host is given.
   */
  readonly host?: string | null;
  readonly search?: string | null;
  /** Exact `model_calls.model` of the invocation's agent calls. */
  readonly model?: string | null;
  /** Chat-local day for group memory. */
  readonly day?: string | null;
  readonly target?: string | null;
  /** Whole-minute/second/fraction window, resolved in the Chat or global timezone. */
  readonly at?: string | null;
  /** Inclusive lower bound; `YYYY-MM-DD[T ]HH:mm[:ss[.fff]]` with optional Z/±HH:mm. */
  readonly from?: string | null;
  /** Exclusive upper bound, same timestamp grammar as `from`. */
  readonly to?: string | null;
}

/**
 * The status of a failure that belongs to a dependency rather than to the
 * request or this server: a provider, the tool model, a platform download or
 * an upstream catalog that failed or timed out. Never 502 or 504: a reverse
 * proxy in front of the panel may take those for its own gateway errors and
 * replace the JSON body with an error page, hiding what the upstream said.
 */
export const UPSTREAM_FAILURE_STATUS = 424;

export class AdminQueryError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Empty filter parameters mean "no filter"; anything else is validated by the caller. */
export function optionalFilter(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null || value.length === 0) {
    return undefined;
  }
  return value;
}

/** Literal `%`, `_` and `\` in the writer's text never turn into wildcards. */
export function escapeLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** SQL-chunk WHERE builder for drizzle `sql` templates; binds every value. */
export function whereSql(conditions: readonly SQL[]): SQL {
  return conditions.length === 0 ? sql.empty() : sql` WHERE ${sql.join([...conditions], sql` AND `)}`;
}

export function parseWindow(query: { readonly limit?: string | null; readonly offset?: string | null }): PageWindow {
  return { limit: parseLimit(query.limit), offset: parseOffset(query.offset) };
}

/**
 * The `limit`/`offset` parsing rule every listing shares: an absent value
 * yields `fallback`, anything else must match `pattern` as a decimal and stay
 * inside `min`/`max`. Each endpoint supplies its own error, so status codes
 * and message texts stay per-endpoint even though the grammar is shared.
 */
export function parsePageParam(
  value: string | null | undefined,
  spec: {
    readonly fallback: number;
    readonly pattern: RegExp;
    readonly min?: number;
    readonly max?: number;
    readonly error: (reason: 'shape' | 'range') => Error;
  },
): number {
  if (value === undefined || value === null || value.length === 0) {
    return spec.fallback;
  }
  if (!spec.pattern.test(value)) {
    throw spec.error('shape');
  }
  const parsed = Number(value);
  if ((spec.min !== undefined && parsed < spec.min) || (spec.max !== undefined && parsed > spec.max)) {
    throw spec.error('range');
  }
  return parsed;
}

export function parseOffset(value: string | null | undefined): number {
  return parsePageParam(value, {
    fallback: 0,
    pattern: OFFSET_PATTERN,
    error: () =>
      new AdminQueryError('invalid_offset', 'offset must be a canonical non-negative decimal below 1000000000'),
  });
}

/** An integer snapshot token: the largest row id when the snapshot was taken. */
export function parseAsOfId(value: string): bigint {
  if (!AS_OF_ID_PATTERN.test(value) || BigInt(value) > 9_223_372_036_854_775_807n) {
    throw new AdminQueryError('invalid_as_of', 'as_of must be the token of an earlier response');
  }
  return BigInt(value);
}

/**
 * Snapshot over an integer primary key. SQLite gives a new row a larger id
 * than every existing one, so `id <= token` is exactly the rows that existed.
 * Without `as_of` the token is the table's current largest id. `column` is
 * how the listing's own query names that key (often through an alias).
 */
export function idSnapshot(
  orm: Orm,
  key: SQLiteColumn,
  column: SQL | SQLiteColumn,
  asOf: string | null | undefined,
): Snapshot {
  const requested = optionalFilter(asOf);
  const token = requested === undefined ? (currentMax(orm, key) ?? 0n) : parseAsOfId(requested);
  const bound = BigInt(token);
  return { token: bound.toString(), within: sql`${column} <= ${bound}`, after: sql`${column} > ${bound}` };
}

/**
 * Snapshot over an ISO timestamp written when a row was created (or, for
 * Conversation Contexts, last became active). Used where the id is random and
 * cannot order arrivals. Without `as_of` the token is the newest stored time.
 */
export function timeSnapshot(
  orm: Orm,
  key: SQLiteColumn,
  column: SQL | SQLiteColumn,
  asOf: string | null | undefined,
): Snapshot {
  const requested = optionalFilter(asOf);
  const token =
    requested === undefined ? String(currentMax(orm, key) ?? EMPTY_TIME_SNAPSHOT) : parseAsOfTime(requested);
  return { token, within: sql`${column} <= ${token}`, after: sql`${column} > ${token}` };
}

function parseAsOfTime(value: string): string {
  if (!AS_OF_TIME_PATTERN.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new AdminQueryError('invalid_as_of', 'as_of must be the token of an earlier response');
  }
  return value;
}

function currentMax(orm: Orm, key: SQLiteColumn): bigint | number | string | null {
  const row = orm.all<{ readonly value: bigint | number | string | null }>(
    sql`SELECT max(${key}) AS value FROM ${key.table}`,
  )[0];
  return row?.value ?? null;
}

/**
 * One aggregate for both counts: `total` is the snapshot, `fresh` what arrived
 * after it. Callers select them over the filtered rows without the snapshot
 * bound, so a single scan answers both.
 */
export function snapshotCounts(snapshot: Snapshot): { readonly total: SQL<unknown>; readonly fresh: SQL<unknown> } {
  return {
    total: sql<unknown>`count(*) FILTER (WHERE ${snapshot.within})`,
    fresh: sql<unknown>`count(*) FILTER (WHERE ${snapshot.after})`,
  };
}

export function snapshotPage<T>(
  items: readonly T[],
  counts: { readonly total: unknown; readonly fresh: unknown } | undefined,
  window: PageWindow,
  snapshot: Snapshot,
): Page<T> {
  return {
    items,
    total: Number(counts?.total ?? 0),
    limit: window.limit,
    offset: window.offset,
    as_of: snapshot.token,
    new_count: Number(counts?.fresh ?? 0),
  };
}

/**
 * The `from` (inclusive) and `to` (exclusive) bounds of a listing as UTC
 * ISO-8601 instants, null when absent. Bare timestamps read in `timezone`.
 */
export function parseTimeRange(
  query: { readonly from?: string | null | undefined; readonly to?: string | null | undefined },
  timezone: string,
): { readonly from: string | null; readonly to: string | null } {
  const from = timeBound(query.from, 'invalid_from', timezone);
  const to = timeBound(query.to, 'invalid_to', timezone);
  if (from !== null && to !== null && from >= to) {
    throw new AdminQueryError('invalid_time_range', 'from must be earlier than to');
  }
  return { from, to };
}

function timeBound(value: string | null | undefined, code: string, timezone: string): string | null {
  const text = optionalFilter(value);
  if (text === undefined) {
    return null;
  }
  try {
    return parseMessageTimeInstant(text, { timezone });
  } catch (error) {
    if (error instanceof MessageTimeError) {
      throw new AdminQueryError(code, error.message);
    }
    throw error;
  }
}

export function parseId(value: string, label: string): bigint {
  if (!/^-?\d{1,19}$/.test(value)) {
    throw new AdminQueryError(`invalid_${label}`, `${label} must be an integer`);
  }
  const id = BigInt(value);
  if (id < -9_223_372_036_854_775_808n || id > 9_223_372_036_854_775_807n) {
    throw new AdminQueryError(`invalid_${label}`, `${label} must fit in a signed 64-bit integer`);
  }
  return id;
}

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

export function parseLimit(value: string | null | undefined): number {
  return parsePageParam(value, {
    fallback: DEFAULT_PAGE_SIZE,
    pattern: /^\d{1,3}$/,
    min: 1,
    max: MAX_PAGE_SIZE,
    error: (reason) =>
      reason === 'shape'
        ? new AdminQueryError('invalid_limit', 'limit must be a positive integer')
        : new AdminQueryError('invalid_limit', `limit must be between 1 and ${MAX_PAGE_SIZE}`),
  });
}

export function assertToken(value: string, label: string): string {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    throw new AdminQueryError(`invalid_${label}`, `${label} filter is invalid`);
  }
  return value;
}
