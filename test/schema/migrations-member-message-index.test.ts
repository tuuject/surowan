import { afterAll, expect, test } from 'vitest';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { writeTestConfig } from '../helpers.ts';
import { buildDatabaseBelow, cleanupSchemaDirectories, makeSchemaDirectory } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

/**
 * Migration 071 adds the sender index `search_member_messages` reads through.
 * The upgrade must keep every message and revision, and the index must exist
 * afterwards; a database that already has rows is the only interesting case.
 */
test('migration 071 adds the sender index without touching stored messages', async () => {
  const directory = await makeSchemaDirectory();
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath);
  const loaded = await loadConfig(configPath);
  const legacy = await buildDatabaseBelow(loaded, 71);
  legacy.exec(`
    INSERT INTO chats (id, host_kind, host_chat_id, canonical_chat_id, type, title, updated_at)
      VALUES (1, 'telegram', 123456789, 123456789, 'supergroup', 'Group', '2026-01-01T00:00:00.000Z');
    INSERT INTO senders (id, host_kind, host_sender_type, host_sender_id, display_name, is_bot, updated_at)
      VALUES (10, 'telegram', 'user', 777, 'Alice', 0, '2026-01-01T00:00:00.000Z');
    INSERT INTO conversations (id, chat_id, message_thread_id, created_at, updated_at)
      VALUES (100, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    INSERT INTO messages (id, conversation_id, chat_id, host_kind, message_no, visible, sent_by_bot, sent_at, received_at, current_revision_id)
      VALUES (1000, 100, 1, 'telegram', 5000, 1, 0, '2026-01-01T00:00:01.000Z', '2026-01-01T00:00:01.000Z', NULL),
             (1001, 100, 1, 'telegram', 5001, 1, 0, '2026-01-01T00:00:02.000Z', '2026-01-01T00:00:02.000Z', NULL);
    INSERT INTO message_revisions (id, message_id, revision_no, sender_id, kind, text, created_at, raw_fragment_json)
      VALUES (2000, 1000, 1, 10, 'text', 'one', '2026-01-01T00:00:01.000Z', '{}'),
             (2001, 1001, 1, 10, 'text', 'two', '2026-01-01T00:00:02.000Z', '{}');
    UPDATE messages SET current_revision_id = CASE id WHEN 1000 THEN 2000 WHEN 1001 THEN 2001 END;
  `);
  legacy.close();

  const store = await SqliteStore.open(loaded.config);
  try {
    expect(
      store.orm.get(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'message_revisions_sender_idx'`),
    ).toEqual({ name: 'message_revisions_sender_idx' });
    expect(store.orm.all(sql`SELECT id, text FROM message_revisions ORDER BY id`)).toEqual([
      { id: 2000n, text: 'one' },
      { id: 2001n, text: 'two' },
    ]);
    expect(store.orm.all(sql`SELECT id, current_revision_id FROM messages ORDER BY id`)).toEqual([
      { id: 1000n, current_revision_id: 2000n },
      { id: 1001n, current_revision_id: 2001n },
    ]);
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // The migration is recorded so a restart does not re-run it.
    expect(store.orm.get(sql`SELECT count(*) AS count FROM schema_migrations WHERE version = 71`)).toEqual({
      count: 1n,
    });
  } finally {
    store.close();
  }
});
