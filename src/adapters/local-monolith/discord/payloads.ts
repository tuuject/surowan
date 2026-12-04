/**
 * What this process reads from Discord's own payloads, checked at the edge.
 *
 * REST answers and Gateway events are data from outside the process: the SDK
 * types describe what Discord documents, not what arrives. Every field the
 * adapter consumes is validated here before it is stored, compared or turned
 * into a number, so a malformed or partial payload is ignored (and logged
 * without its content) instead of throwing from inside an SDK callback or
 * writing a wrong identity.
 *
 * Snowflakes stay decimal strings until a caller converts one with
 * {@link snowflakeToBigInt}: a JSON number above 2^53 has already lost
 * precision, so a numeric ID is malformed, never "close enough".
 */

import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import { DISCORD_WIRE_SNOWFLAKE_PATTERN } from '../../../platform/discord-media-ref.ts';
import { MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';

/** A Snowflake as Discord writes it in JSON: a positive decimal string of at most twenty digits. */
const SNOWFLAKE_PATTERN = DISCORD_WIRE_SNOWFLAKE_PATTERN;
const Snowflake = Type.String({ pattern: SNOWFLAKE_PATTERN });
/** An attachment id is only ever kept as text: the wire range is all it has to satisfy. */
const AttachmentId = Snowflake;

/**
 * The Snowflake as the store keeps it, or `undefined` when it does not fit the
 * signed 64-bit range of a SQLite integer. Never goes through a `number`.
 */
export function snowflakeToBigInt(value: string): bigint | undefined {
  if (!new RegExp(SNOWFLAKE_PATTERN).test(value)) {
    return undefined;
  }
  const id = BigInt(value);
  return id > MAX_SQLITE_ROW_ID ? undefined : id;
}

/** Raised for a Discord payload that does not have the shape this process reads. Its message never carries the payload. */
export class DiscordPayloadError extends Error {
  constructor(what: string) {
    super(`Discord sent ${what} this client cannot read`);
    this.name = 'DiscordPayloadError';
  }
}

const AccountSchema = Type.Object({ id: Snowflake, username: Type.String({ minLength: 1, maxLength: 256 }) });
const currentUserValidator = Compile(AccountSchema);
const currentApplicationValidator = Compile(
  Type.Object({
    id: Snowflake,
    flags: Type.Optional(Type.Integer({ minimum: 0 })),
    interactions_endpoint_url: Type.Optional(Type.Union([Type.String({ maxLength: 4096 }), Type.Null()])),
  }),
);
const readyValidator = Compile(Type.Object({ user: AccountSchema, application: Type.Object({ id: Snowflake }) }));

const ChannelSchema = Type.Object({
  id: Snowflake,
  type: Type.Integer(),
  name: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
});
const channelValidator = Compile(ChannelSchema);
const idValidator = Compile(Type.Object({ id: Snowflake }));
const guildChannelValidator = Compile(Type.Object({ ...ChannelSchema.properties, guild_id: Snowflake }));
const guildValidator = Compile(
  Type.Object({
    id: Snowflake,
    unavailable: Type.Optional(Type.Boolean()),
    channels: Type.Optional(Type.Array(Type.Unknown())),
  }),
);

const createdAttachmentValidator = Compile(
  Type.Object({
    id: AttachmentId,
    width: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
    height: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
    content_type: Type.Optional(Type.Union([Type.String({ maxLength: 256 }), Type.Null()])),
  }),
);
// The message's own identity is what makes it accepted; its attachments are
// ancillary and parsed on their own, so a malformed list cannot undo that.
const createdMessageValidator = Compile(
  Type.Object({ id: Snowflake, timestamp: Type.String(), attachments: Type.Optional(Type.Unknown()) }),
);

const fetchedAttachmentValidator = Compile(
  Type.Object({
    id: AttachmentId,
    url: Type.String({ minLength: 1, maxLength: 4096 }),
    size: Type.Optional(Type.Integer({ minimum: 0 })),
  }),
);
const fetchedMessageValidator = Compile(
  Type.Object({ id: Snowflake, attachments: Type.Optional(Type.Array(Type.Unknown())) }),
);

const OptionalText = Type.Optional(Type.Union([Type.String({ maxLength: 256 }), Type.Null()]));
const guildMemberValidator = Compile(
  Type.Object({
    user: Type.Object({
      id: Snowflake,
      username: Type.String({ minLength: 1, maxLength: 256 }),
      global_name: OptionalText,
      bot: Type.Optional(Type.Boolean()),
      avatar: OptionalText,
    }),
    nick: OptionalText,
    avatar: OptionalText,
    joined_at: OptionalText,
  }),
);

export type DiscordAccount = Static<typeof AccountSchema>;

/** A guild channel as the directory remembers it. */
export interface DiscordChannelInfo {
  readonly id: string;
  /** Discord's channel type number (0 is a text channel, 5 an announcement channel). */
  readonly type: number;
  readonly name: string | null;
}

/** The bot account a `/users/@me` answer describes. */
export function parseCurrentUser(value: unknown): DiscordAccount {
  if (!currentUserValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('an account');
  }
  return { id: value.id, username: value.username };
}

/** The application a `/applications/@me` answer describes, as far as the doctor checks it. */
export interface DiscordApplicationInfo {
  readonly id: string;
  /** The application flags bit field; absent from the answer reads as none set. */
  readonly flags: number;
  /** Where Discord sends interactions instead of the Gateway; null while it is empty. */
  readonly interactionsEndpointUrl: string | null;
}

export function parseCurrentApplication(value: unknown): DiscordApplicationInfo {
  if (!currentApplicationValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('an application');
  }
  const url = value.interactions_endpoint_url;
  return {
    id: value.id,
    flags: value.flags ?? 0,
    interactionsEndpointUrl: url === undefined || url === null || url.length === 0 ? null : url,
  };
}

/** One attachment of a message Discord accepted: what it kept of an upload. */
export interface DiscordCreatedAttachment {
  readonly id: string;
  /** Pixel size of an image, as Discord measured it; null for anything that is not one. */
  readonly width: number | null;
  readonly height: number | null;
  readonly contentType: string | null;
}

/**
 * The message Discord says it accepted, as far as the host records it.
 * `attachments` keeps the positions of the upload: an entry that could not be
 * read is `null` in its own slot, never squeezed out, so a position still means
 * "the n-th file that was sent".
 */
export interface DiscordAcceptedMessage {
  readonly id: string;
  readonly timestamp: string;
  readonly attachments: readonly (DiscordCreatedAttachment | null)[];
}

/**
 * The message Discord says it accepted: an id the store can number and a time
 * that parses. An answer that is neither leaves the send's outcome unknown, so
 * it is checked before anything is allocated for it. The attachments are read
 * after that and cannot undo it: an entry that cannot be read leaves an empty
 * slot, and a list that is not a list leaves no slots, because the message
 * exists either way and what is lost is only the address of a picture.
 */
export function parseCreatedMessage(value: unknown): DiscordAcceptedMessage {
  if (
    !createdMessageValidator.Check(value) ||
    snowflakeToBigInt(value.id) === undefined ||
    Number.isNaN(Date.parse(value.timestamp))
  ) {
    throw new DiscordPayloadError('a message');
  }
  return { id: value.id, timestamp: value.timestamp, attachments: parseCreatedAttachments(value.attachments) };
}

function parseCreatedAttachments(value: unknown): (DiscordCreatedAttachment | null)[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry: unknown) =>
    createdAttachmentValidator.Check(entry)
      ? {
          id: entry.id,
          width: entry.width ?? null,
          height: entry.height ?? null,
          contentType: entry.content_type ?? null,
        }
      : null,
  );
}

/** One attachment of a message, with the freshly signed address Discord just gave it. */
export interface DiscordFetchedAttachment {
  readonly id: string;
  readonly url: string;
  /** The size Discord reports in bytes; null when it reports none. */
  readonly size: number | null;
}

/** A message read back from Discord, as far as the media downloader needs it. */
export interface DiscordFetchedMessage {
  readonly id: string;
  readonly attachments: readonly DiscordFetchedAttachment[];
}

/**
 * A message fetched by id. Only its identity and the attachments that are well
 * formed are kept; the URLs are data from outside the process and are checked
 * against Discord's CDN before anything is requested from them.
 */
export function parseFetchedMessage(value: unknown): DiscordFetchedMessage {
  if (!fetchedMessageValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('a message');
  }
  const attachments: DiscordFetchedAttachment[] = [];
  for (const entry of value.attachments ?? []) {
    if (fetchedAttachmentValidator.Check(entry)) {
      attachments.push({ id: entry.id, url: entry.url, size: entry.size ?? null });
    }
  }
  return { id: value.id, attachments };
}

/** One member of a guild, as the profile reader describes them. */
export interface DiscordGuildMember {
  readonly user: {
    readonly id: string;
    readonly username: string;
    /** The account's display name; null when it has none. */
    readonly globalName: string | null;
    readonly bot: boolean;
    /** The account avatar's hash; null when the account has none. */
    readonly avatar: string | null;
  };
  /** The server nickname. */
  readonly nick: string | null;
  /** The avatar hash the member set for this server only. */
  readonly avatar: string | null;
  /** When the member joined the server, exactly as Discord wrote it. */
  readonly joinedAt: string | null;
}

/** A guild member answer; the identity must be a usable Snowflake, everything else may be absent. */
export function parseGuildMember(value: unknown): DiscordGuildMember {
  if (!guildMemberValidator.Check(value) || snowflakeToBigInt(value.user.id) === undefined) {
    throw new DiscordPayloadError('a member');
  }
  return {
    user: {
      id: value.user.id,
      username: value.user.username,
      globalName: value.user.global_name ?? null,
      bot: value.user.bot === true,
      avatar: value.user.avatar ?? null,
    },
    nick: value.nick ?? null,
    avatar: value.avatar ?? null,
    joinedAt: value.joined_at ?? null,
  };
}

/** What a READY event tells about the bot and its application. */
export function parseReady(value: unknown): { readonly user: DiscordAccount; readonly applicationId: string } {
  if (
    !readyValidator.Check(value) ||
    snowflakeToBigInt(value.user.id) === undefined ||
    snowflakeToBigInt(value.application.id) === undefined
  ) {
    throw new DiscordPayloadError('a READY event');
  }
  return { user: { id: value.user.id, username: value.user.username }, applicationId: value.application.id };
}

/**
 * A guild listing: the guild's id and each channel that is well formed. A
 * channel entry that is not is dropped on its own (and counted), so one bad
 * entry cannot hide the rest of the guild; a guild whose own id is bad is
 * rejected whole.
 */
export function parseGuildCreate(value: unknown): {
  readonly guildId: string;
  readonly channels: readonly DiscordChannelInfo[];
  readonly dropped: number;
} {
  if (!guildValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('a guild');
  }
  const channels: DiscordChannelInfo[] = [];
  let dropped = 0;
  for (const entry of value.channels ?? []) {
    if (channelValidator.Check(entry) && snowflakeToBigInt(entry.id) !== undefined) {
      channels.push({ id: entry.id, type: entry.type, name: entry.name ?? null });
    } else {
      dropped += 1;
    }
  }
  return { guildId: value.id, channels, dropped };
}

/** A CHANNEL_CREATE or CHANNEL_UPDATE of a guild channel; a direct-message channel has no guild and is rejected. */
export function parseGuildChannel(value: unknown): { readonly guildId: string; readonly channel: DiscordChannelInfo } {
  if (
    !guildChannelValidator.Check(value) ||
    snowflakeToBigInt(value.id) === undefined ||
    snowflakeToBigInt(value.guild_id) === undefined
  ) {
    throw new DiscordPayloadError('a channel');
  }
  return { guildId: value.guild_id, channel: { id: value.id, type: value.type, name: value.name ?? null } };
}

/** The channel a CHANNEL_DELETE names. */
export function parseChannelId(value: unknown): string {
  if (!idValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('a channel');
  }
  return value.id;
}

/** The guild a GUILD_DELETE names, and whether Discord only lost it for a moment. */
export function parseGuildDelete(value: unknown): { readonly guildId: string; readonly unavailable: boolean } {
  if (!guildValidator.Check(value) || snowflakeToBigInt(value.id) === undefined) {
    throw new DiscordPayloadError('a guild');
  }
  return { guildId: value.id, unavailable: value.unavailable === true };
}
