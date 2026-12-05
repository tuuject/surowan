import type { FileConfig } from '../../src/platform/config/index.ts';
import { type FixtureConfig, testConfigJsonc } from '../helpers.ts';

/**
 * A configuration for a deployment that runs Discord alone: `telegram` is
 * optional here, where `FixtureConfig` keeps it required for the many tests
 * that edit `config.telegram.chats` directly.
 */
export type DiscordOnlyFixtureConfig = Omit<FixtureConfig, 'telegram'> & {
  telegram?: FixtureConfig['telegram'];
  discord: NonNullable<FileConfig['discord']>;
};

/** A real-looking Snowflake above 2^53, so a test using it notices any float round trip. */
export const TEST_DISCORD_CHANNEL_ID = '1122334455667788990';
export const TEST_DISCORD_ADMIN_ID = '987654321098765432';

/**
 * `testConfigJsonc` for a Discord-only deployment: the Telegram section is gone
 * and a `discord` section with one channel takes its place. The token names a
 * keychain entry the test writes itself (`writeTestKeychain(directory, { discord })`).
 */
export function testDiscordConfigJsonc(
  directory: string,
  transform?: (config: DiscordOnlyFixtureConfig) => void,
): string {
  const config = JSON.parse(testConfigJsonc(directory)) as DiscordOnlyFixtureConfig;
  delete config.telegram;
  config.discord = {
    token: { jar: 'discord' },
    process_bot_messages: false,
    bucket_window_seconds: 15,
    admins: [TEST_DISCORD_ADMIN_ID],
    chats: [{ id: TEST_DISCORD_CHANNEL_ID, instructions_file: 'chat-instructions.md' }],
  };
  transform?.(config);
  return `${JSON.stringify(config, null, 2)}
`;
}

/**
 * Adds a `discord` section to a fixture that already has its `telegram` one, for
 * the tests that need both hosts in one deployment. The channel id is a real
 * Snowflake above 2^53; the token names a keychain entry nothing connects with.
 */
export function withDiscordSection(
  config: FixtureConfig,
  edit?: (section: NonNullable<DiscordOnlyFixtureConfig['discord']>) => void,
): void {
  const section: NonNullable<DiscordOnlyFixtureConfig['discord']> = {
    token: { jar: 'discord' },
    process_bot_messages: false,
    bucket_window_seconds: 15,
    admins: [TEST_DISCORD_ADMIN_ID],
    chats: [{ id: TEST_DISCORD_CHANNEL_ID, instructions_file: 'chat-instructions.md' }],
  };
  edit?.(section);
  (config as FixtureConfig & { discord?: typeof section }).discord = section;
}
