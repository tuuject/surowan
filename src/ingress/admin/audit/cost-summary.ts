import { sql } from 'drizzle-orm';
import type { RawConfig } from '../../../platform/config/index.ts';
import { AdminQueryError, optionalFilter } from '../../../store/admin-query/common.ts';
import type { Orm } from '../../../store/store.ts';

/**
 * The spending chart: the ledger over the last 24 hours (hourly buckets) or
 * the last 7, 14 or 30 days (daily buckets), with totals by role and model,
 * token counts and cache hit rates. Buckets follow the wall clock of the
 * requested IANA timezone (the panel sends the browser's; anything else gets
 * the global timezone): the last bucket is the current, still running hour or
 * day, and the first starts that many buckets earlier. Every bucket is present,
 * empty ones as zero, so the series can be drawn as is.
 *
 * A cache hit rate is `cache_read / (input + cache_read + cache_write)`, where
 * the input excludes cached tokens (pi-ai's normalized usage); it is `null`
 * when that denominator is zero. A group whose cache read and cache write
 * columns are all NULL (roles that never report cache fields, such as the
 * entry gate) also has no rate rather than a misleading 0%. Per-model rates
 * count only `role = 'agent'` rows, because only agent calls enable prompt
 * caching; a model with no agent rows has no rate rather than being diluted
 * by caching-off roles.
 */

const RANGES = {
  '24h': { bucket: 'hour', count: 24 },
  '7d': { bucket: 'day', count: 7 },
  '14d': { bucket: 'day', count: 14 },
  '30d': { bucket: 'day', count: 30 },
} as const;

export type CostRange = keyof typeof RANGES;

export interface CostSummaryQuery {
  readonly range: CostRange;
  readonly timezone: string;
}

const MAX_TIMEZONE_LENGTH = 64;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export function parseCostSummaryQuery(url: URL, config: RawConfig): CostSummaryQuery {
  const range = optionalFilter(url.searchParams.get('range')) ?? '7d';
  if (!Object.hasOwn(RANGES, range)) {
    throw new AdminQueryError('invalid_range', `range must be one of ${Object.keys(RANGES).join(', ')}`);
  }
  const timezone = optionalFilter(url.searchParams.get('timezone')) ?? config.timezone;
  if (timezone.length > MAX_TIMEZONE_LENGTH || !isTimeZone(timezone)) {
    throw new AdminQueryError('invalid_timezone', 'timezone must be an IANA timezone name');
  }
  return { range: range as CostRange, timezone };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function costSummary(orm: Orm, query: CostSummaryQuery, now = new Date()) {
  const { bucket, count } = RANGES[query.range];
  const starts = bucketStarts(bucket, count, query.timezone, now.getTime()).map((ms) => new Date(ms).toISOString());
  const from = starts[0] ?? now.toISOString();
  // A row stamped after now (a clock that was ahead when it settled) belongs to
  // no bucket yet, so every query stops at `to` as well.
  const to = now.toISOString();
  // Rows are assigned to the last bucket whose start they reach; the first
  // start is the WHERE bound, so only the later ones need a branch.
  const bucketOf = sql.join(
    starts.slice(1).map((start, index) => sql`WHEN occurred_at < ${start} THEN ${index}`),
    sql` `,
  );
  const cells = orm.all<{
    readonly bucket: unknown;
    readonly role: string;
    readonly cost: number;
    readonly n: unknown;
  }>(
    sql`SELECT CASE ${bucketOf} ELSE ${starts.length - 1} END AS bucket, role, SUM(cost) AS cost, COUNT(*) AS n
          FROM cost_entries WHERE occurred_at >= ${from} AND occurred_at < ${to}
         GROUP BY 1, 2`,
  );
  const series = starts.map((start) => ({ start, cost: 0, entries: 0, roles: {} as Record<string, number> }));
  for (const cell of cells) {
    const point = series[Number(cell.bucket)];
    if (point === undefined) {
      continue;
    }
    point.cost += cell.cost;
    point.entries += Number(cell.n);
    point.roles[cell.role] = (point.roles[cell.role] ?? 0) + cell.cost;
  }
  const byRole = orm
    .all<{
      readonly role: string;
      readonly cost: number;
      readonly n: unknown;
      readonly input_tokens: unknown;
      readonly output_tokens: unknown;
      readonly cache_read_tokens: unknown;
      readonly cache_write_tokens: unknown;
      readonly cache_reports: unknown;
    }>(
      sql`SELECT role, SUM(cost) AS cost, COUNT(*) AS n,
               SUM(COALESCE(input_tokens, 0)) AS input_tokens,
               SUM(COALESCE(output_tokens, 0)) AS output_tokens,
               SUM(COALESCE(cache_read_tokens, 0)) AS cache_read_tokens,
               SUM(COALESCE(cache_write_tokens, 0)) AS cache_write_tokens,
               COUNT(cache_read_tokens) + COUNT(cache_write_tokens) AS cache_reports
            FROM cost_entries WHERE occurred_at >= ${from} AND occurred_at < ${to}
           GROUP BY role ORDER BY cost DESC, role`,
    )
    .map((row) => {
      const input = Number(row.input_tokens);
      const cacheRead = Number(row.cache_read_tokens);
      const cacheWrite = Number(row.cache_write_tokens);
      const cacheReported = Number(row.cache_reports) > 0;
      return {
        role: row.role,
        cost: row.cost,
        entries: Number(row.n),
        input_tokens: input,
        output_tokens: Number(row.output_tokens),
        cache_read_tokens: cacheRead,
        cache_write_tokens: cacheWrite,
        cache_hit_rate: cacheReported ? cacheHitRate(input, cacheRead, cacheWrite) : null,
      };
    });
  const agentModels = orm.all<{
    readonly provider: string | null;
    readonly model: string;
    readonly input_tokens: unknown;
    readonly cache_read_tokens: unknown;
    readonly cache_write_tokens: unknown;
    readonly cache_reports: unknown;
  }>(
    sql`SELECT provider, model,
               SUM(COALESCE(input_tokens, 0)) AS input_tokens,
               SUM(COALESCE(cache_read_tokens, 0)) AS cache_read_tokens,
               SUM(COALESCE(cache_write_tokens, 0)) AS cache_write_tokens,
               COUNT(cache_read_tokens) + COUNT(cache_write_tokens) AS cache_reports
          FROM cost_entries WHERE occurred_at >= ${from} AND occurred_at < ${to} AND role = 'agent'
         GROUP BY provider, model`,
  );
  const agentTotals = new Map<
    string,
    {
      readonly input_tokens: number;
      readonly cache_read_tokens: number;
      readonly cache_write_tokens: number;
      readonly cache_reported: boolean;
      readonly cache_hit_rate: number | null;
    }
  >(
    agentModels.map((row) => {
      const input = Number(row.input_tokens);
      const cacheRead = Number(row.cache_read_tokens);
      const cacheWrite = Number(row.cache_write_tokens);
      const cacheReported = Number(row.cache_reports) > 0;
      return [
        modelKey(row.provider, row.model),
        {
          input_tokens: input,
          cache_read_tokens: cacheRead,
          cache_write_tokens: cacheWrite,
          cache_reported: cacheReported,
          cache_hit_rate: cacheReported ? cacheHitRate(input, cacheRead, cacheWrite) : null,
        },
      ] as const;
    }),
  );
  const byModel = orm
    .all<{
      readonly provider: string | null;
      readonly model: string;
      readonly cost: number;
      readonly n: unknown;
      readonly input_tokens: unknown;
      readonly output_tokens: unknown;
      readonly cache_read_tokens: unknown;
      readonly cache_write_tokens: unknown;
    }>(
      sql`SELECT provider, model, SUM(cost) AS cost, COUNT(*) AS n,
               SUM(COALESCE(input_tokens, 0)) AS input_tokens,
               SUM(COALESCE(output_tokens, 0)) AS output_tokens,
               SUM(COALESCE(cache_read_tokens, 0)) AS cache_read_tokens,
               SUM(COALESCE(cache_write_tokens, 0)) AS cache_write_tokens
            FROM cost_entries
           WHERE occurred_at >= ${from} AND occurred_at < ${to}
           GROUP BY provider, model ORDER BY cost DESC, model, provider`,
    )
    .map((row) => {
      const agent = agentTotals.get(modelKey(row.provider, row.model));
      return {
        provider: row.provider,
        model: row.model,
        cost: row.cost,
        entries: Number(row.n),
        input_tokens: Number(row.input_tokens),
        output_tokens: Number(row.output_tokens),
        cache_read_tokens: Number(row.cache_read_tokens),
        cache_write_tokens: Number(row.cache_write_tokens),
        agent_input_tokens: agent?.input_tokens ?? 0,
        agent_cache_read_tokens: agent?.cache_read_tokens ?? 0,
        agent_cache_write_tokens: agent?.cache_write_tokens ?? 0,
        agent_cache_reported: agent?.cache_reported ?? false,
        agent_cache_hit_rate: agent?.cache_hit_rate ?? null,
      };
    });
  const [free] = orm.all<{ readonly n: unknown }>(
    sql`SELECT COUNT(*) AS n FROM cost_entries
         WHERE occurred_at >= ${from} AND occurred_at < ${to} AND cost = 0`,
  );
  const tokens = byRole.reduce(
    (totals, row) => ({
      input_tokens: totals.input_tokens + row.input_tokens,
      output_tokens: totals.output_tokens + row.output_tokens,
      cache_read_tokens: totals.cache_read_tokens + row.cache_read_tokens,
      cache_write_tokens: totals.cache_write_tokens + row.cache_write_tokens,
    }),
    { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
  );
  const agentRole = byRole.find((row) => row.role === 'agent');
  return {
    range: query.range,
    timezone: query.timezone,
    bucket,
    from,
    to,
    total_cost: byRole.reduce((sum, row) => sum + row.cost, 0),
    entry_count: byRole.reduce((sum, row) => sum + row.entries, 0),
    free_entry_count: Number(free?.n ?? 0),
    tokens,
    agent_cache_hit_rate: agentRole?.cache_hit_rate ?? null,
    series,
    by_role: byRole,
    by_model: byModel,
  };
}

/** `cache_read / (input + cache_read + cache_write)`, or `null` when nothing was sent. */
function cacheHitRate(input: number, cacheRead: number, cacheWrite: number): number | null {
  const denominator = input + cacheRead + cacheWrite;
  return denominator > 0 ? cacheRead / denominator : null;
}

/** A model total's key; provider is nullable, unlike model. */
function modelKey(provider: string | null, model: string): string {
  return `${provider ?? ''}\u0000${model}`;
}

/** Bucket starts as UTC milliseconds, oldest first; the last one holds `nowMs`. */
function bucketStarts(bucket: 'hour' | 'day', count: number, timezone: string, nowMs: number): number[] {
  if (bucket === 'hour') {
    // One zone hour at a time, each found from a moment inside it, so a
    // half-hour shift cannot push the earlier starts off the wall clock.
    const starts = [hourStart(timezone, nowMs)];
    while (starts.length < count) {
      starts.unshift(hourStart(timezone, (starts[0] ?? nowMs) - 1_000));
    }
    return starts;
  }
  const today = wallClock(timezone, nowMs);
  // Date.UTC normalizes day underflow across month and year boundaries.
  return Array.from({ length: count }, (_, index) =>
    wallToInstant(Date.UTC(today.year, today.month - 1, today.day - (count - 1 - index)), timezone),
  );
}

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(timezone: string, ms: number): WallClock {
  let formatter = formatters.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timezone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** The zone's wall clock at `ms`, written as if it were UTC (whole seconds). */
function wallAt(timezone: string, ms: number): number {
  const wall = wallClock(timezone, ms);
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
}

/**
 * The start of the zone hour that holds `ms`, never after it: the latest
 * moment whose wall clock reads the top of that hour, so a fall-back that
 * repeats a whole hour starts it again rather than merging the two. When a
 * spring-forward jump skips the top of the hour (Lord Howe goes from 02:00 to
 * 02:30), the hour starts at the jump, its first existing moment. Within three
 * hours only the offset at `ms` and the one before a shift can apply.
 */
function hourStart(timezone: string, ms: number): number {
  const at = Math.floor(ms / 1_000) * 1_000;
  const wall = wallClock(timezone, at);
  const top = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour);
  const offsetNow = top + (wall.minute * 60 + wall.second) * 1_000 - at;
  const offsetBefore = wallAt(timezone, at - 3 * HOUR_MS) - (at - 3 * HOUR_MS);
  const valid = [top - offsetNow, top - offsetBefore].filter(
    (instant) => instant <= at && wallAt(timezone, instant) === top,
  );
  if (valid.length > 0) {
    return Math.max(...valid);
  }
  // The skipped top read on the new offset falls before the jump, on the old one after it.
  let before = top - offsetNow;
  let after = Math.min(top - offsetBefore, at);
  while (after - before > 1_000) {
    const middle = before + Math.floor((after - before) / 2_000) * 1_000;
    if (wallAt(timezone, middle) - middle === offsetNow) {
      after = middle;
    } else {
      before = middle;
    }
  }
  return after;
}

/**
 * The instant a wall-clock time (written as if it were UTC) names in the zone.
 * The offsets a day either side are the only two that can apply around one
 * time; whichever reproduces the wall time wins, the earlier one when a
 * fall-back repeats it. A wall time a spring-forward jump skips (some zones
 * skip midnight itself) resolves to the first instant after the gap, so a day
 * still starts at its first existing moment.
 */
function wallToInstant(wallMs: number, timezone: string): number {
  const candidates = [wallMs - DAY_MS, wallMs + DAY_MS].map((probe) => wallMs - (wallAt(timezone, probe) - probe));
  const valid = candidates.filter((instant) => wallAt(timezone, instant) === wallMs);
  return valid.length > 0 ? Math.min(...valid) : Math.max(...candidates);
}
