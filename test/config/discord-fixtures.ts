import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DiscordOnlyFixtureConfig, testDiscordConfigJsonc } from '../fixtures/discord-config.ts';
import { trackTempDirectory, writeTestConfig, writeTestKeychain } from '../helpers.ts';

/** Shared by the Discord configuration tests: temp deployments and the IDs they use. */

export const SECOND_CHANNEL_ID = '1122334455667788991';
export const IGNORED_USER_ID = '1234567890123456789';
/** 2^63: one past the largest ID the store can hold. */
export const OVER_INT64_ID = '9223372036854775808';

const directories: string[] = [];

/** A Discord-only deployment on disk: config, prompt files and a keychain with the `discord` entry. */
export async function discordFixture(transform?: (config: DiscordOnlyFixtureConfig) => void) {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-discord-config-'));
  trackTempDirectory(directories, directory);
  const configPath = join(directory, 'config.jsonc');
  const jsonc = testDiscordConfigJsonc(directory, transform);
  await writeTestConfig(directory, configPath, jsonc);
  await writeTestKeychain(directory, { discord: 'discord-secret' });
  return { directory, configPath, jsonc };
}

/**
 * A second version of the same deployment: the same directory, so only the
 * edited fields differ. Only the JSONC is written, with the mode the loader
 * demands; the prompt files and the keychain the deployment already has stay as
 * they are, so a test that edits one of them is not silently undone.
 */
export async function writeVariant(
  directory: string,
  name: string,
  transform: (config: DiscordOnlyFixtureConfig) => void,
): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, testDiscordConfigJsonc(directory, transform));
  if (process.platform !== 'win32') {
    await chmod(path, 0o600);
  }
  return path;
}

/** A parsed Discord-only file, as `validateFileConfig` takes it, with `edit` applied. */
export function parsed(edit?: (config: DiscordOnlyFixtureConfig) => void): unknown {
  return JSON.parse(testDiscordConfigJsonc('/tmp/discord-config', edit));
}
