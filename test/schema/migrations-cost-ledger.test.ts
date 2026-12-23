import { afterAll, expect, test } from 'vitest';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { cleanupSchemaDirectories, openStore } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

const COLUMNS =
  'id, source, source_ref, source_created_at, occurred_at, role, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, invocation_id, invocation_created_at, image_generation_id, chat_id, host_kind, host_chat_id, chat_type, chat_title, chat_username, message_thread_id';

/** The `cost_entries` table exactly as migration 075 left it, before zero-cost bookings existed. */
const VERSION_075_COST_ENTRIES = `
  CREATE TABLE cost_entries_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL CHECK (source IN ('model_call', 'decision', 'replay', 'image_attempt')),
    source_ref TEXT NOT NULL,
    source_created_at TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    role TEXT NOT NULL,
    provider TEXT,
    model TEXT NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    cost REAL NOT NULL CHECK (cost > 0),
    invocation_id INTEGER,
    invocation_created_at TEXT,
    image_generation_id TEXT,
    chat_id INTEGER,
    host_kind TEXT,
    host_chat_id INTEGER,
    chat_type TEXT,
    chat_title TEXT,
    chat_username TEXT,
    message_thread_id INTEGER
  ) STRICT;
  INSERT INTO cost_entries_old (${COLUMNS}) SELECT ${COLUMNS} FROM cost_entries;
  DROP TABLE cost_entries;
  ALTER TABLE cost_entries_old RENAME TO cost_entries;
  CREATE UNIQUE INDEX cost_entries_source_unique ON cost_entries(source, source_ref, source_created_at);
  CREATE INDEX cost_entries_occurred_idx ON cost_entries(occurred_at);
  DELETE FROM schema_migrations WHERE version = 76;
`;

const INSERT_ROW =
  "INSERT INTO cost_entries (source, source_ref, source_created_at, occurred_at, role, model, cost) VALUES ('model_call', ?, ?, ?, 'agent', 'free-model', ?)";

/**
 * Migration 076 rebuilds `cost_entries` to allow cost = 0 for free calls. The
 * rebuild must keep every booked row, both indexes, the AUTOINCREMENT counter
 * and the tightened new CHECK, and the real runner applies it with foreign
 * keys on.
 */
test('migration 076 keeps every ledger row and allows zero-cost bookings', async () => {
  const { store, loaded } = await openStore();
  seedAdminFixture(store);
  store.db.exec(VERSION_075_COST_ENTRIES);
  // The version-075 constraint is the reason for the migration.
  expect(() =>
    store.db.prepare(INSERT_ROW).run('zero-before', '2026-09-11T00:00:00.000Z', '2026-09-11T00:00:00.000Z', 0),
  ).toThrow(/CHECK/);
  // An upsert that conflicts and updates an existing row still advances the
  // AUTOINCREMENT counter past MAX(id); the rebuild must carry that mark over.
  const target = store.db
    .prepare(
      'SELECT source, source_ref, source_created_at, occurred_at, role, model, cost FROM cost_entries ORDER BY id DESC LIMIT 1',
    )
    .get() as {
    source: string;
    source_ref: string;
    source_created_at: string;
    occurred_at: string;
    role: string;
    model: string;
    cost: number;
  };
  store.db
    .prepare(
      `INSERT INTO cost_entries (source, source_ref, source_created_at, occurred_at, role, model, cost)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source, source_ref, source_created_at) DO UPDATE SET cost = excluded.cost`,
    )
    .run(
      target.source,
      target.source_ref,
      target.source_created_at,
      target.occurred_at,
      target.role,
      target.model,
      target.cost + 0.5,
    );
  const seq = store.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'cost_entries'").get() as {
    seq: bigint;
  };
  const maxId = store.db.prepare('SELECT MAX(id) AS id FROM cost_entries').get() as { id: bigint };
  expect(seq.seq).toBeGreaterThan(maxId.id);
  const before = store.db.prepare(`SELECT ${COLUMNS} FROM cost_entries ORDER BY id`).all();
  expect(before.length).toBeGreaterThan(0);
  store.close();

  const reopened = await SqliteStore.open(loaded.config);
  try {
    expect(reopened.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({
      version: 77n,
    });
    expect(reopened.db.prepare(`SELECT ${COLUMNS} FROM cost_entries ORDER BY id`).all()).toEqual(before);
    expect(reopened.db.prepare("SELECT name FROM sqlite_master WHERE name = 'cost_entries_new'").get()).toBeUndefined();
    expect(
      reopened.db
        .prepare(
          "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name LIKE 'cost_entries_%' ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: 'cost_entries_occurred_idx', tbl_name: 'cost_entries' },
      { name: 'cost_entries_source_unique', tbl_name: 'cost_entries' },
    ]);
    expect(reopened.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    expect(reopened.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'cost_entries'").get()).toEqual({
      seq: seq.seq,
    });
    // A zero-cost booking enters above the carried-over high-water mark, not just above MAX(id).
    reopened.db.prepare(INSERT_ROW).run('zero-after', '2026-09-11T00:00:01.000Z', '2026-09-11T00:00:01.000Z', 0);
    expect(reopened.db.prepare("SELECT id, cost FROM cost_entries WHERE source_ref = 'zero-after'").get()).toEqual({
      id: seq.seq + 1n,
      cost: 0,
    });
    // The key still makes a repeated booking idempotent.
    expect(() =>
      reopened.db.prepare(INSERT_ROW).run('zero-after', '2026-09-11T00:00:01.000Z', '2026-09-11T00:00:01.000Z', 0),
    ).toThrow(/UNIQUE/);
    // Negative costs remain rejected.
    expect(() =>
      reopened.db.prepare(INSERT_ROW).run('negative', '2026-09-11T00:00:02.000Z', '2026-09-11T00:00:02.000Z', -0.01),
    ).toThrow(/CHECK/);
  } finally {
    reopened.close();
  }
});
