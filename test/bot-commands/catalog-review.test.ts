import { expect, test } from 'vitest';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { CHAT_LANGUAGES } from '../../src/platform/chat-language.ts';

test('non-Chinese locales separate model validation errors from the menu and keep zh-CN copied output', () => {
  expect(commandMessages('zh-CN').invalidPage).toBe('无效页码。');
  expect(commandMessages('zh-CN').invalidIndex).toBe('无效序号。');
  for (const language of CHAT_LANGUAGES.filter((code) => code !== 'zh-CN')) {
    const messages = commandMessages(language);
    expect(messages.invalidPage.endsWith('\n'), language).toBe(true);
    expect(messages.invalidIndex.endsWith('\n'), language).toBe(true);
  }
});

test('quiet-mode wording describes bot mentions and replies, keywords and supported /ask', () => {
  for (const language of CHAT_LANGUAGES) {
    const messages = commandMessages(language);
    expect(messages.participationSilent(true), language).not.toContain('undefined');
    expect(messages.participationSilent(false), language).not.toContain('undefined');
    if (language !== 'zh-CN') {
      expect(messages.participationSilent(true), language).toContain('/ask');
      expect(messages.participationSilent(false), language).not.toContain('/ask');
    }
  }
});

test('Arabic command examples are left-to-right isolated', () => {
  const messages = commandMessages('ar');
  expect(messages.modelMenuHowTo).toContain('\u2066/model');
  expect(messages.effortMenuHowTo(true)).toContain('\u2066/effort');
  expect(messages.participationSilent(true)).toContain('\u2066/ask\u2069');
  expect(messages.modelMenuHowTo).toContain('\u2069');
});

test('reviewed copy avoids ambiguous instructions in every affected locale', () => {
  const ko = commandMessages('ko');
  expect(ko.effortMenuHowTo(true)).not.toContain('/effort default로');
  expect(ko.modelMenuHowTo).not.toContain('/model default로');
  expect(ko.participationMentionOnly).toContain('봇을 @멘션');
  for (const language of ['en-US', 'ar', 'es', 'fr', 'ru'] as const) {
    expect(commandMessages(language).ignoredHelpHint, language).not.toMatch(
      /restore them|rétablir|restaurarlos|вернуть их|استعادتها/,
    );
  }
  const de = commandMessages('de');
  expect(de.hostTerms.accountId['telegram-numeric-id']).toBe('numerische Telegram-Benutzer-ID');
  expect(de.modelResetDone('agent / model')).toContain('Dieser Chat folgt jetzt der globalen Modelleinstellung');
  for (const language of ['ar', 'en-US', 'de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh-HK', 'zh-TW'] as const) {
    expect(commandMessages(language).rebuildDone, language).toContain(
      language === 'en-US'
        ? 'next invocation'
        : language === 'fr'
          ? 'prochaine invocation'
          : language === 'de'
            ? 'nächsten Aufruf'
            : language === 'es'
              ? 'próxima invocación'
              : language === 'ru'
                ? 'следующем вызове'
                : language === 'ja'
                  ? '次回の呼び出し'
                  : language === 'ko'
                    ? '다음 호출'
                    : language === 'ar'
                      ? 'الاستدعاء التالي'
                      : '下次呼叫',
    );
  }
  expect(commandMessages('zh-HK').describe.cutTopic('此訊息')).toContain('agent session');
  expect(commandMessages('zh-TW').describe.cutTopic('這則訊息')).toContain('agent session');
  expect(commandMessages('ja').describe.pause).toBe('このチャットでの Bot の参加を一時停止');
  expect(commandMessages('ja').paused).toContain('このチャットでの Bot の参加');
});
