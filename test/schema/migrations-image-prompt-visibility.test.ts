import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { imageSchema } from '@surowan/image-service';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { writeTestConfig } from '../helpers.ts';
import { buildDatabaseBelow, cleanupSchemaDirectories, makeSchemaDirectory } from './fixtures.ts';

afterAll(cleanupSchemaDirectories);

const time = '2026-01-01T00:00:00.000Z';

test('migration 069 preserves existing prompts and defaults old and new rows to private', async () => {
  const directory = await makeSchemaDirectory();
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath);
  const loaded = await loadConfig(configPath);
  await mkdir(dirname(loaded.config.paths.database), { recursive: true });
  const legacy = await buildDatabaseBelow(loaded, 69);
  try {
    legacy
      .prepare('INSERT INTO image_prompts (id, name, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-prompt', '存量提示词', '柔和的水彩风格', time, time);
  } finally {
    legacy.close();
  }

  const store = await SqliteStore.open(loaded.config);
  try {
    expect(store.db.prepare('SELECT version FROM schema_migrations WHERE version = 69').get()).toEqual({
      version: 69n,
    });
    expect(store.orm.select().from(imageSchema.prompts).get()).toMatchObject({
      id: 'legacy-prompt',
      name: '存量提示词',
      body: '柔和的水彩风格',
      agentVisible: false,
    });
    store.orm
      .insert(imageSchema.prompts)
      .values({
        id: 'new-prompt',
        name: '新提示词',
        body: '灯塔与晚霞',
        createdAt: time,
        updatedAt: time,
      })
      .run();
    expect(store.db.prepare('SELECT id, agent_visible FROM image_prompts ORDER BY id').all()).toEqual([
      { id: 'legacy-prompt', agent_visible: 0n },
      { id: 'new-prompt', agent_visible: 0n },
    ]);
  } finally {
    store.close();
  }
});
