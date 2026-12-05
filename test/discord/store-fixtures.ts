/**
 * A real SQLite store for the Discord tests: migrations applied, no transport.
 * Rows are written through the same schema the runtime uses.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { chats } from '../../src/store/schema/index.ts';
import { writeTestConfig } from '../helpers.ts';

export interface DiscordStoreFixture {
  readonly store: SqliteStore;
  readonly directory: string;
  /** Inserts a Discord Chat row and returns its internal id. */
  chat(channelId: bigint, title?: string): bigint;
  close(): Promise<void>;
}

const removeDirectory = (directory: string): Promise<void> =>
  rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

export async function openDiscordStore(): Promise<DiscordStoreFixture> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-discord-store-'));
  let store: SqliteStore | undefined;
  try {
    const configPath = join(directory, 'config.jsonc');
    await writeTestConfig(directory, configPath);
    const loaded = await loadConfig(configPath);
    store = await SqliteStore.open(loaded.config);
  } catch (error) {
    // A setup that fails hands the caller no cleanup handle, so it cleans up
    // itself, and never lets the cleanup hide the failure that caused it.
    await removeDirectory(directory).catch(() => undefined);
    throw error;
  }
  const opened = store;
  return {
    store: opened,
    directory,
    chat: (channelId, title) =>
      opened.orm
        .insert(chats)
        .values({
          hostKind: 'discord',
          hostChatId: channelId,
          canonicalChatId: channelId,
          type: 'group',
          title: title ?? null,
          updatedAt: new Date().toISOString(),
        })
        .returning({ id: chats.id })
        .get().id,
    close: async () => {
      try {
        opened.close();
      } finally {
        await removeDirectory(directory);
      }
    },
  };
}
