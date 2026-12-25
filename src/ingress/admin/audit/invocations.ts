import { type SQL, sql } from 'drizzle-orm';
import type { RawConfig } from '../../../platform/config/index.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { telegramIdentity } from '../../../store/host-scope.ts';
import { invocations } from '../../../store/schema/index.ts';
import type { Orm } from '../../../store/store.ts';
import { AdminQueryError, assertToken, bit, optionalFilter } from '../../../store/admin-query/common.ts';
import {
  idSnapshot,
  type ListQuery,
  type Page,
  parseWindow,
  snapshotCounts,
  snapshotPage,
  whereSql,
} from '../../../store/admin-query/listing.ts';
import { parseConfiguredChatFilter, parseHostFilter } from '../../../store/admin-query/hosts.ts';
import { loadMatchedMessages, matchedMessagesExists, parseInvocationMessageFilter } from './invocation-search.ts';

/**
 * The chat-identity columns every listing that reports a Chat selects through
 * `INVOCATION_CHAT_COLUMNS`, so one reader shapes them all.
 */
export interface InvocationChatColumns {
  readonly host_kind: HostKind;
  /** Internal chat row; a room's id is this value. */
  readonly chat_id: bigint;
  /** NULL on virtual rooms. */
  readonly telegram_chat_id: bigint | null;
  readonly chat_type: string;
  readonly chat_title: string | null;
  readonly chat_username: string | null;
  readonly message_thread_id: bigint;
}

export interface InvocationListRow extends InvocationChatColumns {
  readonly id: bigint;
  readonly state: string;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly completion_reason: string | null;
  readonly error_code: string | null;
  readonly sends_used: bigint;
  readonly tool_calls_used: bigint;
  readonly turns_used: bigint;
  readonly side_effect_started: bigint;
  readonly config_hash: string;
  readonly tool_call_count: bigint;
  /**
   * Tokens this invocation consumed under the daily-budget definition
   * (`meteredTokens`): input, output, cache read and cache write. The cache
   * counters are also reported on their own as a breakdown of this total.
   */
  readonly total_tokens: bigint;
  readonly cache_read_tokens: bigint;
  readonly cache_write_tokens: bigint;
  readonly total_cost: number | null;
}

/** `model_calls.model` is stored verbatim; the bound matches the replay override. */
const MAX_MODEL_FILTER_LENGTH = 256;

export const INVOCATION_CHAT_COLUMNS = sql`ch.host_kind, ch.id AS chat_id, ch.host_chat_id AS telegram_chat_id, ch.type AS chat_type,
              ch.title AS chat_title, ch.username AS chat_username, c.message_thread_id`;

export function listInvocations(orm: Orm, query: ListQuery, config?: RawConfig): Page<Record<string, unknown>> {
  const window = parseWindow(query);
  const snapshot = idSnapshot(orm, invocations.id, sql`i.id`, query.as_of);
  const conditions: SQL[] = [];
  if (query.state !== undefined && query.state !== null && query.state.length > 0) {
    conditions.push(sql`i.state = ${assertToken(query.state, 'state')}`);
  }
  const host = parseHostFilter(query.host);
  if (host !== undefined) {
    conditions.push(sql`ch.host_kind = ${host}`);
  }
  if (optionalFilter(query.chat) !== undefined) {
    const chat = parseConfiguredChatFilter(query);
    conditions.push(
      chat === undefined ? sql`1 = 0` : sql`ch.host_kind = ${chat.hostKind} AND ch.host_chat_id = ${chat.hostChatId}`,
    );
  }
  const model = optionalFilter(query.model);
  if (model !== undefined) {
    if (model.trim().length === 0 || model.length > MAX_MODEL_FILTER_LENGTH || /\p{Cc}/u.test(model)) {
      throw new AdminQueryError(
        'invalid_model',
        `model must be 1 to ${MAX_MODEL_FILTER_LENGTH} characters without control characters`,
      );
    }
    // The agent model is what the invocation actually ran on; vision and
    // auxiliary calls belong to other models and never make a row match.
    conditions.push(
      sql`EXISTS (SELECT 1 FROM model_calls mc WHERE mc.invocation_id = i.id AND mc.role = 'agent' AND mc.model = ${model})`,
    );
  }
  const filter = parseInvocationMessageFilter(orm, query, config);
  if (filter !== null) {
    conditions.push(matchedMessagesExists(filter));
  }
  const from = sql`FROM invocations i
       JOIN conversations c ON c.id = i.conversation_id
       JOIN chats ch ON ch.id = c.chat_id`;
  const counts = snapshotCounts(snapshot);
  const [count] = orm.all<{ readonly total: unknown; readonly fresh: unknown }>(
    sql`SELECT ${counts.total} AS total, ${counts.fresh} AS fresh ${from} ${whereSql(conditions)}`,
  );
  const rows =
    orm.all<InvocationListRow>(sql`SELECT i.id, i.state, i.created_at, i.started_at, i.finished_at, i.completion_reason, i.error_code,
              i.sends_used, i.tool_calls_used, i.turns_used, i.side_effect_started, i.config_hash,
              ${INVOCATION_CHAT_COLUMNS},
              (SELECT COUNT(*) FROM tool_calls tc WHERE tc.invocation_id = i.id) AS tool_call_count,
              (SELECT COALESCE(SUM(COALESCE(mc.input_tokens, 0) + COALESCE(mc.output_tokens, 0) + COALESCE(mc.cache_read_tokens, 0) + COALESCE(mc.cache_write_tokens, 0)), 0) FROM model_calls mc WHERE mc.invocation_id = i.id) AS total_tokens,
              (SELECT COALESCE(SUM(mc.cache_read_tokens), 0) FROM model_calls mc WHERE mc.invocation_id = i.id) AS cache_read_tokens,
              (SELECT COALESCE(SUM(mc.cache_write_tokens), 0) FROM model_calls mc WHERE mc.invocation_id = i.id) AS cache_write_tokens,
              (SELECT SUM(mc.cost) FROM model_calls mc WHERE mc.invocation_id = i.id) AS total_cost
       ${from}
       ${whereSql([...conditions, snapshot.within])}
       ORDER BY i.id DESC
       LIMIT ${BigInt(window.limit)} OFFSET ${BigInt(window.offset)}`);
  const matchedByInvocation =
    filter === null
      ? null
      : loadMatchedMessages(
          orm,
          rows.map((row) => row.id),
          filter,
        );
  const items = rows.map((row) => {
    const item = {
      id: row.id.toString(),
      state: row.state,
      created_at: row.created_at,
      started_at: row.started_at,
      finished_at: row.finished_at,
      completion_reason: row.completion_reason,
      error_code: row.error_code,
      sends_used: Number(row.sends_used),
      tool_calls_used: Number(row.tool_calls_used),
      turns_used: Number(row.turns_used),
      side_effect_started: bit(row.side_effect_started),
      config_hash: row.config_hash,
      chat: invocationChat(row),
      tool_call_count: Number(row.tool_call_count),
      total_tokens: Number(row.total_tokens),
      cache_read_tokens: Number(row.cache_read_tokens),
      cache_write_tokens: Number(row.cache_write_tokens),
      total_cost: row.total_cost,
    };
    if (matchedByInvocation === null) {
      return item;
    }
    return { ...item, matched_messages: matchedByInvocation.get(row.id.toString()) ?? [] };
  });
  return snapshotPage(items, count, window, snapshot);
}

/**
 * Each host names its chat in its own identity column: a Telegram chat by its
 * Telegram id, a room by its own id, any other host's chat by the id that host
 * knows it by. The columns a host does not own are null (or absent), so a reader
 * never mistakes one host's id for another's, and `room_id` is only ever a room.
 */
export function invocationChat(row: InvocationChatColumns): Record<string, unknown> {
  const common = {
    type: row.chat_type,
    title: row.chat_title,
    username: row.chat_username,
    message_thread_id: Number(row.message_thread_id),
  };
  switch (row.host_kind) {
    case 'telegram':
      return {
        host_kind: row.host_kind,
        telegram_chat_id: telegramIdentity(row.telegram_chat_id, 'chats.host_chat_id').toString(),
        room_id: null,
        ...common,
      };
    case 'playground':
      return { host_kind: row.host_kind, telegram_chat_id: null, room_id: row.chat_id.toString(), ...common };
    case 'discord':
      return {
        host_kind: row.host_kind,
        telegram_chat_id: null,
        room_id: null,
        host_chat_id: telegramIdentity(row.telegram_chat_id, 'chats.host_chat_id').toString(),
        ...common,
      };
    default: {
      const unreachable: never = row.host_kind;
      return unreachable;
    }
  }
}
