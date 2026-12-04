import type { HostKind } from '../../platform/im-host/identity.ts';
import {
  type BotCommandCatalogEntry,
  type BotCommandTier,
  commandDescription,
  commandsFor,
  hostOffers,
} from './catalog.ts';

export const IGNORED_HELP_HINT = '你已让 Bot 忽略你在本 Chat 的消息，发送 /unignoreme 可恢复。';

export interface HelpAccess {
  /** The host the reply is for: it decides which commands exist and how they are worded. */
  readonly hostKind: HostKind;
  /** Whether the sender is in the host's live `admins` list. */
  readonly isAdmin: boolean;
  /** Whether the sender's ID is in this chat's live `ignored_user_ids`. */
  readonly isIgnored: boolean;
  /** Whether ingestion can identify the command's sender as a personal account. */
  readonly identified: boolean;
}

/**
 * `/help` text: only commands this sender can actually use in this chat, in
 * menu order. An ignored member's other commands are dropped at ingestion, so
 * listing them would send them into a void; only the passthrough commands stay.
 */
export function renderHelp(access: HelpAccess): string {
  const available = visibleCommands(commandsFor(access.hostKind), access);
  const memberCommands = available.filter((entry) => entry.tier !== 'admin');
  const adminCommands = available.filter((entry) => entry.tier === 'admin');
  const lines = memberCommands.map((entry) => commandLine(entry, access.hostKind));
  if (adminCommands.length > 0) {
    lines.push('', '管理员命令：', ...adminCommands.map((entry) => commandLine(entry, access.hostKind)));
  }
  if (access.isIgnored) {
    lines.push('', IGNORED_HELP_HINT);
  }
  return lines.join('\n');
}

/**
 * The catalog entries `/help` may show. Exported with an injected catalog so the
 * tier gate is testable independently of the current entries.
 */
export function visibleCommands(
  catalog: readonly BotCommandCatalogEntry[],
  access: HelpAccess,
): readonly BotCommandCatalogEntry[] {
  return catalog.filter(
    (entry) =>
      hostOffers(entry, access.hostKind) &&
      tierAllows(entry.tier, access.isAdmin, access.identified) &&
      (!access.isIgnored || entry.ignoredPassthrough),
  );
}

function commandLine(entry: BotCommandCatalogEntry, host: HostKind): string {
  return `/${entry.name} — ${commandDescription(entry, host)}`;
}

function tierAllows(tier: BotCommandTier, isAdmin: boolean, identified: boolean): boolean {
  switch (tier) {
    case 'anyone':
      return true;
    case 'member':
      return identified;
    case 'admin':
      return isAdmin;
  }
}
