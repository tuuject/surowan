import { and, desc, eq, gte, inArray, type SQL, sql } from 'drizzle-orm';
import { hostsWhere } from '../../../platform/host-profile.ts';
import { MAX_PAYLOAD_PREVIEW_LENGTH } from '../../../store/admin-query/common.ts';
import { chatIdentityFields, parseNativeHostScope } from '../../../store/admin-query/hosts.ts';
import {
  type ListQuery,
  type Page,
  parseWindow,
  snapshotCounts,
  snapshotPage,
  timeSnapshot,
} from '../../../store/admin-query/listing.ts';
import {
  chats,
  contextMessages,
  contextRefs,
  conversationContexts,
  conversations,
} from '../../../store/schema/index.ts';
import type { Orm } from '../../../store/store.ts';
import { toolContentView } from '../tool-images.ts';

interface ConversationContextRow {
  readonly id: bigint;
  readonly conversation_id: bigint;
  readonly chat_host_kind: string;
  /** The chat id its host knows it by; the contexts listed here belong to hosts that have one. */
  readonly host_chat_id: bigint | null;
  readonly chat_type: string;
  readonly chat_title: string | null;
  readonly message_thread_id: bigint;
  readonly head_seq: bigint;
  readonly next_seq: bigint;
  readonly send_count_total: bigint;
  readonly system_prompt_hash: string;
  readonly last_active_at: string;
  readonly last_gc_at: string | null;
  readonly active_invocation_id: bigint | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly message_count: bigint;
}

const CONTEXT_FIELDS = {
  id: conversationContexts.id,
  conversation_id: conversationContexts.conversationId,
  chat_host_kind: chats.hostKind,
  host_chat_id: chats.hostChatId,
  chat_type: chats.type,
  chat_title: chats.title,
  message_thread_id: conversations.messageThreadId,
  head_seq: conversationContexts.headSeq,
  next_seq: conversationContexts.nextSeq,
  send_count_total: conversationContexts.sendCountTotal,
  system_prompt_hash: conversationContexts.systemPromptHash,
  last_active_at: conversationContexts.lastActiveAt,
  last_gc_at: conversationContexts.lastGcAt,
  active_invocation_id: conversationContexts.activeInvocationId,
  created_at: conversationContexts.createdAt,
  updated_at: conversationContexts.updatedAt,
  message_count: sql<bigint>`(SELECT COUNT(*) FROM context_messages cm WHERE cm.context_id = ${conversationContexts.id} AND cm.seq >= ${conversationContexts.headSeq})`,
};

/**
 * Recently active first. The snapshot is taken on `last_active_at`: a context
 * that becomes active after it leaves its old position and counts towards
 * `new_count`, so it reappears at the top once the client takes a new snapshot.
 */
export function listConversationContexts(orm: Orm, query: ListQuery): Page<Record<string, unknown>> {
  const window = parseWindow(query);
  const snapshot = timeSnapshot(orm, conversationContexts.lastActiveAt, conversationContexts.lastActiveAt, query.as_of);
  const conditions = contextScope(query);
  const count = orm
    .select(snapshotCounts(snapshot))
    .from(conversationContexts)
    .innerJoin(conversations, eq(conversations.id, conversationContexts.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(and(...conditions))
    .get();
  const rows = orm
    .select(CONTEXT_FIELDS)
    .from(conversationContexts)
    .innerJoin(conversations, eq(conversations.id, conversationContexts.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(and(...conditions, snapshot.within))
    .orderBy(desc(conversationContexts.lastActiveAt), desc(conversationContexts.id))
    .limit(window.limit)
    .offset(window.offset)
    .all();
  return snapshotPage(rows.map(contextListItem), count, window, snapshot);
}

/**
 * The contexts of chats that have an id of their own (virtual rooms are out of
 * scope here): Telegram's unless `?host=` names another such host, and `?chat=`
 * names a chat of that host.
 */
function contextScope(query: ListQuery): SQL[] {
  const scope = parseNativeHostScope(query);
  return [
    eq(chats.hostKind, scope.hostKind),
    ...(scope.hostChatId === undefined ? [] : [eq(chats.hostChatId, scope.hostChatId)]),
  ];
}

export function getConversationContext(orm: Orm, conversationId: bigint): Record<string, unknown> | null {
  const context = orm
    .select(CONTEXT_FIELDS)
    .from(conversationContexts)
    .innerJoin(conversations, eq(conversations.id, conversationContexts.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(
      and(
        inArray(chats.hostKind, [...hostsWhere((profile) => profile.chatSource === 'config')]),
        eq(conversationContexts.conversationId, conversationId),
      ),
    )
    .get();
  if (context === undefined) {
    return null;
  }
  const messageRows = orm
    .select({
      seq: contextMessages.seq,
      role: contextMessages.role,
      payload_json: contextMessages.payloadJson,
      invocation_id: contextMessages.invocationId,
      is_checkpoint: contextMessages.isCheckpoint,
      send_seq: contextMessages.sendSeq,
      est_tokens: contextMessages.estTokens,
      evicted_at: contextMessages.evictedAt,
      created_at: contextMessages.createdAt,
    })
    .from(contextMessages)
    .where(and(eq(contextMessages.contextId, context.id), gte(contextMessages.seq, context.head_seq)))
    .orderBy(contextMessages.seq)
    .all();
  const refRows = orm
    .select({
      ref: contextRefs.ref,
      kind: contextRefs.kind,
      source_seq: contextRefs.sourceSeq,
      expires_at: contextRefs.expiresAt,
    })
    .from(contextRefs)
    .where(eq(contextRefs.contextId, context.id))
    .orderBy(contextRefs.sourceSeq, contextRefs.ref)
    .all();
  return {
    ...contextListItem(context),
    system_prompt_hash: context.system_prompt_hash,
    created_at: context.created_at,
    updated_at: context.updated_at,
    messages: messageRows.map((row) => ({
      seq: Number(row.seq),
      role: row.role,
      is_checkpoint: row.is_checkpoint,
      send_seq: row.send_seq === null ? null : Number(row.send_seq),
      est_tokens: Number(row.est_tokens),
      invocation_id: row.invocation_id === null ? null : row.invocation_id.toString(),
      evicted_at: row.evicted_at,
      created_at: row.created_at,
      result_content:
        row.role === 'toolResult'
          ? toolContentView(row.payload_json, `/api/contexts/${conversationId}/messages/${row.seq}/images`)
          : null,
      payload_preview: row.payload_json.slice(0, MAX_PAYLOAD_PREVIEW_LENGTH),
      payload_truncated: row.payload_json.length > MAX_PAYLOAD_PREVIEW_LENGTH,
    })),
    refs: refRows.map((row) => ({
      ref: row.ref,
      kind: row.kind,
      source_seq: Number(row.source_seq),
      expires_at: row.expires_at,
    })),
  };
}

function contextListItem(row: ConversationContextRow): Record<string, unknown> {
  return {
    id: row.id.toString(),
    conversation_id: row.conversation_id.toString(),
    ...chatIdentityFields(row.chat_host_kind, row.host_chat_id),
    chat_type: row.chat_type,
    chat_title: row.chat_title,
    message_thread_id: Number(row.message_thread_id),
    head_seq: Number(row.head_seq),
    next_seq: Number(row.next_seq),
    send_count_total: Number(row.send_count_total),
    message_count: Number(row.message_count),
    last_active_at: row.last_active_at,
    last_gc_at: row.last_gc_at,
    active_invocation_id: row.active_invocation_id === null ? null : row.active_invocation_id.toString(),
  };
}
