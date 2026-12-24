/**
 * The Discord side of bot commands: everything that reads an interaction. A
 * slash command arrives as `INTERACTION_CREATE`; this edge turns it into the
 * neutral `ParsedCommand` / `CommandSender` pair `BotCommandService` runs, or
 * into the one-line refusal to answer instead.
 *
 * The refusal is decided here, before the command is acknowledged, because a
 * deferred response fixes who can see it at the moment it is created: a
 * refusal must reach its caller only, and must never run the command. The
 * permission rules themselves are not repeated here; the edge asks
 * `BotCommandService.refusal` and applies the two rules only an edge can know
 * (is this channel configured, did the member opt out of the bot).
 *
 * Deciding is two steps, because acknowledging takes a round trip and the
 * configuration can change in it. `screen` reads and writes nothing: it is what
 * decides how the interaction is acknowledged, and an acknowledgement that fails
 * must leave no trace in the store. `admit` runs after the acknowledgement was
 * accepted: it asks the same questions again against the live configuration and
 * only then records what a first contact with a channel needs (its Chat row,
 * its guild).
 */

import { and, eq } from 'drizzle-orm';
import {
  type BotCommandVisibility,
  botCommandEntry,
  type ControlCommandName,
  isControlCommandName,
  MEMBER_TARGET_COMMANDS,
} from '../../orchestration/bot-commands/catalog.ts';
import type {
  BotCommandService,
  CommandSender,
  CommandTarget,
  ParsedCommand,
} from '../../orchestration/bot-commands/index.ts';
import { commandMessages } from '../../orchestration/bot-commands/messages/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE, resolveChatLanguage } from '../../platform/chat-language.ts';
import { resolveChatConfig } from '../../platform/config/index.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { latestDiscordMessageNo, recordDiscordChatGuild } from '../../store/discord-numbering.ts';
import { chats } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import { DISCORD_INGESTION_HOST_KIND, isConversationChannelType, upsertDiscordChat } from './chat.ts';
import { type InteractionMember, parseInteraction, type UserOption } from './interaction.ts';
import { displayNameOf } from './messages.ts';

/**
 * The commands whose trailing text is an argument, and the one optional string
 * option that carries it.
 */
export const DISCORD_COMMAND_ARGUMENT_OPTION = 'value';
export const DISCORD_ARGUMENT_COMMANDS: ReadonlySet<ControlCommandName> = new Set(['model', 'effort']);

/**
 * The user option of `MEMBER_TARGET_COMMANDS`. It is registered as required: a
 * slash command is not a message and cannot reply to one, so the option is the
 * only way to say whom the command is about.
 */
export const DISCORD_MEMBER_OPTION = 'member';

/** A command that passed screening: what to acknowledge it with, and what `admit` has yet to confirm. */
export interface RunnableCommand {
  readonly kind: 'run';
  readonly command: ParsedCommand;
  readonly chat: { readonly hostKind: typeof DISCORD_INGESTION_HOST_KIND; readonly hostChatId: bigint };
  readonly sender: CommandSender;
  readonly visibility: BotCommandVisibility;
  /** The guild the interaction came from, recorded with the Chat once the command is admitted. */
  readonly guildId: bigint;
}

/** What to do with one interaction. */
export type CommandScreening =
  /** Not a slash command of ours; nothing to answer. */
  | { readonly kind: 'ignore' }
  /** Answer with this one private message and run nothing. */
  | { readonly kind: 'reject'; readonly reply: string }
  | RunnableCommand;

/** Whether an acknowledged command may still run. */
export type CommandAdmission =
  | { readonly kind: 'admitted'; readonly chatCreated: boolean }
  | { readonly kind: 'reject'; readonly reply: string };

export class DiscordCommandEdge {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #commands: Pick<BotCommandService, 'refusal'>;
  readonly #botId: string;

  constructor(
    store: BusinessStore,
    configStore: RuntimeConfigurationStore,
    commands: Pick<BotCommandService, 'refusal'>,
    botId: string,
  ) {
    this.#store = store;
    this.#configStore = configStore;
    this.#commands = commands;
    this.#botId = botId;
  }

  /**
   * Decides what one interaction is, and how it must be acknowledged. Reads
   * only: nothing is stored for a command that may yet fail to be acknowledged
   * (its Chat row, guild and group-memory lane wait for `admit`).
   */
  screen(raw: unknown): CommandScreening {
    const parsed = parseInteraction(raw);
    if (parsed.kind === 'ignore') {
      return { kind: 'ignore' };
    }
    const { interaction } = parsed;
    const name = interaction.name;
    const earlyLanguage = this.#languageForChannel(interaction.channel?.id);
    const earlyMessages = commandMessages(earlyLanguage);
    if (!isControlCommandName(name)) {
      return { kind: 'reject', reply: earlyMessages.unknownCommand };
    }
    if (interaction.guildId === undefined || interaction.channel === undefined) {
      return { kind: 'reject', reply: earlyMessages.notInServer };
    }
    // Phase 1 has no threads. Discord says what the channel is, so a thread id an
    // operator copied into the allowlist is refused here like any channel the
    // bot was not told about, before the allowlist is even asked.
    if (interaction.channel.type !== undefined && !isConversationChannelType(interaction.channel.type)) {
      return { kind: 'reject', reply: earlyMessages.threadNotSupported };
    }
    const hostChatId = BigInt(interaction.channel.id);
    const chat = { hostKind: DISCORD_INGESTION_HOST_KIND, hostChatId } as const;
    const reply = this.#admissionReply(name, chat, interaction.member);
    if (reply !== null) {
      return { kind: 'reject', reply };
    }
    const sender = senderOf(interaction.member);
    if (sender === null) {
      return { kind: 'reject', reply: earlyMessages.unknownSender };
    }
    const entry = botCommandEntry(name);
    const argument = argumentOf(interaction.stringOptions, name);
    const target = targetOf(interaction.userOptions, name, this.#botId);
    const command: ParsedCommand = {
      name,
      ...(argument === undefined ? {} : { argument }),
      ...(target === undefined ? {} : { target }),
      // A command is not a message and has no number of its own: `/cut_topic`
      // cuts at the latest one the channel has handed out (none yet when the
      // channel has never been written to).
      ...(name === 'cut_topic' ? { messageId: this.#latestNumber(hostChatId) } : {}),
    };
    return {
      kind: 'run',
      command,
      chat,
      sender,
      visibility: entry.visibility,
      guildId: BigInt(interaction.guildId),
    };
  }

  /**
   * Confirms an acknowledged command against the configuration as it is now,
   * then records what a first contact needs. The channel may have been removed,
   * the member opted out or lost admin rights while the acknowledgement was on
   * its way; such a command answers its caller privately and never runs.
   */
  admit(command: RunnableCommand, now = new Date()): CommandAdmission {
    const reply = this.#admissionReply(command.command.name, command.chat, {
      id: command.sender.id.toString(),
      username: command.sender.username ?? '',
      globalName: null,
      nick: null,
    });
    if (reply !== null) {
      return { kind: 'reject', reply };
    }
    const chatCreated = this.#store.transaction(() => {
      const stored = upsertDiscordChat(this.#store, this.#configStore, command.chat.hostChatId, now);
      recordDiscordChatGuild(this.#store.orm, stored.id, command.guildId);
      return stored.created;
    });
    return { kind: 'admitted', chatCreated };
  }

  /**
   * The private refusal an interaction earns under the configuration as it is
   * now, or `null` when it may run: the channel is configured, a member who
   * opted out only uses the commands that let them opt back in, and the catalog
   * lets this member run it.
   */
  #admissionReply(
    name: ControlCommandName,
    chat: { readonly hostKind: typeof DISCORD_INGESTION_HOST_KIND; readonly hostChatId: bigint },
    member: InteractionMember | null,
  ): string | null {
    const chatConfig = resolveChatConfig(this.#configStore.current().config, this.#store.orm, chat);
    const language = resolveChatLanguage(chatConfig?.language);
    const messages = commandMessages(language);
    if (chatConfig === undefined) {
      return messages.channelNotEnabled;
    }
    const sender = senderOf(member);
    if (sender === null) {
      return messages.unknownSender;
    }
    const entry = botCommandEntry(name);
    // A member who opted out may only use the commands that let them opt back
    // in; the others are refused instead of being silently dropped, because an
    // interaction that is not answered shows the caller an error.
    if ((chatConfig.ignored_user_ids ?? []).includes(sender.id.toString()) && !entry.ignoredPassthrough) {
      return messages.ignoredHelpHint;
    }
    return this.#commands.refusal(name, DISCORD_INGESTION_HOST_KIND, sender, language);
  }

  /** The Chat's current command language, for replies the interaction handler writes itself. */
  languageOf(chat: {
    readonly hostKind: typeof DISCORD_INGESTION_HOST_KIND;
    readonly hostChatId: bigint;
  }): ChatLanguage {
    const chatConfig = resolveChatConfig(this.#configStore.current().config, this.#store.orm, chat);
    return resolveChatLanguage(chatConfig?.language);
  }

  #languageForChannel(channelId: string | undefined): ChatLanguage {
    if (channelId === undefined) {
      return DEFAULT_CHAT_LANGUAGE;
    }
    const chatConfig = resolveChatConfig(this.#configStore.current().config, this.#store.orm, {
      hostKind: DISCORD_INGESTION_HOST_KIND,
      hostChatId: BigInt(channelId),
    });
    return resolveChatLanguage(chatConfig?.language);
  }

  /** The latest message number of a channel, 0 when it has no Chat row yet. Never creates one. */
  #latestNumber(hostChatId: bigint): bigint {
    const row = this.#store.orm
      .select({ id: chats.id })
      .from(chats)
      .where(and(eq(chats.hostKind, DISCORD_INGESTION_HOST_KIND), eq(chats.hostChatId, hostChatId)))
      .get();
    return row === undefined ? 0n : latestDiscordMessageNo(this.#store.orm, row.id);
  }
}

/** The member who ran the command; a name is user text, folded to one line. */
function senderOf(member: InteractionMember | null): CommandSender | null {
  if (member === null) {
    return null;
  }
  return {
    id: BigInt(member.id),
    name: displayNameOf({ username: member.username, global_name: member.globalName }, member.nick),
    username: member.username,
  };
}

/**
 * The trailing text of `/model` and `/effort`: the option registered under
 * exactly `value`, when it holds something. A differently named option is not
 * the command's argument, whatever its type.
 */
function argumentOf(
  options: readonly { readonly name: string; readonly value: string }[],
  name: ControlCommandName,
): string | undefined {
  if (!DISCORD_ARGUMENT_COMMANDS.has(name)) {
    return undefined;
  }
  const option = options.find((candidate) => candidate.name === DISCORD_COMMAND_ARGUMENT_OPTION);
  const value = option?.value.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

/**
 * The member `/ignorethem` and `/unignorethem` name. Discord renders `<@id>` as
 * the member's current name, and the mention lock of a command answer keeps it
 * from pinging them.
 */
function targetOf(options: readonly UserOption[], name: ControlCommandName, botId: string): CommandTarget | undefined {
  if (!MEMBER_TARGET_COMMANDS.has(name)) {
    return undefined;
  }
  const userId = options.find((candidate) => candidate.name === DISCORD_MEMBER_OPTION)?.userId;
  if (userId === undefined) {
    return undefined;
  }
  return userId === botId ? { kind: 'self' } : { kind: 'user', id: BigInt(userId), label: `<@${userId}>` };
}
