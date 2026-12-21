import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { resources } from '../locales/resources.ts';

export const LANGUAGE_KEY = 'admin-language';

export type AppLanguage = 'en' | 'zh-CN';

export const LANGUAGES: readonly AppLanguage[] = ['en', 'zh-CN'];

/** Each language named in itself, so it stays recognisable whatever the current language. */
export const LANGUAGE_LABELS: Record<AppLanguage, string> = {
  en: 'English',
  'zh-CN': '中文',
};

/**
 * Languages the panel no longer offers. A stored choice of one of them resolves
 * to English, not to the browser language: whoever picked it chose a language
 * other than Chinese on purpose.
 */
const RETIRED_LANGUAGES: readonly string[] = ['de-DE', 'ar'];

/** A stored preference, a browser language tag or `i18next.language` mapped onto a supported language. */
export function toAppLanguage(value: string | undefined): AppLanguage {
  if (value === 'en' || value === 'zh-CN') {
    return value;
  }
  return (value ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

/**
 * Stored preference wins (same pattern as the theme), then the browser
 * language, then English.
 */
export function resolveInitialLanguage(): AppLanguage {
  try {
    const stored = localStorage.getItem(LANGUAGE_KEY);
    if (stored !== null && (LANGUAGES as readonly string[]).includes(stored)) {
      return toAppLanguage(stored);
    }
    if (stored !== null && RETIRED_LANGUAGES.includes(stored)) {
      return 'en';
    }
  } catch {
    // localStorage unavailable
  }
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return toAppLanguage(navigator.language);
  }
  return 'en';
}

/** The active language, as an `AppLanguage` (react-i18next hands out `i18n.language` as a plain string). */
export function currentLanguage(language: string | undefined = i18next.language): AppLanguage {
  return toAppLanguage(language);
}

/** `document.documentElement.lang` drives translation prompts and hyphenation; the title follows the language. */
function applyDocumentLanguage(language: AppLanguage): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.lang = language;
  document.title = i18next.t('brand.adminTitle');
}

void i18next.use(initReactI18next).init({
  resources,
  lng: resolveInitialLanguage(),
  fallbackLng: 'en',
  returnNull: false,
  interpolation: { escapeValue: false },
});

applyDocumentLanguage(currentLanguage());
// Covers `setLanguage` and any direct `i18next.changeLanguage` (Playground-style
// previews, tests): one listener, one place that touches the document.
i18next.on('languageChanged', () => applyDocumentLanguage(currentLanguage()));

export function setLanguage(lang: AppLanguage): void {
  void i18next.changeLanguage(lang);
  try {
    localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // localStorage unavailable
  }
  applyDocumentLanguage(lang);
}

export default i18next;
