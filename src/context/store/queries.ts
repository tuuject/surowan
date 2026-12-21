import { type SQL, sql } from 'drizzle-orm';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { hostKindsSql } from '../../store/host-scope.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { ConversationContextSummary } from './types.ts';

interface ConversationContextSummaryRow {
  readonly conversation_id: bigint;
  readonly host_chat_id: bigint | null;
  readonly message_thread_id: bigint;
  readonly head_seq: bigint;
  readonly next_seq: bigint;
  readonly send_count_total: bigint;
  readonly message_count: bigint;
  readonly last_active_at: string;
  readonly last_gc_at: string | null;
  readonly active_invocation_id: bigint | null;
}

interface ConversationContextFilter {
  readonly conversationId?: bigint;
  /** One host's chat by its native id: both halves, since the same native id may exist once per host. */
  readonly chat?: { readonly hostKind: HostKind; readonly hostChatId: bigint };
}

function contextFilterSql(filter: ConversationContextFilter): SQL {
  const conditions: SQL[] = [];
  if (filter.conversationId !== undefined) {
    conditions.push(sql`cc.conversation_id = ${filter.conversationId}`);
  }
  if (filter.chat !== undefined) {
    conditions.push(
      hostKindsSql('c.host_kind', [filter.chat.hostKind]),
      sql`c.host_chat_id = ${filter.chat.hostChatId}`,
    );
  }
  return conditions.length === 0 ? sql`1 = 1` : sql.join(conditions, sql` AND `);
}

/** Counts every Conversation Context matching the same filter as the list query. */
export function countConversationContexts(store: BusinessStore, filter: ConversationContextFilter = {}): number {
  const row = store.orm.get<{ count: bigint }>(
    sql`SELECT COUNT(*) AS count
        FROM conversation_contexts cc
        JOIN conversations v ON v.id = cc.conversation_id
        JOIN chats c ON c.id = v.chat_id
        WHERE ${contextFilterSql(filter)}`,
  );
  return Number(row?.count ?? 0n);
}

/** Read-only projection used by `/status` and the Admin Panel. */
export function listConversationContexts(
  store: BusinessStore,
  filter: ConversationContextFilter & { readonly limit?: number } = {},
): ConversationContextSummary[] {
  const where = contextFilterSql(filter);
  return store.orm
    .all<ConversationContextSummaryRow>(
      sql`SELECT cc.conversation_id, c.host_chat_id, v.message_thread_id, cc.head_seq, cc.next_seq,
                 cc.send_count_total, cc.last_active_at, cc.last_gc_at, cc.active_invocation_id,
                 (SELECT COUNT(*) FROM context_messages cm
                   WHERE cm.context_id = cc.id AND cm.seq >= cc.head_seq) AS message_count
          FROM conversation_contexts cc
          JOIN conversations v ON v.id = cc.conversation_id
          JOIN chats c ON c.id = v.chat_id
          WHERE ${where}
          ORDER BY cc.last_active_at DESC, cc.id DESC
          LIMIT ${BigInt(filter.limit ?? 50)}`,
    )
    .map((row) => ({
      conversationId: row.conversation_id,
      hostChatId: row.host_chat_id,
      messageThreadId: row.message_thread_id,
      headSeq: row.head_seq,
      nextSeq: row.next_seq,
      sendCountTotal: row.send_count_total,
      messageCount: row.message_count,
      lastActiveAt: row.last_active_at,
      lastGcAt: row.last_gc_at,
      activeInvocationId: row.active_invocation_id,
    }));
}
