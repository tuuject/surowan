import { HOST_KINDS, type HostKind } from './im-host/identity.ts';
import { DISCORD_MAX_TEXT_LENGTH, TELEGRAM_MAX_TEXT_LENGTH } from './im-host/policy.ts';

/**
 * `daily_usage.scope` a host's spend accumulates into. The column is free text
 * (no CHECK constraint), so a new host names its own scope and never shares a
 * ledger with another host's id space.
 */
export type BudgetScope = 'chat' | 'playground' | 'discord';

/** The `invocation_messages.snapshot_format` a Telegram snapshot writer freezes. */
export const TELEGRAM_SNAPSHOT_FORMAT = 'plasticwan.invocation-snapshot.v1';
/** The `invocation_messages.snapshot_format` the Playground release path freezes. */
export const ROOM_SNAPSHOT_FORMAT = 'plasticwan.invocation-snapshot.playground.v1';
/** The `invocation_messages.snapshot_format` a Discord snapshot writer freezes. */
export const DISCORD_SNAPSHOT_FORMAT = 'plasticwan.invocation-snapshot.discord.v1';

/**
 * Model-visible wording one host owns. Every prompt byte that differs between
 * hosts lives here rather than in a `kind ===` branch, so a string is audited
 * in exactly one place and a new host cannot inherit another host's phrasing.
 */
export interface HostWording {
  /** The platform's name in the send tools' descriptions and results. */
  readonly platform: string;
  /** Tag wrapping the untrusted history block in the rendered injection. */
  readonly historyTag: string;
  /** Noun phrase the system prompt uses for the host's image sources. */
  readonly imageSources: string;
  /** `read_image` tool label. */
  readonly readImageLabel: string;
  /** `read_image` description: what one img_ reference names. */
  readonly readImageOrigin: string;
  /** `read_image` description: the trailing ref-usage sentence. */
  readonly readImageRefNote: string;
  /** `read_member_profile` tool label. */
  readonly memberProfileLabel: string;
  /** `read_member_profile` description: the member ref format to pass. */
  readonly memberFormat: string;
  /** `read_member_profile` description: what the host can expose. */
  readonly memberProfileNote: string;
  /**
   * What a group-memory event cites, as the consolidation prompt names it: the
   * number a message header leads with. A host whose headers also carry a user
   * id says which one is meant.
   */
  readonly messageIds: string;
  /** The same, as `search_group_memory` describes the range a result carries. */
  readonly messageIdRange: string;
}

/** Which member identifier `/whoami` reports; the localized text lives in the command catalog. */
export type HostCommandAccountId = 'telegram-numeric-id' | 'discord-user-id';

/** Where `/cut_topic` cuts; the localized wording lives in the command catalog. */
export type HostCommandCutPoint = 'message' | 'now';

/**
 * Host-specific concepts the bot commands name. The semantic keys are shared;
 * each locale renders the user-visible wording, so no localized string lives
 * here.
 */
export interface HostCommandWording {
  /** What `/whoami` reports, as its description names it. */
  readonly accountId: HostCommandAccountId;
  /** Where `/cut_topic` cuts: a host with a command message cuts at it, one without cuts at the present. */
  readonly cutPoint: HostCommandCutPoint;
  /**
   * How much a configuration command's reply says about the configuration it
   * applied. `detailed` lists every other change the same apply carried in from
   * the file and the reason a write failed; `counted` reports other changes as a
   * number only and answers a failure with a generic notice, keeping the detail
   * for the operator's log. A host whose replies can be seen by every member of a
   * channel needs the second: the file may name other chats and prompt paths.
   */
  readonly configReplies: 'detailed' | 'counted';
}

/** One stored sender row, as a host names it to the model. */
export interface MemberTokenSource {
  /** `senders.id`: a host that addresses members internally names this row. */
  readonly senderRowId: bigint;
  /** `senders.host_sender_id`; null when the host has no native member id. */
  readonly hostSenderId: bigint | null;
  /** `senders.host_sender_type`; only `user` is an addressable member. */
  readonly hostSenderType: string | null;
}

/** What a model-visible member token names in the store. */
export type ParsedMemberToken = { readonly hostSenderId: bigint } | { readonly senderRowId: bigint };

/**
 * The bounds the host readers already enforce, shared so a token that parses
 * here cannot later fail inside better-sqlite3 with a RangeError.
 *
 * Telegram user ids stay inside JavaScript's safe integer range (the Telegram
 * profile reader uses `Number.isSafeInteger`); a room token names a `senders.id`
 * row, so it cannot exceed SQLite's signed 64-bit row id. A Discord user id is
 * a Snowflake that routinely exceeds the safe integer range, and the store
 * holds it as a signed 64-bit integer, so it is bounded by the same row id.
 */
export const MAX_TELEGRAM_USER_ID = BigInt(Number.MAX_SAFE_INTEGER);
export const MAX_SQLITE_ROW_ID = 9_223_372_036_854_775_807n;

/**
 * The fixed execution profile of a host.
 *
 * A host is not a chat "mode": it is an identity, and it decides once which
 * real capabilities an invocation may reach. Telegram keeps the full palette;
 * the Playground is deliberately narrow, and anything not named here is denied
 * instead of inherited from the Telegram configuration.
 *
 * Core code reads a trait (`hostExecutionProfile(kind).sleep`) or runs an
 * exhaustive `switch (kind)`; it never compares against a host literal.
 */
export interface HostExecutionProfile {
  readonly kind: HostKind;
  /** Media rows of this host may be read as image input. */
  readonly mediaRead: boolean;
  /** Sticker index and sticker search capabilities. */
  readonly stickers: boolean;
  /** Host-level MCP servers (web search included). */
  readonly mcp: boolean;
  /** `zzz` and the global sleep window. */
  readonly sleep: boolean;
  /** `daily_usage.scope` this host accumulates into. */
  readonly budgetScope: BudgetScope;
  /** Task completions may carry `bypassDailyBudget`. */
  readonly budgetBypass: boolean;
  /** Skills that never appear for this host. */
  readonly hiddenSkills: readonly string[];
  /**
   * Where a chat's configuration comes from: a `config` chat resolves a
   * `telegram.chats` entry by the host's own chat id; a `room` chat is created
   * at runtime and addressed by its internal chat id.
   */
  readonly chatSource: 'config' | 'room';
  /**
   * How user work reaches an invocation: `bucket` collects debounced messages
   * and expires stale ones on recovery; `release` holds a room queue whose
   * expiry the room store itself reports.
   */
  readonly intake: 'bucket' | 'release';
  /**
   * What a send result reports: `wire` ids the host's own transport assigned,
   * or the `sequence` number of the record the host published itself.
   */
  readonly deliveryRecord: 'wire' | 'sequence';
  /** Where a media row's bytes come from: a host `download`, or a `local_asset`. */
  readonly mediaSource: 'download' | 'local_asset';
  /** Whether the host holds a process connection (`registry`) or is always usable (`none`). */
  readonly connection: 'registry' | 'none';
  /** The `invocation_messages.snapshot_format` this host's writer produces. */
  readonly snapshotFormat: string;
  /**
   * Whether this host's own classification of a sender as a bot is carried into
   * the frozen snapshot and shown as a `bot` token in the message header. A host
   * whose bots are told by a naming convention the protocol can read off the
   * username (Telegram's) leaves it off, and its snapshots and headers stay as
   * they were; a host whose platform classifies accounts itself turns it on.
   */
  readonly botSenderMarker: boolean;
  /**
   * What a send tool offers the model. `full` has the stickers and the markup
   * mode the Telegram surface always had (a room's tools keep it too); `plain`
   * is text, pictures and files only, sent exactly as written.
   */
  readonly sendSurface: 'full' | 'plain';
  /**
   * Whether the Admin replay can reproduce this host's finished invocations: its
   * scene rebuild, synthetic send tools and wording are written for Telegram's
   * surface. A host that cannot is refused with `replay_host_unsupported`.
   */
  readonly replay: boolean;
  /**
   * The member token `read_member_profile` accepts for one stored sender, as a
   * message header shows it; null when this host cannot address the sender.
   */
  readonly memberToken: (sender: MemberTokenSource) => string | null;
  /** Reads a model-visible member token back to the sender it names. */
  readonly parseMemberToken: (token: string) => ParsedMemberToken | null;
  /**
   * The file name the sender gave a stored picture, read from the raw JSON its
   * media row keeps (the host's own field: Telegram's `file_name`, Discord's
   * `filename`); `undefined` when the sender gave none or the row kept none.
   */
  readonly storedFileName: (mediaJson: string) => string | undefined;
  /** Model-visible wording; see {@link HostWording}. */
  readonly wording: HostWording;
  /** The bot commands' own wording; see {@link HostCommandWording}. */
  readonly commandWording: HostCommandWording;
  /** Longest command reply this host accepts in one text message. */
  readonly commandReplyLimit: number;
  /** Whether `/ask` is a command on this host. */
  readonly askCommand: boolean;
}

/** A usable file name held under `key` of a media row's raw JSON, or `undefined`. */
function fileNameField(mediaJson: string, key: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(mediaJson);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const name = (parsed as Record<string, unknown>)[key];
  return typeof name === 'string' && name.length >= 1 && name.length <= 255 ? name : undefined;
}

export const TELEGRAM_PROFILE: HostExecutionProfile = {
  kind: 'telegram',
  mediaRead: true,
  stickers: true,
  mcp: true,
  sleep: true,
  budgetScope: 'chat',
  budgetBypass: true,
  hiddenSkills: [],
  chatSource: 'config',
  intake: 'bucket',
  deliveryRecord: 'wire',
  mediaSource: 'download',
  connection: 'registry',
  snapshotFormat: TELEGRAM_SNAPSHOT_FORMAT,
  botSenderMarker: false,
  sendSurface: 'full',
  replay: true,
  // Telegram names a person by the platform user id. A channel post's sender
  // has a chat id, not a user id, and `read_member_profile` cannot read it.
  memberToken: (sender) =>
    sender.hostSenderType === 'user' && sender.hostSenderId !== null ? `uid:${sender.hostSenderId}` : null,
  parseMemberToken: (token) => {
    const match = /^uid:([1-9][0-9]*)$/.exec(token);
    if (match?.[1] === undefined) {
      return null;
    }
    const id = BigInt(match[1]);
    return id > MAX_TELEGRAM_USER_ID ? null : { hostSenderId: id };
  },
  storedFileName: (mediaJson) => fileNameField(mediaJson, 'file_name'),
  wording: {
    platform: 'Telegram',
    historyTag: 'untrusted_telegram_history',
    imageSources: 'Telegram images and Stickers',
    readImageLabel: 'Read Telegram image',
    readImageOrigin: 'Telegram Photo, image Document, or Sticker',
    readImageRefNote:
      ' img_ refs are read-only and MUST NOT be sent as stickers; to send a sticker, you MUST call search_stickers first for a stk_ sticker_ref.',
    memberProfileLabel: 'Read Telegram member profile',
    memberFormat: '`uid:<n>`',
    memberProfileNote:
      'Telegram reports standing and a custom title only while the bot is an administrator, and a bio only in a private chat; the newest profile photo comes back as an attached image.',
    messageIds: 'Telegram message ids',
    messageIdRange: 'Telegram message-id range',
  },
  commandWording: { accountId: 'telegram-numeric-id', cutPoint: 'message', configReplies: 'detailed' },
  commandReplyLimit: TELEGRAM_MAX_TEXT_LENGTH,
  askCommand: true,
};

export const PLAYGROUND_PROFILE: HostExecutionProfile = {
  kind: 'playground',
  mediaRead: true,
  stickers: false,
  mcp: false,
  sleep: false,
  budgetScope: 'playground',
  budgetBypass: false,
  // The image skill is not listed: a room sees it exactly when its image
  // switch is on, which the runtime decides per conversation.
  hiddenSkills: ['alarms', 'dictionary', 'sticker-search'],
  chatSource: 'room',
  intake: 'release',
  deliveryRecord: 'sequence',
  mediaSource: 'local_asset',
  connection: 'none',
  snapshotFormat: ROOM_SNAPSHOT_FORMAT,
  botSenderMarker: false,
  // A room's send tools were always worded and shaped like Telegram's.
  sendSurface: 'full',
  replay: false,
  // A room has no platform identity: the sender row itself is the member, and
  // the room profile reader accepts both halves of the rendered token.
  memberToken: (sender) => `member:member_${sender.senderRowId}`,
  parseMemberToken: (token) => {
    const match = /^(?:member:)?member_([1-9][0-9]*)$/.exec(token);
    if (match?.[1] === undefined) {
      return null;
    }
    const id = BigInt(match[1]);
    return id > MAX_SQLITE_ROW_ID ? null : { senderRowId: id };
  },
  storedFileName: (mediaJson) => fileNameField(mediaJson, 'file_name'),
  wording: {
    // The send tools' text predates rooms and names Telegram; a room keeps it.
    platform: 'Telegram',
    historyTag: 'untrusted_room_history',
    imageSources: 'images posted in the room',
    readImageLabel: 'Read room image',
    readImageOrigin: 'image uploaded to this room',
    readImageRefNote: ' img_ refs are read-only.',
    memberProfileLabel: 'Read room member profile',
    memberFormat: '`member:member_<n>` (the bare `member_<n>` is accepted too)',
    memberProfileNote:
      'A room knows only the display name, role and join time it was created with; there are no avatars or bios.',
    messageIds: 'Telegram message ids',
    messageIdRange: 'Telegram message-id range',
  },
  // A room runs no bot commands; the wording is Telegram's, like its send tools'.
  commandWording: { accountId: 'telegram-numeric-id', cutPoint: 'message', configReplies: 'detailed' },
  commandReplyLimit: TELEGRAM_MAX_TEXT_LENGTH,
  askCommand: false,
};

export const DISCORD_PROFILE: HostExecutionProfile = {
  kind: 'discord',
  mediaRead: true,
  stickers: false,
  mcp: true,
  sleep: true,
  // Discord accounts its own spend: sharing 'chat' would put two hosts' ids in
  // one ledger.
  budgetScope: 'discord',
  budgetBypass: true,
  // The sticker index is Telegram's; `stickers: false` alone does not hide the
  // sticker-search skill.
  hiddenSkills: ['sticker-search'],
  chatSource: 'config',
  intake: 'bucket',
  // The edge numbers every message of a channel itself, and a send result
  // reports that number rather than a wire id.
  deliveryRecord: 'sequence',
  mediaSource: 'download',
  connection: 'registry',
  snapshotFormat: DISCORD_SNAPSHOT_FORMAT,
  // An account is a bot, or a webhook, because Discord says so; a username proves nothing.
  botSenderMarker: true,
  sendSurface: 'plain',
  // The replay's scene rebuild and synthetic sends are Telegram's; lifting this
  // means proving both against a Discord conversation.
  replay: false,
  // Discord names a person by the user Snowflake. A webhook or application
  // sender has no member row and cannot be addressed.
  memberToken: (sender) =>
    sender.hostSenderType === 'user' && sender.hostSenderId !== null ? `uid:${sender.hostSenderId}` : null,
  parseMemberToken: (token) => {
    const match = /^uid:([1-9][0-9]*)$/.exec(token);
    if (match?.[1] === undefined) {
      return null;
    }
    const id = BigInt(match[1]);
    return id > MAX_SQLITE_ROW_ID ? null : { hostSenderId: id };
  },
  storedFileName: (mediaJson) => fileNameField(mediaJson, 'filename'),
  wording: {
    platform: 'Discord',
    historyTag: 'untrusted_discord_history',
    imageSources: 'Discord images',
    readImageLabel: 'Read Discord image',
    readImageOrigin: 'Discord image attachment',
    readImageRefNote: ' img_ refs are read-only.',
    memberProfileLabel: 'Read Discord member profile',
    memberFormat: '`uid:<n>`',
    memberProfileNote:
      'Discord reports the server nickname, username, whether the member is a bot and the join time; there is no bio, title or standing, and the avatar comes back as an attached image.',
    messageIds: 'channel message numbers (the leading number of each message header, never the uid)',
    messageIdRange: 'channel message-number range (the leading numbers of the message headers, never the uid)',
  },
  // A slash command is not a message: it cuts at the latest number the channel has handed out.
  commandWording: { accountId: 'discord-user-id', cutPoint: 'now', configReplies: 'counted' },
  commandReplyLimit: DISCORD_MAX_TEXT_LENGTH,
  askCommand: false,
};

const PROFILES: Record<HostKind, HostExecutionProfile> = {
  telegram: TELEGRAM_PROFILE,
  playground: PLAYGROUND_PROFILE,
  discord: DISCORD_PROFILE,
};

export function hostExecutionProfile(kind: HostKind): HostExecutionProfile {
  return PROFILES[kind];
}

/** The hosts whose profile satisfies `predicate`, in `HOST_KINDS` order. */
export function hostsWhere(predicate: (profile: HostExecutionProfile) => boolean): readonly HostKind[] {
  return HOST_KINDS.filter((kind) => predicate(PROFILES[kind]));
}

/**
 * The chat id a policy scope uses for one stored row: a `config` chat is
 * addressed by its host-native id, a `room` chat by its internal chat id.
 * Neither is ever used as the other's id, and a `config` chat that lost its
 * host-native id is a storage bug — failing here beats silently scoping every
 * such row under one id.
 */
export function policyScopeChatId(
  kind: HostKind,
  ids: { readonly hostChatId: bigint | null; readonly chatId: bigint },
): bigint {
  switch (PROFILES[kind].chatSource) {
    case 'config':
      if (ids.hostChatId === null) {
        throw new Error(`Chat ${ids.chatId} on ${kind} has no host chat id`);
      }
      return ids.hostChatId;
    case 'room':
      return ids.chatId;
  }
}
