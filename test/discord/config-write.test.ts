/**
 * Writing the `discord` section into a configuration file that has none.
 *
 * The section's scalars have no schema defaults, so the first write below it
 * must create the section with the documented defaults, exactly as a Telegram
 * write does; otherwise `loadConfig` would reject the edited file and the panel
 * could never save a first token. A write that does not touch Discord must not
 * invent a section, and one section must never be created for the other.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { writeConfigEdits } from '../../src/adapters/local-monolith/config/file.ts';
import { secretEdit } from '../../src/platform/config/write.ts';
import { keychainPath, readKeychain } from '../../src/platform/keychain.ts';
import { testConfigJsonc, writeTestConfig } from '../helpers.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function telegramOnly() {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-dc-write-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  return { directory, configPath };
}

test('saving the first token creates the section with its defaults and the file still loads', async () => {
  const { configPath } = await telegramOnly();

  await writeConfigEdits(configPath, [{ path: ['discord', 'token'], value: { jar: 'discord-bot' } }]);

  const loaded = await loadConfig(configPath);
  expect(loaded.fileConfig.discord).toEqual({
    process_bot_messages: false,
    bucket_window_seconds: 15,
    token: { jar: 'discord-bot' },
    chats: [],
  });
  expect(loaded.config.discord.token).toEqual({ jar: 'discord-bot' });
  // The Telegram section is untouched.
  expect(loaded.config.telegram.chats.map((chat) => chat.id)).toEqual([123456789]);
});

test('adding a channel creates the section too, with the Snowflake kept as a string', async () => {
  const { configPath } = await telegramOnly();

  await writeConfigEdits(configPath, [{ path: ['discord', 'chats', 0], value: { id: '1122334455667788990' } }]);

  const text = await readFile(configPath, 'utf8');
  expect(text).toContain('"1122334455667788990"');
  expect((await loadConfig(configPath)).config.discord.chats.map((chat) => chat.id)).toEqual(['1122334455667788990']);
});

test('a write that does not touch Discord creates no Discord section', async () => {
  const { configPath } = await telegramOnly();

  await writeConfigEdits(configPath, [{ path: ['telegram', 'bucket_window_seconds'], value: 20 }]);

  expect(await readFile(configPath, 'utf8')).not.toContain('"discord"');
  expect((await loadConfig(configPath)).fileConfig.discord).toBeUndefined();
});

test('removing a value from a section that does not exist creates nothing', async () => {
  const { configPath } = await telegramOnly();

  // An undefined value deletes: there is nothing to delete, and no section may appear for it.
  await expect(writeConfigEdits(configPath, [{ path: ['discord', 'token'], value: undefined }])).rejects.toThrow();

  expect(await readFile(configPath, 'utf8')).not.toContain('"discord"');
});

test('an existing section is edited in place and its other fields survive', async () => {
  const { configPath } = await telegramOnly();
  await writeConfigEdits(configPath, [{ path: ['discord', 'token'], value: { jar: 'discord-bot' } }]);

  await writeConfigEdits(configPath, [{ path: ['discord', 'bucket_window_seconds'], value: 40 }]);

  const loaded = await loadConfig(configPath);
  expect(loaded.fileConfig.discord).toMatchObject({ bucket_window_seconds: 40, token: { jar: 'discord-bot' } });
});

test('a keychain entry named like an Object.prototype key is stored under that name, not dropped', async () => {
  const { configPath } = await telegramOnly();

  await writeConfigEdits(configPath, [secretEdit(['discord', 'token'], 'plain-secret', '__proto__')]);

  // The file names the entry, so the key jar must hold it: a reference to a lost entry could never connect.
  const jar = await readKeychain(keychainPath(configPath));
  expect(jar !== null && Object.hasOwn(jar, '__proto__')).toBe(true);
  expect(Object.getOwnPropertyDescriptor(jar, '__proto__')?.value).toMatchObject({ value: 'plain-secret' });
  expect((await loadConfig(configPath)).fileConfig.discord?.token).toEqual({ jar: '__proto__' });
});
