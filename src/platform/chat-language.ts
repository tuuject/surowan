/**
 * Languages a Chat can choose for bot command replies, the bundled manual and
 * the baked product knowledge. The list is deliberately fixed: every code here
 * has a complete message catalog and a product-knowledge partition.
 */
export const CHAT_LANGUAGES = ['ar', 'en-US', 'de', 'fr', 'es', 'ru', 'ko', 'ja', 'zh-CN', 'zh-HK', 'zh-TW'] as const;

export type ChatLanguage = (typeof CHAT_LANGUAGES)[number];

/** Today's command copy is Simplified Chinese, so an unset field keeps current behaviour. */
export const DEFAULT_CHAT_LANGUAGE: ChatLanguage = 'zh-CN';

const CHAT_LANGUAGE_SET: ReadonlySet<string> = new Set(CHAT_LANGUAGES);

export function isChatLanguage(value: unknown): value is ChatLanguage {
  return typeof value === 'string' && CHAT_LANGUAGE_SET.has(value);
}

/** The language a Chat actually speaks; an absent or legacy value falls back to the default. */
export function resolveChatLanguage(language: unknown): ChatLanguage {
  return isChatLanguage(language) ? language : DEFAULT_CHAT_LANGUAGE;
}

/**
 * Whether the Chat reads the Simplified Chinese bundled manual and product
 * knowledge. zh-HK and zh-TW map to the existing Simplified Chinese manual
 * because the documentation site ships no Traditional Chinese tree yet.
 */
export function usesChineseDocumentation(language: ChatLanguage): boolean {
  return language === 'zh-CN' || language === 'zh-HK' || language === 'zh-TW';
}

/** The two packed manual partitions and product-knowledge partitions. */
export type DocumentationLocale = 'en' | 'zh';

export function documentationLocale(language: ChatLanguage): DocumentationLocale {
  return usesChineseDocumentation(language) ? 'zh' : 'en';
}
