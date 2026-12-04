/**
 * Discord message normalization: turns one Gateway message plus the context the
 * ingestion entry point resolved (chat ids, number, timings, ignored members)
 * into an `InboundMessage` the neutral intake path stores. All transport reading
 * lives here; the intake path never sees a Gateway payload.
 */

import type { APIAttachment, APIMessage, APIUser, GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import type {
  DiscordFragment,
  DiscordFragmentAttachment,
  DiscordFragmentMention,
} from '../../platform/discord-fragment.ts';
import { EMPTY_MESSAGE_CUES, type MessageCues } from '../../platform/im-host/cues.ts';
import type { InboundMedia, InboundMessage, InboundSender } from '../intake/index.ts';

/** A plain message and a reply are the only kinds a channel conversation is made of. */
export const MESSAGE_TYPE_DEFAULT = 0;
export const MESSAGE_TYPE_REPLY = 19;

/** The image types the image pipeline reads, and the size its download allows. */
const IMAGE_TYPES: Readonly<Record<string, true>> = { 'image/jpeg': true, 'image/png': true, 'image/webp': true };
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** What a quoted reply keeps of the message it answers. */
const REPLY_CONTENT_LIMIT = 500;

/** The part of a Gateway message the edge reads; both create and update payloads satisfy it. */
export type DiscordMessageLike = GatewayMessageCreateDispatchData;

/**
 * Whether the message is one this edge stores: a plain message or a reply.
 * Joins, pins, boosts, thread notices and the bot's own command responses are
 * system messages, never conversation.
 */
export function isConversationMessage(message: { readonly type: number }): boolean {
  return message.type === MESSAGE_TYPE_DEFAULT || message.type === MESSAGE_TYPE_REPLY;
}

/** A Snowflake that is safe to hand to `BigInt`: decimal digits and nothing else. */
export function isSnowflake(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{1,20}$/.test(value);
}

/**
 * The name a member goes by in this server: the server nickname, then the
 * account's display name, then the username. Whitespace is folded to one line
 * because a name is user text that sits inside a one-line header.
 */
export function displayNameOf(user: Pick<APIUser, 'username' | 'global_name'>, nick?: string | null): string {
  const name = [nick, user.global_name, user.username].find(
    (candidate) => candidate !== null && candidate !== undefined,
  );
  return (name ?? user.username).replace(/\s+/g, ' ').trim();
}

/** The users the message mentions, each with the name the body shows for them. */
export function fragmentMentions(message: Pick<APIMessage, 'mentions'>): DiscordFragmentMention[] {
  return message.mentions.map((user) => ({
    id: user.id,
    name: displayNameOf(user, (user as { member?: { nick?: string | null } }).member?.nick),
  }));
}

/**
 * The text the model reads: a user mention becomes `@name` (the name comes from
 * the message's own `mentions`, so an id that is not listed stays as written),
 * and a custom emoji becomes `:name:`. Channel and role mentions and a literal
 * `@everyone` are left exactly as received.
 */
export function normalizeContent(content: string, mentions: readonly DiscordFragmentMention[]): string {
  const names = new Map(mentions.map((mention) => [mention.id, mention.name]));
  return content
    .replaceAll(/<@!?([0-9]+)>/g, (token, id: string) => {
      const name = names.get(id);
      return name === undefined ? token : `@${name}`;
    })
    .replaceAll(/<a?:([A-Za-z0-9_]{2,32}):[0-9]+>/g, ':$1:');
}

function attachmentOf(attachment: APIAttachment): DiscordFragmentAttachment {
  return {
    id: attachment.id,
    filename: attachment.filename,
    content_type: attachment.content_type ?? null,
    size: attachment.size,
    width: attachment.width ?? null,
    height: attachment.height ?? null,
  };
}

/** Whether the runtime reads this attachment as an image: a supported type, small enough to download. */
function isReadableImage(attachment: DiscordFragmentAttachment): boolean {
  const type = attachment.content_type?.split(';')[0]?.trim().toLowerCase();
  return type !== undefined && IMAGE_TYPES[type] === true && attachment.size <= MAX_IMAGE_BYTES;
}

/**
 * How a stored image attachment is addressed later. A signed CDN URL expires,
 * so the descriptor holds the message coordinates instead: the downloader asks
 * Discord for the message again to get a URL that works.
 */
export function discordMediaFileId(channelId: string, messageId: string, attachmentId: string): string {
  return `${channelId}:${messageId}:${attachmentId}`;
}

function mediaOf(channelId: string, messageId: string, attachment: DiscordFragmentAttachment): InboundMedia {
  return {
    kind: 'photo',
    fileId: discordMediaFileId(channelId, messageId, attachment.id),
    fileUniqueId: `discord:${attachment.id}`,
    mimeType: attachment.content_type?.split(';')[0]?.trim().toLowerCase() ?? null,
    fileSize: BigInt(attachment.size),
    width: attachment.width === null ? null : BigInt(attachment.width),
    height: attachment.height === null ? null : BigInt(attachment.height),
    rawJson: JSON.stringify(attachment),
  };
}

/** A sticker has no image the runtime reads on Discord; the body names it instead. */
function stickerText(message: Pick<APIMessage, 'sticker_items'>): readonly string[] {
  return (message.sticker_items ?? []).map((sticker) => `[sticker: ${sticker.name.replace(/\s+/g, ' ').trim()}]`);
}

/** What the replied-to message looks like to a reader who does not have it in the batch. */
function compactReply(
  reference: APIMessage,
  number: bigint | undefined,
): { readonly message_id: string; readonly sender: string; readonly content: string } {
  const body = normalizeContent(reference.content, fragmentMentions(reference));
  const content =
    body.length > 0 ? body : reference.attachments.length > 0 ? '[attachment]' : stickerText(reference).join(' ');
  return {
    message_id: (number ?? reference.id).toString(),
    sender: displayNameOf(reference.author),
    content: (content.length > 0 ? content : '[message]').slice(0, REPLY_CONTENT_LIMIT),
  };
}

/** What the caller already resolved: admission, number, timing and ignore state. */
export interface InboundContext {
  readonly bot: { readonly id: string };
  readonly internalChatId: bigint;
  readonly hostChatId: bigint;
  readonly messageNo: bigint;
  /** The number of the message this one replies to, when this Chat has one for it. */
  readonly replyToMessageNo: bigint | undefined;
  /** Whether the replied-to message was sent by this bot, as far as the Chat's own records know. */
  readonly replyToBotMessage: boolean;
  readonly receivedAt: Date;
  readonly edited: boolean;
  readonly ignoredUserIds: ReadonlySet<string>;
}

/** The fragment stored on a revision: the subset of the message the runtime reads back. */
export function fragmentOf(message: DiscordMessageLike, context: InboundContext): DiscordFragment {
  const mentions = fragmentMentions(message);
  const reference = message.referenced_message ?? undefined;
  return {
    id: message.id,
    channel_id: message.channel_id,
    type: message.type,
    author: { id: message.author.id, username: message.author.username, bot: isBotAuthor(message) },
    content: message.content,
    body: bodyOf(message, mentions),
    mentions,
    reply:
      message.message_reference?.message_id === undefined
        ? null
        : {
            message_id: message.message_reference.message_id,
            author_id: reference?.author.id ?? (context.replyToBotMessage ? context.bot.id : null),
          },
    attachments: message.attachments.map(attachmentOf),
    edited_timestamp: message.edited_timestamp,
  };
}

function bodyOf(message: DiscordMessageLike, mentions: readonly DiscordFragmentMention[]): string {
  return [normalizeContent(message.content, mentions), ...stickerText(message)]
    .filter((part) => part.length > 0)
    .join('\n');
}

/** A webhook speaks for an integration, never for a person, so it counts as a bot. */
export function isBotAuthor(message: Pick<APIMessage, 'author' | 'webhook_id'>): boolean {
  return message.author.bot === true || message.webhook_id !== undefined;
}

function senderOf(message: DiscordMessageLike): InboundSender {
  return {
    type: 'user',
    id: BigInt(message.author.id),
    displayName: displayNameOf(message.author, message.member?.nick),
    username: message.author.username,
    isBot: isBotAuthor(message),
  };
}

/** The cues of a live message; an edit carries none, as on every other host. */
function cuesOf(fragment: DiscordFragment, context: InboundContext): MessageCues {
  if (context.edited) {
    return EMPTY_MESSAGE_CUES;
  }
  return {
    mentionsBot: fragment.mentions.some((mention) => mention.id === context.bot.id),
    repliesToBot: fragment.reply?.author_id === context.bot.id,
    asksBot: false,
    texts: fragment.body.length > 0 ? [fragment.body] : [],
  };
}

/**
 * Normalizes one Discord message into the neutral inbound contract.
 *
 * The body keeps what a reader sees: mentions and custom emoji written out,
 * stickers named. Only readable images become media rows; every other
 * attachment stays in the raw fragment.
 */
export function toInboundMessage(message: DiscordMessageLike, context: InboundContext): InboundMessage {
  const fragment = fragmentOf(message, context);
  const images = fragment.attachments.filter(isReadableImage);
  const body = fragment.body;
  const reference = message.referenced_message ?? undefined;
  const hideReply = reference !== undefined && context.ignoredUserIds.has(reference.author.id);
  const kind = images.length > 0 ? 'photo' : body.length > 0 ? 'text' : 'unsupported';
  return {
    host: 'discord',
    internalChatId: context.internalChatId,
    hostChatId: context.hostChatId,
    // A channel is a group, whatever its members: the dictionary, participation
    // and context code branch on `private` for one-to-one chats only.
    chatType: 'group',
    threadId: 0n,
    messageNo: context.messageNo,
    sentAt: new Date(message.timestamp),
    receivedAt: context.receivedAt,
    edited: context.edited,
    cues: cuesOf(fragment, context),
    sender: senderOf(message),
    fromUserId: BigInt(message.author.id),
    service: false,
    kind,
    text: body.length > 0 ? body : null,
    caption: null,
    replyToMessageNo: hideReply ? null : (context.replyToMessageNo ?? null),
    replySnapshotJson:
      reference === undefined || hideReply ? null : JSON.stringify(compactReply(reference, context.replyToMessageNo)),
    forwardOriginJson: null,
    mediaGroupId: null,
    media: images.map((image) => mediaOf(message.channel_id, message.id, image)),
    rawFragmentJson: JSON.stringify(fragment),
  };
}
