import type { ConversationScope, HostKind, ImConversationRef, SenderRefStyle } from './identity.ts';

/* -------------------------------------------------------------------------- */
/* Conversation policy                                                        */
/* -------------------------------------------------------------------------- */

/** How a reply reference reaches the wire. */
export type ReplyDelivery = 'inline' | 'unsupported';

/** How a clickable mention reaches the wire. */
export type MentionDelivery = 'entity' | 'plain';

export type ActivityKind = 'typing' | 'none';

export interface ImDeliveryPolicy {
  readonly reply: ReplyDelivery;
  readonly mention: MentionDelivery;
  /** Upper bound for one text part, in UTF-16 code units. */
  readonly maxTextLength: number;
  /** Upper bound for one media caption, in UTF-16 code units. */
  readonly maxCaptionLength: number;
  /** Whether several generated pictures may be published as one album part. */
  readonly albums: boolean;
}

export interface ImActivityPolicy {
  readonly kind: ActivityKind;
  /** How often the indicator must be refreshed while work continues. `null` when inert. */
  readonly refreshMs: number | null;
  /** How long one activity round may live before the host stops it on its own. */
  readonly capMs: number | null;
}

export interface ImSendRatePolicy {
  readonly sendsPerWindow: number;
  readonly windowSeconds: number;
}

/**
 * Behaviour that belongs to a conversation, not to a caller. A delivery or
 * activity call is only meaningful together with the policy it was resolved
 * under, which is why {@link ImDeliveryTarget} pairs the two.
 */
export interface ImConversationPolicy {
  readonly delivery: ImDeliveryPolicy;
  readonly activity: ImActivityPolicy;
  readonly sendRate: ImSendRatePolicy;
  readonly senderRef: SenderRefStyle;
}

/** Everything a bound delivery or activity call acts on. */
export interface ImDeliveryTarget {
  readonly conversation: ImConversationRef;
  readonly policy: ImConversationPolicy;
}

/** Telegram retains a chat action for up to five seconds. */
export const TELEGRAM_ACTIVITY_REFRESH_MS = 4_000;
/** Leave the five-second tail inside the cap. */
export const TELEGRAM_ACTIVITY_CAP_MS = 55_000;
export const TELEGRAM_MAX_TEXT_LENGTH = 4_096;
export const TELEGRAM_MAX_CAPTION_LENGTH = 1_024;
/**
 * Discord keeps a typing indicator for ten seconds, so refreshing every eight
 * keeps it unbroken. The cap leaves that ten-second tail inside the same
 * one-minute ceiling Telegram's round has.
 */
export const DISCORD_ACTIVITY_REFRESH_MS = 8_000;
export const DISCORD_ACTIVITY_CAP_MS = 50_000;
/**
 * Discord's content limit counts "characters" without naming the unit. This
 * repository measures in UTF-16 code units, which is never fewer than code
 * points, so checking against 2000 units stays on the safe side.
 */
export const DISCORD_MAX_TEXT_LENGTH = 2_000;
/** A caption is the `content` of a message that carries attachments, so it shares the text limit. */
export const DISCORD_MAX_CAPTION_LENGTH = 2_000;
/** Most files one Discord message carries (API error 30015 past it). */
export const DISCORD_MAX_ATTACHMENTS = 10;
/**
 * Largest file one upload may carry. Discord checks each attachment against the
 * upload limit of the guild, whose floor is 20 MiB for everyone and which a
 * server boost or Nitro only raises. The bot cannot know the guild's tier, so
 * the floor is the limit that is always safe.
 */
export const DISCORD_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/**
 * Largest whole Create Message request: the files, the JSON part and the
 * multipart envelope together. A per-file limit alone does not bound it, since
 * ten files can each be inside theirs.
 */
export const DISCORD_MAX_REQUEST_BYTES = 25 * 1024 * 1024;
/**
 * What a request holds besides the file bytes, rounded up so the check stays on
 * the safe side of an exact encoding: the `payload_json` part (a 2000-character
 * body that is all control characters escapes to about 12 KB) and, for each
 * file, its part headers (the boundary, a `Content-Disposition` carrying a name
 * of up to 255 characters that may be percent-encoded, a `Content-Type`).
 */
export const DISCORD_REQUEST_BASE_OVERHEAD_BYTES = 16 * 1024;
export const DISCORD_REQUEST_FILE_OVERHEAD_BYTES = 2 * 1024;
/**
 * A virtual room has no wire to refresh, so its working indicator is only
 * local state. It expires on its own rather than being retried, long enough
 * for a normal run and short enough that a wedged one does not hang around.
 */
export const PLAYGROUND_ACTIVITY_CAP_MS = 600_000;

export interface ConversationPolicyInput {
  readonly host: HostKind;
  readonly scope: ConversationScope;
  readonly sendRate: ImSendRatePolicy;
}

/**
 * The pinned behaviour of each host. Pure: the same input always produces the
 * same policy, so the contract tests can freeze it and so a caller can compare
 * two conversations without touching a transport.
 */
export function resolveConversationPolicy(input: ConversationPolicyInput): ImConversationPolicy {
  switch (input.host) {
    case 'telegram':
      return {
        delivery: {
          reply: 'inline',
          mention: 'entity',
          maxTextLength: TELEGRAM_MAX_TEXT_LENGTH,
          maxCaptionLength: TELEGRAM_MAX_CAPTION_LENGTH,
          albums: true,
        },
        activity: {
          // Telegram shows a chat action in private chats too, and the model's
          // own `typing` call has always been available there.
          kind: 'typing',
          refreshMs: TELEGRAM_ACTIVITY_REFRESH_MS,
          capMs: TELEGRAM_ACTIVITY_CAP_MS,
        },
        sendRate: input.sendRate,
        senderRef: 'uid',
      };
    case 'playground':
      return {
        delivery: {
          reply: 'inline',
          mention: 'plain',
          maxTextLength: TELEGRAM_MAX_TEXT_LENGTH,
          maxCaptionLength: TELEGRAM_MAX_CAPTION_LENGTH,
          albums: true,
        },
        activity: {
          // Nothing leaves the machine, so there is no chat action to refresh
          // from: the room UI reads the working state off the invocation. A
          // local entry only needs to stop by itself if the run never does.
          kind: 'none',
          refreshMs: null,
          capMs: PLAYGROUND_ACTIVITY_CAP_MS,
        },
        sendRate: input.sendRate,
        senderRef: input.scope === 'group' ? 'opaque' : 'uid',
      };
    case 'discord':
      return {
        delivery: {
          reply: 'inline',
          mention: 'entity',
          maxTextLength: DISCORD_MAX_TEXT_LENGTH,
          maxCaptionLength: DISCORD_MAX_CAPTION_LENGTH,
          // One message carries up to ten attachments.
          albums: true,
        },
        activity: {
          kind: 'typing',
          refreshMs: DISCORD_ACTIVITY_REFRESH_MS,
          capMs: DISCORD_ACTIVITY_CAP_MS,
        },
        sendRate: input.sendRate,
        senderRef: 'uid',
      };
  }
}
