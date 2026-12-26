-- @rebuild-tables
-- An image asset now says who brought it in: `upload` is an administrator's
-- upload, `chat` a member's picture handed to a generation, `tool` a picture a
-- tool returned (avatar, web page, MCP), `generation` model output. Pictures
-- from chats and tools, generated ones handed back from a chat included, were
-- recorded as `upload` before.
--
-- SQLite cannot relax a CHECK constraint in place, so the table is rebuilt the
-- way migration 076 did. Nothing references `image_assets` with a foreign key;
-- rows move 1:1 and both indexes return.
CREATE TABLE image_assets_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  file_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('upload', 'chat', 'tool', 'generation')),
  generation_id TEXT,
  output_index INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  keywords TEXT NOT NULL DEFAULT '',
  agent_visible INTEGER NOT NULL DEFAULT 0
) STRICT;

-- The bridge names what it imports `输入图 media-<media id>` or `输入图 tool-<id>`.
-- An administrator may have renamed the asset since, so the names recorded in
-- the generations that used it count as well.
WITH names(id, name) AS (
  SELECT id, name FROM image_assets WHERE source = 'upload'
  UNION
  SELECT json_extract(input.value, '$.id'), json_extract(input.value, '$.name')
  FROM image_generations g, json_each(g.snapshot, '$.imageAssets') input
),
imports(id, media_id) AS (
  SELECT id, MAX(CASE WHEN name GLOB '输入图 media-[0-9]*' THEN CAST(substr(name, 11) AS INTEGER) END)
  FROM names
  WHERE name GLOB '输入图 media-[0-9]*' OR name GLOB '输入图 tool-?*'
  GROUP BY id
)
INSERT INTO image_assets_new
  (id, name, mime, width, height, bytes, sha256, file_name, description, category, source, generation_id,
   output_index, created_at, updated_at, deleted_at, keywords, agent_visible)
SELECT
  a.id, a.name, a.mime, a.width, a.height, a.bytes, a.sha256, a.file_name, a.description, a.category,
  CASE
    WHEN a.source <> 'upload' OR i.id IS NULL THEN a.source
    WHEN i.media_id IS NULL THEN 'tool'
    WHEN json_extract(m.telegram_json, '$.generated') = 1 THEN 'generation'
    ELSE 'chat'
  END,
  a.generation_id, a.output_index, a.created_at, a.updated_at, a.deleted_at, a.keywords, a.agent_visible
FROM image_assets a
LEFT JOIN imports i ON i.id = a.id
LEFT JOIN media m ON m.id = i.media_id;

DROP TABLE image_assets;
ALTER TABLE image_assets_new RENAME TO image_assets;

CREATE INDEX image_assets_deleted_idx ON image_assets(deleted_at);
CREATE INDEX image_assets_generation_idx ON image_assets(generation_id);
