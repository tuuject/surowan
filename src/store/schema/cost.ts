import { sql } from 'drizzle-orm';
import { check, index, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sqliteBigInt, sqliteBigIntId } from './shared.ts';

export type CostSource = 'model_call' | 'decision' | 'replay' | 'image_attempt';

/**
 * The permanent spending ledger (migrations 075 and 076). Rows are written by
 * `src/store/cost-ledger.ts` and are never purged, so no column references
 * another table: the invocation, image generation and Chat columns are values,
 * the Chat columns a snapshot from settle time (a replay's from its start).
 */
export const costEntries = sqliteTable(
  'cost_entries',
  {
    id: sqliteBigIntId('id').primaryKey(),
    source: text('source').$type<CostSource>().notNull(),
    /** The billed record's id as text (a replay's replay id); with `sourceCreatedAt` it survives id reuse. */
    sourceRef: text('source_ref').notNull(),
    sourceCreatedAt: text('source_created_at').notNull(),
    occurredAt: text('occurred_at').notNull(),
    /** A `model_calls.role`, or `decision`, `replay`, `image_generation`. */
    role: text('role').notNull(),
    provider: text('provider'),
    model: text('model').notNull(),
    inputTokens: sqliteBigInt('input_tokens'),
    outputTokens: sqliteBigInt('output_tokens'),
    cacheReadTokens: sqliteBigInt('cache_read_tokens'),
    cacheWriteTokens: sqliteBigInt('cache_write_tokens'),
    cost: real('cost').notNull(),
    invocationId: sqliteBigInt('invocation_id'),
    /** With `invocationId`, tells the linked invocation apart from a later row that reused its id. */
    invocationCreatedAt: text('invocation_created_at'),
    imageGenerationId: text('image_generation_id'),
    chatId: sqliteBigInt('chat_id'),
    hostKind: text('host_kind'),
    hostChatId: sqliteBigInt('host_chat_id'),
    chatType: text('chat_type'),
    chatTitle: text('chat_title'),
    chatUsername: text('chat_username'),
    messageThreadId: sqliteBigInt('message_thread_id'),
  },
  (t) => [
    check('cost_entries_source_check', sql`source IN ('model_call', 'decision', 'replay', 'image_attempt')`),
    check('cost_entries_cost_check', sql`cost >= 0`),
    uniqueIndex('cost_entries_source_unique').on(t.source, t.sourceRef, t.sourceCreatedAt),
    index('cost_entries_occurred_idx').on(t.occurredAt),
  ],
);
