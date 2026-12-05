import { afterAll, expect, test } from 'vitest';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { cleanupSchemaDirectories, openStore } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

const COLUMNS =
  'id, invocation_id, media_analysis_id, role, provider, model, attempt, state, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, cost, duration_ms, error_code, created_at, finished_at, tools_json, error_detail, request_json, response_json';

/** The `model_calls` table exactly as migration 034 left it, before `mouthpiece` existed. */
const VERSION_069_MODEL_CALLS = `
  CREATE TABLE model_calls_old (
    id INTEGER PRIMARY KEY,
    invocation_id INTEGER REFERENCES invocations(id) ON DELETE CASCADE,
    media_analysis_id INTEGER,
    role TEXT NOT NULL CHECK (role IN ('agent', 'vision_chat', 'vision_sticker', 'doctor', 'tool')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'success', 'error', 'outcome_unknown', 'blocked_budget')),
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    total_tokens INTEGER,
    cost REAL,
    duration_ms INTEGER,
    error_code TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    tools_json TEXT,
    error_detail TEXT,
    request_json TEXT,
    response_json TEXT
  ) STRICT;
  INSERT INTO model_calls_old (${COLUMNS}) SELECT ${COLUMNS} FROM model_calls;
  DROP TABLE model_calls;
  ALTER TABLE model_calls_old RENAME TO model_calls;
  CREATE INDEX model_calls_invocation_idx ON model_calls(invocation_id);
  DELETE FROM schema_migrations WHERE version = 70;
`;

const INSERT_ROLE =
  "INSERT INTO model_calls (role, provider, model, attempt, state, created_at) VALUES (?, 'agent', 'agent-model', 1, 'pending', '2026-01-02T00:00:00.000Z')";

/**
 * Migration 070 rebuilds `model_calls` to admit the `mouthpiece` role. A
 * rebuild can lose rows, columns, the invocation index or the cascade from
 * `invocations`, and the real runner applies it with foreign keys on. So the
 * upgrade starts from a version-069 table holding the seeded invocation calls
 * plus one standalone row of every other role, with every column in use.
 */
test('migration 070 admits the mouthpiece role and keeps every existing model call', async () => {
  const { store, loaded } = await openStore();
  const seed = seedAdminFixture(store);
  store.db.exec(`
    INSERT INTO model_calls (${COLUMNS}) VALUES
      (90011, NULL, 5, 'vision_chat', 'vision', 'vision-model', 1, 'error', NULL, NULL, NULL, NULL, NULL, NULL, 40,
       'vision_failed', '2026-01-01T00:00:03.000Z', '2026-01-01T00:00:03.040Z', NULL, 'upstream said no', NULL, NULL),
      (90012, NULL, 6, 'vision_sticker', 'vision', 'vision-model', 1, 'blocked_budget', NULL, NULL, NULL, NULL, NULL,
       NULL, NULL, NULL, '2026-01-01T00:00:04.000Z', NULL, NULL, NULL, NULL, NULL),
      (90013, NULL, NULL, 'doctor', 'agent', 'agent-model', 3, 'outcome_unknown', 9, 1, 2, 3, 15, 0.0125, 12, NULL,
       '2026-01-01T00:00:05.000Z', '2026-01-01T00:00:05.012Z', '[]', NULL, '{"request":true}', '{"response":true}'),
      (90014, NULL, NULL, 'tool', 'agent', 'agent-model', 1, 'pending', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
       '2026-01-01T00:00:06.000Z', NULL, '[]', NULL, NULL, NULL);
  `);
  store.db.exec(VERSION_069_MODEL_CALLS);
  // The version-069 constraint is the reason for the migration.
  expect(() => store.db.prepare(INSERT_ROLE).run('mouthpiece')).toThrow(/CHECK/);
  const before = store.db.prepare(`SELECT ${COLUMNS} FROM model_calls ORDER BY id`).all();
  const ofInvocation = store.db
    .prepare<[bigint], { id: bigint }>('SELECT id FROM model_calls WHERE invocation_id = ? ORDER BY id')
    .all(seed.invocationA);
  expect(before.length).toBeGreaterThan(4);
  expect(ofInvocation.length).toBeGreaterThan(0);
  store.close();

  const reopened = await SqliteStore.open(loaded.config);
  try {
    expect(reopened.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({
      version: 74n,
    });
    expect(reopened.db.prepare(`SELECT ${COLUMNS} FROM model_calls ORDER BY id`).all()).toEqual(before);
    expect(reopened.db.prepare("SELECT name FROM sqlite_master WHERE name = 'model_calls_new'").get()).toBeUndefined();
    expect(
      reopened.db
        .prepare("SELECT tbl_name FROM sqlite_master WHERE type = 'index' AND name = 'model_calls_invocation_idx'")
        .get(),
    ).toEqual({ tbl_name: 'model_calls' });
    expect(reopened.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    reopened.db.prepare(INSERT_ROLE).run('mouthpiece');
    expect(reopened.db.prepare("SELECT id, role, state FROM model_calls WHERE role = 'mouthpiece'").get()).toEqual({
      // The rebuilt table keeps allocating above the highest existing id.
      id: 90015n,
      role: 'mouthpiece',
      state: 'pending',
    });
    // The constraints were widened, not dropped.
    expect(() => reopened.db.prepare(INSERT_ROLE).run('ventriloquist')).toThrow(/CHECK/);
    expect(() =>
      reopened.db.exec(
        "INSERT INTO model_calls (role, provider, model, attempt, state, created_at) VALUES ('mouthpiece', 'a', 'm', 1, 'drafting', '2026-01-02')",
      ),
    ).toThrow(/CHECK/);

    // Calls of an invocation still disappear with it: the cascade survived the rebuild.
    expect(reopened.db.prepare('PRAGMA foreign_key_list(model_calls)').all()).toEqual([
      expect.objectContaining({ table: 'invocations', from: 'invocation_id', to: 'id', on_delete: 'CASCADE' }),
    ]);
    expect(
      reopened.db
        .prepare<[bigint], { id: bigint }>('SELECT id FROM model_calls WHERE invocation_id = ? ORDER BY id')
        .all(seed.invocationA),
    ).toEqual(ofInvocation);
  } finally {
    reopened.close();
  }
});
