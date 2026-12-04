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
 */

import { type GatewayInteractionCreateDispatchData, InteractionType } from 'discord-api-types/v10';
import {
  type BotCommandVisibility,
  botCommandEntry,
  type ControlCommandName,
  isControlCommandName,
} from '../../orchestration/bot-commands/catalog.ts';
import { IGNORED_HELP_HINT } from '../../orchestration/bot-commands/help.ts';
import type { BotCommandService, CommandSender, ParsedCommand } from '../../orchestration/bot-commands/index.ts';
import { type ChatConfigRef, resolveChatConfig } from '../../platform/config/index.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { latestDiscordMessageNo, recordDiscordChatGuild } from '../../store/discord-numbering.ts';
import type { BusinessStore } from '../../store/store.ts';
import { DISCORD_INGESTION_HOST_KIND, upsertDiscordChat } from './chat.ts';
import { displayNameOf, isSnowflake } from './messages.ts';

/**
 * The commands whose trailing text is an argument, and the one optional string
 * option that carries it. Every other command takes none.
 */
export const DISCORD_COMMAND_ARGUMENT_OPTION = 'value';
export const DISCORD_ARGUMENT_COMMANDS: ReadonlySet<ControlCommandName> = new Set(['model', 'effort']);

export const UNKNOWN_COMMAND_REPLY = '未知命令。';
export const NOT_IN_SERVER_REPLY = '该命令只能在服务器频道中使用。';
export const CHANNEL_NOT_ENABLED_REPLY = '此频道未启用。';
export const UNKNOWN_SENDER_REPLY = '无法识别发送者。';

/** A command ready to run, with how its answer must be shown. */
export interface RunnableCommand {
  readonly kind: 'run';
  readonly command: ParsedCommand;
  readonly chat: ChatConfigRef & { readonly hostChatId: bigint };
  readonly sender: CommandSender;
  readonly visibility: BotCommandVisibility;
  /** Whether this command is the first thing the process stored for the channel. */
  readonly chatCreated: boolean;
}

/** What to do with one interaction. */
export type CommandScreening =
  /** Not a slash command of ours; nothing to answer. */
  | { readonly kind: 'ignore' }
  /** Answer with this one private message and run nothing. */
  | { readonly kind: 'reject'; readonly reply: string }
  | RunnableCommand;

/** The fields of an interaction the edge reads; every one is checked before use. */
interface InteractionShape {
  readonly guild_id?: unknown;
  readonly channel_id?: unknown;
  readonly member?: {
    readonly nick?: unknown;
    readonly user?: { readonly id?: unknown; readonly username?: unknown; readonly global_name?: unknown };
  };
  readonly data?: {
    readonly type?: unknown;
    readonly name?: unknown;
    readonly options?: unknown;
  };
}

const CHAT_INPUT_COMMAND = 1;
const STRING_OPTION = 3;

export class DiscordCommandEdge {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #commands: Pick<BotCommandService, 'refusal'>;

  constructor(
    store: BusinessStore,
    configStore: RuntimeConfigurationStore,
    commands: Pick<BotCommandService, 'refusal'>,
  ) {
    this.#store = store;
    this.#configStore = configStore;
    this.#commands = commands;
  }

  /**
   * Decides what one interaction is. A command that passes is recorded as
   * known to the store (its Chat row and guild exist) before it is returned,
   * so `/status` and `/pause` can answer in a channel nobody has spoken in yet.
   */
  screen(interaction: GatewayInteractionCreateDispatchData, now = new Date()): CommandScreening {
    if (interaction.type !== InteractionType.ApplicationCommand) {
      return { kind: 'ignore' };
    }
    const raw = interaction as unknown as InteractionShape;
    const name = raw.data?.name;
    if (raw.data?.type !== CHAT_INPUT_COMMAND || typeof name !== 'string') {
      return { kind: 'ignore' };
    }
    if (!isControlCommandName(name)) {
      return { kind: 'reject', reply: UNKNOWN_COMMAND_REPLY };
    }
    if (!isSnowflake(raw.guild_id) || !isSnowflake(raw.channel_id)) {
      return { kind: 'reject', reply: NOT_IN_SERVER_REPLY };
    }
    const hostChatId = BigInt(raw.channel_id);
    const chat = { hostKind: DISCORD_INGESTION_HOST_KIND, hostChatId } as const;
    // A thread is a channel of its own with an id nobody configured, so it is
    // refused here exactly like any other channel the bot was not told about.
    const chatConfig = resolveChatConfig(this.#configStore.current().config, this.#store.orm, chat);
    if (chatConfig === undefined) {
      return { kind: 'reject', reply: CHANNEL_NOT_ENABLED_REPLY };
    }
    const sender = senderOf(raw);
    if (sender === null) {
      return { kind: 'reject', reply: UNKNOWN_SENDER_REPLY };
    }
    const entry = botCommandEntry(name);
    // A member who opted out may only use the commands that let them opt back
    // in; the others are refused instead of being silently dropped, because an
    // interaction that is not answered shows the caller an error.
    if ((chatConfig.ignored_user_ids ?? []).includes(sender.id.toString()) && !entry.ignoredPassthrough) {
      return { kind: 'reject', reply: IGNORED_HELP_HINT };
    }
    const refusal = this.#commands.refusal(name, DISCORD_INGESTION_HOST_KIND, sender);
    if (refusal !== null) {
      return { kind: 'reject', reply: refusal };
    }
    const argument = argumentOf(raw, name);
    const { chatCreated, messageId } = this.#store.transaction(() => {
      const stored = upsertDiscordChat(this.#store, this.#configStore, hostChatId, now);
      recordDiscordChatGuild(this.#store.orm, stored.id, BigInt(raw.guild_id as string));
      // A command is not a message and has no number of its own: `/cut_topic`
      // cuts at the latest one the channel has handed out.
      return {
        chatCreated: stored.created,
        messageId: name === 'cut_topic' ? latestDiscordMessageNo(this.#store.orm, stored.id) : undefined,
      };
    });
    const command: ParsedCommand = {
      name,
      ...(argument === undefined ? {} : { argument }),
      ...(messageId === undefined ? {} : { messageId }),
    };
    return { kind: 'run', command, chat, sender, visibility: entry.visibility, chatCreated };
  }
}

/** The member who ran the command; a name is user text, folded to one line. */
function senderOf(raw: InteractionShape): CommandSender | null {
  const user = raw.member?.user;
  if (user === undefined || !isSnowflake(user.id) || typeof user.username !== 'string') {
    return null;
  }
  const globalName = typeof user.global_name === 'string' ? user.global_name : null;
  const nick = typeof raw.member?.nick === 'string' ? raw.member.nick : null;
  return {
    id: BigInt(user.id),
    name: displayNameOf({ username: user.username, global_name: globalName }, nick),
    username: user.username,
  };
}

/** The trailing text of `/model` and `/effort`: the first string option, when it holds something. */
function argumentOf(raw: InteractionShape, name: ControlCommandName): string | undefined {
  if (!DISCORD_ARGUMENT_COMMANDS.has(name) || !Array.isArray(raw.data?.options)) {
    return undefined;
  }
  for (const option of raw.data.options as readonly { readonly type?: unknown; readonly value?: unknown }[]) {
    if (option.type === STRING_OPTION && typeof option.value === 'string') {
      const value = option.value.trim();
      return value.length === 0 ? undefined : value;
    }
  }
  return undefined;
}
