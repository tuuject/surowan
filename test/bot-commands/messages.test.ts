import { describe, expect, test } from 'vitest';
import { commandDescription, commandListing, commandsFor } from '../../src/orchestration/bot-commands/catalog.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { CHAT_LANGUAGES, DEFAULT_CHAT_LANGUAGE } from '../../src/platform/chat-language.ts';

/** Every leaf path in a message catalog, so a missing or extra key is observable at runtime too. */
function shapes(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') {
    return [`${prefix}:string`];
  }
  if (typeof value === 'function') {
    return [`${prefix}:function`];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => shapes(child, prefix === '' ? key : `${prefix}.${key}`));
  }
  return [`${prefix}:${typeof value}`];
}

describe('bot command message catalog', () => {
  test('every supported locale carries exactly the same message keys', () => {
    expect([...CHAT_LANGUAGES].sort()).toEqual([
      'ar',
      'de',
      'en-US',
      'es',
      'fr',
      'ja',
      'ko',
      'ru',
      'zh-CN',
      'zh-HK',
      'zh-TW',
    ]);
    const reference = shapes(commandMessages(DEFAULT_CHAT_LANGUAGE)).sort();
    for (const language of CHAT_LANGUAGES) {
      const messages = commandMessages(language);
      expect(shapes(messages).sort(), language).toEqual(reference);
      // Every stateful key family has a callable value where the source has one.
      expect(messages.describe.cutTopic('x'), language).not.toContain('undefined');
      expect(messages.describe.whoami('x'), language).not.toContain('undefined');
      expect(messages.restartRequired(3), language).toContain('3');
      expect(messages.contextLine('7', 4, 2), language).toContain('4');
      expect(messages.contextLine(null, 4, 2), language).toContain('2');
      expect(messages.memberTargetRequired('ignorethem'), language).toContain('/ignorethem');
      expect(messages.memberTargetUnknown('@bob', 'ignorethem'), language).toMatch(/@bob.*\/ignorethem/s);
      expect(messages.memberIgnoredDone('Bob (99)'), language).toContain('Bob (99)');
      expect(messages.memberUnignoredDone('Bob (99)'), language).toContain('Bob (99)');
      expect(messages.selfIgnoreHint, language).toMatch(/\/ignoreme.*\/unignoreme/s);
    }
  });

  test('Simplified Chinese keeps the historical wording and is the default', () => {
    const zh = commandMessages('zh-CN');
    expect(commandMessages(DEFAULT_CHAT_LANGUAGE)).toBe(zh);
    expect(zh.adminSuffix).toBe('（仅管理员）');
    expect(zh.describe.ask).toBe('显式唤起 Bot 回答这条消息');
    expect(zh.describe.whoami(zh.hostTerms.accountId['telegram-numeric-id'])).toBe('查看你的 Telegram 数字 ID');
    expect(zh.paused).toBe('已暂停本群互动，发送 /resume 可恢复。');
    expect(zh.contextLine('7', 4, 2)).toBe('上下文 #7：保留 4 条消息（其中回复 2 条）');
    expect(zh.contextLine(null, 4, 2)).toBe('上下文：保留 4 条消息（其中回复 2 条）');
  });

  test('other locales change the text while keeping technical tokens', () => {
    for (const language of CHAT_LANGUAGES.filter((code) => code !== 'zh-CN')) {
      const messages = commandMessages(language);
      expect(messages.describe.help, language).not.toBe(commandMessages('zh-CN').describe.help);
      expect(messages.describe.help.length, language).toBeGreaterThan(4);
      expect(messages.describe.cutTopic(messages.hostTerms.cutPoint.message), language).not.toContain('undefined');
      expect(messages.modelMenuHowTo, language).toContain('/model');
      expect(messages.effortSet('high'), language).toContain('high');
      expect(messages.modelListOption(1, 'provider', 'model', 'Name'), language).toContain('1.');
      expect(messages.stoppedOldModelRuns(2), language).toContain('2');
    }
    // Traditional locales use region-appropriate wording rather than a simple character conversion.
    expect(commandMessages('zh-HK').describe.help).toContain('指令');
    expect(commandMessages('zh-TW').describe.help).toContain('指令');
    expect(commandMessages('zh-HK').hostTerms.accountId['discord-user-id']).toBe('Discord 用戶 ID');
    expect(commandMessages('zh-TW').hostTerms.accountId['discord-user-id']).toBe('Discord 使用者 ID');
    expect(commandMessages('zh-HK').ignoredHelpHint).not.toBe(commandMessages('zh-TW').ignoredHelpHint);
  });

  test('command descriptions fit Telegram and Discord and use host-specific wording', () => {
    for (const language of CHAT_LANGUAGES) {
      for (const entry of commandsFor('discord')) {
        const listing = commandListing(entry, 'discord', language);
        expect(listing.length, `${language}/${entry.name}: ${listing}`).toBeLessThanOrEqual(100);
      }
      for (const entry of commandsFor('telegram')) {
        const listing = commandListing(entry, 'telegram', language);
        expect(listing.length, `${language}/${entry.name}: ${listing}`).toBeLessThanOrEqual(256);
      }
      const whoami = commandsFor('telegram').find((entry) => entry.name === 'whoami');
      const discordWhoami = commandsFor('discord').find((entry) => entry.name === 'whoami');
      expect(whoami, language).toBeDefined();
      expect(discordWhoami, language).toBeDefined();
      if (whoami !== undefined && discordWhoami !== undefined) {
        expect(commandDescription(whoami, 'telegram', language), language).not.toBe(
          commandDescription(discordWhoami, 'discord', language),
        );
      }
    }
  });
});
