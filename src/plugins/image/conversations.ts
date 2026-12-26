import { eq, sql } from 'drizzle-orm';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { type HostKind, isHostKind } from '../../platform/im-host/identity.ts';
import { chats, conversations, media, rooms } from '../../store/schema/index.ts';
import type { Orm } from '../../store/store.ts';

/**
 * What image generation reads from the host's own tables: who a Conversation
 * belongs to, and which of its pictures the bot generated.
 */

/** The Chat of one Conversation, or undefined when it does not exist or names no known host. */
function conversationChat(
  orm: Orm,
  conversationId: bigint,
): { readonly hostKind: HostKind; readonly chatId: bigint } | undefined {
  const row = orm
    .select({ hostKind: chats.hostKind, chatId: chats.id })
    .from(conversations)
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(eq(conversations.id, conversationId))
    .get();
  return row === undefined || !isHostKind(row.hostKind) ? undefined : { hostKind: row.hostKind, chatId: row.chatId };
}

/**
 * Whether the host lets this Conversation submit new generations, on top of a
 * usable image configuration.
 *
 * Telegram spends under the global image configuration alone. A Playground
 * room is opt-in per room: turning the switch off only blocks new
 * submissions, so an accepted generation keeps running and its receipt still
 * arrives. An unknown conversation authorizes nothing.
 */
export function conversationMaySubmit(orm: Orm, conversationId: bigint): boolean {
  const chat = conversationChat(orm, conversationId);
  if (chat === undefined) {
    return false;
  }
  switch (hostExecutionProfile(chat.hostKind).chatSource) {
    case 'config':
      return true;
    case 'room':
      return (
        orm.select({ imageEnabled: rooms.imageEnabled }).from(rooms).where(eq(rooms.chatId, chat.chatId)).get()
          ?.imageEnabled === true
      );
  }
}

/** Whether a media row is a generated picture the bot sent; every host's delivery marks those `generated`. */
export function isGeneratedMedia(orm: Orm, mediaId: bigint): boolean {
  const row = orm
    .select({ generated: sql<bigint | null>`json_extract(${media.telegramJson}, '$.generated')` })
    .from(media)
    .where(eq(media.id, mediaId))
    .get();
  return row !== undefined && Number(row.generated) === 1;
}

/**
 * Which image generations one process may execute.
 *
 * The image database is shared by every host of one installation, but a
 * process may serve only some of them, and a host it serves may still not be
 * ready to act (Telegram disabled, misconfigured or connecting). The worker's
 * recovery, queue and claim paths and the bridge's reconciliation all ask the
 * same live question, so work that cannot run now stays queued for the pass
 * that can.
 *
 * A generation whose actor is not a conversation's agent (the Admin workspace
 * submits with an admin actor) belongs to no host and touches no transport, so
 * it is always eligible.
 */
export function generationEligibilityForHosts(
  orm: Orm,
  hosts: readonly HostKind[],
  isHostReady: (host: HostKind) => boolean,
): (generation: { readonly id: string; readonly actorId: string }) => boolean {
  return (generation) => {
    const conversationId = agentConversationId(generation.actorId);
    if (conversationId === null) {
      return true;
    }
    const chat = conversationChat(orm, conversationId);
    return chat !== undefined && hosts.includes(chat.hostKind) && isHostReady(chat.hostKind);
  };
}

/** The conversation an `agent:<conversationId>` actor id names, when it is one. */
function agentConversationId(actorId: string): bigint | null {
  const prefix = 'agent:';
  if (!actorId.startsWith(prefix)) {
    return null;
  }
  const value = actorId.slice(prefix.length);
  if (!/^[1-9][0-9]{0,18}$/.test(value)) {
    return null;
  }
  return BigInt(value);
}
