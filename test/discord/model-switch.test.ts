/**
 * A global model switch with Discord Chats in the file.
 *
 * A Chat that inherits the global model keeps whatever thinking level it names,
 * so a level the new model cannot run is reset together with the switch — in
 * both host sections. Leaving a Discord Chat behind would make the candidate
 * invalid and the whole apply fail, so the switch would be refused only because
 * of a Chat it never mentioned.
 */
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { resolveAgentSettings } from '../../src/platform/config/resolve.ts';
import { customProvider, model, setup } from '../config/reload-fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';

const INHERITING = '1122334455667788992';
const OVERRIDING = '1122334455667788993';
const COMPATIBLE = '1122334455667788994';
const TELEGRAM_CHAT = -1001111111111;

test('incompatible inherited thinking levels are reset in Telegram and Discord Chats alike', async () => {
  const fixture = await setup({
    transform: (config) => {
      const provider = customProvider(config.providers, 'agent');
      provider.models = [
        model('original', { reasoning: true, thinking_levels: ['off', 'low', 'high', 'max'] }),
        model('limited', { reasoning: true, thinking_levels: ['off', 'low'] }),
      ];
      Object.assign(config.agent!, { provider: 'agent', model: 'original', thinking_level: 'low' });
      config.telegram.chats.push({ id: TELEGRAM_CHAT, thinking_level: 'max' });
      config.discord = {
        process_bot_messages: false,
        bucket_window_seconds: 15,
        chats: [
          { id: TEST_DISCORD_CHANNEL_ID, thinking_level: 'max' },
          { id: INHERITING },
          { id: COMPATIBLE, thinking_level: 'low' },
          // Its own model: a switch of the global one does not concern it.
          { id: OVERRIDING, provider: 'agent', model: 'original', thinking_level: 'max' },
        ],
      };
    },
  });
  try {
    const result = await fixture.reloader.setAgentModel('agent', 'limited', await fixture.reloader.revision());

    // The apply succeeds: no Chat is left with a level its model cannot run.
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(result.chatThinkingResets).toEqual([
      { chatId: String(TELEGRAM_CHAT), previous: 'max', current: 'off' },
      { chatId: TEST_DISCORD_CHANNEL_ID, previous: 'max', current: 'off' },
    ]);
    const written = await loadConfig(fixture.configPath);
    for (const config of [written.config, fixture.configStore.current().config]) {
      expect(config.agent).toMatchObject({ model: 'limited', thinking_level: 'off' });
      const discord = new Map(config.discord.chats.map((chat) => [chat.id, chat]));
      expect(discord.get(TEST_DISCORD_CHANNEL_ID)?.thinking_level).toBe('off');
      expect(discord.get(COMPATIBLE)?.thinking_level).toBe('low');
      expect(discord.get(INHERITING)).not.toHaveProperty('thinking_level');
      expect(resolveAgentSettings(config, discord.get(OVERRIDING))).toMatchObject({
        provider: 'agent',
        model: 'original',
        thinking_level: 'max',
      });
      expect(config.telegram.chats.find((chat) => chat.id === TELEGRAM_CHAT)?.thinking_level).toBe('off');
    }
    // Snowflakes keep every digit through the file edit.
    expect(await fixture.readText()).toContain(`"${TEST_DISCORD_CHANNEL_ID}"`);
  } finally {
    fixture.store.close();
  }
});

test('a switch with no Discord section in the file is unchanged', async () => {
  const fixture = await setup({
    transform: (config) => {
      const provider = customProvider(config.providers, 'agent');
      provider.models = [
        model('original', { reasoning: true, thinking_levels: ['off', 'low', 'high', 'max'] }),
        model('limited', { reasoning: true, thinking_levels: ['off', 'low'] }),
      ];
      Object.assign(config.agent!, { provider: 'agent', model: 'original', thinking_level: 'low' });
      config.telegram.chats.push({ id: TELEGRAM_CHAT, thinking_level: 'max' });
    },
  });
  try {
    const result = await fixture.reloader.setAgentModel('agent', 'limited');

    expect(result).toMatchObject({
      ok: true,
      chatThinkingResets: [{ chatId: String(TELEGRAM_CHAT), previous: 'max', current: 'off' }],
    });
    expect((await loadConfig(fixture.configPath)).fileConfig.discord).toBeUndefined();
  } finally {
    fixture.store.close();
  }
});
