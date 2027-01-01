/**
 * The Telegram side of bot commands: everything that reads a `Message` —
 * tokenizing `/name[@bot]`, the conversation thread a command acts on, the
 * sender a permission check sees, and the command menu registered with the
 * host. The neutral `ParsedCommand`/`CommandSender` values it produces are all
 * `BotCommandService` ever sees.
 */

import type { Api } from 'grammy';
import type { Message, User } from 'grammy/types';
import {
  type ChatCommandSettings,
  type ControlCommandName,
  commandListing,
  commandsFor,
  isControlCommandName,
  MEMBER_TARGET_COMMANDS,
} from '../../orchestration/bot-commands/catalog.ts';
import type { CommandSender, CommandTarget, ParsedCommand } from '../../orchestration/bot-commands/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import { MAX_TELEGRAM_USER_ID } from '../../platform/host-profile.ts';
import { botCommandToken } from '../../platform/telegram-markdown/cues.ts';
import { userName } from './messages.ts';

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

/**
 * The Telegram command menu for one language: the neutral catalog's entries with
 * the admin marker, which a command `chat` opened to its members does not carry.
 */
export function botCommandsFor(
  language: ChatLanguage,
  chat: ChatCommandSettings = {},
): readonly BotCommandRegistration[] {
  return commandsFor('telegram').map((entry) => ({
    command: entry.name,
    description: commandListing(entry, 'telegram', language, chat),
  }));
}

// The global menu is the one of a Chat that configures nothing: Telegram only
// lets a chat override the whole menu, so a Chat whose menu reads differently
// (another language, `/pause` open to members) gets its own chat scope.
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

/** Sets the menu seen by one Chat; `commands` is what `botCommandsFor` returns for it. */
export async function setChatBotCommands(
  api: CommandRegistrationApi,
  chatId: number,
  commands: readonly BotCommandRegistration[],
  signal?: AbortSignal,
): Promise<void> {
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

function userTarget(user: User): CommandTarget {
  return { kind: 'user', id: BigInt(user.id), label: userName(user) };
}

/**
 * The member the message being replied to came from. An anonymous administrator
 * or a channel has no user id to act on. A message in a forum topic that replies
 * to nothing still names the topic's creation notice as its reply, which must
 * not be read as pointing at whoever opened the topic.
 */
function repliedMember(message: Message): CommandTarget | undefined {
  const reply = message.reply_to_message;
  return reply?.from === undefined || reply.sender_chat !== undefined || reply.forum_topic_created !== undefined
    ? undefined
    : userTarget(reply.from);
}

/**
 * The member `/ignorethem` and `/unignorethem` name: a numeric id, an
 * `@username`, or a mention of someone who has no username. The reply target
 * counts only when nothing follows the command, so a mistyped argument is
 * reported instead of acting on somebody else.
 */
function memberTarget(message: Message, text: string, tokenLength: number): CommandTarget | undefined {
  const argument = text.slice(tokenLength).trim();
  if (argument.length === 0) {
    return repliedMember(message);
  }
  const offset = text.indexOf(argument, tokenLength);
  for (const entity of message.entities ?? []) {
    if (entity.type === 'text_mention' && entity.offset === offset && entity.length === argument.length) {
      return userTarget(entity.user);
    }
  }
  if (/^[1-9][0-9]*$/.test(argument)) {
    const id = BigInt(argument);
    return id > MAX_TELEGRAM_USER_ID ? undefined : { kind: 'user', id, label: null };
  }
  const username = /^@([A-Za-z0-9_]+)$/.exec(argument)?.[1];
  return username === undefined ? undefined : { kind: 'username', username };
}

/**
 * Telegram command tokens are case-insensitive and may carry an explicit
 * bot mention (`/pause@SurowanBot`); the mention must match this bot. `botId`
 * tells a command that names the bot itself; a caller that only asks whether the
 * message is a command leaves it out.
 */
export function parseBotCommand(
  message: Message,
  botUsername: string | null,
  botId: bigint | null = null,
): ParsedCommand | null {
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
  const text = message.text;
  const base: ParsedCommand = (() => {
    if (MEMBER_TARGET_COMMANDS.has(commandName)) {
      const target = memberTarget(message, text, token.length);
      if (target === undefined) {
        return { name: commandName };
      }
      const self =
        target.kind === 'user'
          ? target.id === botId
          : target.kind === 'username' && target.username.toLowerCase() === botUsername?.toLowerCase();
      return { name: commandName, target: self ? { kind: 'self' } : target };
    }
    if (!ARGUMENT_COMMANDS.has(name)) {
      return { name: commandName };
    }
    const argument = text.slice(token.length).trim();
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
