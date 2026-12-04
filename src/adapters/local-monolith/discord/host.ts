/**
 * The Discord host: the one place that knows what a Discord message looks like
 * on the wire.
 *
 * It turns the platform's ordered delivery parts into REST requests, numbers
 * every message Discord accepts (the edge's own per-channel sequence, see
 * `store/discord-numbering.ts`), and keeps the typing indicator fresh. Failure
 * classification lives next door in `failures.ts`. The platform above sees only
 * `ImHost` from `src/platform/im-host/`.
 */

import { eq } from 'drizzle-orm';
import { discordMediaFileId, discordMediaUniqueId } from '../../../platform/discord-media-ref.ts';
import type {
  ImComposedPart,
  ImDeliveredPhoto,
  ImDelivery,
  ImDeliveryFailure,
  ImDeliveryOutcome,
  ImDeliveryRequest,
  ImDocumentPart,
  ImMentionRequest,
  ImOutgoingPart,
  ImPhotoAlbumPart,
  ImPhotoPart,
} from '../../../platform/im-host/delivery.ts';
import type { ImConversationRef } from '../../../platform/im-host/identity.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import {
  DISCORD_ACTIVITY_CAP_MS,
  DISCORD_ACTIVITY_REFRESH_MS,
  DISCORD_MAX_ATTACHMENTS,
  DISCORD_MAX_REQUEST_BYTES,
  DISCORD_MAX_UPLOAD_BYTES,
  DISCORD_REQUEST_BASE_OVERHEAD_BYTES,
  DISCORD_REQUEST_FILE_OVERHEAD_BYTES,
  type ImConversationPolicy,
  type ImSendRatePolicy,
  resolveConversationPolicy,
} from '../../../platform/im-host/policy.ts';
import type { ImMemberProfiles } from '../../../platform/im-host/profiles.ts';
import { allocateDiscordMessageNo, discordMessageIdOf } from '../../../store/discord-numbering.ts';
import { conversations } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { createActivityRounds } from '../activity-rounds.ts';
import { abortedDiscordDelivery, classifyDiscordDeliveryError, DiscordUnavailableError } from './failures.ts';
import type {
  DiscordAllowedMentions,
  DiscordCreatedAttachment,
  DiscordCreatedMessage,
  DiscordCreateMessage,
  DiscordTransport,
  DiscordUploadFile,
} from './transport.ts';

/** How Discord writes a user mention in a message body. */
export function discordMentionToken(mention: ImMentionRequest): string {
  return `<@${mention.senderId.toString()}>`;
}

/**
 * Shapes one part the way Discord needs it, without sending anything. The
 * platform measures the result, so the size checks see what the wire will see:
 * the mention prefix is part of the 2000 characters.
 */
export function composeDiscordPart(part: ImOutgoingPart): ImComposedPart {
  switch (part.kind) {
    case 'text':
      return {
        text: part.mention === undefined ? part.text : `${discordMentionToken(part.mention)} ${part.text}`,
        // Discord has no markup the model may ask for; the body goes out as it is.
        markup: null,
      };
    case 'photo':
    case 'photo_album':
    case 'document':
      return { text: part.caption ?? null, markup: null };
    case 'sticker':
      return { text: null, markup: null };
  }
}

/**
 * The mentions one request may resolve: none by default, the one user a
 * completion mention names, and the author of the message being replied to.
 * Discord resolves every `@everyone`, role and user token in a body unless it is
 * told otherwise, and both the model's text and the content it quotes are
 * untrusted, so this is built for every request and never from the text.
 */
export function lockedMentions(mention: ImMentionRequest | undefined, replying: boolean): DiscordAllowedMentions {
  return {
    parse: [],
    ...(mention === undefined ? {} : { users: [mention.senderId.toString()] }),
    ...(replying ? { replied_user: true } : {}),
  };
}

/** The files one media part uploads, in order. */
function itemsOf(
  part: ImPhotoPart | ImPhotoAlbumPart | ImDocumentPart,
): readonly { readonly bytes: Uint8Array; readonly fileName: string; readonly mime?: string }[] {
  return part.kind === 'photo' ? [part] : part.kind === 'photo_album' ? part.pictures : part.files;
}

const MIB = 1024 * 1024;

/**
 * What Discord would refuse about one part from the part alone, so it is
 * refused before anything is on the wire and, for a multi-part reply, before the
 * first part is published. Besides the per-file and attachment-count limits it
 * measures the whole request: Discord caps the Create Message request itself,
 * and the files of one message share it.
 */
export function validateDiscordPart(part: ImOutgoingPart): ImDeliveryFailure | undefined {
  const refuse = (code: string, description: string): ImDeliveryFailure => ({
    reason: 'permanent',
    code,
    outcomeUnknown: false,
    description,
  });
  switch (part.kind) {
    case 'text':
      return undefined;
    // A sticker never exists on Discord.
    case 'sticker':
      return { ...refuse('send_unsupported', 'Discord cannot deliver stickers'), reason: 'unsupported' };
    case 'photo':
    case 'photo_album':
    case 'document': {
      const items = itemsOf(part);
      if (items.length === 0) {
        return refuse('discord_no_files', 'a media delivery needs at least one file');
      }
      if (items.length > DISCORD_MAX_ATTACHMENTS) {
        return refuse(
          'discord_too_many_attachments',
          `a Discord message carries at most ${DISCORD_MAX_ATTACHMENTS} attachments, not ${items.length}`,
        );
      }
      const oversized = items.find((item) => item.bytes.byteLength > DISCORD_MAX_UPLOAD_BYTES);
      if (oversized !== undefined) {
        return refuse(
          'discord_upload_too_large',
          `${oversized.fileName} is ${oversized.bytes.byteLength} bytes; Discord accepts at most ${DISCORD_MAX_UPLOAD_BYTES / MIB} MiB per file`,
        );
      }
      const total = items.reduce((sum, item) => sum + item.bytes.byteLength, 0);
      const request = total + DISCORD_REQUEST_BASE_OVERHEAD_BYTES + items.length * DISCORD_REQUEST_FILE_OVERHEAD_BYTES;
      if (request > DISCORD_MAX_REQUEST_BYTES) {
        return refuse(
          'discord_request_too_large',
          `the ${items.length} file(s) total ${total} bytes; Discord accepts at most ${DISCORD_MAX_REQUEST_BYTES / MIB} MiB for one message including its envelope, so send fewer or smaller files`,
        );
      }
      return undefined;
    }
  }
}

/** The files of one media part, in the shape the transport uploads. */
function uploadsOf(part: ImPhotoPart | ImPhotoAlbumPart | ImDocumentPart): readonly DiscordUploadFile[] {
  return itemsOf(part).map((item) => ({
    name: item.fileName,
    data: item.bytes,
    ...(item.mime === undefined ? {} : { contentType: item.mime }),
  }));
}

/**
 * The picture a message kept, addressed like an inbound one so it is read back
 * through the same downloader. Without the size Discord measured there is no
 * honest record to make, so the message is simply not tied to a picture.
 */
function deliveredPhoto(
  channelId: string,
  messageId: string,
  attachment: DiscordCreatedAttachment | null | undefined,
  sentAs: string | undefined,
): ImDeliveredPhoto | undefined {
  if (attachment === undefined || attachment === null || attachment.width === null || attachment.height === null) {
    return undefined;
  }
  const mimeType = attachment.contentType ?? sentAs;
  return {
    fileRef: discordMediaFileId(channelId, messageId, attachment.id),
    fileUniqueRef: discordMediaUniqueId(attachment.id),
    width: attachment.width,
    height: attachment.height,
    ...(mimeType === undefined ? {} : { mimeType }),
  };
}

export interface DiscordHostOptions {
  /** Numbers what Discord accepts and resolves the message a reply points at. */
  readonly store: BusinessStore;
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Read per call, so a configuration reload reaches the next delivery. */
  readonly sendRate: () => ImSendRatePolicy;
  /** The profile reader of the moment; undefined while this host cannot read profiles (no connection). */
  readonly profiles?: () => ImMemberProfiles | undefined;
  /** Injectable for tests; millisecond clock. */
  readonly now?: () => number;
}

export type DiscordHost = ImHost;

export function createDiscordHost(options: DiscordHostOptions): DiscordHost {
  const { store } = options;

  const policyFor = (conversation: ImConversationRef): ImConversationPolicy =>
    // Resolved per call rather than cached: it is pure, and the configured send
    // rate can change under a running process.
    resolveConversationPolicy({ host: 'discord', scope: conversation.scope, sendRate: options.sendRate() });

  const requireTransport = (): DiscordTransport => {
    const transport = options.transport();
    if (transport === undefined) {
      throw new DiscordUnavailableError();
    }
    return transport;
  };

  const { activity, endDeliveryRound } = createActivityRounds({
    pingFor: () => {
      const transport = options.transport();
      return transport === undefined
        ? undefined
        : (target, signal) => transport.sendTyping(target.conversation.chatId.toString(), signal);
    },
    refreshMs: DISCORD_ACTIVITY_REFRESH_MS,
    capMs: DISCORD_ACTIVITY_CAP_MS,
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  /** The Chat a conversation belongs to: the numbering tables are keyed by it. */
  const chatOf = (conversation: ImConversationRef): bigint | undefined =>
    store.orm
      .select({ chatId: conversations.chatId })
      .from(conversations)
      .where(eq(conversations.id, conversation.id))
      .get()?.chatId;

  const recordFailure = (): ImDeliveryFailure => ({
    reason: 'transient',
    code: 'discord_record_failed',
    // Discord has the message; this process could not number it.
    outcomeUnknown: true,
    description: 'Discord accepted the message but the process could not record its number',
  });

  const rejected = (failure: ImDeliveryFailure): ImDeliveryOutcome => ({ kind: 'rejected', failure });

  const delivery: ImDelivery = {
    compose: composeDiscordPart,
    validate: validateDiscordPart,
    // A channel is the whole conversation: nothing can address another one.
    crossConversationTargets: false,
    deliver: async (request: ImDeliveryRequest): Promise<ImDeliveryOutcome> => {
      const { signal } = request;
      const aborted = (): boolean => signal?.aborted === true;
      const [part] = request.parts;
      if (part === undefined) {
        return rejected({
          reason: 'permanent',
          code: 'no_parts',
          outcomeUnknown: false,
          description: 'a delivery needs at least one part',
        });
      }
      // One message, one number, one reply reference and one typing round: the
      // send pipeline hands over a part at a time, and a second part would
      // either repeat the reference or lose its predecessor when it failed.
      if (request.parts.length > 1) {
        return rejected({
          reason: 'permanent',
          code: 'multipart_unsupported',
          outcomeUnknown: false,
          description: `a Discord delivery carries one part, not ${request.parts.length}`,
        });
      }
      // Before anything is on the wire an abort is a refusal that is known.
      if (aborted()) {
        return rejected(abortedDiscordDelivery(false));
      }
      // A sticker, and a picture, an album or a file Discord would refuse, are
      // refused before anything is on the wire (and, for a multi-part reply, by
      // the same check before its first part is published).
      const refusal = validateDiscordPart(part);
      if (refusal !== undefined) {
        return rejected(refusal);
      }
      // A picture, an album and a file are all one message with attachments.
      const uploads = part.kind === 'text' || part.kind === 'sticker' ? undefined : uploadsOf(part);
      const chatId = chatOf(request.target.conversation);
      if (chatId === undefined) {
        return rejected({
          reason: 'permanent',
          code: 'discord_conversation_missing',
          outcomeUnknown: false,
          description: 'the conversation has no stored Chat',
        });
      }
      // A reply points at the Snowflake behind the number the model saw. A
      // number this Chat never allocated has no Snowflake: the message goes out
      // as a plain one rather than failing the whole send.
      const replyTarget =
        request.replyToMessageId === undefined
          ? undefined
          : discordMessageIdOf(store.orm, chatId, request.replyToMessageId);
      const channel = request.target.conversation.chatId.toString();
      const body: DiscordCreateMessage = {
        // A media part's caption is the `content` of its message; none leaves it empty.
        content: composeDiscordPart(part).text ?? (part.kind === 'text' ? part.text : ''),
        // Only a text part can name someone to ping; a reply pings its author either way.
        allowed_mentions: lockedMentions(part.kind === 'text' ? part.mention : undefined, replyTarget !== undefined),
        ...(replyTarget === undefined
          ? {}
          : { message_reference: { message_id: replyTarget.toString(), fail_if_not_exists: false as const } }),
      };
      let created: DiscordCreatedMessage;
      try {
        created = await requireTransport().createMessage(channel, body, signal, uploads);
      } catch (error) {
        // An abort while the request was on its way: Discord may have it.
        return rejected(aborted() ? abortedDiscordDelivery(true) : classifyDiscordDeliveryError(error));
      }
      // Posting a message ends Discord's typing indicator, and the message is
      // Discord's from here on whatever happens to its record.
      endDeliveryRound(request.target.conversation);
      try {
        const numbered = store.transaction(() => allocateDiscordMessageNo(store.orm, chatId, BigInt(created.id)));
        const acceptedAt = Date.parse(created.timestamp);
        // The first picture of the message is the one the record keeps, as on Telegram.
        const photo =
          part.kind === 'photo' || part.kind === 'photo_album'
            ? deliveredPhoto(
                channel,
                created.id,
                created.attachments?.[0],
                part.kind === 'photo' ? part.mime : part.pictures[0]?.mime,
              )
            : undefined;
        return {
          kind: 'delivered',
          messages: [
            {
              partIndex: 0,
              messageId: numbered.messageNo,
              sentAtSeconds: Math.floor(acceptedAt / 1_000),
              // Inbound messages keep Discord's milliseconds; the reply must too, or it can sort before its parent.
              sentAtMilliseconds: acceptedAt,
              ...(photo === undefined ? {} : { photo }),
            },
          ],
          recordedByHost: false,
        };
      } catch {
        return rejected(recordFailure());
      }
    },
  };

  return {
    host: 'discord',
    policy: policyFor,
    delivery,
    activity,
    ...(options.profiles === undefined ? {} : { profiles: options.profiles }),
  };
}
