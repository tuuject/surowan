import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { bundledManualSpace, FileSystemDocSpaces } from '../../src/adapters/local-monolith/doc-spaces.ts';
import { createDocumentTools } from '../../src/capabilities/document-tools.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { renderInvocationContext, testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'surowan-doc-language-'));
  directories.push(root);
  return root;
}

function resultText(result: AgentToolResult<unknown>): string {
  return result.content
    .filter((entry) => entry.type === 'text')
    .map((entry) => entry.text)
    .join('\n');
}

test('document tools resolve the manual partition from the Chat language', async () => {
  const directory = await tempRoot();
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  const loaded = await loadConfig(configPath);
  const configStore = await testConfigStore(loaded);
  const store = await SqliteStore.open(loaded.config);
  try {
    const ingestion = new TelegramIngestion(store, configStore, { id: 999 });
    const scheduler = new BucketScheduler(store, configStore, async () => ({ state: 'completed', reason: 'done' }));
    ingestion.ingest(
      {
        update_id: 1,
        message: {
          message_id: 10,
          date: 1_700_000_000,
          chat: { id: 123456789, type: 'private', first_name: 'Owner' },
          from: { id: 42, is_bot: false, first_name: 'Alice' },
          text: 'read the manual',
        },
      },
      new Date('2026-08-15T00:00:00.000Z'),
    );
    const [invocationId] = scheduler.processDue(new Date('2026-08-15T00:00:15.000Z'));
    if (invocationId === undefined) {
      throw new Error('Expected a due invocation');
    }
    const context = renderInvocationContext(store, loaded.config, invocationId, {
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
    });
    const root = await tempRoot();
    for (const [language, text] of [
      ['en', '# English manual\n'],
      ['zh', '# 中文手册\n'],
    ] as const) {
      await mkdir(join(root, language), { recursive: true });
      await writeFile(join(root, language, 'index.md'), text);
      await writeFile(join(root, language, 'page.md'), `${text.trim()} page\n`);
    }
    const spaces = await FileSystemDocSpaces.load([bundledManualSpace(root)]);
    const contextEn = { ...context, language: 'en-US' as const };
    const contextZh = { ...context, language: 'zh-TW' as const };
    const [listEn, readEn] = createDocumentTools({ store, spaces, context: contextEn });
    const [listZh, readZh] = createDocumentTools({ store, spaces, context: contextZh });
    expect(resultText(await listEn.execute('en-index', { space: 'manual' }))).toContain('# English manual');
    expect(resultText(await listZh.execute('zh-index', { space: 'manual' }))).toContain('# 中文手册');
    expect(resultText(await readEn.execute('en-page', { space: 'manual', path: 'page.md' }))).toContain(
      'English manual page',
    );
    expect(resultText(await readZh.execute('zh-page', { space: 'manual', path: 'page.md' }))).toContain(
      '中文手册 page',
    );

    const zhOnlyRoot = await tempRoot();
    await mkdir(join(zhOnlyRoot, 'zh'), { recursive: true });
    await writeFile(join(zhOnlyRoot, 'zh', 'index.md'), '# 中文手册\n');
    const zhOnly = await FileSystemDocSpaces.load([bundledManualSpace(zhOnlyRoot)]);
    const [listMissing] = createDocumentTools({ store, spaces: zhOnly, context: contextEn });
    const missingText = resultText(await listMissing.execute('en-list', {}));
    expect(missingText).toContain("available for this chat's language");
    expect(missingText).not.toContain('installed in this runtime');
  } finally {
    store.close();
  }
});
