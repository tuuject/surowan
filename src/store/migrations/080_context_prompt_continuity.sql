-- A changed system prompt no longer empties a Conversation Context, so the two
-- things its hash used to stand for get columns of their own.
--
-- `format_version` is the only remaining reason to discard a transcript that
-- still fits: a stored history this build can no longer replay. Existing rows
-- are already in format 1.
ALTER TABLE conversation_contexts ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1;

-- One Context now spans several prompts, so each run names the one it used.
-- NULL for runs from before this migration.
ALTER TABLE invocations ADD COLUMN system_prompt_hash TEXT;

-- Prompt texts by content. Runs share a row until the prompt changes, and a row
-- leaves with the last run that names it.
CREATE TABLE system_prompt_texts (
  hash TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
