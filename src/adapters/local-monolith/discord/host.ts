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
import type {
  ImComposedPart,
  ImDeliveredMessage,
  ImDelivery,
  ImDeliveryFailure,
  ImDeliveryOutcome,
  ImDeliveryRequest,
  ImMentionRequest,
  ImOutgoingPart,
} from '../../../platform/im-host/delivery.ts';
import type { ImConversationRef } from '../../../platform/im-host/identity.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import {
  DISCORD_ACTIVITY_CAP_MS,
  DISCORD_ACTIVITY_REFRESH_MS,
  type ImConversationPolicy,
  type ImSendRatePolicy,
  resolveConversationPolicy,
} from '../../../platform/im-host/policy.ts';
import { allocateDiscordMessageNo, discordMessageIdOf } from '../../../store/discord-numbering.ts';
import { conversations } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { createActivityRounds } from '../activity-rounds.ts';
import { abortedDiscordDelivery, classifyDiscordDeliveryError, DiscordUnavailableError } from './failures.ts';
import type {
  DiscordAllowedMentions,
  DiscordCreatedMessage,
  DiscordCreateMessage,
  DiscordTransport,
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

export interface DiscordHostOptions {
  /** Numbers what Discord accepts and resolves the message a reply points at. */
  readonly store: BusinessStore;
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Read per call, so a configuration reload reaches the next delivery. */
  readonly sendRate: () => ImSendRatePolicy;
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

  const delivery: ImDelivery = {
    compose: composeDiscordPart,
    // A channel is the whole conversation: nothing can address another one.
    crossConversationTargets: false,
    deliver: async (request: ImDeliveryRequest): Promise<ImDeliveryOutcome> => {
      const messages: ImDeliveredMessage[] = [];
      const { signal } = request;
      const aborted = (): boolean => signal?.aborted === true;
      for (const [partIndex, part] of request.parts.entries()) {
        if (aborted()) {
          return messages.length === 0
            ? { kind: 'rejected', failure: abortedDiscordDelivery() }
            : { kind: 'delivered', messages, recordedByHost: false };
        }
        if (part.kind !== 'text') {
          // Pictures and files come with the media subsystem; a sticker never
          // exists on Discord.
          return {
            kind: 'rejected',
            failure: {
              reason: 'unsupported',
              code: 'send_unsupported',
              outcomeUnknown: false,
              description: `Discord cannot deliver ${part.kind === 'sticker' ? 'stickers' : 'pictures or files'}`,
            },
          };
        }
        const chatId = chatOf(request.target.conversation);
        if (chatId === undefined) {
          return {
            kind: 'rejected',
            failure: {
              reason: 'permanent',
              code: 'discord_conversation_missing',
              outcomeUnknown: false,
              description: 'the conversation has no stored Chat',
            },
          };
        }
        // A reply points at the Snowflake behind the number the model saw. A
        // number this Chat never allocated has no Snowflake: the message goes out
        // as a plain one rather than failing the whole send.
        const replyTarget =
          part === request.parts[0] && request.replyToMessageId !== undefined
            ? discordMessageIdOf(store.orm, chatId, request.replyToMessageId)
            : undefined;
        const body: DiscordCreateMessage = {
          content: composeDiscordPart(part).text ?? part.text,
          allowed_mentions: lockedMentions(part.mention, replyTarget !== undefined),
          ...(replyTarget === undefined
            ? {}
            : { message_reference: { message_id: replyTarget.toString(), fail_if_not_exists: false as const } }),
        };
        let created: DiscordCreatedMessage;
        try {
          created = await requireTransport().createMessage(request.target.conversation.chatId.toString(), body, signal);
        } catch (error) {
          if (aborted()) {
            // A transport that rejects on abort reports the abort, not a failure.
            return messages.length === 0
              ? { kind: 'rejected', failure: abortedDiscordDelivery() }
              : { kind: 'delivered', messages, recordedByHost: false };
          }
          // A published part already cleared the typing indicator; keep it that way.
          if (messages.length > 0) {
            endDeliveryRound(request.target.conversation);
          }
          return { kind: 'rejected', failure: classifyDiscordDeliveryError(error) };
        }
        try {
          const numbered = store.transaction(() => allocateDiscordMessageNo(store.orm, chatId, BigInt(created.id)));
          messages.push({
            partIndex,
            messageId: numbered.messageNo,
            sentAtSeconds: Math.floor(Date.parse(created.timestamp) / 1_000),
          });
        } catch {
          endDeliveryRound(request.target.conversation);
          return { kind: 'rejected', failure: recordFailure() };
        }
      }
      // Posting a message ends Discord's typing indicator.
      endDeliveryRound(request.target.conversation);
      return { kind: 'delivered', messages, recordedByHost: false };
    },
  };

  return { host: 'discord', policy: policyFor, delivery, activity };
}
