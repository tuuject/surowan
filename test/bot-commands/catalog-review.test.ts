import { expect, test } from 'vitest';
import { fitReplyText, formatPercent } from '../../src/orchestration/bot-commands/format.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { CHAT_LANGUAGES } from '../../src/platform/chat-language.ts';
import { hostExecutionProfile } from '../../src/platform/host-profile.ts';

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
  expect(commandMessages('zh-HK').describe.cutTopic('此訊息')).toContain('停止目前的 Invocation');
  expect(commandMessages('zh-TW').describe.cutTopic('這則訊息')).toContain('清空此主題的連續 Context');
  expect(commandMessages('ja').describe.pause).toBe('このチャットでの Bot の参加を一時停止');
  expect(commandMessages('ja').paused).toContain('このチャットでの Bot の参加');
});

test('Playground advertises no /ask and reply fitting never splits a surrogate pair', () => {
  expect(hostExecutionProfile('telegram').askCommand).toBe(true);
  expect(hostExecutionProfile('discord').askCommand).toBe(false);
  expect(hostExecutionProfile('playground').askCommand).toBe(false);
  const fitted = fitReplyText('12345678😀x', 10);
  expect(fitted).toBe('12345678…');
  expect(fitted.length).toBeLessThanOrEqual(10);
});

test('zh-CN percent formatting keeps the legacy bigint basis-point representation', () => {
  expect(formatPercent('zh-CN', 123_456_789_012_345n)).toBe('1234567890123.45%');
  expect(formatPercent('de', 41n)).toContain('0,41');
});

test('localized omission notices avoid plural inflections and deletion wording', () => {
  expect(commandMessages('ru').modelListOmitted(1)).toBe('… Не показано моделей: 1.');
  expect(commandMessages('ru').contextsOmitted(1)).toBe('… Не показано контекстов тем: 1.');
  expect(commandMessages('fr').modelListOmitted(1)).toBe('… Nombre de modèles non affichés : 1.');
  expect(commandMessages('fr').contextsOmitted(1)).toBe('… Nombre de contextes de sujet non affichés : 1.');
  expect(commandMessages('de').modelListOmitted(1)).toBe('… Nicht angezeigte Modelle: 1.');
  expect(commandMessages('es').contextsOmitted(1)).toBe('… Contextos de tema no mostrados: 1.');
  expect(commandMessages('ar').modelListOmitted(2)).not.toContain('حذف');
  expect(commandMessages('ar').contextsOmitted(2)).not.toContain('حذف');
  expect(commandMessages('ar').modelMenuHowTo).not.toContain('ثم');
  expect(commandMessages('zh-HK').describe.cutTopic('此訊息')).toContain('停止目前的 Invocation');
  expect(commandMessages('zh-TW').describe.cutTopic('這則訊息')).toContain('清空此主題的連續 Context');
});
