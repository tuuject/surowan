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
import { MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';

/** A Snowflake as Discord writes it in JSON: a positive decimal string of at most twenty digits. */
const SNOWFLAKE_PATTERN = '^[1-9][0-9]{0,19}$';
const Snowflake = Type.String({ pattern: SNOWFLAKE_PATTERN });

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

const createdMessageValidator = Compile(Type.Object({ id: Snowflake, timestamp: Type.String() }));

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

/**
 * The message Discord says it accepted: an id the store can number and a time
 * that parses. An answer that is neither leaves the send's outcome unknown, so
 * it is checked before anything is allocated for it.
 */
export function parseCreatedMessage(value: unknown): { readonly id: string; readonly timestamp: string } {
  if (
    !createdMessageValidator.Check(value) ||
    snowflakeToBigInt(value.id) === undefined ||
    Number.isNaN(Date.parse(value.timestamp))
  ) {
    throw new DiscordPayloadError('a message');
  }
  return { id: value.id, timestamp: value.timestamp };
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
