/**
 * How a Discord attachment is addressed once it is stored.
 *
 * A signed CDN URL expires, so a media row keeps the coordinates of the message
 * instead (`<channel id>:<message id>:<attachment id>`, all decimal Snowflakes)
 * and the downloader asks Discord for the message again to get an address that
 * works. The same coordinates name an image the bot itself sent, so a stored
 * picture is read through one path whoever posted it.
 *
 * Snowflakes stay decimal strings: one is routinely above 2^53, so it never
 * goes through a `number`.
 */

const SNOWFLAKE = '[1-9][0-9]{0,19}';
const MEDIA_REF = new RegExp(`^(${SNOWFLAKE}):(${SNOWFLAKE}):(${SNOWFLAKE})$`);

/**
 * The one range a Snowflake that is only ever kept as text may have on the wire:
 * a positive decimal string of at most twenty digits. An attachment id is such a
 * value (it lives in a `file_id` string and nowhere numeric), so the Gateway and
 * REST parsers both check it against this and nothing narrower; the signed
 * 64-bit bound belongs to ids the store keeps as integers.
 */
export const DISCORD_WIRE_SNOWFLAKE_PATTERN = `^${SNOWFLAKE}$`;

/** The message and attachment a stored Discord media row points at. */
export interface DiscordMediaRef {
  readonly channelId: string;
  readonly messageId: string;
  readonly attachmentId: string;
}

/** The `media.file_id` of one attachment of one message. */
export function discordMediaFileId(channelId: string, messageId: string, attachmentId: string): string {
  return `${channelId}:${messageId}:${attachmentId}`;
}

/** The `media.file_unique_id` of an attachment: stable whichever message carries it, and never another host's id. */
export function discordMediaUniqueId(attachmentId: string): string {
  return `discord:${attachmentId}`;
}

/** The coordinates a `file_id` names, or `null` when it is not one (a Telegram file id, a malformed string). */
export function parseDiscordMediaFileId(fileId: string): DiscordMediaRef | null {
  const match = MEDIA_REF.exec(fileId);
  const [, channelId, messageId, attachmentId] = match ?? [];
  if (channelId === undefined || messageId === undefined || attachmentId === undefined) {
    return null;
  }
  return { channelId, messageId, attachmentId };
}
