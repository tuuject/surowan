/**
 * `pnpm run dev:seed`: the script validates every id it was given before it
 * touches the directory, so a bad `SUROWAN_DEV_DISCORD_CHANNEL_IDS` never
 * replaces a working `config.jsonc` (with `--force`) by one `loadConfig` rejects.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/seed-dev-data.ts', import.meta.url));
const WORKING = '{ "working": true }\n';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'surowan-seed-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function seed(channels: string) {
  const configPath = join(dir, 'config.jsonc');
  writeFileSync(configPath, WORKING);
  const result = spawnSync(process.execPath, [SCRIPT, '--dir', dir, '--force'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SUROWAN_DEV_CHAT_IDS: '-1001234567890',
      TELEGRAM_BOT_TOKEN: 'seed-test-telegram-token',
      DEEPSEEK_API_KEY: 'seed-test-deepseek-key',
      SUROWAN_DEV_DISCORD_CHANNEL_IDS: channels,
    },
  });
  return { result, configText: readFileSync(configPath, 'utf8') };
}

test('a Discord channel list the config would reject leaves the existing config alone', () => {
  const beyondTheStore = '9223372036854775808';
  const duplicate = '1122334455667788990';
  for (const channels of [beyondTheStore, `${duplicate},${duplicate}`, `1122334455667788991,${beyondTheStore}`]) {
    const { result, configText } = seed(channels);
    expect({ channels, code: result.status }).toEqual({ channels, code: 1 });
    expect(JSON.parse(result.stderr)).toMatchObject({ status: 'error', error: expect.stringContaining('Discord') });
    // The file was not rewritten with the invalid list on its way to failing.
    expect(configText).toBe(WORKING);
  }
}, 60_000);

test('a valid Discord channel list is written as strings and the result loads', () => {
  const channel = '9223372036854775807';
  const { result, configText } = seed(`1122334455667788990,${channel}`);

  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: 'ok',
    discord_chats: ['1122334455667788990', channel],
  });
  expect(configText).toContain(`"id": "${channel}"`);
});
