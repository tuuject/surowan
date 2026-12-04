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
import { GroupMemoryStore } from '../../context/group-memory/store.ts';
import { editedTimestampOf } from '../../platform/discord-fragment.ts';
import { hostIntakeSettings, resolveChatConfig } from '../../platform/config/index.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { allocateDiscordMessageNo, discordMessageNoOf, recordDiscordChatGuild } from '../../store/discord-numbering.ts';
import { chats, messageRevisions, messages } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import { InboundIntake, type IntakeResult } from '../intake/index.ts';
import {
  isBotAuthor,
  isConversationMessage,
  isSnowflake,
  toInboundMessage,
  type DiscordMessageLike,
} from './messages.ts';

import type { GatewayMessageUpdateDispatchData } from 'discord-api-types/v10';

/** The host kind every message this edge stores is written under. */
export const DISCORD_INGESTION_HOST_KIND = 'discord' satisfies HostKind;

export interface IngestResult extends IntakeResult {
  /** Set when this message created the Chat row, so the connection can title it. */
  readonly chatCreated?: true;
}

/** Who the bot is, as the Gateway `READY` told the connection. */
export interface DiscordBotRef {
  readonly id: string;
  readonly username: string | null;
}

export class DiscordIngestion {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #intake: InboundIntake;
  readonly #bot: DiscordBotRef;

  constructor(store: BusinessStore, configStore: RuntimeConfigurationStore, bot: DiscordBotRef) {
    this.#store = store;
    this.#configStore = configStore;
    this.#bot = bot;
    this.#intake = new InboundIntake(store, configStore, BigInt(bot.id));
  }

  /** A new message of a configured channel. */
  ingest(message: DiscordMessageLike, receivedAt = new Date()): IngestResult {
    return this.#store.transaction(() => this.#ingest(message, receivedAt, false));
  }

  /**
   * An updated message. Discord sends this event for far more than edits (a
   * link preview resolving is an update too, and may carry only part of the
   * message), so only a payload that is a whole message with a new
   * `edited_timestamp` counts.
   */
  update(message: GatewayMessageUpdateDispatchData, receivedAt = new Date()): IngestResult {
    return this.#store.transaction(() => this.#ingest(message, receivedAt, true));
  }

  #ingest(message: DiscordMessageLike, receivedAt: Date, update: boolean): IngestResult {
    // An update may be partial; none of these fields can be trusted to exist
    // until they are looked at, and a message without them is not an edit.
    if (
      typeof message.guild_id !== 'string' ||
      !isSnowflake(message.channel_id) ||
      !isSnowflake(message.id) ||
      typeof message.author?.id !== 'string' ||
      !isSnowflake(message.author.id) ||
      typeof message.content !== 'string' ||
      !Array.isArray(message.mentions) ||
      !Array.isArray(message.attachments)
    ) {
      return {};
    }
    if (update && typeof message.edited_timestamp !== 'string') {
      return {};
    }
    const config = this.#configStore.current().config;
    const hostChatId = BigInt(message.channel_id);
    // Only configured channels are stored. A thread is a channel of its own with
    // an id nobody configured, so it falls out here too.
    const chatConfig = resolveChatConfig(config, this.#store.orm, { hostKind: 'discord', hostChatId });
    if (chatConfig === undefined) {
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
    const chat = this.#upsertChat(hostChatId, receivedAt);
    recordDiscordChatGuild(this.#store.orm, chat.id, BigInt(message.guild_id));
    const known = discordMessageNoOf(this.#store.orm, chat.id, BigInt(message.id));
    if (update && known !== undefined && !this.#isNewEdit(chat.id, known, message.edited_timestamp)) {
      return chat.created ? { chatCreated: true } : {};
    }
    // A message first met as an edit (it was sent while the process was down)
    // gets its number now and enters as an edit: stored, never a trigger.
    const numbered = allocateDiscordMessageNo(this.#store.orm, chat.id, BigInt(message.id));
    const reference = message.message_reference?.message_id;
    const replyToMessageNo =
      reference !== undefined && isSnowflake(reference)
        ? discordMessageNoOf(this.#store.orm, chat.id, BigInt(reference))
        : undefined;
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

  /**
   * Whether an update carries an edit the Chat has not seen: its
   * `edited_timestamp` differs from the one the stored latest revision carries.
   * A replayed event and a preview-only update both repeat the stored value.
   */
  #isNewEdit(chatId: bigint, messageNo: bigint, editedTimestamp: string | null): boolean {
    const latest = this.#store.orm
      .select({ rawFragmentJson: messageRevisions.rawFragmentJson })
      .from(messages)
      .innerJoin(messageRevisions, eq(messageRevisions.messageId, messages.id))
      .where(and(eq(messages.chatId, chatId), eq(messages.messageNo, messageNo)))
      .orderBy(desc(messageRevisions.revisionNo))
      .limit(1)
      .get();
    return latest === undefined || editedTimestampOf(latest.rawFragmentJson) !== editedTimestamp;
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

  /**
   * The Chat row of a configured channel, created on its first message. The
   * title and guild arrive from the Gateway's guild listing, never from a
   * message, so an existing title is left alone.
   */
  #upsertChat(hostChatId: bigint, receivedAt: Date): { readonly id: bigint; readonly created: boolean } {
    const existing = this.#store.orm
      .select({ id: chats.id })
      .from(chats)
      .where(and(eq(chats.hostKind, DISCORD_INGESTION_HOST_KIND), eq(chats.hostChatId, hostChatId)))
      .get();
    if (existing !== undefined) {
      return { id: existing.id, created: false };
    }
    const created = this.#store.orm
      .insert(chats)
      .values({
        hostKind: DISCORD_INGESTION_HOST_KIND,
        hostChatId,
        canonicalChatId: hostChatId,
        type: 'group',
        title: null,
        username: null,
        updatedAt: receivedAt.toISOString(),
      })
      .returning({ id: chats.id })
      .get();
    if (created === undefined) {
      throw new Error('Chat upsert did not return a row');
    }
    if (
      resolveChatConfig(this.#configStore.current().config, this.#store.orm, {
        hostKind: DISCORD_INGESTION_HOST_KIND,
        hostChatId,
      })?.group_memory?.enabled === true
    ) {
      // Ingestion owns the first stored message, so establish its lane before it arrives.
      new GroupMemoryStore(this.#store.orm).activate(created.id, 0n, receivedAt);
    }
    return { id: created.id, created: true };
  }
}
