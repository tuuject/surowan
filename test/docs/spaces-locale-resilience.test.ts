import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { bundledManualSpace, FileSystemDocSpaces } from '../../src/adapters/local-monolith/doc-spaces.ts';
import type { DocAccessContext } from '../../src/platform/doc-spaces.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'surowan-space-resilience-'));
  directories.push(root);
  return root;
}

async function writeLocale(
  root: string,
  language: 'en' | 'zh',
  pages: Readonly<Record<string, string>>,
  index = '# Manual\n',
): Promise<void> {
  const localeRoot = join(root, language);
  await mkdir(localeRoot, { recursive: true });
  await writeFile(join(localeRoot, 'index.md'), index);
  for (const [path, content] of Object.entries(pages)) {
    await mkdir(dirname(join(localeRoot, path)), { recursive: true });
    await writeFile(join(localeRoot, path), content);
  }
}

function access(language: DocAccessContext['language']): DocAccessContext {
  return { conversationId: 1n, internalChatId: 2n, language };
}

test('each locale reports its own document count and stays readable when the other is missing', async () => {
  const root = await tempRoot();
  await writeLocale(root, 'en', { 'a.md': '# A\n', 'b.md': '# B\n' });
  const spaces = await FileSystemDocSpaces.load([bundledManualSpace(root)]);
  expect(spaces.missing).toEqual(['manual:zh']);
  expect(await spaces.spaces(access('en-US'))).toMatchObject([{ id: 'manual', documents: 2 }]);
  expect(await spaces.spaces(access('zh-CN'))).toEqual([]);
  expect((await spaces.read(access('en-US'), 'manual', 'a.md')).text).toBe('# A\n');
  await expect(spaces.read(access('zh-CN'), 'manual', 'a.md')).rejects.toMatchObject({ code: 'unknown_space' });
});

test('a missing English partition leaves the Chinese pack usable and reports the absent locale', async () => {
  const root = await tempRoot();
  await writeLocale(root, 'zh', { 'guide.md': '# 指南\n' }, '# 中文手册\n');
  const spaces = await FileSystemDocSpaces.load([bundledManualSpace(root)]);
  expect(spaces.missing).toEqual(['manual:en']);
  expect(await spaces.spaces(access('zh-HK'))).toMatchObject([{ id: 'manual', documents: 1 }]);
  expect(await spaces.spaces(access('de'))).toEqual([]);
  expect((await spaces.index(access('zh-TW'), 'manual')).text).toBe('# 中文手册\n');
  await expect(spaces.index(access('en-US'), 'manual')).rejects.toThrow('available: none installed');
});

test('shared locale roots are loaded once and exposed for both locales', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'index.md'), '# Shared\n');
  await writeFile(join(root, 'page.md'), '# Page\n');
  const definition = {
    id: 'shared',
    title: 'Shared',
    description: 'Shared pack',
    root,
    localizedRoots: { en: root, zh: root },
  };
  const spaces = await FileSystemDocSpaces.load([definition]);
  expect(spaces.missing).toEqual([]);
  expect(await spaces.spaces(access('en-US'))).toEqual([
    { id: 'shared', title: 'Shared', description: 'Shared pack', documents: 1 },
  ]);
  expect(await spaces.spaces(access('zh-CN'))).toEqual([
    { id: 'shared', title: 'Shared', description: 'Shared pack', documents: 1 },
  ]);
});
