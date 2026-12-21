import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { renderGeneratedPages } from '../scripts/docs/generated-pages.ts';
import { exampleNames, exampleSource } from '../scripts/docs/prepare.ts';
import { manualContentRoots, packManual } from '../scripts/manual-prepare.ts';
import { bundledManualSpace, FileSystemDocSpaces } from '../src/adapters/local-monolith/doc-spaces.ts';
import { DOC_INDEX_PATH } from '../src/platform/doc-spaces.ts';
import { PRODUCT_KNOWLEDGE_EN, PRODUCT_KNOWLEDGE_ZH } from '../src/platform/product-knowledge.ts';
import { createManualPackFixture, MANUAL_EXAMPLE_PAGES as examplePages } from './docs/manual-pack-helpers.ts';

const fixture = createManualPackFixture();
const tempRoot = fixture.tempRoot;
const markdownFiles = fixture.markdownFiles;
afterAll(fixture.cleanup);

test('packs both manuals into the runtime resource layout', async () => {
  const outDir = await tempRoot();
  const result = await packManual({ outDir });
  const allDocuments: string[] = [];
  for (const language of ['en', 'zh'] as const) {
    const contentRoot = manualContentRoots[language];
    const generated = renderGeneratedPages(language);
    const sources = (await markdownFiles(contentRoot)).filter((path) => path !== 'index.md');
    const pages = [...new Set([...sources, ...generated.keys()])].sort();
    const expected = [...pages, ...examplePages].sort();
    expect([...(result.locales[language] ?? [])].sort()).toEqual(expected);
    allDocuments.push(...expected.map((path) => `${language}/${path}`));

    const localeOut = join(outDir, language);
    const packed = await markdownFiles(localeOut);
    expect(packed).toEqual([...expected, DOC_INDEX_PATH].sort());
    for (const path of expected) {
      const text = await readFile(join(localeOut, path), 'utf8');
      expect(text.length, path).toBeGreaterThan(0);
      // `__DOCS_BASE__/` only resolves on the published site; nothing in the pack may keep it.
      expect(text, path).not.toContain('__DOCS_BASE__');
    }
    for (const path of pages) {
      const text = await readFile(join(localeOut, path), 'utf8');
      const source = generated.get(path) ?? (await readFile(join(contentRoot, path), 'utf8'));
      if (!source.includes('__DOCS_BASE__')) {
        expect(text, path).toBe(source);
        continue;
      }
      // Only the public links and image captions change: every other line is the source verbatim.
      const sourceLines = source.split('\n');
      const packedLines = text.split('\n');
      expect(packedLines, path).toHaveLength(sourceLines.length);
      packedLines.forEach((line, index) => {
        if (!sourceLines[index]?.includes('__DOCS_BASE__') && !sourceLines[index]?.includes('![')) {
          expect(line, `${path}:${index + 1}`).toBe(sourceLines[index]);
        }
      });
    }
    for (const name of exampleNames) {
      const text = await readFile(join(localeOut, 'examples', name.endsWith('.md') ? name : `${name}.md`), 'utf8');
      expect(text.startsWith(`# ${name}\n`)).toBe(true);
      expect(text, name).toContain((await readFile(exampleSource(name), 'utf8')).trimEnd());
    }
    // Navigation metadata is build input; only documents reach the runtime tree.
    expect(packed.some((path) => path.endsWith('_meta.json'))).toBe(false);

    const index = await readFile(join(localeOut, DOC_INDEX_PATH), 'utf8');
    if (language === 'en') {
      expect(index.startsWith('# Surowan User Manual\n')).toBe(true);
      expect(index).toContain(`ships with the running version: ${expected.length} pages`);
      // Nested navigation (`developer/http/`) is a sub-section emitted where its parent
      // `_meta.json` lists it, not after the last direct page.
      expect(index.indexOf('### HTTP API')).toBeGreaterThan(index.indexOf('(developer/index.md)'));
      expect(index.indexOf('### HTTP API')).toBeLessThan(index.indexOf('(developer/mcp-server.md)'));
      // Guide section headers title the pages after them, in sidebar order.
      const headings = ['### Get started', '### Features', '### Operations'].map((heading) => index.indexOf(heading));
      expect(headings.every((position) => position > index.indexOf('## User manual'))).toBe(true);
      expect(headings).toEqual([...headings].sort((a, b) => a - b));
      expect(index.indexOf('(guides/installation.md)')).toBeGreaterThan(headings[0] ?? -1);
      expect(index.indexOf('(guides/installation.md)')).toBeLessThan(headings[1] ?? -1);
      expect(index.indexOf('(guides/models.md)')).toBeGreaterThan(headings[1] ?? -1);
      expect(index.indexOf('(guides/troubleshooting.md)')).toBeGreaterThan(headings[2] ?? -1);
      expect(index).toContain('## Example files');
    } else {
      expect(index.startsWith('# Surowan 用户手册\n')).toBe(true);
      expect(index).toContain(`共 ${expected.length} 页`);
      const headings = ['### 起步', '### 功能与特性', '### 运营与维护'].map((heading) => index.indexOf(heading));
      expect(headings.every((position) => position > index.indexOf('## 用户手册'))).toBe(true);
      expect(headings).toEqual([...headings].sort((a, b) => a - b));
      expect(index).toContain('## 示例文件');
      expect(index).toContain('最小配置示例');
      expect(index).toContain('(examples/config.minimal.example.jsonc.md)');
      const example = await readFile(join(localeOut, 'examples', 'config.minimal.example.jsonc.md'), 'utf8');
      expect(example).toContain('文档站提供');
    }
    for (const path of expected) {
      expect(index.split(`](${path})`), path).toHaveLength(2);
    }
  }
  expect([...result.documents].sort()).toEqual(allDocuments.sort());
});

test('generated pages are packed from the registry, not only from the sidebar', async () => {
  async function fixture(listed: boolean): Promise<string> {
    const contentRoot = await tempRoot('surowan-manual-content-');
    await writeFile(
      join(contentRoot, '_meta.json'),
      JSON.stringify(['index', 'guide', { type: 'dir', name: 'developer', label: 'Developer' }]),
    );
    await writeFile(join(contentRoot, 'index.md'), '---\ntitle: Docs\ndescription: Docs\n---\n\n# Docs\n');
    await writeFile(join(contentRoot, 'guide.md'), '---\ntitle: Guide\ndescription: Guide page\n---\n\n# Guide\n');
    await mkdir(join(contentRoot, 'developer'), { recursive: true });
    await writeFile(
      join(contentRoot, 'developer', '_meta.json'),
      JSON.stringify(listed ? ['index', 'endpoints'] : ['index']),
    );
    await writeFile(join(contentRoot, 'developer', 'index.md'), '---\ntitle: Dev\ndescription: Dev\n---\n\n# Dev\n');
    return contentRoot;
  }
  const generatedPages = new Map([
    ['developer/endpoints.md', '---\ntitle: Endpoints\ndescription: HTTP endpoints\n---\n\n# Endpoints\n'],
  ]);
  const page = 'developer/endpoints.md';

  // Listed by navigation: packed once, at its navigation position.
  const listedOutDir = await tempRoot();
  const listed = await packManual({ outDir: listedOutDir, contentRoot: await fixture(true), generatedPages });
  expect(listed.documents).toContain(page);
  expect(await readFile(join(listedOutDir, page), 'utf8')).toContain('# Endpoints');
  const listedIndex = await readFile(join(listedOutDir, DOC_INDEX_PATH), 'utf8');
  expect(listedIndex.split(`](${page})`)).toHaveLength(2);
  expect(listedIndex).not.toContain('## Other pages');

  // Not listed by navigation: still packed, exactly once, in Other pages.
  const unlistedOutDir = await tempRoot();
  const unlisted = await packManual({ outDir: unlistedOutDir, contentRoot: await fixture(false), generatedPages });
  expect(unlisted.documents).toContain(page);
  const unlistedIndex = await readFile(join(unlistedOutDir, DOC_INDEX_PATH), 'utf8');
  expect(unlistedIndex.split(`](${page})`)).toHaveLength(2);
  expect(unlistedIndex.indexOf('## Other pages')).toBeGreaterThan(unlistedIndex.indexOf('(developer/index.md)'));
});

test('public download links point at the packed examples or lose their link', async () => {
  const contentRoot = await tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(
    join(contentRoot, 'guide.md'),
    [
      '---',
      'title: Guide',
      'description: Guide page',
      '---',
      '',
      '# Guide',
      '',
      '[Compose 模板](__DOCS_BASE__/examples/docker-compose.yml)',
      '[配置示例](__DOCS_BASE__/examples/config.example.jsonc)',
      '[人格 Prompt 示例](__DOCS_BASE__/examples/system-prompt.example.md)',
      '[索引](__DOCS_BASE__/llms.txt)',
      '![一次性码表单](__DOCS_BASE__/screenshots/installation/sign-in-one-time-code.zh-CN.light.png)',
      '![带标题的截图](__DOCS_BASE__/screenshots/installation/sign-in-one-time-code.zh-CN.light.png "标题")',
      '![相对路径截图](../../screenshots/relative.png "title")',
      '![](empty-alt.png)',
      '',
    ].join('\n'),
  );
  const outDir = await tempRoot();
  await packManual({ outDir, contentRoot });
  const packed = await readFile(join(outDir, 'guide.md'), 'utf8');
  expect(packed).toContain('[Compose 模板](examples/docker-compose.yml.md)');
  expect(packed).toContain('[配置示例](examples/config.example.jsonc.md)');
  expect(packed).toContain('[人格 Prompt 示例](examples/system-prompt.example.md)');
  // The runtime cannot serve llms.txt or the JSON Schema; the label stays as plain text.
  expect(packed).toContain('索引');
  expect(packed).not.toContain('](__DOCS_BASE__/llms.txt)');
  // The offline manual has no images, so every inline image becomes its caption,
  // including one with a link title and one with a relative destination.
  expect(packed).toContain('(Screenshot: 一次性码表单)');
  expect(packed).toContain('(Screenshot: 带标题的截图)');
  expect(packed).toContain('(Screenshot: 相对路径截图)');
  expect(packed).toContain('(Screenshot)');
  expect(packed).not.toContain('__DOCS_BASE__');

  const broken = await tempRoot('surowan-manual-content-');
  await writeFile(join(broken, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(
    join(broken, 'guide.md'),
    '---\ntitle: Guide\ndescription: Guide page\n---\n\n<a href="__DOCS_BASE__/llms.txt">llms</a>\n',
  );
  await expect(packManual({ outDir: await tempRoot(), contentRoot: broken })).rejects.toThrow(
    'public-resource reference the pack cannot rewrite: guide.md',
  );
});

test('image syntax inside code samples stays verbatim', async () => {
  const contentRoot = await tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(
    join(contentRoot, 'guide.md'),
    [
      '---',
      'title: Guide',
      'description: Guide page',
      '---',
      '',
      '# Guide',
      '',
      '真实截图：![截图说明](__DOCS_BASE__/screenshots/admin/navigation.en.light.png)',
      '',
      '行内代码 `![截图说明](screenshots/local.png)` 是语法示例。',
      '',
      '```md',
      '![截图说明](screenshots/local.png)',
      '```',
      '',
      '半开围栏也按原文保留：',
      '',
      '~~~~',
      '![截图说明](screenshots/local.png)',
      '~~~',
      '~~~~',
      '',
      '````md',
      '```',
      '![截图说明](screenshots/local.png)',
      '```',
      '````',
      '',
    ].join('\n'),
  );
  const outDir = await tempRoot();
  await packManual({ outDir, contentRoot });
  const packed = await readFile(join(outDir, 'guide.md'), 'utf8');
  // A real image is still replaced by its caption...
  expect(packed).toContain('真实截图：(Screenshot: 截图说明)');
  // ...but a code sample that explains the syntax keeps it, so the reader can copy it.
  expect(packed).toContain('行内代码 `![截图说明](screenshots/local.png)` 是语法示例。');
  // Four code samples: the inline span, a fenced block, a tilde block and a
  // four-backtick block that contains a three-backtick one.
  expect(packed.split('![截图说明](screenshots/local.png)')).toHaveLength(5);
  expect(packed).not.toContain('__DOCS_BASE__');
});

test('the packed manual is readable through the document spaces contract in both languages', async () => {
  const outDir = await tempRoot();
  const result = await packManual({ outDir });
  const spaces = await FileSystemDocSpaces.load([bundledManualSpace(outDir)]);
  const access = { conversationId: 1n, internalChatId: 2n, language: 'en-US' } as const;
  const chineseAccess = { ...access, language: 'zh-CN' } as const;
  const traditionalAccess = { ...access, language: 'zh-HK' } as const;
  expect(spaces.missing).toEqual([]);

  const [manual] = await spaces.spaces(access);
  expect(manual?.id).toBe('manual');
  expect(manual?.title).toBe('Surowan User Manual');
  expect(manual?.documents).toBe(result.locales.en?.length);

  const index = await spaces.index(access, 'manual');
  expect(index.path).toBe(DOC_INDEX_PATH);
  expect(index.text.startsWith('# Surowan User Manual\n')).toBe(true);

  const installation = await spaces.read(access, 'manual', 'guides/installation.md');
  expect(installation.text).toBe(await readFile(join(outDir, 'en', 'guides/installation.md'), 'utf8'));
  expect(installation.truncated).toBe(false);
  expect(installation.text).toContain('# Install and sign in');

  // zh-* reads the Chinese pack; zh-HK and zh-TW also map to it.
  for (const zhAccess of [chineseAccess, traditionalAccess, { ...access, language: 'zh-TW' } as const]) {
    const zhInstallation = await spaces.read(zhAccess, 'manual', 'guides/installation.md');
    expect(zhInstallation.text).toBe(await readFile(join(outDir, 'zh', 'guides/installation.md'), 'utf8'));
    expect(zhInstallation.text).toContain('# 安装与首次登录');
    expect((await spaces.index(zhAccess, 'manual')).text.startsWith('# Surowan 用户手册\n')).toBe(true);
  }
  // A non-Chinese language other than en-US still reads the English pack.
  expect((await spaces.read({ ...access, language: 'de' }, 'manual', 'guides/installation.md')).text).toContain(
    '# Install and sign in',
  );

  // A relative link in the manual resolves against the page that contains it.
  const express = await spaces.read(access, 'manual', './http/index.md', 'developer/index.md');
  expect(express.path).toBe('developer/http/index.md');
  expect(express.text).toContain('# HTTP API conventions');

  // Links with a heading fragment, copied verbatim from a page, read the whole target page.
  const withFragment = await spaces.read(access, 'manual', 'developer/http/index.md#http-api-conventions');
  expect(withFragment.path).toBe('developer/http/index.md');
  expect(withFragment.text).toContain('# HTTP API conventions');

  const example = await spaces.read(access, 'manual', '../examples/config.example.jsonc.md', 'guides/installation.md');
  expect(example.truncated).toBe(false);
  expect(example.text).toContain('```jsonc');
  const zhExample = await spaces.read(chineseAccess, 'manual', 'examples/config.example.jsonc.md');
  expect(zhExample.text).toContain('文档站提供');
});

test('baked product routes resolve to readable manual pages in both languages', async () => {
  const outDir = await tempRoot();
  const packed = await packManual({ outDir });
  const spaces = await FileSystemDocSpaces.load([bundledManualSpace(outDir)]);
  for (const [language, access, productKnowledge] of [
    ['en', { conversationId: 1n, internalChatId: 2n, language: 'en-US' }, PRODUCT_KNOWLEDGE_EN],
    ['zh', { conversationId: 1n, internalChatId: 2n, language: 'zh-CN' }, PRODUCT_KNOWLEDGE_ZH],
  ] as const) {
    const paths = new Set([...productKnowledge.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? ''));
    expect(paths.size).toBeGreaterThan(0);
    for (const path of paths) {
      const document = await spaces.read(access, 'manual', path);
      expect(packed.documents, path).toContain(`${language}/${document.path}`);
      expect(document.truncated, path).toBe(false);
    }
    // Discord is a platform of its own: its setup and commands are lookup targets, not a Telegram footnote.
    expect(paths).toContain('configuration/discord.md');
    expect(paths).toContain('developer/discord-commands.md');
    expect(paths).toContain('guides/chats.md');
  }
});
