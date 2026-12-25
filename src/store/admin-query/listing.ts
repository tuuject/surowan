import { type SQL, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { MessageTimeError, parseMessageTimeInstant } from '../../platform/message-time.ts';
import type { Orm } from '../store.ts';
import { AdminQueryError, optionalFilter } from './common.ts';

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;
export const MAX_SEARCH_LENGTH = 100;
/** The same bound the Playground listings use; deeper pages are a filter's job. */
const OFFSET_PATTERN = /^(0|[1-9][0-9]{0,8})$/;
const AS_OF_ID_PATTERN = /^(0|[1-9][0-9]{0,18})$/;
const AS_OF_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The time token of an empty table: every row written later is newer. */
const EMPTY_TIME_SNAPSHOT = '1970-01-01T00:00:00.000Z';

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
