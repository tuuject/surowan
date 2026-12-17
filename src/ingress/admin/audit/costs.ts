import { type SQL, sql } from 'drizzle-orm';
import type { RawConfig } from '../../../platform/config/index.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { MessageTimeError, parseMessageTimeInstant } from '../../../platform/message-time.ts';
import { costEntries } from '../../../store/schema/index.ts';
import type { Orm } from '../../../store/store.ts';
import { invocationChat } from './invocations.ts';
import {
  AdminQueryError,
  bit,
  idSnapshot,
  type ListQuery,
  num,
  optionalFilter,
  type Page,
  parseConfiguredChatFilter,
  parseHostFilter,
  parseWindow,
  snapshotCounts,
  snapshotPage,
  whereSql,
} from './shared.ts';

export { costSummary, parseCostSummaryQuery } from './cost-summary.ts';

/** Every `cost_entries.role` a writer in src/store/cost-ledger.ts produces. */
export const COST_ROLES = [
  'agent',
  'vision_chat',
  'vision_sticker',
  'doctor',
  'tool',
  'mouthpiece',
  'decision',
  'replay',
  'image_generation',
] as const;

/** Same bound as the invocation list's model filter. */
const MAX_MODEL_FILTER_LENGTH = 256;

interface CostEntryRow {
  readonly id: bigint;
  readonly source: string;
  readonly occurred_at: string;
  readonly role: string;
  readonly provider: string | null;
  readonly model: string;
  readonly input_tokens: bigint | null;
  readonly output_tokens: bigint | null;
  readonly cache_read_tokens: bigint | null;
  readonly cache_write_tokens: bigint | null;
  readonly cost: number;
  readonly invocation_id: bigint | null;
  readonly invocation_available: bigint;
  readonly image_generation_id: string | null;
  readonly image_generation_available: bigint;
  readonly chat_id: bigint | null;
  readonly host_kind: HostKind | null;
  readonly host_chat_id: bigint | null;
  readonly chat_type: string | null;
  readonly chat_title: string | null;
  readonly chat_username: string | null;
  readonly message_thread_id: bigint | null;
}

export interface CostListQuery extends ListQuery {
  readonly role?: string | null;
  readonly billing?: string | null;
}

/**
 * The ledger, newest first. Entries outlive the audit rows they link to: an
 * invocation link is `available` only while an invocation with the recorded id
 * and creation time still exists, so a purged one (or a later row that reused
 * its id) never resolves. Bare `from`/`to` timestamps read in the global
 * timezone, as on the invocation list. `billing=paid` keeps charges above zero
 * and `billing=free` keeps zero-cost (free) entries; omitted keeps both.
 * `total_cost` sums the snapshot rows matching the filters, not just the page.
 */
export function listCosts(
  orm: Orm,
  query: CostListQuery,
  config: RawConfig,
): Page<Record<string, unknown>> & { readonly total_cost: number } {
  const window = parseWindow(query);
  const snapshot = idSnapshot(orm, costEntries.id, sql`ce.id`, query.as_of);
  const conditions = costConditions(query, config);
  const counts = snapshotCounts(snapshot);
  const [count] = orm.all<{ readonly total: unknown; readonly fresh: unknown; readonly total_cost: number | null }>(
    sql`SELECT ${counts.total} AS total, ${counts.fresh} AS fresh,
               SUM(ce.cost) FILTER (WHERE ${snapshot.within}) AS total_cost
          FROM cost_entries ce ${whereSql(conditions)}`,
  );
  const rows = orm.all<CostEntryRow>(sql`SELECT ce.id, ce.source, ce.occurred_at, ce.role, ce.provider, ce.model,
            ce.input_tokens, ce.output_tokens, ce.cache_read_tokens, ce.cache_write_tokens, ce.cost,
            ce.invocation_id,
            EXISTS (SELECT 1 FROM invocations i
                     WHERE i.id = ce.invocation_id AND i.created_at = ce.invocation_created_at) AS invocation_available,
            ce.image_generation_id,
            EXISTS (SELECT 1 FROM image_generations g WHERE g.id = ce.image_generation_id) AS image_generation_available,
            ce.chat_id, ce.host_kind, ce.host_chat_id, ce.chat_type, ce.chat_title, ce.chat_username, ce.message_thread_id
       FROM cost_entries ce
       ${whereSql([...conditions, snapshot.within])}
      ORDER BY ce.id DESC
      LIMIT ${BigInt(window.limit)} OFFSET ${BigInt(window.offset)}`);
  return {
    ...snapshotPage(rows.map(costEntryItem), count, window, snapshot),
    total_cost: count?.total_cost ?? 0,
  };
}

function costConditions(query: CostListQuery, config: RawConfig): SQL[] {
  const conditions: SQL[] = [];
  const role = optionalFilter(query.role);
  if (role !== undefined) {
    if (!(COST_ROLES as readonly string[]).includes(role)) {
      throw new AdminQueryError('invalid_role', `role must be one of ${COST_ROLES.join(', ')}`);
    }
    conditions.push(sql`ce.role = ${role}`);
  }
  const billing = optionalFilter(query.billing);
  if (billing !== undefined) {
    if (billing !== 'paid' && billing !== 'free') {
      throw new AdminQueryError('invalid_billing', 'billing must be one of paid, free');
    }
    conditions.push(billing === 'paid' ? sql`ce.cost > 0` : sql`ce.cost = 0`);
  }
  const model = optionalFilter(query.model);
  if (model !== undefined) {
    if (model.trim().length === 0 || model.length > MAX_MODEL_FILTER_LENGTH || /\p{Cc}/u.test(model)) {
      throw new AdminQueryError(
        'invalid_model',
        `model must be 1 to ${MAX_MODEL_FILTER_LENGTH} characters without control characters`,
      );
    }
    conditions.push(sql`ce.model = ${model}`);
  }
  const host = parseHostFilter(query.host);
  if (host !== undefined) {
    conditions.push(sql`ce.host_kind = ${host}`);
  }
  if (optionalFilter(query.chat) !== undefined) {
    const chat = parseConfiguredChatFilter(query);
    conditions.push(
      chat === undefined ? sql`1 = 0` : sql`ce.host_kind = ${chat.hostKind} AND ce.host_chat_id = ${chat.hostChatId}`,
    );
  }
  const from = timeBound(query.from, 'invalid_from', config);
  const to = timeBound(query.to, 'invalid_to', config);
  if (from !== null && to !== null && from >= to) {
    throw new AdminQueryError('invalid_time_range', 'from must be earlier than to');
  }
  if (from !== null) {
    conditions.push(sql`ce.occurred_at >= ${from}`);
  }
  if (to !== null) {
    conditions.push(sql`ce.occurred_at < ${to}`);
  }
  return conditions;
}

function timeBound(value: string | null | undefined, code: string, config: RawConfig): string | null {
  const text = optionalFilter(value);
  if (text === undefined) {
    return null;
  }
  try {
    return parseMessageTimeInstant(text, { timezone: config.timezone });
  } catch (error) {
    if (error instanceof MessageTimeError) {
      throw new AdminQueryError(code, error.message);
    }
    throw error;
  }
}

function costEntryItem(row: CostEntryRow): Record<string, unknown> {
  return {
    id: row.id.toString(),
    occurred_at: row.occurred_at,
    source: row.source,
    role: row.role,
    provider: row.provider,
    model: row.model,
    input_tokens: num(row.input_tokens),
    output_tokens: num(row.output_tokens),
    cache_read_tokens: num(row.cache_read_tokens),
    cache_write_tokens: num(row.cache_write_tokens),
    cost: row.cost,
    invocation:
      row.invocation_id === null
        ? null
        : { id: row.invocation_id.toString(), available: bit(row.invocation_available) },
    image_generation:
      row.image_generation_id === null
        ? null
        : { id: row.image_generation_id, available: bit(row.image_generation_available) },
    chat:
      row.host_kind === null || row.chat_id === null
        ? null
        : invocationChat({
            host_kind: row.host_kind,
            chat_id: row.chat_id,
            telegram_chat_id: row.host_chat_id,
            chat_type: row.chat_type ?? '',
            chat_title: row.chat_title,
            chat_username: row.chat_username,
            message_thread_id: row.message_thread_id ?? 0n,
          }),
  };
}
