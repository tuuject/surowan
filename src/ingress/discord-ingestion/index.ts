/**
 * Discord's own ingestion edge.
 *
 * Gateway events become host-neutral `InboundMessage`s here (channel allowlist,
 * message numbering, cue extraction) and then enter `src/ingress/intake/`, the
 * same path Telegram's edge feeds. Like `telegram-ingestion/`, this directory is
 * an allowlisted boundary for the `'discord'` literal and for reads of the
 * `discord` config section.
 *
 * One message is handled in one synchronous transaction: the admission checks,
 * the Chat row, the number the message gets, and everything intake writes. A
 * message that does not complete leaves no number behind.
 *
 * Discord never replays missed history: whatever arrived while the process was
 * down is not recovered, so this edge has no catch-up path (and the startup
 * code never asks for one).
 */

import { and, desc, eq } from 'drizzle-orm';
import { hostIntakeSettings, resolveChatConfig } from '../../platform/config/index.ts';
import { editedTimestampOf } from '../../platform/discord-fragment.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { allocateDiscordMessageNo, discordMessageNoOf, recordDiscordChatGuild } from '../../store/discord-numbering.ts';
import { chats, messageRevisions, messages } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import { InboundIntake, type IntakeResult } from '../intake/index.ts';
import { DISCORD_INGESTION_HOST_KIND, upsertDiscordChat } from './chat.ts';
import { isBotAuthor, isConversationMessage, toInboundMessage } from './messages.ts';
import { parseGatewayMessage } from './payload.ts';

export interface IngestResult extends IntakeResult {
  /** Set when this message created the Chat row, so the connection can title it. */
  readonly chatCreated?: true;
  /** Set when the payload claimed to be a message but was not readable; nothing was stored. */
  readonly malformed?: true;
}

/** Who the bot is, as the Gateway `READY` told the connection. */
export interface DiscordBotRef {
  readonly id: string;
  readonly username: string | null;
}

/**
 * Discord's channel types that hold a conversation: a guild text channel and an
 * announcement channel (an ordinary text channel whose messages can be followed;
 * the bot posts and replies in it exactly as in a text channel). Threads, forum
 * posts, voice channels and the rest are not Phase 1 conversations.
 */
const GUILD_TEXT_CHANNEL = 0;
const GUILD_ANNOUNCEMENT_CHANNEL = 5;

/** Whether Discord's channel type is one a conversation can live in. */
function isConversationChannel(type: number | undefined): boolean {
  return type === GUILD_TEXT_CHANNEL || type === GUILD_ANNOUNCEMENT_CHANNEL;
}

export class DiscordIngestion {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #intake: InboundIntake;
  readonly #bot: DiscordBotRef;
  readonly #channelType: (channelId: string) => number | undefined;

  /**
   * `channelType` says what kind of channel an id is, as far as the Gateway has
   * told this session: a message does not carry it, and an allowlisted id may
   * name a thread. A channel it cannot name yet is not ingested.
   */
  constructor(
    store: BusinessStore,
    configStore: RuntimeConfigurationStore,
    bot: DiscordBotRef,
    channelType: (channelId: string) => number | undefined,
  ) {
    this.#store = store;
    this.#configStore = configStore;
    this.#bot = bot;
    this.#channelType = channelType;
    this.#intake = new InboundIntake(store, configStore, BigInt(bot.id));
  }

  /** A new message of a configured channel. */
  ingest(message: unknown, receivedAt = new Date()): IngestResult {
    return this.#store.transaction(() => this.#ingest(message, receivedAt, false));
  }

  /**
   * An updated message. Discord sends this event for far more than edits (a
   * link preview resolving is an update too, and may carry only part of the
   * message), so only a payload that is a whole message with a newer
   * `edited_timestamp` counts.
   */
  update(message: unknown, receivedAt = new Date()): IngestResult {
    return this.#store.transaction(() => this.#ingest(message, receivedAt, true));
  }

  #ingest(raw: unknown, receivedAt: Date, update: boolean): IngestResult {
    // Nothing below may read a field before `parseGatewayMessage` has vouched for it.
    const parsed = parseGatewayMessage(raw, update);
    if (parsed.kind === 'malformed') {
      return { malformed: true };
    }
    if (parsed.kind === 'ignored') {
      return {};
    }
    const { message } = parsed;
    if (update && typeof message.edited_timestamp !== 'string') {
      return {};
    }
    const config = this.#configStore.current().config;
    const hostChatId = BigInt(message.channel_id);
    // Only configured channels are stored.
    const chatConfig = resolveChatConfig(config, this.#store.orm, {
      hostKind: DISCORD_INGESTION_HOST_KIND,
      hostChatId,
    });
    if (chatConfig === undefined) {
      return {};
    }
    // An allowlisted id is not necessarily a text channel: a thread has an id of
    // its own that an operator can copy into the configuration. What the channel
    // is comes from Discord's own listing.
    if (!isConversationChannel(this.#channelType(message.channel_id))) {
      return {};
    }
    // The gateway echoes the bot's own messages back; they are recorded when
    // they are sent, and dropping them before numbering keeps the two apart.
    if (message.author.id === this.#bot.id) {
      return {};
    }
    if (!isConversationMessage(message)) {
      return {};
    }
    const settings = hostIntakeSettings(config, 'discord');
    // Dropped before a number is spent: intake would drop it too, leaving a gap.
    if (isBotAuthor(message) && !settings.process_bot_messages) {
      return {};
    }
    const mentionsBot = message.mentions.some((user) => user.id === this.#bot.id);
    const ignored = new Set(chatConfig.ignored_user_ids ?? []);
    // An ignored member is heard only when they address the bot directly.
    if (ignored.has(message.author.id) && (update || !mentionsBot)) {
      return {};
    }
    // A create the Chat already numbered is a replay: it must not touch the
    // sender or the conversation, whose rows an old event would roll back to
    // the name the author had then. Looked up without creating anything.
    const existingChat = this.#existingChat(hostChatId);
    if (
      !update &&
      existingChat !== undefined &&
      discordMessageNoOf(this.#store.orm, existingChat, BigInt(message.id))
    ) {
      return {};
    }
    const chat = upsertDiscordChat(this.#store, this.#configStore, hostChatId, receivedAt);
    recordDiscordChatGuild(this.#store.orm, chat.id, BigInt(message.guild_id as string));
    const known = discordMessageNoOf(this.#store.orm, chat.id, BigInt(message.id));
    if (update && known !== undefined && !this.#isNewEdit(chat.id, known, message.edited_timestamp as string)) {
      return chat.created ? { chatCreated: true } : {};
    }
    // A message first met as an edit (it was sent while the process was down)
    // gets its number now and enters as an edit: stored, never a trigger.
    const numbered = allocateDiscordMessageNo(this.#store.orm, chat.id, BigInt(message.id));
    const reference = message.message_reference?.message_id;
    const replyToMessageNo =
      reference !== undefined ? discordMessageNoOf(this.#store.orm, chat.id, BigInt(reference)) : undefined;
    const result = this.#intake.ingest(
      toInboundMessage(message, {
        bot: this.#bot,
        internalChatId: chat.id,
        hostChatId,
        messageNo: numbered.messageNo,
        replyToMessageNo,
        replyToBotMessage: replyToMessageNo !== undefined && this.#sentByBot(chat.id, replyToMessageNo),
        receivedAt,
        edited: update,
        ignoredUserIds: ignored,
      }),
    );
    return chat.created ? { ...result, chatCreated: true } : result;
  }

  /** The Chat row of a channel, when the process already stored one. */
  #existingChat(hostChatId: bigint): bigint | undefined {
    return this.#store.orm
      .select({ id: chats.id })
      .from(chats)
      .where(and(eq(chats.hostKind, DISCORD_INGESTION_HOST_KIND), eq(chats.hostChatId, hostChatId)))
      .get()?.id;
  }

  /**
   * Whether an update carries an edit the Chat has not seen: its
   * `edited_timestamp` is later than the one the stored latest revision carries.
   * A replay (the same time again) and an older edit that arrives behind a newer
   * one are both stale, and so is a preview-only update that repeats the stored
   * value; accepting any "different" time would let a replay of an earlier edit
   * overwrite the current text. An original that was never edited has no time,
   * so its first edit is always new.
   */
  #isNewEdit(chatId: bigint, messageNo: bigint, editedTimestamp: string): boolean {
    const latest = this.#store.orm
      .select({ rawFragmentJson: messageRevisions.rawFragmentJson })
      .from(messages)
      .innerJoin(messageRevisions, eq(messageRevisions.messageId, messages.id))
      .where(and(eq(messages.chatId, chatId), eq(messages.messageNo, messageNo)))
      .orderBy(desc(messageRevisions.revisionNo))
      .limit(1)
      .get();
    if (latest === undefined) {
      return true;
    }
    const stored = editedTimestampOf(latest.rawFragmentJson);
    if (stored === null) {
      return true;
    }
    const storedAt = Date.parse(stored);
    return Number.isNaN(storedAt) || Date.parse(editedTimestamp) > storedAt;
  }

  #sentByBot(chatId: bigint, messageNo: bigint): boolean {
    return (
      this.#store.orm
        .select({ sentByBot: messages.sentByBot })
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.messageNo, messageNo)))
        .get()?.sentByBot === true
    );
  }
}
