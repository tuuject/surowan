import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import {
  type BotCommandCatalogEntry,
  type BotCommandTier,
  type ChatCommandSettings,
  commandDescription,
  commandsFor,
  commandTier,
  hostOffers,
} from './catalog.ts';
import { commandMessages } from './messages/index.ts';

export const IGNORED_HELP_HINT = commandMessages(DEFAULT_CHAT_LANGUAGE).ignoredHelpHint;

export interface HelpAccess {
  /** The host the reply is for: it decides which commands exist and how they are worded. */
  readonly hostKind: HostKind;
  /** The Chat's command language; absent keeps the default Simplified Chinese. */
  readonly language?: ChatLanguage;
  /** The Chat's own settings, which can open a command to its members; absent means it sets none. */
  readonly chat?: ChatCommandSettings;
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
  const language = access.language ?? DEFAULT_CHAT_LANGUAGE;
  const messages = commandMessages(language);
  const available = visibleCommands(commandsFor(access.hostKind), access);
  const isAdminCommand = (entry: BotCommandCatalogEntry): boolean => commandTier(entry, access.chat ?? {}) === 'admin';
  const memberCommands = available.filter((entry) => !isAdminCommand(entry));
  const adminCommands = available.filter(isAdminCommand);
  const lines = memberCommands.map((entry) => commandLine(entry, access.hostKind, language));
  if (adminCommands.length > 0) {
    lines.push(
      '',
      messages.helpAdminHeading,
      ...adminCommands.map((entry) => commandLine(entry, access.hostKind, language)),
    );
  }
  if (access.isIgnored) {
    lines.push('', messages.ignoredHelpHint);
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
      tierAllows(commandTier(entry, access.chat ?? {}), access.isAdmin, access.identified) &&
      (!access.isIgnored || entry.ignoredPassthrough),
  );
}

function commandLine(entry: BotCommandCatalogEntry, host: HostKind, language: ChatLanguage): string {
  return `/${entry.name} — ${commandDescription(entry, host, language)}`;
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
