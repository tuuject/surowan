-- The permanent spending ledger: one row per settled charge, copied from the
-- record that carried it in the same transaction that wrote its cost. Unlike
-- `model_calls` and `bucket_decisions`, which the online-retention sweep purges
-- together with their invocations and batches, ledger rows are never deleted,
-- so nothing here references another table: the invocation, image generation
-- and Chat columns are plain values, the Chat ones a snapshot taken when the
-- charge settled.
--
-- `source` names what was billed and `source_ref` its record: a `model_calls`
-- or `bucket_decisions` id, an `image_generation_attempts` id, or the replay
-- id of an invocation replay (which keeps no audit row). SQLite may hand a
-- purged integer id to a new row, so `source_created_at` (the record's own
-- creation time) completes the key. `invocation_created_at` serves the same
-- purpose for the invocation link: a reader treats the link as gone unless an
-- invocation with both the id and the creation time still exists.
-- Charges spent before this migration were never recorded.
CREATE TABLE cost_entries (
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

CREATE UNIQUE INDEX cost_entries_source_unique ON cost_entries(source, source_ref, source_created_at);

CREATE INDEX cost_entries_occurred_idx ON cost_entries(occurred_at);
