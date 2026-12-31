/**
 * The one list of bot commands. The Telegram menu, Discord's registered command
 * list, `/help` and `BotCommandService`'s permission gate all read this
 * catalog, so a command cannot be advertised without also being allowed, or
 * allowed without being advertised.
 */

import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import type { ChatConfigEntry } from '../../platform/config/index.ts';
import { type HostCommandWording, hostExecutionProfile } from '../../platform/host-profile.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { commandMessages } from './messages/index.ts';

export type BotCommandName =
  | 'ask'
  | 'help'
  | 'pause'
  | 'resume'
  | 'status'
  | 'model'
  | 'effort'
  | 'cut_topic'
  | 'rebuild_context'
  | 'whoami'
  | 'allowlist'
  | 'ignoreme'
  | 'unignoreme'
  | 'ignorethem'
  | 'unignorethem';

/** Commands `BotCommandService` runs; `/ask` is model-facing and handled by intake. */
export type ControlCommandName = Exclude<BotCommandName, 'ask'>;

/**
 * `anyone` needs a reachable chat, `member` also needs an identifiable personal
 * account, and `admin` needs the host's `admins` list.
 */
export type BotCommandTier = 'anyone' | 'member' | 'admin';

/** The settings of one Chat that decide who may run a command there; an empty object is a Chat that sets none. */
export type ChatCommandSettings = Pick<ChatConfigEntry, 'pause_by_members'>;

/**
 * Who sees a command's answer on a host that can scope it: `public` is shown
 * to the whole channel (the command changed something the channel shares) and
 * `caller` only to whoever ran it. A host that cannot scope an answer, such as
 * Telegram, never reads this.
 */
export type BotCommandVisibility = 'public' | 'caller';

export interface BotCommandCatalogEntry {
  readonly name: BotCommandName;
  /**
   * The menu/help text without the admin marker; see `ADMIN_DESCRIPTION_SUFFIX`.
   * A text that names a host concept is a function of the locale and the host's
   * semantic wording; read it through `commandDescription`.
   */
  readonly description: string | ((language: ChatLanguage, wording: HostCommandWording) => string);
  /** The hosts that offer this command; `/help` and every command list are filtered by it. */
  readonly hosts: readonly HostKind[];
  /** Who may run it in a Chat that changes nothing; read the tier of one Chat through `commandTier`. */
  readonly tier: BotCommandTier;
  /** The Chat setting that, when on, lowers an `admin` command to `member` in that Chat. */
  readonly openedBy?: keyof ChatCommandSettings;
  /** See {@link BotCommandVisibility}. */
  readonly visibility: BotCommandVisibility;
  /**
   * Whether a member listed in the chat's `ignored_user_ids` can still use it.
   * Ingestion drops every other command before the bot sees it, so `/help`
   * must not advertise them to that member.
   */
  readonly ignoredPassthrough: boolean;
}

/** The default-language admin marker, exported for tests and callers that show one fixed locale. */
export const ADMIN_DESCRIPTION_SUFFIX = commandMessages(DEFAULT_CHAT_LANGUAGE).adminSuffix;

// Menu order doubles as `/help` order. Keep entries stable: the Telegram menu
// and `/help` both render this list in order.
// `hosts` is a plain declaration on purpose: the boundary test exempts exactly
// this form from its host-literal rule, and a command is offered on a host by
// listing the host here and nowhere else.
export const BOT_COMMAND_CATALOG: readonly BotCommandCatalogEntry[] = [
  {
    name: 'ask',
    description: (language) => commandMessages(language).describe.ask,
    hosts: ['telegram'],
    tier: 'anyone',
    visibility: 'public',
    ignoredPassthrough: true,
  },
  {
    name: 'help',
    description: (language) => commandMessages(language).describe.help,
    hosts: ['telegram', 'discord'],
    tier: 'anyone',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
  {
    name: 'pause',
    description: (language) => commandMessages(language).describe.pause,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    openedBy: 'pause_by_members',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    // Never opened to members: whoever silenced the bot, only an administrator lets it speak again.
    name: 'resume',
    description: (language) => commandMessages(language).describe.resume,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'status',
    description: (language) => commandMessages(language).describe.status,
    hosts: ['telegram', 'discord'],
    tier: 'anyone',
    visibility: 'caller',
    ignoredPassthrough: false,
  },
  {
    name: 'model',
    description: (language) => commandMessages(language).describe.model,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'effort',
    description: (language) => commandMessages(language).describe.effort,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'cut_topic',
    description: (language, wording) => {
      const messages = commandMessages(language);
      return messages.describe.cutTopic(messages.hostTerms.cutPoint[wording.cutPoint]);
    },
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'rebuild_context',
    description: (language) => commandMessages(language).describe.rebuildContext,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'whoami',
    description: (language, wording) => {
      const messages = commandMessages(language);
      return messages.describe.whoami(messages.hostTerms.accountId[wording.accountId]);
    },
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: false,
  },
  {
    // Telegram's allowlist is a command because a group is added by talking to
    // the bot in it; a Discord channel is added in the panel or the file.
    name: 'allowlist',
    description: (language) => commandMessages(language).describe.allowlist,
    hosts: ['telegram'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'ignoreme',
    description: (language) => commandMessages(language).describe.ignoreme,
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
  {
    name: 'unignoreme',
    description: (language) => commandMessages(language).describe.unignoreme,
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
  {
    // Public on purpose: the answer also tells the member concerned that
    // `/ignoreme` and `/unignoreme` are theirs to use.
    name: 'ignorethem',
    description: (language) => commandMessages(language).describe.ignorethem,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'unignorethem',
    description: (language) => commandMessages(language).describe.unignorethem,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
];

/** The commands that act on another member, whom the host edge reads into `ParsedCommand.target`. */
export const MEMBER_TARGET_COMMANDS: ReadonlySet<ControlCommandName> = new Set(['ignorethem', 'unignorethem']);

/** The catalog entries one host offers, in menu order. */
export function commandsFor(host: HostKind): readonly BotCommandCatalogEntry[] {
  return BOT_COMMAND_CATALOG.filter((entry) => entry.hosts.includes(host));
}

/** Whether one host offers the command at all. */
export function hostOffers(entry: BotCommandCatalogEntry, host: HostKind): boolean {
  return entry.hosts.includes(host);
}

/** The menu/help text of an entry in `language` as `host` words it, without the admin marker. */
export function commandDescription(
  entry: BotCommandCatalogEntry,
  host: HostKind,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  return typeof entry.description === 'string'
    ? entry.description
    : entry.description(language, hostExecutionProfile(host).commandWording);
}

/** Who may run the command in one Chat: the catalog's tier, unless the Chat opened the command to its members. */
export function commandTier(entry: BotCommandCatalogEntry, chat: ChatCommandSettings): BotCommandTier {
  return entry.openedBy !== undefined && chat[entry.openedBy] === true ? 'member' : entry.tier;
}

/**
 * The text a host's command list shows: the description, marked when only
 * administrators may run it. `chat` is the settings of the Chat the list is
 * shown in, or `'every'` for one list all Chats of the host share, which cannot
 * say more about an openable command than what its default is.
 */
export function commandListing(
  entry: BotCommandCatalogEntry,
  host: HostKind,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
  chat: ChatCommandSettings | 'every' = {},
): string {
  const description = commandDescription(entry, host, language);
  if (commandTier(entry, chat === 'every' ? {} : chat) !== 'admin') {
    return description;
  }
  const messages = commandMessages(language);
  return `${description}${
    chat === 'every' && entry.openedBy !== undefined ? messages.adminByDefaultSuffix : messages.adminSuffix
  }`;
}

const CONTROL_NAMES: ReadonlySet<string> = new Set(
  BOT_COMMAND_CATALOG.filter((entry) => entry.name !== 'ask').map((entry) => entry.name),
);

export function isControlCommandName(name: string): name is ControlCommandName {
  return CONTROL_NAMES.has(name);
}

export function botCommandEntry(name: BotCommandName): BotCommandCatalogEntry {
  const entry = BOT_COMMAND_CATALOG.find((candidate) => candidate.name === name);
  if (entry === undefined) {
    throw new Error(`Unknown bot command: ${name}`);
  }
  return entry;
}
