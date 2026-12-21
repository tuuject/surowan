import { afterAll, describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { BotCommandService } from '../../src/orchestration/bot-commands/index.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { ALICE, type ConfigTransform, cleanupDirectories, FIXED_NOW, setup, textUpdate } from './fixtures.ts';

afterAll(cleanupDirectories);

const CHAT = { hostKind: 'telegram', hostChatId: 123456789n } as const;

function withLanguage(language: Parameters<typeof commandMessages>[0]): ConfigTransform {
  return (config) => {
    config.telegram.admins = [42];
    const chat = config.telegram.chats[0];
    if (chat === undefined) {
      throw new Error('Expected a chat fixture');
    }
    chat.language = language;
  };
}

describe('bot command replies follow the Chat language', () => {
  test('/help, /status, permission and sender errors use the configured language', async () => {
    for (const language of ['en-US', 'de', 'ja', 'zh-HK', 'zh-TW'] as const) {
      const messages = commandMessages(language);
      const { store, commands, ingestion } = await setup(withLanguage(language));
      try {
        ingestion.ingest(textUpdate(1, 10, 'hello'), FIXED_NOW);
        const help = await commands.run({ name: 'help' }, CHAT, ALICE, FIXED_NOW);
        expect(help, language).toContain(`/help — ${messages.describe.help}`);
        expect(help, language).toContain(messages.helpAdminHeading);

        const status = await commands.run({ name: 'status' }, CHAT, ALICE, FIXED_NOW);
        expect(status, language).toContain(
          messages.menuModelLine(`agent / agent-model${messages.inheritedGlobalSuffix}`),
        );
        expect(status, language).toContain(messages.statusChatTokens('0'));

        const stranger = { id: 99n, name: 'Mallory', username: 'mallory' };
        expect(await commands.run({ name: 'pause' }, CHAT, stranger, FIXED_NOW), language).toBe(messages.denied);
        expect(await commands.run({ name: 'whoami' }, CHAT, null, FIXED_NOW), language).toBe(messages.unknownSender);

        expect(await commands.run({ name: 'pause' }, CHAT, ALICE, FIXED_NOW), language).toBe(messages.paused);
        expect(await commands.run({ name: 'resume' }, CHAT, ALICE, FIXED_NOW), language).toBe(messages.resumed);
      } finally {
        store.close();
      }
    }
  });

  test('configuration command replies and validation errors use the language', async () => {
    const language = 'fr' as const;
    const messages = commandMessages(language);
    const { store, loaded, scheduler, configStore, configPath } = await setup(withLanguage(language));
    try {
      const switcher = new AgentModelSwitcher(configStore);
      const reloader = new ConfigReloader({
        loaded,
        store: configStore,
        modelSwitcher: switcher,
        secrets: new SecretStore(),
        validateAgentModel: () => undefined,
        onPublished: () => undefined,
      });
      const commands = new BotCommandService(store, configStore, scheduler, switcher, undefined, reloader);

      expect(await commands.run({ name: 'ignoreme' }, CHAT, null, FIXED_NOW)).toBe(messages.ignoreUnknownSender);
      expect(await commands.run({ name: 'allowlist' }, CHAT, ALICE, FIXED_NOW)).toBe(messages.alreadyAllowlisted);

      const modelMenu = await commands.run({ name: 'model' }, CHAT, ALICE, FIXED_NOW);
      expect(modelMenu).toContain(messages.menuModelLine(`agent / agent-model${messages.inheritedGlobalSuffix}`));
      expect(modelMenu).toContain(messages.modelListHeading(1, 1, 2));
      expect(modelMenu).toContain(messages.modelMenuHowTo);
      expect(await commands.run({ name: 'model', argument: '99' }, CHAT, ALICE, FIXED_NOW)).toContain(
        messages.invalidIndex,
      );

      const effortMenu = await commands.run({ name: 'effort' }, CHAT, ALICE, FIXED_NOW);
      expect(effortMenu).toContain(messages.menuModelLine('agent / agent-model'));
      expect(effortMenu).toContain(messages.menuEffortLine('low', true));
      expect(effortMenu).toContain(messages.effortMenuHowTo(true));
      expect(await commands.run({ name: 'effort', argument: 'bogus' }, CHAT, ALICE, FIXED_NOW)).toContain(
        messages.invalidEffort('bogus'),
      );

      const switched = await commands.run({ name: 'model', argument: '1' }, CHAT, ALICE, FIXED_NOW);
      expect(switched).toContain(messages.modelSwitched('agent / agent-model'));
      expect(switched).toContain(messages.thinkingReset('off'));

      const ignored = await commands.run({ name: 'ignoreme' }, CHAT, ALICE, FIXED_NOW);
      expect(ignored).toContain(messages.ignoredDone);
      const unignored = await commands.run({ name: 'unignoreme' }, CHAT, ALICE, FIXED_NOW);
      expect(unignored).toContain(messages.unignoredDone);

      // The language is stored in the Chat entry and does not depend on the reply path.
      const file = await loadConfig(configPath);
      expect(file.fileConfig.telegram?.chats[0]?.language).toBe(language);
    } finally {
      store.close();
    }
  });

  test('host wording stays localized per language', () => {
    for (const [language, telegramId, discordId] of [
      ['en-US', 'Telegram numeric ID', 'Discord user ID'],
      ['de', 'numerische Telegram-Benutzer-ID', 'Discord-Benutzer-ID'],
      ['zh-HK', 'Telegram 數字 ID', 'Discord 用戶 ID'],
      ['zh-TW', 'Telegram 數字 ID', 'Discord 使用者 ID'],
    ] as const) {
      const messages = commandMessages(language);
      expect(messages.hostTerms.accountId['telegram-numeric-id'], language).toBe(telegramId);
      expect(messages.hostTerms.accountId['discord-user-id'], language).toBe(discordId);
    }
  });
});
