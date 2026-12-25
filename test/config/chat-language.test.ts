import { parse } from 'jsonc-parser';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import {
  CHAT_LANGUAGES,
  isChatLanguage,
  resolveChatLanguage,
  usesChineseDocumentation,
} from '../../src/platform/chat-language.ts';
import { validateFileConfig } from '../../src/platform/config/validate.ts';
import { testConfigJsonc } from '../helpers.ts';

function withLanguages(telegramLanguage?: unknown, discordLanguage?: unknown): unknown {
  const config = parse(testConfigJsonc('/tmp/surowan-language-test')) as Record<string, any>;
  if (telegramLanguage !== undefined) {
    config.telegram.chats[0].language = telegramLanguage;
  }
  config.discord = {
    process_bot_messages: false,
    bucket_window_seconds: 15,
    chats: [{ id: '1122334455667788990', ...(discordLanguage === undefined ? {} : { language: discordLanguage }) }],
  };
  return config;
}

test('the supported language set and defaults are fixed', () => {
  expect(CHAT_LANGUAGES).toEqual(['ar', 'en-US', 'de', 'fr', 'es', 'ru', 'ko', 'ja', 'zh-CN', 'zh-HK', 'zh-TW']);
  expect(resolveChatLanguage(undefined)).toBe('zh-CN');
  expect(resolveChatLanguage('fr')).toBe('fr');
  expect(resolveChatLanguage('pt-BR')).toBe('zh-CN');
  expect(isChatLanguage('en-US')).toBe(true);
  expect(isChatLanguage('en')).toBe(false);
  for (const language of ['zh-CN', 'zh-HK', 'zh-TW'] as const) {
    expect(usesChineseDocumentation(language), language).toBe(true);
  }
  for (const language of CHAT_LANGUAGES.filter((code) => !code.startsWith('zh-'))) {
    expect(usesChineseDocumentation(language), language).toBe(false);
  }
});

test('every supported code is accepted for Telegram chats and Discord channels', () => {
  for (const language of CHAT_LANGUAGES) {
    expect(() => validateFileConfig(withLanguages(language, language)), language).not.toThrow();
  }
});

test('unsupported language codes are rejected by the configuration schema for both hosts', async () => {
  for (const language of ['en', 'zh', 'pt-BR', 'zh-cn', 'EN-US', '', 123]) {
    expect(() => validateFileConfig(withLanguages(language, undefined)), String(language)).toThrow(/Invalid config/);
    expect(() => validateFileConfig(withLanguages(undefined, language)), String(language)).toThrow(/Invalid config/);
  }
});

test('a configured language round-trips through the file loader', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { writeTestConfig } = await import('../helpers.ts');
  const directory = await mkdtemp(join(tmpdir(), 'surowan-language-'));
  try {
    const configPath = join(directory, 'config.jsonc');
    await writeTestConfig(
      directory,
      configPath,
      testConfigJsonc(directory, (config) => {
        config.telegram.chats[0]!.language = 'ja';
      }),
    );
    const loaded = await loadConfig(configPath);
    expect(loaded.config.telegram.chats[0]?.language).toBe('ja');
    expect(loaded.config.telegram.chats[1]?.language).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
