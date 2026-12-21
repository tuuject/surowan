import { eq, inArray, or } from 'drizzle-orm';
import { chatMigrations } from './schema/index.ts';
import type { BusinessStore } from './store.ts';

/** All predecessors and successors of a Telegram migration, including the supplied IDs. */
export function telegramChatIdentity(store: BusinessStore, telegramChatIds: readonly bigint[]): bigint[] {
  const ids = new Set(telegramChatIds);
  let frontier = [...ids];
  while (frontier.length > 0) {
    const migrations = store.orm
      .select({ oldChatId: chatMigrations.oldChatId, newChatId: chatMigrations.newChatId })
      .from(chatMigrations)
      .where(or(inArray(chatMigrations.oldChatId, frontier), inArray(chatMigrations.newChatId, frontier)))
      .all();
    frontier = [];
    for (const migration of migrations) {
      for (const id of [migration.oldChatId, migration.newChatId]) {
        if (!ids.has(id)) {
          ids.add(id);
          frontier.push(id);
        }
      }
    }
  }
  return [...ids];
}

/** Follows recorded Telegram migrations from a retired ID to the current live ID. */
export function liveTelegramChatId(store: BusinessStore, chatId: bigint): bigint {
  let current = chatId;
  const seen = new Set<string>([current.toString()]);
  while (true) {
    const migration = store.orm
      .select({ newChatId: chatMigrations.newChatId })
      .from(chatMigrations)
      .where(eq(chatMigrations.oldChatId, current))
      .get();
    if (migration === undefined) {
      return current;
    }
    const nextKey = migration.newChatId.toString();
    if (seen.has(nextKey)) {
      return current;
    }
    seen.add(nextKey);
    current = migration.newChatId;
  }
}
