import type { ConversationScope, HostKind, ImConversationRef, SenderRefStyle } from './identity.ts';

/* -------------------------------------------------------------------------- */
/* Conversation policy                                                        */
/* -------------------------------------------------------------------------- */

/** How a reply reference reaches the wire. */
export type ReplyDelivery = 'inline' | 'unsupported';

/** How a clickable mention reaches the wire. */
export type MentionDelivery = 'entity' | 'plain';

export type ActivityKind = 'typing' | 'none';

/** What the files of one upload may weigh. */
export interface ImUploadLimits {
  /** Most bytes one file may carry. */
  readonly maxBytes: number;
  /**
   * Most bytes one request may carry in all, envelope included, when the files
   * of one message share a limit of their own. `null` when only `maxBytes`
   * applies, however many files one message holds.
   */
  readonly requestBytes: number | null;
  /** What a request holds besides its files; meaningful with `requestBytes`. */
  readonly requestBaseOverheadBytes: number;
  /** What every file adds to a request besides its bytes; meaningful with `requestBytes`. */
  readonly requestFileOverheadBytes: number;
}

/**
 * What a picture sent as a photo has to satisfy for the host to take it. A host
 * that takes any picture as it is has none, so nothing is ever re-encoded for it.
 */
export interface ImPhotoBudget extends ImUploadLimits {
  /** Most width + height, in pixels, or `null` when the wire does not limit it. */
  readonly maxDimensionSum: number | null;
  /** Most long-side to short-side ratio, or `null` when the wire does not limit it. */
  readonly maxAspectRatio: number | null;
  /** Most width x height, in pixels, or `null` when the host does not limit it. */
  readonly maxPixels: number | null;
  /**
   * The long edge the wire shows a photo at, so shrinking a picture to it loses
   * nothing a reader could see; `null` when the wire shows the picture as sent.
   */
  readonly displayLongEdge: number | null;
  /** Whether transparency survives delivery: `flattened` means the wire turns a photo into an opaque JPEG anyway. */
  readonly alpha: 'flattened' | 'kept';
}

export interface ImDeliveryPolicy {
  readonly reply: ReplyDelivery;
  readonly mention: MentionDelivery;
  /** Upper bound for one text part, in UTF-16 code units. */
  readonly maxTextLength: number;
  /** Upper bound for one media caption, in UTF-16 code units. */
  readonly maxCaptionLength: number;
  /** Whether several generated pictures may be published as one album part. */
  readonly albums: boolean;
  /** How a generated picture must be shaped to go out as a photo; `null` when the host takes it as it is. */
  readonly photoBudget: ImPhotoBudget | null;
  /** What the originals of a `kind:file` send may weigh; `null` when the host delivers no files. */
  readonly fileBudget: ImUploadLimits | null;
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
 * What `sendPhoto` and `sendDocument` take (Bot API, "Sending files" and
 * `sendPhoto`): a photo up to 10 MB, a file up to 50 MB, and for a photo
 * width + height at most 10000 with a ratio of at most 20. Both byte limits are
 * decimal megabytes, so the checks use 10_000_000 and 50_000_000.
 */
export const TELEGRAM_MAX_PHOTO_BYTES = 10_000_000;
export const TELEGRAM_MAX_DOCUMENT_BYTES = 50_000_000;
export const TELEGRAM_MAX_PHOTO_DIMENSION_SUM = 10_000;
export const TELEGRAM_MAX_PHOTO_ASPECT_RATIO = 20;
/** Telegram's clients show a photo at most this many pixels on its long edge. */
export const TELEGRAM_PHOTO_DISPLAY_EDGE = 2_560;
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
 * What a virtual room's own picture store takes (`capabilities/media/local-assets.ts`
 * enforces exactly these): a picture up to 10 MiB and 40 million pixels.
 */
export const PLAYGROUND_MAX_PICTURE_BYTES = 10 * 1024 * 1024;
export const PLAYGROUND_MAX_PICTURE_PIXELS = 40_000_000;

// Only the per-file limits are verified for Telegram: the Bot API names no
// total for one album, so an album is budgeted photo by photo.
const TELEGRAM_FILE_BUDGET: ImUploadLimits = {
  maxBytes: TELEGRAM_MAX_DOCUMENT_BYTES,
  requestBytes: null,
  requestBaseOverheadBytes: 0,
  requestFileOverheadBytes: 0,
};

const TELEGRAM_PHOTO_BUDGET: ImPhotoBudget = {
  maxBytes: TELEGRAM_MAX_PHOTO_BYTES,
  requestBytes: null,
  requestBaseOverheadBytes: 0,
  requestFileOverheadBytes: 0,
  maxDimensionSum: TELEGRAM_MAX_PHOTO_DIMENSION_SUM,
  maxAspectRatio: TELEGRAM_MAX_PHOTO_ASPECT_RATIO,
  maxPixels: null,
  displayLongEdge: TELEGRAM_PHOTO_DISPLAY_EDGE,
  // Telegram re-encodes every photo to JPEG, so transparency is gone either way.
  alpha: 'flattened',
};

const DISCORD_FILE_BUDGET: ImUploadLimits = {
  maxBytes: DISCORD_MAX_UPLOAD_BYTES,
  requestBytes: DISCORD_MAX_REQUEST_BYTES,
  requestBaseOverheadBytes: DISCORD_REQUEST_BASE_OVERHEAD_BYTES,
  requestFileOverheadBytes: DISCORD_REQUEST_FILE_OVERHEAD_BYTES,
};

const DISCORD_PHOTO_BUDGET: ImPhotoBudget = {
  ...DISCORD_FILE_BUDGET,
  maxDimensionSum: null,
  maxAspectRatio: null,
  maxPixels: null,
  displayLongEdge: null,
  // An attachment is stored as it was uploaded, so alpha stays where the format has it.
  alpha: 'kept',
};

const PLAYGROUND_PHOTO_BUDGET: ImPhotoBudget = {
  maxBytes: PLAYGROUND_MAX_PICTURE_BYTES,
  requestBytes: null,
  requestBaseOverheadBytes: 0,
  requestFileOverheadBytes: 0,
  maxDimensionSum: null,
  maxAspectRatio: null,
  maxPixels: PLAYGROUND_MAX_PICTURE_PIXELS,
  displayLongEdge: null,
  // The store keeps a picture as it was given, so JPEG, PNG and WebP keep their alpha.
  alpha: 'kept',
};

/**
 * The most bytes each of `count` photos of one message may carry: the per-photo
 * limit, and where the files of a message share a request limit, an equal share
 * of what that request leaves after its envelope. The same constants bound what
 * `validateDiscordPart` accepts, so a picture fitted to this share always passes it.
 */
export function photoByteLimit(budget: ImUploadLimits, count: number): number {
  if (budget.requestBytes === null || count < 1) {
    return budget.maxBytes;
  }
  const room = budget.requestBytes - budget.requestBaseOverheadBytes - count * budget.requestFileOverheadBytes;
  return Math.min(budget.maxBytes, Math.floor(room / count));
}

/** Whether files of these sizes can go out together in one message under `limits`. */
export function uploadsFit(limits: ImUploadLimits, sizes: readonly number[]): boolean {
  if (sizes.some((size) => size > limits.maxBytes)) {
    return false;
  }
  if (limits.requestBytes === null) {
    return true;
  }
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return (
    total + limits.requestBaseOverheadBytes + sizes.length * limits.requestFileOverheadBytes <= limits.requestBytes
  );
}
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
          photoBudget: TELEGRAM_PHOTO_BUDGET,
          fileBudget: TELEGRAM_FILE_BUDGET,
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
          // The room's own picture store takes pictures up to its limits; there are no file messages.
          photoBudget: PLAYGROUND_PHOTO_BUDGET,
          fileBudget: null,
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
          photoBudget: DISCORD_PHOTO_BUDGET,
          fileBudget: DISCORD_FILE_BUDGET,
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
