/**
 * Participation rules compile per host from each host's own section: a Discord
 * channel's schedule, keywords and attention window come from `discord.*`, a
 * Telegram chat's from `telegram.*`, and neither host's global defaults reach
 * the other. (`at_only` itself is parsed but not yet compiled into a rule.)
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { ParticipationRegistry } from '../../src/store/participation.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';
import { cleanupDirectories, directories, GROUP_CHAT_ID } from './fixtures.ts';

afterAll(cleanupDirectories);

test('each host compiles its own schedule, keywords and attention window', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-participation-discord-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.telegram.participation = { trigger_keywords: ['tg-global'], attention_window_seconds: 120 };
      config.telegram.chats = [
        {
          id: GROUP_CHAT_ID,
          participation: { trigger_keywords: ['tg-chat'], active_windows: [{ start: '09:00', end: '12:00' }] },
        },
      ];
      config.discord = {
        process_bot_messages: false,
        bucket_window_seconds: 15,
        participation: { trigger_keywords: ['dc-global'], attention_window_seconds: 600 },
        chats: [
          {
            id: TEST_DISCORD_CHANNEL_ID,
            timezone: 'Asia/Tokyo',
            participation: { trigger_keywords: ['dc-chat'], active_windows: [{ start: '20:00', end: '23:00' }] },
          },
          { id: '1122334455667788991' },
        ],
      };
    }),
  );
  const loaded = await loadConfig(configPath);
  const configStore = await testConfigStore(loaded);
  const store = await SqliteStore.open(loaded.config);
  try {
    const registry = new ParticipationRegistry(configStore);
    const telegram = registry.ruleFor(
      store.orm,
      { hostKind: 'telegram', hostChatId: BigInt(GROUP_CHAT_ID) },
      'supergroup',
    );
    expect(telegram).toMatchObject({ keywords: ['tg-global', 'tg-chat'], windowSeconds: 120, timezone: 'UTC' });
    expect(telegram?.windows).toHaveLength(1);

    const discord = registry.ruleFor(
      store.orm,
      { hostKind: 'discord', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) },
      'group',
    );
    // Discord's own global keywords and window length, its own channel entry and timezone.
    expect(discord).toMatchObject({ keywords: ['dc-global', 'dc-chat'], windowSeconds: 600, timezone: 'Asia/Tokyo' });
    expect(discord?.windows).toHaveLength(1);

    // A channel that inherits the section's global participation gets Discord's, never Telegram's.
    const inherited = registry.ruleFor(store.orm, { hostKind: 'discord', hostChatId: 1122334455667788991n }, 'group');
    expect(inherited).toMatchObject({ keywords: ['dc-global'], windowSeconds: 600 });

    // A channel the file does not list has no rule, whatever the other host lists.
    expect(
      registry.ruleFor(store.orm, { hostKind: 'discord', hostChatId: BigInt(-GROUP_CHAT_ID) }, 'group'),
    ).toBeUndefined();
    expect(
      registry.ruleFor(store.orm, { hostKind: 'telegram', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) }, 'supergroup'),
    ).toBeUndefined();
  } finally {
    store.close();
  }
});
