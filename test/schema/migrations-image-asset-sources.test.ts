import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { writeTestConfig } from '../helpers.ts';
import { cleanupSchemaDirectories, makeSchemaDirectory } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'store', 'migrations');
const NOW = '2026-01-01T00:00:00.000Z';

const COLUMNS =
  'id, name, mime, width, height, bytes, sha256, file_name, description, category, generation_id, output_index, created_at, updated_at, deleted_at, keywords, agent_visible';

/**
 * 079 tells members' pictures, tool pictures and generated pictures handed back
 * from a chat apart from the panel's own uploads; all of them were `upload`.
 */
test('migration 079 recovers the source of assets the image bridge imported', async () => {
  const directory = await makeSchemaDirectory();
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath);
  const loaded = await loadConfig(configPath);
  await mkdir(dirname(loaded.config.paths.database), { recursive: true });

  const legacy = new Database(loaded.config.paths.database);
  legacy.defaultSafeIntegers(true);
  legacy.pragma('foreign_keys = ON');
  for (const name of (await readdir(MIGRATIONS))
    .filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file) && Number(file.slice(0, 3)) < 79)
    .sort()) {
    const sql = await readFile(join(MIGRATIONS, name), 'utf8');
    const rebuilds = /^--\s*@rebuild-tables\s*$/m.test(sql);
    legacy.pragma(`foreign_keys = ${rebuilds ? 'OFF' : 'ON'}`);
    legacy.exec(sql);
    legacy
      .prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)')
      .run(Number(name.slice(0, 3)), NOW);
  }
  legacy.pragma('foreign_keys = ON');

  legacy.exec(`
    INSERT INTO chats (id, host_kind, host_chat_id, canonical_chat_id, type, updated_at)
      VALUES (1, 'telegram', 100, 100, 'private', '${NOW}');
    INSERT INTO conversations (id, chat_id, created_at, updated_at) VALUES (1, 1, '${NOW}', '${NOW}');
  `);
  const seedMedia = (id: number, telegramJson: string) => {
    legacy.exec(`
      INSERT INTO messages (id, conversation_id, chat_id, host_kind, message_no, sent_at, received_at)
        VALUES (${id}, 1, 1, 'telegram', ${id}, '${NOW}', '${NOW}');
      INSERT INTO message_revisions (id, message_id, revision_no, kind, created_at, raw_fragment_json)
        VALUES (${id}, ${id}, 1, 'photo', '${NOW}', '{}');
      INSERT INTO media (id, revision_id, kind, file_id, file_unique_id, telegram_json, host_kind)
        VALUES (${id}, ${id}, 'photo', 'f${id}', 'u${id}', '${telegramJson}', 'telegram');
    `);
  };
  seedMedia(5, '{"width":8}');
  seedMedia(6, '{"sent":true,"generated":true}');

  const insert = legacy.prepare(
    `INSERT INTO image_assets (id, name, mime, width, height, bytes, sha256, file_name, source, generation_id,
       output_index, keywords, agent_visible, created_at, updated_at, deleted_at)
     VALUES (?, ?, 'image/png', 4, 5, 12, 'x', 'a.png', ?, ?, ?, ?, ?, '${NOW}', '${NOW}', ?)`,
  );
  insert.run('panel', '自设三视图.png', 'upload', null, null, '自设', 1, null);
  insert.run('member', '输入图 media-5', 'upload', null, null, '', 0, null);
  insert.run('bot', '输入图 media-6', 'upload', null, null, '', 0, null);
  // Its chat message is gone; the name still says a chat handed it over.
  insert.run('expired', '输入图 media-7', 'upload', null, null, '', 0, NOW);
  insert.run('tool', '输入图 tool-f00d', 'upload', null, null, '', 0, null);
  insert.run('output', 'GPT Image 1 输出 1', 'generation', 'gen-1', 0, '', 0, null);
  // Renamed since: only the snapshots of the generations that used them remember.
  insert.run('member-renamed', '群友的猫', 'upload', null, null, '猫', 1, null);
  insert.run('bot-renamed', '夜景', 'upload', null, null, '', 0, null);
  // A panel upload stays one after a generation used it.
  insert.run('panel-used', '水彩.webp', 'upload', null, null, '', 0, null);
  const snapshot = {
    imageAssets: [
      { id: 'member-renamed', name: '输入图 media-5' },
      { id: 'bot-renamed', name: '输入图 media-6' },
      { id: 'panel-used', name: '水彩.webp' },
      { id: 'output', name: 'GPT Image 1 输出 1' },
    ],
  };
  const generation = legacy.prepare(
    `INSERT INTO image_generations (id, status, source, actor_kind, actor_id, actor_name, snapshot, config_version, created_at)
     VALUES (?, 'succeeded', 'agent', 'agent', 'agent:1', 'agent', ?, 'v', '${NOW}')`,
  );
  generation.run('gen-1', JSON.stringify(snapshot));
  generation.run('gen-2', JSON.stringify({ imageAssets: [{ id: 'member-renamed', name: '群友的猫' }] }));
  const before = legacy.prepare(`SELECT ${COLUMNS} FROM image_assets ORDER BY id`).all();
  legacy.close();

  const store = await SqliteStore.open(loaded.config);
  try {
    expect(
      Object.fromEntries(
        store.db
          .prepare<[], { id: string; source: string }>('SELECT id, source FROM image_assets')
          .all()
          .map((row) => [row.id, row.source]),
      ),
    ).toEqual({
      panel: 'upload',
      'panel-used': 'upload',
      member: 'chat',
      'member-renamed': 'chat',
      expired: 'chat',
      bot: 'generation',
      'bot-renamed': 'generation',
      tool: 'tool',
      output: 'generation',
    });
    // Everything but the source moves over untouched, and both indexes return.
    expect(store.db.prepare(`SELECT ${COLUMNS} FROM image_assets ORDER BY id`).all()).toEqual(before);
    expect(
      store.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'image_assets' AND name LIKE 'image_%' ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: 'image_assets_deleted_idx' }, { name: 'image_assets_generation_idx' }]);
    expect(store.db.prepare("SELECT name FROM sqlite_master WHERE name = 'image_assets_new'").get()).toBeUndefined();
    expect(() => store.db.exec("UPDATE image_assets SET source = 'elsewhere' WHERE id = 'panel'")).toThrow(/CHECK/);
  } finally {
    store.close();
  }
});
