/**
 * How the `discord` section sits next to the Telegram one: the participation
 * schema each host owns, each host's own batch timing and defaults, and the
 * configuration diff that carries both sections.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { diffConfig } from '../../src/platform/config/diff.ts';
import { configuredChats, hostIntakeSettings } from '../../src/platform/config/index.ts';
import { DISCORD_DEFAULTS, resolveBucketTiming } from '../../src/platform/config/resolve.ts';
import { validateFileConfig } from '../../src/platform/config/validate.ts';
import { type DiscordOnlyFixtureConfig, TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { testConfigJsonc, trackTempDirectory, writeTestConfig } from '../helpers.ts';
import { discordFixture, parsed, SECOND_CHANNEL_ID, writeVariant } from './discord-fixtures.ts';

const directories: string[] = [];

describe('participation schemas per host', () => {
  test('Discord owns `at_only` and rejects `ask_only`, globally and per Chat', () => {
    const accepted = validateFileConfig(
      parsed((config) => {
        config.discord.participation = { at_only: true, trigger_keywords: ['hey'] };
        config.discord.chats = [
          { id: TEST_DISCORD_CHANNEL_ID, participation: { at_only: false, attention_window_seconds: 60 } },
        ];
      }),
    );
    expect(accepted.fileConfig.discord?.participation).toEqual({ at_only: true, trigger_keywords: ['hey'] });
    expect(accepted.fileConfig.discord?.chats[0]?.participation).toEqual({
      at_only: false,
      attention_window_seconds: 60,
    });

    expect(() =>
      validateFileConfig(parsed((config) => (config.discord.participation = { ask_only: true } as never))),
    ).toThrow(/additional properties: ask_only/);
    expect(() =>
      validateFileConfig(
        parsed(
          (config) =>
            (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, participation: { ask_only: true } as never }]),
        ),
      ),
    ).toThrow(/additional properties: ask_only/);
  });

  test('Telegram keeps `ask_only` and rejects `at_only`, globally and per Chat', () => {
    const telegram = (edit: (section: Record<string, unknown>) => void) =>
      JSON.parse(testConfigJsonc('/tmp/discord-config', (config) => edit(config.telegram as never)));
    expect(() => validateFileConfig(telegram((section) => (section.participation = { ask_only: true })))).not.toThrow();
    expect(() => validateFileConfig(telegram((section) => (section.participation = { at_only: true })))).toThrow(
      /additional properties: at_only/,
    );
    expect(() =>
      validateFileConfig(telegram((section) => (section.chats = [{ id: -100123, participation: { at_only: true } }]))),
    ).toThrow(/additional properties: at_only/);
  });

  test('the shared schedule fields validate the same way on a Discord Chat', () => {
    expect(() =>
      validateFileConfig(
        parsed(
          (config) =>
            (config.discord.chats = [
              { id: TEST_DISCORD_CHANNEL_ID, participation: { active_windows: [{ start: '09:00', end: '09:00' }] } },
            ]),
        ),
      ),
    ).toThrow(/empty active window/);
  });
});

describe('discord section defaults and independence', () => {
  test('without the section the runtime still carries one: no token, no chats, the documented defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'surowan-discord-absent-'));
    trackTempDirectory(directories, directory);
    const configPath = join(directory, 'config.jsonc');
    await writeTestConfig(directory, configPath);
    const loaded = await loadConfig(configPath);
    expect(loaded.fileConfig.discord).toBeUndefined();
    expect(loaded.config.discord).toEqual({ ...DISCORD_DEFAULTS, chats: [] });
    expect(loaded.config.discord.token).toBeUndefined();
    expect(configuredChats(loaded.config, 'discord')).toEqual([]);
    expect(loaded.warnings).toEqual([]);
  });

  test('both sections configure side by side and share nothing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'surowan-discord-both-'));
    trackTempDirectory(directories, directory);
    const configPath = join(directory, 'config.jsonc');
    await writeTestConfig(
      directory,
      configPath,
      testConfigJsonc(directory, (config) => {
        config.telegram.bucket_window_seconds = 20;
        (config as unknown as { discord: unknown }).discord = {
          process_bot_messages: true,
          bucket_window_seconds: 40,
          bucket_max_seconds: 90,
          bucket_bump_seconds: 7,
          chats: [{ id: TEST_DISCORD_CHANNEL_ID }],
        };
      }),
    );
    const { config } = await loadConfig(configPath);
    expect(resolveBucketTiming(config, 'telegram')).toEqual({ windowSeconds: 20, maxSeconds: 20, bumpSeconds: 0 });
    expect(resolveBucketTiming(config, 'discord')).toEqual({ windowSeconds: 40, maxSeconds: 90, bumpSeconds: 7 });
    expect(hostIntakeSettings(config, 'telegram').process_bot_messages).toBe(false);
    expect(hostIntakeSettings(config, 'discord').process_bot_messages).toBe(true);
    // The Discord intake settings never borrow Telegram's section.
    const discord = hostIntakeSettings(config, 'discord');
    expect(discord.sticker_trigger_enabled).toBeUndefined();
    expect(discord.proactive_reply).toBeUndefined();
    expect(discord.decision_gate).toBeUndefined();
    expect(discord.bucketTiming).toEqual({ windowSeconds: 40, maxSeconds: 90, bumpSeconds: 7 });
    expect(hostIntakeSettings(config, 'telegram').bucketTiming).toEqual({
      windowSeconds: 20,
      maxSeconds: 20,
      bumpSeconds: 0,
    });
  });

  test('bucket_max_seconds below the window is refused, and names the Discord field', () => {
    expect(() =>
      validateFileConfig(
        parsed((config) => {
          config.discord.bucket_window_seconds = 30;
          config.discord.bucket_max_seconds = 20;
        }),
      ),
    ).toThrow('discord.bucket_max_seconds must be at least discord.bucket_window_seconds');
  });

  test('idle_grace_seconds must cover the Discord batch ceiling when Discord is configured', () => {
    const grace = (config: DiscordOnlyFixtureConfig, seconds: number) => {
      config.agent.context.idle_grace_seconds = seconds;
    };
    expect(() =>
      validateFileConfig(
        parsed((config) => {
          config.discord.bucket_window_seconds = 30;
          grace(config, 10);
        }),
      ),
    ).toThrow(/idle_grace_seconds must be 0 .* at least discord\.bucket_max_seconds/);
    expect(() =>
      validateFileConfig(
        parsed((config) => {
          config.discord.bucket_window_seconds = 30;
          grace(config, 30);
        }),
      ),
    ).not.toThrow();
  });

  test('a Discord-only file is not held to the Telegram default window it never configured', () => {
    const grace = (config: DiscordOnlyFixtureConfig, window: number, seconds: number) => {
      config.discord.bucket_window_seconds = window;
      config.agent.context.idle_grace_seconds = seconds;
    };
    // 5 is below Telegram's implicit 15-second window but covers Discord's own 5.
    expect(() => validateFileConfig(parsed((config) => grace(config, 5, 5)))).not.toThrow();
    // Discord's own ceiling still binds.
    expect(() => validateFileConfig(parsed((config) => grace(config, 20, 5)))).toThrow(
      /idle_grace_seconds must be 0 .* at least discord\.bucket_max_seconds/,
    );
  });

  test('a file with neither host section keeps the Telegram default window as its bound', () => {
    // A Playground-only deployment: no IM section at all. The base validated its
    // grace against the resolved Telegram default, and still does.
    const room = (seconds: number) => {
      const file = JSON.parse(
        testConfigJsonc('/tmp/discord-config', (config) => {
          config.agent.context.idle_grace_seconds = seconds;
        }),
      );
      delete file.telegram;
      return file;
    };
    expect(() => validateFileConfig(room(5))).toThrow(
      /idle_grace_seconds must be 0 .* at least telegram\.bucket_max_seconds/,
    );
    expect(() => validateFileConfig(room(15))).not.toThrow();
    expect(() => validateFileConfig(room(0))).not.toThrow();
  });

  test('a file without a discord section is not constrained by the Discord default window', () => {
    // A grace shorter than the default 15-second Discord window validated before
    // Discord existed and must keep validating while Discord is not configured.
    const legacy = JSON.parse(
      testConfigJsonc('/tmp/discord-config', (config) => {
        config.telegram.bucket_window_seconds = 5;
        config.agent.context.idle_grace_seconds = 10;
      }),
    );
    expect(() => validateFileConfig(legacy)).not.toThrow();
    // Declaring the section opts Discord into the same rule.
    legacy.discord = { process_bot_messages: false, bucket_window_seconds: 15, chats: [] };
    expect(() => validateFileConfig(legacy)).toThrow(/at least discord\.bucket_max_seconds/);
  });

  test('a Chat overriding the model must name an existing text model, as on Telegram', () => {
    expect(() =>
      validateFileConfig(
        parsed((config) => (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, provider: 'agent' }])),
      ),
    ).toThrow(/provider and model must both be set/);
    expect(() =>
      validateFileConfig(
        parsed(
          (config) =>
            (config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, provider: 'agent', model: 'no-such-model' }]),
        ),
      ),
    ).toThrow(/is absent from provider agent/);
  });
});

describe('discord edits in the configuration diff', () => {
  test('the Discord section is carried through a reload candidate with its prompt text', async () => {
    const { configPath } = await discordFixture();
    const loaded = await loadConfig(configPath);
    const diff = diffConfig(
      { file: loaded.fileConfig, raw: loaded.config },
      { file: structuredClone(loaded.fileConfig), raw: loaded.config },
    );
    expect(diff.changes).toEqual([]);
    expect(diff.candidate.file.discord?.chats[0]?.id).toBe(TEST_DISCORD_CHANNEL_ID);
    expect(diff.candidate.raw.discord.chats[0]).toMatchObject({ id: TEST_DISCORD_CHANNEL_ID, instructions: 'private' });
  });

  test('edits to the Discord section are reported under their own paths and never touch Telegram paths', async () => {
    const active = await discordFixture();
    const changedPath = await writeVariant(active.directory, 'changed.jsonc', (config) => {
      config.discord.bucket_window_seconds = 45;
      config.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID }, { id: SECOND_CHANNEL_ID }];
    });
    const activeLoaded = await loadConfig(active.configPath);
    const changedLoaded = await loadConfig(changedPath);
    const diff = diffConfig(
      { file: activeLoaded.fileConfig, raw: activeLoaded.config },
      { file: changedLoaded.fileConfig, raw: changedLoaded.config },
    );
    const paths = diff.changes.map((change) => change.path);
    // Each Chat is its own path: the variant adds a channel and drops the first one's prompt file.
    expect(paths).toEqual([
      'discord.bucket_window_seconds',
      `discord.chats[${TEST_DISCORD_CHANNEL_ID}].instructions_file`,
      `discord.chats[${SECOND_CHANNEL_ID}]`,
    ]);
    expect(paths.some((path) => path.startsWith('telegram'))).toBe(false);
    // All three are hot: the candidate adopts them.
    expect(diff.changes.every((change) => change.kind === 'hot')).toBe(true);
    expect(diff.candidate.file.discord?.bucket_window_seconds).toBe(45);
    expect(diff.candidate.raw.discord.chats.map((chat) => chat.id)).toEqual([
      TEST_DISCORD_CHANNEL_ID,
      SECOND_CHANNEL_ID,
    ]);
  });
});

test('the written file is plain JSONC with the section where the schema puts it', async () => {
  const { configPath } = await discordFixture();
  const text = await readFile(configPath, 'utf8');
  expect(text).toContain('"discord"');
  expect(text).not.toContain('"telegram"');
});
