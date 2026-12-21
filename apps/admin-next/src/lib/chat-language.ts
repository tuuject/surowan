/**
 * The languages a Chat can choose for bot command copy, the built-in manual
 * and product knowledge. The code list mirrors the backend's fixed set; each
 * language is shown in its own name so it stays recognisable in either panel
 * language.
 */
export const CHAT_LANGUAGES = ['ar', 'en-US', 'de', 'fr', 'es', 'ru', 'ko', 'ja', 'zh-CN', 'zh-HK', 'zh-TW'] as const;

export type ChatLanguage = (typeof CHAT_LANGUAGES)[number];

export const CHAT_LANGUAGE_LABELS: Readonly<Record<ChatLanguage, string>> = {
  ar: 'العربية',
  'en-US': 'English (US)',
  de: 'Deutsch',
  fr: 'Français',
  ru: 'Русский',
  ko: '한국어',
  ja: '日本語',
  es: 'Español',
  'zh-CN': '简体中文',
  'zh-HK': '繁體中文（香港）',
  'zh-TW': '繁體中文（台灣）',
};
