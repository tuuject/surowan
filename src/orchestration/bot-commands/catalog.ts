/**
 * The one list of bot commands. The Telegram menu, Discord's registered command
 * list, `/help` and `BotCommandService`'s permission gate all read this
 * catalog, so a command cannot be advertised without also being allowed, or
 * allowed without being advertised.
 */

import { type HostCommandWording, hostExecutionProfile } from '../../platform/host-profile.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';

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
  | 'unignoreme';

/** Commands `BotCommandService` runs; `/ask` is model-facing and handled by intake. */
export type ControlCommandName = Exclude<BotCommandName, 'ask'>;

/**
 * `anyone` needs a reachable chat, `member` also needs an identifiable personal
 * account, and `admin` needs the host's `admins` list.
 */
export type BotCommandTier = 'anyone' | 'member' | 'admin';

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
   * A text that names a host concept is a function of the host's wording; read
   * it through `commandDescription`.
   */
  readonly description: string | ((wording: HostCommandWording) => string);
  /** The hosts that offer this command; `/help` and every command list are filtered by it. */
  readonly hosts: readonly HostKind[];
  readonly tier: BotCommandTier;
  /** See {@link BotCommandVisibility}. */
  readonly visibility: BotCommandVisibility;
  /**
   * Whether a member listed in the chat's `ignored_user_ids` can still use it.
   * Ingestion drops every other command before the bot sees it, so `/help`
   * must not advertise them to that member.
   */
  readonly ignoredPassthrough: boolean;
}

export const ADMIN_DESCRIPTION_SUFFIX = '（仅管理员）';

// Menu order doubles as `/help` order. Keep entries stable: the Telegram menu
// and `/help` both render this list in order.
// `hosts` is a plain declaration on purpose: the boundary test exempts exactly
// this form from its host-literal rule, and a command is offered on a host by
// listing the host here and nowhere else.
export const BOT_COMMAND_CATALOG: readonly BotCommandCatalogEntry[] = [
  {
    name: 'ask',
    description: '显式唤起 Bot 回答这条消息',
    hosts: ['telegram'],
    tier: 'anyone',
    visibility: 'public',
    ignoredPassthrough: true,
  },
  {
    name: 'help',
    description: '查看你可以使用的命令',
    hosts: ['telegram', 'discord'],
    tier: 'anyone',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
  {
    name: 'pause',
    description: '暂停本群互动',
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'resume',
    description: '恢复本群互动',
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'status',
    description: '查看当前模型、thinking effort 与本日 token 用量',
    hosts: ['telegram', 'discord'],
    tier: 'anyone',
    visibility: 'caller',
    ignoredPassthrough: false,
  },
  {
    name: 'model',
    description: '查看或切换 agent 模型',
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'effort',
    description: '查看或设置本群模型的思考强度',
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'cut_topic',
    description: (wording) => `切掉${wording.cutPoint}及更早的历史，仅对新会话生效`,
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'rebuild_context',
    description: '丢弃并重建此话题的连续 Context，保留聊天记录',
    hosts: ['telegram', 'discord'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'whoami',
    description: (wording) => `查看你的 ${wording.accountId}`,
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: false,
  },
  {
    // Telegram's allowlist is a command because a group is added by talking to
    // the bot in it; a Discord channel is added in the panel or the file.
    name: 'allowlist',
    description: '将本群加入白名单，立即生效',
    hosts: ['telegram'],
    tier: 'admin',
    visibility: 'public',
    ignoredPassthrough: false,
  },
  {
    name: 'ignoreme',
    description: '让 Bot 忽略你在本 Chat 的消息',
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
  {
    name: 'unignoreme',
    description: '恢复 Bot 接收你在本 Chat 的消息',
    hosts: ['telegram', 'discord'],
    tier: 'member',
    visibility: 'caller',
    ignoredPassthrough: true,
  },
];

/** The catalog entries one host offers, in menu order. */
export function commandsFor(host: HostKind): readonly BotCommandCatalogEntry[] {
  return BOT_COMMAND_CATALOG.filter((entry) => entry.hosts.includes(host));
}

/** Whether one host offers the command at all. */
export function hostOffers(entry: BotCommandCatalogEntry, host: HostKind): boolean {
  return entry.hosts.includes(host);
}

/** The menu/help text of an entry as `host` words it, without the admin marker. */
export function commandDescription(entry: BotCommandCatalogEntry, host: HostKind): string {
  return typeof entry.description === 'string'
    ? entry.description
    : entry.description(hostExecutionProfile(host).commandWording);
}

/** The text a host's command list shows: the description, marked when only administrators may run it. */
export function commandListing(entry: BotCommandCatalogEntry, host: HostKind): string {
  const description = commandDescription(entry, host);
  return entry.tier === 'admin' ? `${description}${ADMIN_DESCRIPTION_SUFFIX}` : description;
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
