-- @rebuild-tables
-- The permanent spending ledger also books free calls: a settled call with no
-- charge (cost = 0, for example an unpriced or free model) enters the ledger
-- when it reported at least one token. A failed call with no cost and no usage
-- still records nothing, and zero-cost calls from before this migration are
-- not backfilled.
--
-- SQLite cannot relax a CHECK constraint in place, so the table is rebuilt the
-- way migrations 070 and 073 did. Nothing references `cost_entries`; rows move
-- 1:1 and both indexes return. The AUTOINCREMENT high-water mark is carried
-- over too, so an id handed out before the rebuild (and since removed, or
-- advanced by an upsert that updated an existing row) is never reused.
CREATE TABLE cost_entries_new (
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
  cost REAL NOT NULL CHECK (cost >= 0),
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

INSERT INTO cost_entries_new
  (id, source, source_ref, source_created_at, occurred_at, role, provider, model, input_tokens, output_tokens,
   cache_read_tokens, cache_write_tokens, cost, invocation_id, invocation_created_at, image_generation_id, chat_id,
   host_kind, host_chat_id, chat_type, chat_title, chat_username, message_thread_id)
SELECT
  id, source, source_ref, source_created_at, occurred_at, role, provider, model, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, cost, invocation_id, invocation_created_at, image_generation_id, chat_id,
  host_kind, host_chat_id, chat_type, chat_title, chat_username, message_thread_id
FROM cost_entries;

DELETE FROM sqlite_sequence WHERE name = 'cost_entries_new';
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'cost_entries_new', seq FROM sqlite_sequence WHERE name = 'cost_entries';

DROP TABLE cost_entries;
ALTER TABLE cost_entries_new RENAME TO cost_entries;

CREATE UNIQUE INDEX cost_entries_source_unique ON cost_entries(source, source_ref, source_created_at);

CREATE INDEX cost_entries_occurred_idx ON cost_entries(occurred_at);
