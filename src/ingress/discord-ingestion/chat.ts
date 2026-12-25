/**
 * The stored Chat of a configured Discord channel. Messages and slash commands
 * both create it on first contact, so the one rule lives here: a channel is a
 * `group`, its title and guild arrive from the Gateway's guild listing rather
 * than from what a member sends, and an existing row is never rewritten.
 */

import { and, eq } from 'drizzle-orm';
import { GroupMemoryStore } from '../../context/group-memory/store.ts';
import { resolveChatConfig } from '../../platform/config/index.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { chats } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';

/** The host kind every Chat, message and command this edge stores is written under. */
export const DISCORD_INGESTION_HOST_KIND = 'discord' satisfies HostKind;

/**
 * Discord's channel types that hold a conversation: a guild text channel and an
 * announcement channel (an ordinary text channel whose messages can be followed;
 * the bot posts and replies in it exactly as in a text channel). Threads, forum
 * posts, voice channels and the rest are not supported conversations.
 */
const GUILD_TEXT_CHANNEL = 0;
const GUILD_ANNOUNCEMENT_CHANNEL = 5;

/** Whether Discord's channel type is one a conversation can live in. */
export function isConversationChannelType(type: number): boolean {
  return type === GUILD_TEXT_CHANNEL || type === GUILD_ANNOUNCEMENT_CHANNEL;
}

/**
 * The Chat row of a configured channel, created on first contact. The caller
 * has already established that the channel is configured.
 */
export function upsertDiscordChat(
  store: BusinessStore,
  configStore: RuntimeConfigurationStore,
  hostChatId: bigint,
  receivedAt: Date,
): { readonly id: bigint; readonly created: boolean } {
  const existing = store.orm
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.hostKind, DISCORD_INGESTION_HOST_KIND), eq(chats.hostChatId, hostChatId)))
    .get();
  if (existing !== undefined) {
    return { id: existing.id, created: false };
  }
  const created = store.orm
    .insert(chats)
    .values({
      hostKind: DISCORD_INGESTION_HOST_KIND,
      hostChatId,
      canonicalChatId: hostChatId,
      type: 'group',
      title: null,
      username: null,
      updatedAt: receivedAt.toISOString(),
    })
    .returning({ id: chats.id })
    .get();
  if (created === undefined) {
    throw new Error('Chat upsert did not return a row');
  }
  if (
    resolveChatConfig(configStore.current().config, store.orm, {
      hostKind: DISCORD_INGESTION_HOST_KIND,
      hostChatId,
    })?.group_memory?.enabled === true
  ) {
    // The first stored row owns the group-memory lane, so establish it before anything is stored.
    new GroupMemoryStore(store.orm).activate(created.id, 0n, receivedAt);
  }
  return { id: created.id, created: true };
}
