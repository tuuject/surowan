/**
 * The raw fragment the Discord edge stores on every revision, and the reader
 * every `raw_fragment_json` consumer goes through for a Discord row.
 *
 * Discord's message JSON is large and carries signed attachment URLs, so the edge
 * keeps only the subset the runtime reads back: who wrote it, the body as
 * received and as the model reads it, who it mentioned, what it replied to,
 * which attachments it carried and when it was last edited. Every Snowflake is a
 * decimal string, exactly as Discord sends it, so none loses precision here.
 *
 * Everything is read defensively: a fragment that lost its shape degrades to no
 * cues, never a crash.
 */

import { type BotIdentity, EMPTY_MESSAGE_CUES, type MessageCues } from './im-host/cues.ts';

/** A user a message mentioned, with the name the body shows for them. */
export interface DiscordFragmentMention {
  readonly id: string;
  readonly name: string;
}

/** One attachment of the message; the signed URL is deliberately not kept. */
export interface DiscordFragmentAttachment {
  readonly id: string;
  readonly filename: string;
  readonly content_type: string | null;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
}

/** What a stored Discord revision remembers about the message it came from. */
export interface DiscordFragment {
  readonly id: string;
  readonly channel_id: string;
  /** Discord's message type; the edge only stores plain messages (0) and replies (19). */
  readonly type: number;
  readonly author: {
    readonly id: string;
    readonly username: string;
    /**
     * The account's own display name, the same in every server. Never the server
     * nickname, which belongs to one guild and is not kept here.
     */
    readonly global_name: string | null;
    readonly bot: boolean;
  };
  /** The text exactly as Discord delivered it, mention and emoji markup included. */
  readonly content: string;
  /** The text the model reads: `<@id>` is `@name`, a custom emoji is `:name:`. */
  readonly body: string;
  readonly mentions: readonly DiscordFragmentMention[];
  /** The message this one replies to, with its author when Discord included it. */
  readonly reply: { readonly message_id: string; readonly author_id: string | null } | null;
  readonly attachments: readonly DiscordFragmentAttachment[];
  readonly edited_timestamp: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parse(rawFragmentJson: string | null | undefined): Record<string, unknown> | null {
  if (rawFragmentJson === null || rawFragmentJson === undefined || rawFragmentJson === '') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawFragmentJson);
  } catch {
    return null;
  }
  return isRecord(parsed) ? parsed : null;
}

/** The `edited_timestamp` a stored fragment carries, or `null` when it was never edited or is unreadable. */
export function editedTimestampOf(rawFragmentJson: string | null | undefined): string | null {
  const edited = parse(rawFragmentJson)?.edited_timestamp;
  return typeof edited === 'string' ? edited : null;
}

/**
 * The account-level display name a stored fragment kept for its author: the name
 * the account has in every server, never a server nickname. `null` when the
 * account has none, and for a fragment written before the name was kept.
 */
export function accountNameFromDiscordFragment(rawFragmentJson: string | null | undefined): string | null {
  const author = parse(rawFragmentJson)?.author;
  const name = isRecord(author) ? author.global_name : undefined;
  if (typeof name !== 'string') {
    return null;
  }
  const folded = name.replace(/\s+/g, ' ').trim();
  return folded.length > 0 ? folded : null;
}

/**
 * Cues for a stored revision's fragment. There is no `/ask` on Discord, so
 * `asksBot` is always false; a mention is a user id in the message's `mentions`
 * (which is also how a reply with pinging on reaches the replied-to author).
 */
export function cuesFromDiscordFragment(rawFragmentJson: string | null | undefined, bot: BotIdentity): MessageCues {
  const fragment = parse(rawFragmentJson);
  if (fragment === null) {
    return EMPTY_MESSAGE_CUES;
  }
  const botId = bot.id.toString();
  const mentions = Array.isArray(fragment.mentions) ? fragment.mentions : [];
  const reply = isRecord(fragment.reply) ? fragment.reply : undefined;
  return {
    mentionsBot: mentions.some((mention) => isRecord(mention) && mention.id === botId),
    repliesToBot: reply !== undefined && reply.author_id === botId,
    asksBot: false,
    texts: typeof fragment.body === 'string' && fragment.body.length > 0 ? [fragment.body] : [],
  };
}
