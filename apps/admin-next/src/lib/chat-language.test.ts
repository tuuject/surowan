import { expect, test } from 'vitest';
import { CHAT_LANGUAGE_LABELS, CHAT_LANGUAGES } from './chat-language.ts';

test('the Admin language list has the 11 supported codes with self-names', () => {
  expect(CHAT_LANGUAGES).toEqual(['ar', 'en-US', 'de', 'fr', 'es', 'ru', 'ko', 'ja', 'zh-CN', 'zh-HK', 'zh-TW']);
  expect(CHAT_LANGUAGE_LABELS).toEqual({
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
  });
});
