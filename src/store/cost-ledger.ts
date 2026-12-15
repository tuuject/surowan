import { type SQL, sql } from 'drizzle-orm';
import type { Orm } from './store.ts';

/**
 * The writers of the permanent spending ledger (`cost_entries`, migration 075).
 *
 * Every code path that writes a `cost` into `model_calls` or
 * `bucket_decisions` calls the matching function right after that write, in
 * the same transaction, and test/conventions/source-rules.test.ts holds every
 * writer to it. Those charges are copied from the audit row itself rather than
 * from the caller's numbers, so the two can never disagree. This is not done
 * with triggers: a trigger that joins `invocations` or `chats` makes every
 * future rebuild of those tables fail at its RENAME, and rebuilding
 * `model_calls` (which migrations 034 and 070 did) silently drops it.
 *
 * Every function is idempotent: a row is keyed by the record it bills, so a
 * second call refreshes the same ledger row instead of charging twice. A
 * missing record, or a cost that is NULL or not positive, records nothing.
 */

const LEDGER_COLUMNS = sql`source, source_ref, source_created_at, occurred_at, role, provider, model,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost,
  invocation_id, invocation_created_at, image_generation_id,
  chat_id, host_kind, host_chat_id, chat_type, chat_title, chat_username, message_thread_id`;

/** The Chat snapshot columns, read from `ch` and `c` aliases the caller joins. */
const CHAT_SNAPSHOT = sql`ch.id, ch.host_kind, ch.host_chat_id, ch.type, ch.title, ch.username, c.message_thread_id`;

/** A re-recorded charge keeps its links and Chat snapshot; only the billed figures follow the record. */
const REFRESH_CHARGE = sql`ON CONFLICT (source, source_ref, source_created_at) DO UPDATE SET
  occurred_at = excluded.occurred_at,
  input_tokens = excluded.input_tokens,
  output_tokens = excluded.output_tokens,
  cache_read_tokens = excluded.cache_read_tokens,
  cache_write_tokens = excluded.cache_write_tokens,
  cost = excluded.cost`;

function insertCharge(orm: Orm, select: SQL): void {
  orm.run(sql`INSERT INTO cost_entries (${LEDGER_COLUMNS}) ${select} ${REFRESH_CHARGE}`);
}

/** Copies the charge of one settled `model_calls` row; the Chat comes from its invocation, if any. */
export function recordModelCallCharge(orm: Orm, modelCallId: bigint): void {
  insertCharge(
    orm,
    sql`SELECT 'model_call', CAST(mc.id AS TEXT), mc.created_at, COALESCE(mc.finished_at, mc.created_at), mc.role,
           mc.provider, mc.model, mc.input_tokens, mc.output_tokens, mc.cache_read_tokens, mc.cache_write_tokens, mc.cost,
           i.id, i.created_at, NULL, ${CHAT_SNAPSHOT}
      FROM model_calls mc
      LEFT JOIN invocations i ON i.id = mc.invocation_id
      LEFT JOIN conversations c ON c.id = i.conversation_id
      LEFT JOIN chats ch ON ch.id = c.chat_id
     WHERE mc.id = ${modelCallId} AND mc.cost > 0`,
  );
}

/**
 * Copies the charge of one settled Decisions gate request. The request has no
 * provider alias or invocation of its own; only its input tokens are reported.
 */
export function recordDecisionCharge(orm: Orm, decisionId: bigint): void {
  insertCharge(
    orm,
    sql`SELECT 'decision', CAST(d.id AS TEXT), d.created_at, COALESCE(d.finished_at, d.created_at), 'decision',
           NULL, d.model, d.input_tokens, NULL, NULL, NULL, d.cost,
           NULL, NULL, NULL, ${CHAT_SNAPSHOT}
      FROM bucket_decisions d
      LEFT JOIN conversations c ON c.id = d.conversation_id
      LEFT JOIN chats ch ON ch.id = c.chat_id
     WHERE d.id = ${decisionId} AND d.cost > 0`,
  );
}

/**
 * Copies the charge an image provider reported for one finished generation
 * attempt (`usage.cost`, with OpenRouter's token names). An agent-submitted
 * generation names its Conversation in its actor id (`agent:<id>`), which
 * gives the Chat; uploads and panel generations have none.
 */
export function recordImageAttemptCharge(orm: Orm, attemptId: string): void {
  insertCharge(
    orm,
    sql`SELECT 'image_attempt', a.id, a.started_at, COALESCE(a.finished_at, a.started_at), 'image_generation',
           json_extract(g.snapshot, '$.model.provider'),
           COALESCE(json_extract(g.snapshot, '$.model.upstreamModel'), json_extract(g.snapshot, '$.model.id')),
           CAST(json_extract(a.usage, '$.prompt_tokens') AS INTEGER),
           CAST(json_extract(a.usage, '$.completion_tokens') AS INTEGER), NULL, NULL,
           CAST(json_extract(a.usage, '$.cost') AS REAL),
           NULL, NULL, g.id, ${CHAT_SNAPSHOT}
      FROM image_generation_attempts a
      JOIN image_generations g ON g.id = a.generation_id
      LEFT JOIN conversations c ON g.actor_id GLOB 'agent:[0-9]*' AND c.id = CAST(substr(g.actor_id, 7) AS INTEGER)
      LEFT JOIN chats ch ON ch.id = c.chat_id
     WHERE a.id = ${attemptId} AND json_type(a.usage, '$.cost') IN ('integer', 'real')
       AND json_extract(a.usage, '$.cost') > 0`,
  );
}

export interface ReplayCharge {
  /** The replay's own id; a replay keeps no audit row, so this is its only key. */
  readonly replayId: string;
  readonly invocationId: bigint;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly provider: string;
  readonly model: string;
  readonly usage: {
    readonly input: number;
    readonly output: number;
    readonly cache_read: number;
    readonly cache_write: number;
    readonly cost: number;
  };
}

/** Records what an administrator's invocation replay spent; the Chat is the replayed invocation's. */
export function recordReplayCharge(orm: Orm, charge: ReplayCharge): void {
  if (!(charge.usage.cost > 0)) {
    return;
  }
  const { usage } = charge;
  insertCharge(
    orm,
    sql`SELECT 'replay', ${charge.replayId}, ${charge.startedAt}, ${charge.finishedAt}, 'replay',
           ${charge.provider}, ${charge.model}, ${BigInt(usage.input)}, ${BigInt(usage.output)},
           ${BigInt(usage.cache_read)}, ${BigInt(usage.cache_write)}, ${usage.cost},
           i.id, i.created_at, NULL, ${CHAT_SNAPSHOT}
      FROM (SELECT 1) AS one
      LEFT JOIN invocations i ON i.id = ${charge.invocationId}
      LEFT JOIN conversations c ON c.id = i.conversation_id
      LEFT JOIN chats ch ON ch.id = c.chat_id
     WHERE true`,
  );
}
