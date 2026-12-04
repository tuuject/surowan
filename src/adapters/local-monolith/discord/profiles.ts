/**
 * Member profiles on Discord, as far as a guild member read exposes them.
 *
 * One REST call answers nearly all of a profile: the server nickname, the
 * account's names, whether it is a bot, when it joined, and the hashes of the
 * avatars (the server avatar a member set for this guild only, and the account
 * avatar). Discord has no bio, custom title or standing for a member, and nothing
 * here invents one: those fields are `null`.
 *
 * What authorizes a read is the conversation's own history: a member that never
 * spoke in this channel is refused before any call leaves the process, so a
 * model cannot probe arbitrary accounts through the bot. The guild is the one
 * the channel's state row recorded; the model never names a guild or a channel.
 * The member token is parsed with `BigInt`, never `Number`: a Snowflake is far
 * above 2^53.
 */

import { and, desc, eq } from 'drizzle-orm';
import { accountNameFromDiscordFragment } from '../../../platform/discord-fragment.ts';
import { MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';
import type { ImConversationRef, SenderId } from '../../../platform/im-host/identity.ts';
import type { ImMemberProfile, ImMemberProfileRequest, ImMemberProfiles } from '../../../platform/im-host/profiles.ts';
import { discordGuildOf } from '../../../store/discord-numbering.ts';
import { conversations, messageRevisions, messages, senders } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { DISCORD_HOST_KIND } from './identity.ts';
import { fetchDiscordCdnBytes } from './media.ts';
import type { DiscordGuildMember } from './payloads.ts';
import type { DiscordTransport } from './transport.ts';

export interface DiscordProfileOptions {
  readonly store: BusinessStore;
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Injectable for tests; the process's own `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** Newest avatar only; the model gets one picture, not a gallery. */
  readonly avatarMaxBytes?: number;
}

const DEFAULT_AVATAR_MAX_BYTES = 10 * 1024 * 1024;
const AVATAR_SIZE = 512;
/** What Discord's image hashes look like: hex, with an `a_` prefix on an animated one. */
const IMAGE_HASH = /^[A-Za-z0-9_]{1,64}$/;

/** `uid:123…` is the only shape the Discord host renders; the id must fit the store's 64-bit integer. */
export function parseDiscordSenderRef(ref: string): SenderId | null {
  const digits = /^uid:([1-9][0-9]*)$/.exec(ref)?.[1];
  if (digits === undefined) {
    return null;
  }
  const id = BigInt(digits);
  return id > MAX_SQLITE_ROW_ID ? null : (id as SenderId);
}

/**
 * What the channel stored about a member who spoke in it; `undefined` when nobody
 * by that id did. The name is the account's own (the display name every server
 * shows, else the username): the sender row's `displayName` is shared across
 * every guild the account speaks in and holds whichever nickname spoke last, so
 * it can be another server's and is never returned.
 */
function knownMember(store: BusinessStore, conversationId: bigint, userId: bigint) {
  const row = store.orm
    .select({
      username: senders.username,
      isBot: senders.isBot,
      fragment: messageRevisions.rawFragmentJson,
    })
    .from(messages)
    .innerJoin(messageRevisions, eq(messageRevisions.id, messages.currentRevisionId))
    .innerJoin(senders, eq(senders.id, messageRevisions.senderId))
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(senders.hostKind, DISCORD_HOST_KIND),
        eq(senders.hostSenderType, 'user'),
        eq(senders.hostSenderId, userId),
      ),
    )
    .orderBy(desc(messages.messageNo))
    .limit(1)
    .get();
  if (row === undefined) {
    return undefined;
  }
  const username = row.username ?? '';
  return {
    displayName: accountNameFromDiscordFragment(row.fragment) ?? (username.length > 0 ? username : String(userId)),
    username: row.username,
    isBot: row.isBot,
  };
}

/** The Chat a conversation belongs to: the guild is recorded per Chat. */
function chatOf(store: BusinessStore, conversation: ImConversationRef): bigint | undefined {
  return store.orm
    .select({ chatId: conversations.chatId })
    .from(conversations)
    .where(eq(conversations.id, conversation.id))
    .get()?.chatId;
}

/** The address of the avatar to show: the one set for this server, else the account's, else none. */
function avatarAddress(guildId: bigint, member: DiscordGuildMember): string | null {
  if (member.avatar !== null && IMAGE_HASH.test(member.avatar)) {
    return `https://cdn.discordapp.com/guilds/${guildId}/users/${member.user.id}/avatars/${member.avatar}.png?size=${AVATAR_SIZE}`;
  }
  if (member.user.avatar !== null && IMAGE_HASH.test(member.user.avatar)) {
    return `https://cdn.discordapp.com/avatars/${member.user.id}/${member.user.avatar}.png?size=${AVATAR_SIZE}`;
  }
  return null;
}

/** How the server shows a member: their nickname there, else the account's name, else the username. */
function shownName(member: DiscordGuildMember): string {
  return (member.nick ?? member.user.globalName ?? member.user.username).replace(/\s+/g, ' ').trim();
}

export function createDiscordProfiles(options: DiscordProfileOptions): ImMemberProfiles {
  const avatarMaxBytes = options.avatarMaxBytes ?? DEFAULT_AVATAR_MAX_BYTES;
  return {
    async read(request: ImMemberProfileRequest): Promise<ImMemberProfile | null> {
      const { conversation, signal } = request;
      const senderId = parseDiscordSenderRef(request.ref);
      if (conversation.host !== DISCORD_HOST_KIND || senderId === null) {
        return null;
      }
      const stored = knownMember(options.store, conversation.id, senderId);
      if (stored === undefined) {
        return null;
      }
      signal.throwIfAborted();
      // What the channel stored is the floor: a member the guild no longer
      // knows (they left) is still someone who spoke here.
      const fromHistory: ImMemberProfile = {
        displayName: stored.displayName,
        username: stored.username,
        isBot: stored.isBot,
        standing: null,
        title: null,
        bio: null,
        languageCode: null,
        joinedAt: null,
        avatar: null,
      };
      const chatId = chatOf(options.store, conversation);
      const guildId = chatId === undefined ? undefined : discordGuildOf(options.store.orm, chatId);
      const transport = options.transport();
      if (guildId === undefined || transport === undefined) {
        return fromHistory;
      }
      let member: DiscordGuildMember | null = null;
      try {
        member = await transport.getGuildMember(guildId.toString(), senderId.toString(), signal);
      } catch {
        // A failed lookup is a partial profile, not a failed read; a cancelled one is neither.
        signal.throwIfAborted();
      }
      // An answer about someone else is not an answer about this member.
      if (member === null || member.user.id !== senderId.toString()) {
        return fromHistory;
      }
      const address = avatarAddress(guildId, member);
      let avatar: ImMemberProfile['avatar'] = null;
      if (address !== null) {
        try {
          avatar = {
            bytes: await fetchDiscordCdnBytes(address, {
              signal,
              maxBytes: avatarMaxBytes,
              ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            }),
          };
        } catch {
          // A picture that cannot be had (gone, too large, refused) is a missing avatar.
          signal.throwIfAborted();
        }
      }
      signal.throwIfAborted();
      return {
        displayName: shownName(member),
        username: member.user.username,
        isBot: member.user.bot,
        standing: null,
        title: null,
        bio: null,
        languageCode: null,
        joinedAt: member.joinedAt,
        avatar,
      };
    },
  };
}
