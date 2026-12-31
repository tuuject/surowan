import { and, eq, sql } from 'drizzle-orm';
import type { ConversationContextStore } from '../../context/store/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import type { ChatConfigRef } from '../../platform/config/index.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { chatPause, conversationContextCutoffs, conversations } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { ConversationRuntime } from '../conversation-runtime.ts';
import type { BucketScheduler } from '../scheduler/index.ts';
import { commandMessages } from './messages/index.ts';

export interface BotCommandSessionDeps {
  readonly store: BusinessStore;
  readonly scheduler: BucketScheduler;
  readonly contexts: ConversationContextStore;
  readonly conversationRuntime: ConversationRuntime | undefined;
  internalChatId(chat: ChatConfigRef): bigint | null;
}

/** `canResume` is whether whoever paused the Chat may also run the `/resume` the reply points to. */
export function pauseChat(
  deps: BotCommandSessionDeps,
  chat: ChatConfigRef,
  now: Date,
  language: ChatLanguage,
  canResume: boolean,
): string {
  const chatId = deps.internalChatId(chat);
  if (chatId === null) {
    throw new Error(`Chat ${chat.hostChatId} has no stored row`);
  }
  const timestamp = now.toISOString();
  deps.store.transaction(() => {
    deps.store.orm
      .insert(chatPause)
      .values({ chatId, pausedAt: timestamp })
      .onConflictDoUpdate({ target: chatPause.chatId, set: { pausedAt: timestamp } })
      .run();
    deps.store.orm.run(
      sql`UPDATE buckets SET state = 'expired', error_code = 'chat_paused', finished_at = ${timestamp}, updated_at = ${timestamp}
           WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chatId})
             AND (state IN ('collecting', 'queued') OR (state = 'running' AND id IN (
               SELECT ib.bucket_id FROM invocation_buckets ib JOIN invocations i ON i.id = ib.invocation_id
               WHERE i.state = 'running' AND ib.injected_at IS NULL AND ib.bucket_id <> i.bucket_id
             )))`,
    );
    // Suppress only queued deliveries. Running work settles normally after abort.
    deps.store.orm.run(
      sql`UPDATE task_receipts SET state = 'suppressed', cancelled_at = ${timestamp}, cancel_reason = 'chat_paused', admin_cancelled = 0, updated_at = ${timestamp}
           WHERE state = 'claimed' AND invocation_id IN (
             SELECT i.id FROM invocations i
             JOIN conversations v ON v.id = i.conversation_id
             WHERE i.state = 'queued' AND v.chat_id = ${chatId}
           )`,
    );
    deps.store.orm.run(
      sql`UPDATE invocations SET state = 'aborted', completion_reason = 'chat_paused', finished_at = ${timestamp}
           WHERE state = 'queued' AND conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chatId})`,
    );
  });
  deps.scheduler.pauseChat(chatId);
  const messages = commandMessages(language);
  return canResume ? messages.paused : messages.pausedByMember;
}

export function resumeChat(
  deps: BotCommandSessionDeps,
  chat: ChatConfigRef,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  const chatId = deps.internalChatId(chat);
  if (chatId === null) {
    throw new Error(`Chat ${chat.hostChatId} has no stored row`);
  }
  deps.store.orm.delete(chatPause).where(eq(chatPause.chatId, chatId)).run();
  return commandMessages(language).resumed;
}

// Cuts one Conversation's agent-session history at `messageId`: the cutoff row
// stores that message number, so it and everything before it in the same topic
// drop out of future invocations. Telegram passes the command message itself;
// a host whose commands are not messages passes the latest number it handed
// out, which cuts everything up to now. Other
// topics of the chat keep their history, matching the Context clear below.
// Replying is safe even when this chat has never triggered the agent.
//
// The continuous Conversation Context is cleared in the same step. Without
// that, the command would only trim the rendered history while the model kept
// seeing everything through its retained transcript.
export function cutTopic(
  deps: BotCommandSessionDeps,
  chat: ChatConfigRef,
  messageId: bigint | undefined,
  threadId: bigint | undefined,
  now: Date,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  if (messageId === undefined) {
    throw new Error('cut_topic command is missing the message number to cut at');
  }
  const chatId = deps.internalChatId(chat);
  if (chatId === null) {
    throw new Error(`Chat ${chat.hostChatId} has no stored row`);
  }
  const timestamp = now.toISOString();
  const conversationId = deps.store.orm
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.chatId, chatId), eq(conversations.messageThreadId, threadId ?? 0n)))
    .get()?.id;
  // No Conversation row means this topic has stored nothing yet, so there is
  // no history to cut and no Context to clear.
  if (conversationId !== undefined) {
    // The cutoff only moves forward: a late or re-delivered older command must
    // not bring back history a newer cut already removed.
    deps.store.orm
      .insert(conversationContextCutoffs)
      .values({ conversationId, messageNo: messageId, createdAt: timestamp, updatedAt: timestamp })
      .onConflictDoUpdate({
        target: conversationContextCutoffs.conversationId,
        set: {
          messageNo: sql`MAX(${conversationContextCutoffs.messageNo}, excluded.message_no)`,
          updatedAt: timestamp,
        },
      })
      .run();
    // Interrupt before clearing. A run in flight holds the pre-cut transcript and
    // a header snapshot taken at its start, so it would keep answering from the
    // history just cut and could write a lower `head_seq` back over the cut.
    deps.scheduler.abortConversation(conversationId);
    const header = deps.contexts.header(conversationId);
    if (header !== undefined) {
      deps.contexts.clear(header, now);
      console.log(
        JSON.stringify({
          event: 'context_cleared',
          conversation_id: conversationId.toString(),
          chat_id: chat.hostChatId?.toString() ?? 'null',
          head_seq: header.headSeq.toString(),
          at: timestamp,
        }),
      );
    }
    // Drop the in-memory transcript too; the canonical history is the truth.
    deps.conversationRuntime?.forget(conversationId);
  }
  const messages = commandMessages(language);
  const cutPoint = messages.hostTerms.cutPoint[hostExecutionProfile(chat.hostKind).commandWording.cutPoint];
  return messages.cutTopicDone(cutPoint);
}

// Discards one Conversation's continuous Context without moving the chat
// history cutoff. The next invocation rebuilds from the persisted messages and
// the current model budget, so a lowered context window can be applied without
// forgetting what was recently said and without `/cut_topic` truncating history.
//
// The running Invocation is aborted first, and `rebuildForConversations` bumps
// the Context generation: a late `message_end` or GC from that run is refused
// by the store instead of appending to or moving the head of the rebuilt
// history.
export function rebuildContext(
  deps: BotCommandSessionDeps,
  chat: ChatConfigRef,
  threadId: bigint | undefined,
  now: Date,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  const chatId = deps.internalChatId(chat);
  const messages = commandMessages(language);
  if (chatId === null) {
    return messages.rebuildNotStored;
  }
  const conversationId = deps.store.orm
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.chatId, chatId), eq(conversations.messageThreadId, threadId ?? 0n)))
    .get()?.id;
  if (conversationId === undefined) {
    return messages.rebuildNoContext;
  }
  deps.scheduler.abortConversation(conversationId, 'context_rebuild');
  const rebuilt = deps.contexts.rebuildForConversations([conversationId], now);
  deps.conversationRuntime?.forget(conversationId);
  if (rebuilt === 0) {
    return messages.rebuildNoContext;
  }
  console.log(
    JSON.stringify({
      event: 'context_rebuilt',
      conversation_id: conversationId.toString(),
      chat_id: chat.hostChatId?.toString() ?? 'null',
      reason: 'rebuild_context',
      at: now.toISOString(),
    }),
  );
  return messages.rebuildDone;
}
