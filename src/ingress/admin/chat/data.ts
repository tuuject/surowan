/**
 * What deleting a configured chat removes, and how the Admin API knows the chat is
 * really gone first: the stored ids one configured id covers (a Telegram group's
 * migrations, a Discord channel's single id), the runs still on it, whether the
 * configuration still authorizes it, and the data itself.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { MemoBlobStore } from '../../../context/memo-pad/blobs.ts';
import { configuredChats, type RawConfig } from '../../../platform/config/index.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { telegramChatIdentity } from '../../../store/chat-identity.ts';
import { hostChatScope } from '../../../store/host-scope.ts';
import { chats, conversations, invocations } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';

/**
 * The chat ids one configured chat is stored under: Telegram follows a group's
 * migrations to every id it ever had, any other host has the one id it was
 * configured with.
 */
function storedChatIds(store: BusinessStore, host: HostKind, hostChatId: bigint): bigint[] {
  switch (host) {
    case 'telegram':
      return telegramChatIdentity(store, [hostChatId]);
    case 'discord':
      return [hostChatId];
    case 'playground':
      return [];
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/** Running invocation ids whose Conversation belongs to the configured Chat. */
export function runningInvocationIdsForChat(store: BusinessStore, host: HostKind, hostChatId: bigint): bigint[] {
  const runtimeIds = storedChatIds(store, host, hostChatId);
  return store.orm
    .select({ id: invocations.id })
    .from(invocations)
    .innerJoin(conversations, eq(conversations.id, invocations.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(and(hostChatScope(host, runtimeIds), eq(invocations.state, 'running')))
    .all()
    .map((row) => row.id);
}

/**
 * Whether the active configuration still authorizes the chat (a migration alias
 * of a Telegram group counts), which would make deleting its data unsafe.
 */
export function chatStillAuthorized(
  store: BusinessStore,
  config: RawConfig,
  host: HostKind,
  hostChatId: bigint,
): boolean {
  const identity = new Set(storedChatIds(store, host, hostChatId));
  return configuredChats(config, host).some((chat) => identity.has(BigInt(chat.id)));
}

/**
 * Deletes one configured Chat's stored data after its configuration removal was
 * applied: Memo Pad rows and blob files, conversations, contexts, messages and
 * tasks. A configured Telegram chat id may resolve through `chat_migrations` to
 * the runtime Chat row that actually owns the data, so every matching row is
 * removed. A Discord channel's message numbers and guild record go with its Chat
 * row (they cascade). Files are deleted after the rows: a failed file cleanup can
 * only leave an orphan file, never a live row pointing at a missing one.
 */
export async function deleteChatData(
  store: BusinessStore,
  memoBlobs: MemoBlobStore,
  host: HostKind,
  hostChatId: bigint,
): Promise<boolean> {
  const runtimeIds = storedChatIds(store, host, hostChatId);
  const chatRows = store.orm.select({ id: chats.id }).from(chats).where(hostChatScope(host, runtimeIds)).all();
  if (chatRows.length === 0) {
    return false;
  }
  const blobPaths = chatRows.flatMap((chat) => memoBlobs.storagePaths(chat.id));
  store.orm.transaction(
    () => {
      for (const chat of chatRows) {
        // Several owned rows use NO ACTION instead of a cascade, so the delete
        // order matters: host sends and context pointers first, then invocations
        // (their children cascade), then buckets, then the message/revision cycle
        // and finally the Chat itself.
        store.orm.run(sql`
          DELETE FROM host_sends
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
             OR tool_call_id IN (
               SELECT tc.id FROM tool_calls tc
               JOIN invocations i ON i.id = tc.invocation_id
               JOIN conversations v ON v.id = i.conversation_id
               WHERE v.chat_id = ${chat.id}
             )
        `);
        store.orm.run(sql`
          UPDATE conversation_contexts SET active_invocation_id = NULL
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          DELETE FROM invocations
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          UPDATE buckets SET merged_into_bucket_id = NULL
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          DELETE FROM buckets
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        // `messages.current_revision_id` points back at `message_revisions`;
        // clear it before the cascade removes both sides of the cycle.
        store.orm.run(sql`UPDATE messages SET current_revision_id = NULL WHERE chat_id = ${chat.id}`);
        store.orm.run(sql`DELETE FROM conversations WHERE chat_id = ${chat.id}`);
        store.orm.delete(chats).where(eq(chats.id, chat.id)).run();
      }
      if (host === 'telegram') {
        for (const runtimeId of runtimeIds) {
          store.orm.run(
            sql`DELETE FROM chat_migrations WHERE old_chat_id = ${runtimeId} OR new_chat_id = ${runtimeId}`,
          );
        }
      }
    },
    { behavior: 'immediate' },
  );
  await memoBlobs.removeFiles(blobPaths);
  return true;
}
