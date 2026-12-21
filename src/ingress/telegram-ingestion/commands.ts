/**
 * The Telegram side of bot commands: everything that reads a `Message` —
 * tokenizing `/name[@bot]`, the conversation thread a command acts on, the
 * sender a permission check sees, and the command menu registered with the
 * host. The neutral `ParsedCommand`/`CommandSender` values it produces are all
 * `BotCommandService` ever sees.
 */

import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import {
  type ControlCommandName,
  commandListing,
  commandsFor,
  isControlCommandName,
} from '../../orchestration/bot-commands/catalog.ts';
import type { CommandSender, ParsedCommand } from '../../orchestration/bot-commands/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import { botCommandToken } from '../../platform/telegram-markdown/cues.ts';

/**
 * The Conversation a Telegram message belongs to, as a thread id.
 *
 * Telegram sets `message_thread_id` on more than forum topics: a private chat
 * with thread mode enabled carries one on its messages, and so does a reply
 * inside a plain supergroup. Ingestion files all of those under thread 0, so this
 * rule is the only one that agrees with `conversations`; reading the raw field
 * instead (as `parseBotCommand` once did) makes `/cut_topic` look for a
 * Conversation that was never written, clear no Context, and still reply that it
 * did — the exact failure the cut exists to prevent.
 */
export function conversationThreadId(message: Message | undefined): bigint {
  return message?.chat.type === 'supergroup' &&
    message.chat.is_forum === true &&
    message.is_topic_message === true &&
    message.message_thread_id !== undefined
    ? BigInt(message.message_thread_id)
    : 0n;
}

/**
 * The sender a permission check sees. An anonymous chat identity (`sender_chat`)
 * is nobody: `/pause` and friends must never be grantable from a channel post
 * or an anonymous group admin.
 */
export function commandSender(message: Message): CommandSender | null {
  return message.from === undefined || message.sender_chat !== undefined
    ? null
    : {
        id: BigInt(message.from.id),
        name: [message.from.first_name, message.from.last_name].filter((part) => part !== undefined).join(' '),
        username: message.from.username ?? null,
      };
}

// Commands whose trailing text is an argument. Every other command ignores it.
const ARGUMENT_COMMANDS: ReadonlySet<string> = new Set(['model', 'effort']);

export interface BotCommandRegistration {
  readonly command: string;
  readonly description: string;
}

/** A Telegram chat-scoped command menu. */
export interface CommandScopeChat {
  readonly type: 'chat';
  readonly chat_id: number;
}

type CommandRegistrationSignal = Parameters<Api['setMyCommands']>[2];
type CommandDeletionSignal = Parameters<Api['deleteMyCommands']>[1];

export interface CommandRegistrationApi {
  setMyCommands(
    commands: readonly BotCommandRegistration[],
    other?: { readonly scope?: CommandScopeChat },
    signal?: CommandRegistrationSignal,
  ): Promise<unknown>;
  deleteMyCommands(other?: { readonly scope?: CommandScopeChat }, signal?: CommandDeletionSignal): Promise<unknown>;
}

/** The Telegram command menu for one language; the neutral catalog's entries with the admin marker. */
export function botCommandsFor(language: ChatLanguage): readonly BotCommandRegistration[] {
  return commandsFor('telegram').map((entry) => ({
    command: entry.name,
    description: commandListing(entry, 'telegram', language),
  }));
}

// The global menu keeps the default language: Telegram only lets a chat override
// the whole menu, so a Chat with another language gets its own chat scope.
export const BOT_COMMANDS: readonly BotCommandRegistration[] = botCommandsFor(DEFAULT_CHAT_LANGUAGE);

function assertHandled(commands: readonly BotCommandRegistration[]): void {
  for (const entry of commands) {
    if (!isControlCommandName(entry.command) && entry.command !== 'ask') {
      throw new Error(`Command not handled by parseBotCommand: ${entry.command}`);
    }
  }
}

export async function registerBotCommands(
  api: CommandRegistrationApi,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): Promise<void> {
  const commands = botCommandsFor(language);
  assertHandled(commands);
  await api.setMyCommands(commands);
}

/** Sets the menu seen by one Chat in its own language. */
export async function setChatBotCommands(
  api: CommandRegistrationApi,
  chatId: number,
  language: ChatLanguage,
  signal?: AbortSignal,
): Promise<void> {
  const commands = botCommandsFor(language);
  assertHandled(commands);
  await api.setMyCommands(
    commands,
    { scope: { type: 'chat', chat_id: chatId } },
    signal as unknown as CommandRegistrationSignal,
  );
}

/** Removes a Chat's own menu so it falls back to the global default menu. */
export async function clearChatBotCommands(
  api: CommandRegistrationApi,
  chatId: number,
  signal?: AbortSignal,
): Promise<void> {
  await api.deleteMyCommands({ scope: { type: 'chat', chat_id: chatId } }, signal as unknown as CommandDeletionSignal);
}

// Telegram command tokens are case-insensitive and may carry an explicit
// bot mention (`/pause@SurowanBot`); the mention must match this bot.
export function parseBotCommand(message: Message, botUsername: string | null): ParsedCommand | null {
  if (message.text === undefined || message.from?.is_bot === true) {
    return null;
  }
  const token = botCommandToken(message, botUsername);
  if (token === null) {
    return null;
  }
  const { name } = token;
  if (!isControlCommandName(name)) {
    return null;
  }
  const commandName: ControlCommandName = name;
  const base: ParsedCommand = (() => {
    if (!ARGUMENT_COMMANDS.has(name)) {
      return { name: commandName };
    }
    const argument = message.text.slice(token.length).trim();
    return argument.length === 0 ? { name: commandName } : { name: commandName, argument };
  })();
  const threadId = conversationThreadId(message);
  const scoped: ParsedCommand = {
    ...base,
    ...(message.message_id === undefined ? {} : { messageId: BigInt(message.message_id) }),
    ...(threadId === 0n ? {} : { threadId }),
  };
  return scoped;
}
