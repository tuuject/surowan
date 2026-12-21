/** Reply formatting helpers for configuration commands: model menus, apply reports and budgets. */
import type { ChatLanguage } from '../../platform/chat-language.ts';
import type { AgentSettings, ChatConfigEntry, ChatConfigRef, RawConfig } from '../../platform/config/index.ts';
import { configuredChatPath } from '../../platform/config/index.ts';
import type { ConfiguredChatTarget } from '../../platform/config/write.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import type { AgentModelOption } from '../../platform/models/switch.ts';
import { boundedModelLabel, fitReplyText } from './format.ts';
import { commandMessages } from './messages/index.ts';

export const MODEL_PAGE_SIZE = 20;

/** What chat-scoped `/model` itself writes; any other applied path came from the file. */
export function switchPaths(chat: ConfiguredChatTarget): ReadonlySet<string> {
  const entry = configuredChatPath(chat.hostKind, chat.configuredChatId);
  return new Set([`${entry}.provider`, `${entry}.model`, `${entry}.thinking_level`]);
}

/**
 * The line that says the same apply carried other changes in from the file.
 * The paths name other chats, sections and prompt files, so a host whose replies
 * the whole channel reads gets the number alone.
 */
export function otherChangesLine(
  host: ChatConfigRef['hostKind'],
  other: readonly string[],
  language: ChatLanguage,
): string {
  const messages = commandMessages(language);
  return hostExecutionProfile(host).commandWording.configReplies === 'detailed'
    ? messages.otherChangesDetailed(other.join(', '))
    : messages.otherChangesCounted(other.length);
}

/** Changes the same apply carried in from the configuration file, and pending restarts. */
export function applyReport(
  host: ChatConfigRef['hostKind'],
  applied: readonly string[],
  written: ReadonlySet<string>,
  restartRequired: readonly string[],
  language: ChatLanguage,
): string[] {
  const lines: string[] = [];
  const other = applied.filter((path) => !written.has(path));
  if (other.length > 0) {
    lines.push(otherChangesLine(host, other, language));
  }
  if (restartRequired.length > 0) {
    lines.push(commandMessages(language).restartRequired(restartRequired.length));
  }
  return lines;
}

/**
 * Fits one command reply while keeping its primary result intact and clipping
 * the supporting configuration report at the host limit.
 */
export function fitReplyWithDetails(
  maxCharacters: number,
  primary: readonly string[],
  details: readonly string[],
): string {
  const primaryText = primary.join('\n');
  if (details.length === 0) {
    return fitReplyText(primaryText, maxCharacters);
  }
  if (primaryText.length >= maxCharacters) {
    return fitReplyText(primaryText, maxCharacters);
  }
  const remaining = maxCharacters - primaryText.length - 1;
  if (remaining <= 0) {
    return fitReplyText(primaryText, maxCharacters);
  }
  const detailText = fitReplyText(details.join('\n'), remaining);
  return detailText.length === 0 ? primaryText : `${primaryText}\n${detailText}`;
}

function fitModelEntry(line: string, maxLength: number): string {
  if (line.length <= maxLength) {
    return line;
  }
  const prefix = /^\d+\. /.exec(line)?.[0] ?? '';
  if (prefix.length >= maxLength) {
    return fitReplyText(line, maxLength);
  }
  return `${prefix}${fitReplyText(line.slice(prefix.length), maxLength - prefix.length)}`;
}

export function modelMenu(
  config: RawConfig,
  page: number,
  options: readonly AgentModelOption[],
  effective: AgentSettings,
  chatConfig: ChatConfigEntry,
  language: ChatLanguage,
  maxCharacters: number,
): string {
  const messages = commandMessages(language);
  const hasProviderOverride = chatConfig.provider !== undefined;
  const hasModelOverride = chatConfig.model !== undefined;
  const hasThinkingOverride = chatConfig.thinking_level !== undefined;
  const pageCount = Math.max(1, Math.ceil(options.length / MODEL_PAGE_SIZE));
  const start = (page - 1) * MODEL_PAGE_SIZE;
  const end = Math.min(start + MODEL_PAGE_SIZE, options.length);
  const modelLabel =
    effective.provider === undefined || effective.model === undefined
      ? messages.notConfigured
      : boundedModelLabel(
          config,
          effective.provider,
          effective.model,
          hasProviderOverride || hasModelOverride ? '' : messages.inheritedGlobalSuffix,
        );
  const prefixLines = [
    messages.menuModelLine(modelLabel),
    messages.menuEffortLine(effective.thinking_level ?? messages.notConfigured, !hasThinkingOverride),
    messages.modelListHeading(page, pageCount, options.length),
  ];
  const footer = messages.modelMenuHowTo;
  const entryLines: string[] = [];
  for (let index = start; index < end; index += 1) {
    const option = options[index];
    if (option === undefined) {
      break;
    }
    entryLines.push(
      option.nickname === undefined
        ? messages.modelListOption(index + 1, option.provider, option.model, option.name)
        : messages.modelListNickname(index + 1, option.nickname),
    );
  }
  if (entryLines.length === 0) {
    return fitReplyText([...prefixLines, footer].join('\n'), maxCharacters);
  }
  const fixed = prefixLines.join('\n').length + footer.length + entryLines.length + 1;
  const perEntry = Math.max(1, Math.floor((maxCharacters - fixed) / entryLines.length));
  const lines = [...prefixLines, ...entryLines.map((line) => fitModelEntry(line, perEntry)), footer];
  return fitReplyText(lines.join('\n'), maxCharacters);
}
