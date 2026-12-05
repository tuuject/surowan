import { afterAll, expect, test } from 'vitest';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { writeTestConfig } from '../helpers.ts';
import { buildDatabaseBelow, cleanupSchemaDirectories, makeSchemaDirectory } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

/**
 * Migration 073 gives group dictionary entries the host they belong to. The
 * table is rebuilt because its CHECK has to change: before, a group entry named
 * a chat id and nothing else, so two hosts that happened to hand out the same
 * number would have shared one dictionary.
 */
test('migration 073 backfills existing group entries as Telegram and enforces the host in the CHECK', async () => {
  const directory = await makeSchemaDirectory();
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath);
  const loaded = await loadConfig(configPath);
  const legacy = await buildDatabaseBelow(loaded, 73);
  legacy.exec(`
    INSERT INTO dictionary_entries (id, scope, chat_id, term, definition, aliases_json, enabled, revision, created_at, updated_at)
      VALUES ('dic_${'a'.repeat(32)}', 'global', NULL, 'GG', 'good game', '["gg"]', 1, 3, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
             ('dic_${'b'.repeat(32)}', 'group', -100123, 'wuwu', 'a private joke', '[]', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
             ('dic_${'c'.repeat(32)}', 'group', 123456789, 'off', 'a disabled one', '["x","y"]', 0, 7, '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
  `);
  const before = legacy
    .prepare(
      'SELECT id, scope, chat_id, term, definition, aliases_json, enabled, revision, created_at, updated_at FROM dictionary_entries ORDER BY id',
    )
    .all();
  legacy.close();

  const store = await SqliteStore.open(loaded.config);
  try {
    // Every column survives; only the host is new, and it is set exactly where a chat id is.
    const rows = store.orm.all<Record<string, unknown>>(
      sql`SELECT id, scope, chat_id, term, definition, aliases_json, enabled, revision, created_at, updated_at
          FROM dictionary_entries ORDER BY id`,
    );
    expect(rows).toEqual(before);
    expect(store.orm.all(sql`SELECT id, host_kind FROM dictionary_entries ORDER BY id`)).toEqual([
      { id: `dic_${'a'.repeat(32)}`, host_kind: null },
      { id: `dic_${'b'.repeat(32)}`, host_kind: 'telegram' },
      { id: `dic_${'c'.repeat(32)}`, host_kind: 'telegram' },
    ]);

    // Both indexes lead with the scope and carry the host before the chat id.
    const columns = (index: string) =>
      store.orm
        .all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${index}) ORDER BY seqno`)
        .map((row) => row.name);
    expect(columns('dictionary_entries_scope_idx')).toEqual(['scope', 'host_kind', 'chat_id', 'id']);
    expect(columns('dictionary_entries_term_idx')).toEqual(['scope', 'host_kind', 'chat_id', 'term']);

    // The raw driver, so a refused row surfaces as SQLite's own `CHECK constraint failed`.
    const insertRow = store.db.prepare(
      `INSERT INTO dictionary_entries (id, scope, host_kind, chat_id, term, definition, aliases_json, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 't', 'd', '[]', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    );
    const insert = (id: string, scope: string, host: string | null, chat: bigint | null) =>
      insertRow.run(id, scope, host, chat);
    // The same number on two hosts is two different chats.
    insert(`dic_${'d'.repeat(32)}`, 'group', 'discord', 123456789n);
    insert(`dic_${'e'.repeat(32)}`, 'group', 'telegram', 123456789n);
    // A Snowflake above 2^53 round-trips as an integer.
    insert(`dic_${'f'.repeat(32)}`, 'group', 'discord', 1122334455667788990n);
    expect(store.orm.get(sql`SELECT chat_id FROM dictionary_entries WHERE id = ${`dic_${'f'.repeat(32)}`}`)).toEqual({
      chat_id: 1122334455667788990n,
    });

    // The CHECK: a global entry names neither a host nor a chat, a group entry names both.
    expect(() => insert(`dic_${'1'.repeat(32)}`, 'group', null, 5n)).toThrow(/CHECK constraint failed/);
    expect(() => insert(`dic_${'2'.repeat(32)}`, 'group', 'discord', null)).toThrow(/CHECK constraint failed/);
    expect(() => insert(`dic_${'3'.repeat(32)}`, 'global', 'discord', null)).toThrow(/CHECK constraint failed/);
    expect(() => insert(`dic_${'4'.repeat(32)}`, 'global', null, 5n)).toThrow(/CHECK constraint failed/);
    insert(`dic_${'5'.repeat(32)}`, 'global', null, null);

    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(store.orm.get(sql`SELECT count(*) AS count FROM schema_migrations WHERE version = 73`)).toEqual({
      count: 1n,
    });
  } finally {
    store.close();
  }
});
