/**
 * The optional `discord` configuration section: the file shape and the strings
 * its IDs travel as.
 *
 * Discord IDs are Snowflakes above 2^53, so everything here uses values that a
 * float round trip would visibly corrupt.
 */
import { writeFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { plaintextSecrets, validateFileConfig } from '../../src/platform/config/validate.ts';
import { TEST_DISCORD_ADMIN_ID, TEST_DISCORD_CHANNEL_ID, testDiscordConfigJsonc } from '../fixtures/discord-config.ts';
import { discordFixture, IGNORED_USER_ID, OVER_INT64_ID, parsed, SECOND_CHANNEL_ID } from './discord-fixtures.ts';
import { setup as reloadSetup } from './reload-fixtures.ts';

describe('discord section schema', () => {
  test('a Discord-only file loads: IDs stay exact strings and Telegram resolves to its empty section', async () => {
    const { configPath } = await discordFixture((config) => {
      const section = config.discord;
      section.chats = [
        { id: TEST_DISCORD_CHANNEL_ID, instructions_file: 'chat-instructions.md', ignored_user_ids: [IGNORED_USER_ID] },
        { id: SECOND_CHANNEL_ID },
      ];
    });
    const loaded = await loadConfig(configPath);
    expect(loaded.fileConfig.telegram).toBeUndefined();
    expect(loaded.config.telegram.chats).toEqual([]);
    expect(loaded.config.discord.chats.map((chat) => chat.id)).toEqual([TEST_DISCORD_CHANNEL_ID, SECOND_CHANNEL_ID]);
    expect(loaded.config.discord.admins).toEqual([TEST_DISCORD_ADMIN_ID]);
    expect(loaded.config.discord.chats[0]?.ignored_user_ids).toEqual([IGNORED_USER_ID]);
    // The prompt file is read into the runtime entry, keyed by the string id.
    expect(loaded.config.discord.chats[0]?.instructions).toBe('private');
    expect(loaded.config.discord.chats[1]?.instructions).toBe('');
    // Exactness is the point: a number round trip would turn this into ...7788800.
    expect(BigInt(loaded.config.discord.chats[0]?.id ?? '0')).toBe(1122334455667788990n);
    expect(loaded.warnings).toEqual([]);
  });

  test('IDs round-trip losslessly through a panel-style write and a reload from disk', async () => {
    const fixture = await reloadSetup({
      transform: (config) => {
        const json = config as unknown as Record<string, unknown>;
        json.discord = {
          token: { jar: 'extra' },
          process_bot_messages: false,
          bucket_window_seconds: 15,
          admins: [TEST_DISCORD_ADMIN_ID],
          chats: [
            { id: TEST_DISCORD_CHANNEL_ID, ignored_user_ids: [IGNORED_USER_ID] },
            { id: SECOND_CHANNEL_ID, participation: { at_only: true } },
          ],
        };
      },
    });
    try {
      expect(await fixture.readText()).toContain(`"${TEST_DISCORD_CHANNEL_ID}"`);

      // An unrelated edit rewrites the file; every Discord ID must come back as the same string.
      const edited = await fixture.reloader.writeAndApply([{ path: ['agent', 'history_messages'], value: 17 }]);
      expect(edited.ok).toBe(true);
      const written = await fixture.readText();
      for (const id of [TEST_DISCORD_CHANNEL_ID, SECOND_CHANNEL_ID, TEST_DISCORD_ADMIN_ID, IGNORED_USER_ID]) {
        expect(written).toContain(`"${id}"`);
      }
      const reread = await loadConfig(fixture.configPath);
      expect(reread.fileConfig.discord?.chats.map((chat) => chat.id)).toEqual([
        TEST_DISCORD_CHANNEL_ID,
        SECOND_CHANNEL_ID,
      ]);
      expect(reread.fileConfig.discord?.admins).toEqual([TEST_DISCORD_ADMIN_ID]);
      expect(reread.fileConfig.discord?.chats[0]?.ignored_user_ids).toEqual([IGNORED_USER_ID]);
      expect(reread.fileConfig.discord?.chats[1]?.participation).toEqual({ at_only: true });
      // The running configuration carries the same exact strings.
      expect(fixture.configStore.current().config.discord.chats.map((chat) => chat.id)).toEqual([
        TEST_DISCORD_CHANNEL_ID,
        SECOND_CHANNEL_ID,
      ]);
    } finally {
      fixture.store.close();
    }
  });

  test('a numeric ID is refused: only decimal strings carry a Snowflake', async () => {
    // Written as a bare literal, jsonc-parser would read the channel as the float
    // 1122334455667788800, so the schema must not accept a number at all.
    const { configPath, jsonc } = await discordFixture();
    await writeFile(
      configPath,
      jsonc.replace(`"id": "${TEST_DISCORD_CHANNEL_ID}"`, `"id": ${TEST_DISCORD_CHANNEL_ID}`),
    );
    await expect(loadConfig(configPath)).rejects.toThrow(/Invalid config/);
    await writeFile(configPath, jsonc.replace(`"${TEST_DISCORD_ADMIN_ID}"`, TEST_DISCORD_ADMIN_ID));
    await expect(loadConfig(configPath)).rejects.toThrow(/Invalid config/);
    // The same text with the quotes is the accepted form.
    await writeFile(configPath, jsonc);
    await expect(loadConfig(configPath)).resolves.toBeDefined();
  });

  test('IDs outside the Snowflake shape or past the signed 64-bit range are refused', () => {
    for (const id of ['', '42', '0123456789012345678', 'abc', '-1122334455667788990', ' 1122334455667788990']) {
      expect(() => validateFileConfig(parsed((config) => (config.discord.chats = [{ id }])))).toThrow(/Invalid config/);
    }
    // Twenty digits fit the schema pattern but not the store.
    expect(() => validateFileConfig(parsed((config) => (config.discord.chats = [{ id: OVER_INT64_ID }])))).toThrow(
      /exceeds the 64-bit range/,
    );
    expect(() => validateFileConfig(parsed((config) => (config.discord.admins = [OVER_INT64_ID])))).toThrow(
      /exceeds the 64-bit range/,
    );
    expect(() =>
      validateFileConfig(
        parsed(
          (config) => (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, ignored_user_ids: [OVER_INT64_ID] }]),
        ),
      ),
    ).toThrow(/exceeds the 64-bit range/);
    // The largest storable ID is accepted.
    expect(() =>
      validateFileConfig(parsed((config) => (config.discord.chats = [{ id: '9223372036854775807' }]))),
    ).not.toThrow();
  });

  test('a channel listed twice is refused, and an ID repeated inside a list is refused by the schema', () => {
    expect(() =>
      validateFileConfig(
        parsed((config) => (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID }, { id: TEST_DISCORD_CHANNEL_ID }])),
      ),
    ).toThrow(/Duplicate Discord channel ID/);
    expect(() =>
      validateFileConfig(parsed((config) => (config.discord.admins = [TEST_DISCORD_ADMIN_ID, TEST_DISCORD_ADMIN_ID]))),
    ).toThrow(/Invalid config/);
  });

  test('Discord chat entries refuse the Telegram-only fields', () => {
    for (const field of [
      { topic_ids: [1] },
      { proactive_reply: { enabled: true } },
      { decision_gate: { enabled: false } },
    ]) {
      expect(() =>
        validateFileConfig(parsed((config) => (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, ...field }]))),
      ).toThrow(/additional properties/);
    }
    // The section itself has no sticker, proactive-reply or gate settings either.
    for (const field of [
      { sticker_trigger_enabled: true },
      { proactive_reply: {} },
      { decision_gate: {} },
      { sticker_sets: [] },
    ]) {
      expect(() => validateFileConfig(parsed((config) => Object.assign(config.discord, field)))).toThrow(
        /additional properties/,
      );
    }
  });
});

describe('discord secrets', () => {
  test('a plaintext token is refused before the schema is consulted, and never echoed', () => {
    const plaintext = JSON.parse(testDiscordConfigJsonc('/tmp/discord-config')) as { discord: { token: unknown } };
    plaintext.discord.token = 'plain-discord-token-value';
    expect(plaintextSecrets(plaintext)).toEqual([{ path: ['discord', 'token'], value: 'plain-discord-token-value' }]);
    expect(() => validateFileConfig(plaintext)).toThrow(/plaintext secrets are not accepted.*discord\.token/);
  });

  test('a SecretRef token of every shape is accepted', () => {
    for (const token of [{ jar: 'discord' }, { env: 'DISCORD_BOT_TOKEN' }, { command: ['pass', 'discord'] }]) {
      expect(() => validateFileConfig(parsed((config) => (config.discord.token = token)))).not.toThrow();
    }
  });
});
