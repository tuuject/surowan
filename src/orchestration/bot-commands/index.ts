import { and, eq } from 'drizzle-orm';
import { ConversationContextStore } from '../../context/store/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE, resolveChatLanguage } from '../../platform/chat-language.ts';
import type { ChatConfigEntry, ChatConfigRef } from '../../platform/config/index.ts';
import { hostIntakeSettings, resolveChatConfig } from '../../platform/config/index.ts';
import type { BotCommandConfigWriter } from '../../platform/config/write.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { ParticipationRegistry } from '../../store/participation.ts';
import { chats } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { ConversationRuntime } from '../conversation-runtime.ts';
import type { BucketScheduler } from '../scheduler/index.ts';
import { botCommandEntry, type ControlCommandName, commandTier, hostOffers } from './catalog.ts';
import {
  allowlistChat,
  type BotCommandConfigDeps,
  CommandConfigFailure,
  setMemberIgnored,
  setSelfIgnored,
  switchChatEffort,
  switchChatModel,
} from './config.ts';
import { renderHelp } from './help.ts';
import { commandMessages } from './messages/index.ts';
import { type BotCommandSessionDeps, cutTopic, pauseChat, rebuildContext, resumeChat } from './session.ts';
import { type BotCommandStatusDeps, chatStatus } from './status.ts';

/** The member an administrator's command acts on, as far as the host edge could tell. */
export type CommandTarget =
  /** `label` is how the host's reply shows the member; `null` when only the id is known. */
  | { readonly kind: 'user'; readonly id: bigint; readonly label: string | null }
  /** A username without its `@`, on a host that does not say whose it is. */
  | { readonly kind: 'username'; readonly username: string }
  /** The bot itself, which has no ignore state. */
  | { readonly kind: 'self' };

export interface ParsedCommand {
  readonly name: ControlCommandName;
  readonly argument?: string;
  /** Set for `MEMBER_TARGET_COMMANDS`; absent when the command names no member the edge can read. */
  readonly target?: CommandTarget;
  /**
   * The message number `cut_topic` cuts at. Telegram passes the command message
   * itself; a host whose commands are not messages passes the latest number it
   * has handed out in the Chat.
   */
  readonly messageId?: bigint;
  /**
   * Forum topic the command was sent in; the Conversation Context to cut. Absent
   * for every chat that has one Conversation, which is the `message_thread_id = 0`
   * case — see `conversationThreadId`.
   */
  readonly threadId?: bigint;
}

/**
 * The sender a permission check sees, as a host-neutral identity. The
 * ingestion edge extracts it from a transport message (anonymous chat
 * identities become `null` there, so they can never gain permission).
 */
export interface CommandSender {
  readonly id: bigint;
  readonly name: string;
  readonly username: string | null;
}

/** What a command came to: a result to show its audience, a refusal, or a failure whose detail is not for them. */
export type CommandOutcome =
  | { readonly kind: 'done'; readonly text: string }
  | { readonly kind: 'refused'; readonly text: string }
  | { readonly kind: 'failed'; readonly text: string };

// Chat-scoped control commands. State changes and replies are deterministic
// bot responses, not model output, so they bypass the agent send tool.
export class BotCommandService {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #scheduler: BucketScheduler;
  readonly #modelSwitcher: AgentModelSwitcher | undefined;
  readonly #configReloader: BotCommandConfigWriter | undefined;
  readonly #participation: ParticipationRegistry;
  readonly #contexts: ConversationContextStore;
  readonly #conversationRuntime: ConversationRuntime | undefined;

  constructor(
    store: BusinessStore,
    configStore: RuntimeConfigurationStore,
    scheduler: BucketScheduler,
    modelSwitcher?: AgentModelSwitcher,
    conversationRuntime?: ConversationRuntime,
    configReloader?: BotCommandConfigWriter,
  ) {
    this.#store = store;
    this.#configStore = configStore;
    this.#scheduler = scheduler;
    this.#modelSwitcher = modelSwitcher;
    this.#configReloader = configReloader;
    this.#participation = new ParticipationRegistry(configStore);
    this.#contexts = new ConversationContextStore(store);
    this.#conversationRuntime = conversationRuntime;
  }

  async run(
    command: ParsedCommand,
    chat: ChatConfigRef,
    sender: CommandSender | null,
    now = new Date(),
  ): Promise<string> {
    return (await this.runOutcome(command, chat, sender, now)).text;
  }

  /**
   * `run`, with what happened told apart from what is said: a host that fixes
   * who can see an answer before it exists needs to know a refusal or a failure
   * from a result, because only a result belongs to the audience the command
   * was announced to. `text` is exactly what `run` returns.
   */
  async runOutcome(
    command: ParsedCommand,
    chat: ChatConfigRef,
    sender: CommandSender | null,
    now = new Date(),
  ): Promise<CommandOutcome> {
    const language = resolveChatLanguage(this.#chatConfig(chat)?.language);
    // The catalog is the gate: a command's host, its tier and its advertised
    // place in `/help` cannot drift apart.
    const refused = this.refusal(command.name, chat, sender, language);
    if (refused !== null) {
      return { kind: 'refused', text: refused };
    }
    try {
      return { kind: 'done', text: await this.#dispatch(command, chat, sender, now, language) };
    } catch (error) {
      if (error instanceof CommandConfigFailure) {
        // The reason belongs to the operator's log, not to the channel that ran the command.
        console.log(
          JSON.stringify({
            event: 'command_config_failed',
            command: command.name,
            host: chat.hostKind,
            detail: error.message,
            at: now.toISOString(),
          }),
        );
        return { kind: 'failed', text: commandMessages(language).configFailed };
      }
      throw error;
    }
  }

  async #dispatch(
    command: ParsedCommand,
    chat: ChatConfigRef,
    sender: CommandSender | null,
    now: Date,
    language: ChatLanguage,
  ): Promise<string> {
    switch (command.name) {
      case 'pause':
        return this.#pause(chat, sender, now, language);
      case 'resume':
        return this.#resume(chat, language);
      case 'status':
        return this.#status(chat, now);
      case 'model':
        return await this.#modelSwitch(command.argument, chat);
      case 'effort':
        return await this.#effortSwitch(command.argument, chat);
      case 'cut_topic':
        return this.#cutTopic(chat, command.messageId, command.threadId, now, language);
      case 'rebuild_context':
        return rebuildContext(this.#sessionDeps(), chat, command.threadId, now, language);
      case 'whoami':
        return sender === null ? commandMessages(language).unknownSender : sender.id.toString();
      case 'allowlist':
        return await this.#allowlist(chat);
      case 'ignoreme':
      case 'unignoreme':
        return await this.#setSelfIgnored(chat, sender, command.name === 'ignoreme');
      case 'ignorethem':
      case 'unignorethem':
        return await setMemberIgnored(this.#configDeps(), chat, command.name, command.target);
      case 'help':
        return this.#help(chat, sender, language);
    }
  }

  /**
   * The reply that refuses `name` for this sender in this Chat, or `null` when
   * the catalog lets it run. `run` applies it first; an edge that must answer
   * before it runs anything (a host whose reply visibility is fixed when the
   * answer starts) asks the same question through here instead of keeping a
   * copy of the permission rules.
   */
  refusal(
    name: ControlCommandName,
    chat: ChatConfigRef,
    sender: CommandSender | null,
    language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
  ): string | null {
    const messages = commandMessages(language);
    const entry = botCommandEntry(name);
    if (!hostOffers(entry, chat.hostKind)) {
      return messages.unavailable;
    }
    if (entry.tier !== 'admin' || this.#isAdmin(sender, chat.hostKind)) {
      return null;
    }
    if (commandTier(entry, this.#chatConfig(chat) ?? {}) === 'admin') {
      return messages.denied;
    }
    // The Chat opened the command to its members, and an anonymous identity is
    // not one of them: nobody could tell who ran it.
    return sender === null ? messages.ignoreUnknownSender : null;
  }

  #isAdmin(sender: CommandSender | null, hostKind: HostKind): boolean {
    if (sender === null) {
      return false;
    }
    // The whitelist is the host's `admins` intake setting, read from the live
    // configuration so a hot-applied list change takes effect on the next command.
    const admins = hostIntakeSettings(this.#configStore.current().config, hostKind).admins;
    return admins.includes(sender.id);
  }

  #help(chat: ChatConfigRef, sender: CommandSender | null, language: ChatLanguage): string {
    return renderHelp({
      hostKind: chat.hostKind,
      language,
      chat: this.#chatConfig(chat) ?? {},
      isAdmin: this.#isAdmin(sender, chat.hostKind),
      isIgnored: this.#isIgnored(chat, sender),
      identified: sender !== null,
    });
  }

  #isIgnored(chat: ChatConfigRef, sender: CommandSender | null): boolean {
    if (sender === null) {
      return false;
    }
    // Read live: an applied `/ignoreme` takes effect on the next `/help`.
    const ignored = this.#chatConfig(chat)?.ignored_user_ids ?? [];
    return ignored.some((id) => BigInt(id) === sender.id);
  }

  #pause(chat: ChatConfigRef, sender: CommandSender | null, now: Date, language: ChatLanguage): string {
    return pauseChat(this.#sessionDeps(), chat, now, language, this.#isAdmin(sender, chat.hostKind));
  }

  #resume(chat: ChatConfigRef, language: ChatLanguage): string {
    return resumeChat(this.#sessionDeps(), chat, language);
  }

  #cutTopic(
    chat: ChatConfigRef,
    messageId: bigint | undefined,
    threadId: bigint | undefined,
    now: Date,
    language: ChatLanguage,
  ): string {
    return cutTopic(this.#sessionDeps(), chat, messageId, threadId, now, language);
  }

  async #allowlist(chat: ChatConfigRef): Promise<string> {
    return await allowlistChat(this.#configDeps(), chat);
  }

  async #setSelfIgnored(chat: ChatConfigRef, sender: CommandSender | null, ignored: boolean): Promise<string> {
    return await setSelfIgnored(this.#configDeps(), chat, sender, ignored);
  }

  async #modelSwitch(argument: string | undefined, chat: ChatConfigRef): Promise<string> {
    return await switchChatModel(this.#configDeps(), argument, chat);
  }

  async #effortSwitch(argument: string | undefined, chat: ChatConfigRef): Promise<string> {
    return await switchChatEffort(this.#configDeps(), argument, chat);
  }

  #status(chat: ChatConfigRef, now: Date): string {
    return chatStatus(this.#statusDeps(), chat, now);
  }

  #internalChatId(chat: ChatConfigRef): bigint | null {
    return (
      this.#store.orm
        .select({ id: chats.id })
        .from(chats)
        .where(and(eq(chats.hostKind, chat.hostKind), eq(chats.hostChatId, chat.hostChatId ?? 0n)))
        .get()?.id ?? null
    );
  }

  #chatConfig(chat: ChatConfigRef): ChatConfigEntry | undefined {
    return resolveChatConfig(this.#configStore.current().config, this.#store.orm, chat);
  }

  #sessionDeps(): BotCommandSessionDeps {
    return {
      store: this.#store,
      scheduler: this.#scheduler,
      contexts: this.#contexts,
      conversationRuntime: this.#conversationRuntime,
      internalChatId: (chat) => this.#internalChatId(chat),
    };
  }

  #configDeps(): BotCommandConfigDeps {
    return {
      store: this.#store,
      configStore: this.#configStore,
      modelSwitcher: this.#modelSwitcher,
      configReloader: this.#configReloader,
      scheduler: this.#scheduler,
    };
  }

  #statusDeps(): BotCommandStatusDeps {
    return {
      store: this.#store,
      configStore: this.#configStore,
      contexts: this.#contexts,
      participation: this.#participation,
      internalChatId: (telegramChatId) => this.#internalChatId(telegramChatId),
      chatConfig: (telegramChatId) => this.#chatConfig(telegramChatId),
    };
  }
}
