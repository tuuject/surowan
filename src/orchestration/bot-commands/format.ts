/** Locale-aware formatting and reply-size budgets shared by command replies. */
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../platform/chat-language.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';

/** The maximum characters one command reply may use on a host. */
export function commandReplyLimit(hostKind: HostKind): number {
  return hostExecutionProfile(hostKind).commandReplyLimit;
}

/** Formats a token count with the Chat language's number conventions. */
export function formatCount(language: ChatLanguage, value: bigint): string {
  return new Intl.NumberFormat(language).format(value);
}

/** Formats a ratio expressed in basis points (one hundredth of a percent). */
export function formatPercent(language: ChatLanguage, basisPoints: bigint): string {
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
