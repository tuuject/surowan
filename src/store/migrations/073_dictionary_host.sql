-- @rebuild-tables
-- A group dictionary entry belongs to one chat of one host.
--
-- `chat_id` was the Telegram chat id with nothing beside it, which held while
-- Telegram was the only host that had dictionary chats. A second host hands out
-- ids of its own, and two hosts may hand out the same number, so the host now
-- lives in the row and every lookup carries it. Global entries have neither a
-- host nor a chat; existing group entries were all written for Telegram chats.
--
-- SQLite cannot change a CHECK in place, so the table is rebuilt. Nothing
-- references it; rows move 1:1 and both indexes return with the host before
-- the chat id, which is the order every group read supplies them in.

CREATE TABLE dictionary_entries_new (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'group')),
  host_kind TEXT,
  chat_id INTEGER,
  term TEXT NOT NULL CHECK (length(term) BETWEEN 1 AND 200),
  definition TEXT NOT NULL CHECK (length(definition) BETWEEN 1 AND 4000),
  aliases_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases_json)),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (scope = 'global' AND host_kind IS NULL AND chat_id IS NULL)
    OR (scope = 'group' AND host_kind IS NOT NULL AND chat_id IS NOT NULL)
  )
) STRICT;

INSERT INTO dictionary_entries_new
  (id, scope, host_kind, chat_id, term, definition, aliases_json, enabled, revision, created_at, updated_at)
SELECT
  id, scope, CASE WHEN scope = 'group' THEN 'telegram' END, chat_id, term, definition, aliases_json, enabled,
  revision, created_at, updated_at
FROM dictionary_entries;

DROP TABLE dictionary_entries;
ALTER TABLE dictionary_entries_new RENAME TO dictionary_entries;

CREATE INDEX dictionary_entries_scope_idx ON dictionary_entries(scope, host_kind, chat_id, id);
CREATE INDEX dictionary_entries_term_idx ON dictionary_entries(scope, host_kind, chat_id, term);
