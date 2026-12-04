/**
 * What the ingestion edge reads of a Gateway message, checked before it is used.
 *
 * A Gateway event is data from outside the process. The SDK's types say what
 * Discord documents, not what arrives, and every field below is read straight
 * into a `BigInt`, a `Date` or an SQL value: a malformed ID would throw inside
 * the ingestion transaction, and a numeric ID has already lost precision in
 * `JSON.parse`. The schema covers exactly the fields `messages.ts` and
 * `index.ts` read, nested shapes included; anything else on the payload is
 * ignored, as it is everywhere else.
 *
 * Three outcomes, because Discord sends `MESSAGE_UPDATE` for far more than
 * edits: a whole message is `message`; a payload that is simply not one (a link
 * preview resolving, a message outside a guild) is `ignored` without a trace;
 * a payload that claims to be a message but has a bad field is `malformed`,
 * which the caller logs without the payload's content.
 */

import type { GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import Type from 'typebox';
import Compile from 'typebox/compile';
import { DISCORD_WIRE_SNOWFLAKE_PATTERN } from '../../platform/discord-media-ref.ts';
import { MAX_SQLITE_ROW_ID } from '../../platform/host-profile.ts';

const Snowflake = Type.String({ pattern: DISCORD_WIRE_SNOWFLAKE_PATTERN });
/** An attachment id is only ever text, so it has the wire range and no store bound. */
const AttachmentId = Type.String({ pattern: DISCORD_WIRE_SNOWFLAKE_PATTERN });
const OptionalText = Type.Optional(Type.Union([Type.String(), Type.Null()]));

const User = Type.Object({
  id: Snowflake,
  username: Type.String(),
  global_name: OptionalText,
  bot: Type.Optional(Type.Boolean()),
});
const Mention = Type.Object({
  id: Snowflake,
  username: Type.String(),
  global_name: OptionalText,
  member: Type.Optional(Type.Object({ nick: OptionalText })),
});
const Attachment = Type.Object({
  id: AttachmentId,
  filename: Type.String(),
  content_type: OptionalText,
  size: Type.Integer({ minimum: 0 }),
  width: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
  height: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
});
const StickerItem = Type.Object({ name: Type.String() });
const ReferencedMessage = Type.Object({
  id: Snowflake,
  content: Type.String(),
  author: User,
  mentions: Type.Array(Mention),
  attachments: Type.Array(Attachment),
  sticker_items: Type.Optional(Type.Array(StickerItem)),
});

const MessageSchema = Type.Object({
  id: Snowflake,
  channel_id: Snowflake,
  guild_id: Type.Optional(Snowflake),
  author: User,
  member: Type.Optional(Type.Object({ nick: OptionalText })),
  content: Type.String(),
  timestamp: Type.String(),
  edited_timestamp: OptionalText,
  mentions: Type.Array(Mention),
  attachments: Type.Array(Attachment),
  sticker_items: Type.Optional(Type.Array(StickerItem)),
  type: Type.Integer(),
  webhook_id: Type.Optional(Snowflake),
  message_reference: Type.Optional(Type.Object({ message_id: Type.Optional(Snowflake) })),
  referenced_message: Type.Optional(Type.Union([ReferencedMessage, Type.Null()])),
});
const messageValidator = Compile(MessageSchema);

export type ParsedGatewayMessage =
  | { readonly kind: 'message'; readonly message: GatewayMessageCreateDispatchData }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'malformed' };

/** Whether a decimal string fits the signed 64-bit integer the store keeps ids in. */
function fitsStore(id: string): boolean {
  return BigInt(id) <= MAX_SQLITE_ROW_ID;
}

/** A timestamp the edge can turn into a `Date` and an ISO string without throwing. */
function isTimestamp(value: string): boolean {
  const time = Date.parse(value);
  return !Number.isNaN(time) && Math.abs(time) <= 8_640_000_000_000_000;
}

/** Every Snowflake the edge converts to `BigInt` must fit the store. */
function idsFitStore(message: {
  readonly id: string;
  readonly channel_id: string;
  readonly guild_id?: string | undefined;
  readonly author: { readonly id: string };
  readonly message_reference?: { readonly message_id?: string | undefined } | undefined;
}): boolean {
  return [
    message.id,
    message.channel_id,
    message.guild_id,
    message.author.id,
    message.message_reference?.message_id,
  ].every((id) => id === undefined || fitsStore(id));
}

/**
 * Reads one `MESSAGE_CREATE` or `MESSAGE_UPDATE` payload. An update that is not
 * a whole message (it has no author or no content: Discord sends the changed
 * fields only when a preview resolves) is not malformed, just not an edit.
 */
export function parseGatewayMessage(value: unknown, update: boolean): ParsedGatewayMessage {
  if (typeof value !== 'object' || value === null) {
    return { kind: 'malformed' };
  }
  const record = value as Record<string, unknown>;
  if (update && (typeof record.author !== 'object' || record.author === null || typeof record.content !== 'string')) {
    return { kind: 'ignored' };
  }
  if (!messageValidator.Check(value)) {
    return { kind: 'malformed' };
  }
  if (
    !isTimestamp(value.timestamp) ||
    (typeof value.edited_timestamp === 'string' && !isTimestamp(value.edited_timestamp)) ||
    !idsFitStore(value)
  ) {
    return { kind: 'malformed' };
  }
  // A message outside a guild (a direct message) is not conversation of any configured channel.
  if (value.guild_id === undefined) {
    return { kind: 'ignored' };
  }
  // Every field the edge reads is validated above; the rest of the SDK's shape is not read.
  return { kind: 'message', message: value as unknown as GatewayMessageCreateDispatchData };
}
