-- Mouthpiece drafts (`POST /api/mouthpiece/drafts`) are billed model calls that
-- belong to no Invocation. They get their own `model_calls` role instead of
-- borrowing `doctor`, so the audit can tell a diagnostic probe from a draft.
--
-- SQLite cannot alter a CHECK constraint in place, so the table is rebuilt the
-- way migration 034 did for `tool`. No other table references `model_calls`;
-- rows move 1:1 and the audit index returns. Only the call's metadata is ever
-- stored for this role: the owner's intent, the reference material and the
-- draft text are never written here.
CREATE TABLE model_calls_new (
  id INTEGER PRIMARY KEY,
  invocation_id INTEGER REFERENCES invocations(id) ON DELETE CASCADE,
  media_analysis_id INTEGER,
  role TEXT NOT NULL CHECK (role IN ('agent', 'vision_chat', 'vision_sticker', 'doctor', 'tool', 'mouthpiece')),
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

INSERT INTO model_calls_new
  (id, invocation_id, media_analysis_id, role, provider, model, attempt, state, input_tokens, output_tokens,
   cache_read_tokens, cache_write_tokens, total_tokens, cost, duration_ms, error_code, created_at, finished_at,
   tools_json, error_detail, request_json, response_json)
SELECT
  id, invocation_id, media_analysis_id, role, provider, model, attempt, state, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, total_tokens, cost, duration_ms, error_code, created_at, finished_at,
  tools_json, error_detail, request_json, response_json
FROM model_calls;

DROP TABLE model_calls;
ALTER TABLE model_calls_new RENAME TO model_calls;

CREATE INDEX model_calls_invocation_idx ON model_calls(invocation_id);
