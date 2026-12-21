/** Locale-aware formatting and reply-size budgets shared by command replies. */
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import type { FileConfig } from '../../platform/config/index.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { modelDisplayLabel } from '../../platform/models/label.ts';

/** The maximum characters one command reply may use on a host. */
export function commandReplyLimit(hostKind: HostKind): number {
  return hostExecutionProfile(hostKind).commandReplyLimit;
}

/** Formats a token count with the Chat language's number conventions. */
export function formatCount(language: ChatLanguage, value: bigint): string {
  return language === DEFAULT_CHAT_LANGUAGE
    ? value.toLocaleString('en-US')
    : new Intl.NumberFormat(language).format(value);
}

/** The longest model label embedded in one command reply. */
export const MODEL_LABEL_MAX_LENGTH = 200;

/** Truncates a reply on a UTF-16 character boundary, keeping the ellipsis inside the limit. */
export function fitReplyText(text: string, maxCharacters: number): string {
  if (text.length <= maxCharacters) {
    return text;
  }
  if (maxCharacters <= 0) {
    return '';
  }
  let cut = text.slice(0, maxCharacters - 1);
  if (/[\ud800-\udbff]$/.test(cut)) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

/** Fits one host's command reply to its message-length limit. */
export function fitCommandReply(hostKind: HostKind, text: string): string {
  return fitReplyText(text, commandReplyLimit(hostKind));
}

/** The bounded display label for one model in a command reply. */
export function boundedModelLabel(
  config: { readonly providers: FileConfig['providers'] },
  provider: string,
  modelId: string,
  suffix = '',
): string {
  return `${fitReplyText(modelDisplayLabel(config, provider, modelId), MODEL_LABEL_MAX_LENGTH)}${suffix}`;
}

/** Formats a ratio expressed in basis points (one hundredth of a percent). */
export function formatPercent(language: ChatLanguage, basisPoints: bigint): string {
  if (language === DEFAULT_CHAT_LANGUAGE) {
    return `${basisPoints / 100n}.${(basisPoints % 100n).toString().padStart(2, '0')}%`;
  }
  return new Intl.NumberFormat(language, {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(basisPoints) / 10_000);
}

/**
 * Formats a context message count; zh-CN keeps its historical ungrouped
 * integers so existing replies remain byte-for-byte identical.
 */
export function formatContextCount(language: ChatLanguage, value: number): string | number {
  return language === DEFAULT_CHAT_LANGUAGE ? value : new Intl.NumberFormat(language).format(value);
}
