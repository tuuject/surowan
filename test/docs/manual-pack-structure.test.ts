import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { renderConfigFieldPages } from '../../scripts/docs/config-fields/index.ts';
import { isChildSegment, packManual } from '../../scripts/manual-prepare.ts';
import { DOC_INDEX_PATH, DOC_READ_MAX_BYTES } from '../../src/platform/doc-spaces.ts';
import { createManualPackFixture } from './manual-pack-helpers.ts';

const fixture = createManualPackFixture();
const tempRoot = fixture.tempRoot;
const markdownFiles = fixture.markdownFiles;
afterAll(fixture.cleanup);

test('the field reference is split so every page fits one document read', async () => {
  const outDir = await tempRoot();
  const packed = await packManual({ outDir });
  for (const language of ['en', 'zh'] as const) {
    const pages = renderConfigFieldPages(language);
    expect(pages.size).toBeGreaterThan(1);
    const index = pages.get('configuration/fields.md') ?? '';
    for (const [path, content] of pages) {
      expect(packed.documents, path).toContain(`${language}/${path}`);
      expect(Buffer.byteLength(content), path).toBeLessThanOrEqual(DOC_READ_MAX_BYTES);
      if (path !== 'configuration/fields.md') {
        // Reachable from the index the sidebar and the product knowledge point at.
        expect(index, path).toContain(`](${path.slice('configuration/'.length)})`);
      }
    }
  }
});

test('every relative markdown link stays inside its packed manual', async () => {
  const outDir = await tempRoot();
  await packManual({ outDir });
  for (const language of ['en', 'zh'] as const) {
    const localeOut = join(outDir, language);
    const root = resolve(localeOut);
    for (const path of await markdownFiles(localeOut)) {
      const text = await readFile(join(localeOut, path), 'utf8');
      for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1] ?? '';
        if (
          target.startsWith('http://') ||
          target.startsWith('https://') ||
          target.startsWith('mailto:') ||
          target.startsWith('#') ||
          !target.split('#')[0]?.endsWith('.md')
        ) {
          continue;
        }
        const resolved = resolve(root, dirname(path), target.split('#')[0] ?? '');
        expect(resolved.startsWith(`${root}${sep}`), `${language}/${path} -> ${target}`).toBe(true);
        await expect(access(resolved), `${language}/${path} -> ${target}`).resolves.toBeUndefined();
      }
    }
  }
});

test('re-packing removes documents that are no longer published', async () => {
  const outDir = await tempRoot();
  await packManual({ outDir });
  const stale = join(outDir, 'en', 'guides', 'removed.md');
  await mkdir(dirname(stale), { recursive: true });
  await writeFile(stale, '# Removed\n');
  await packManual({ outDir });
  await expect(access(stale)).rejects.toThrow();
  expect(await markdownFiles(outDir)).not.toContain('en/guides/removed.md');
});

test('navigation directory names must be single child segments', async () => {
  expect(isChildSegment('http')).toBe(true);
  for (const name of ['', '.', '..', 'a/b', 'a\\b']) {
    expect(isChildSegment(name), name).toBe(false);
  }
  const contentRoot = await tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify([{ type: 'dir', name: 'a/b', label: 'Broken' }]));
  await expect(packManual({ outDir: await tempRoot(), contentRoot })).rejects.toThrow(
    'must name a single child segment',
  );
});

test('frontmatter values are decoded as the YAML writer wrote them', async () => {
  const contentRoot = await tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify(['quoted', 'plain']));
  await writeFile(
    join(contentRoot, 'quoted.md'),
    '---\ntitle: "Quoted: title"\ndescription: "Path C:\\\\data and \\"quotes\\""\n---\n\n# Quoted\n',
  );
  await writeFile(
    join(contentRoot, 'plain.md'),
    '---\ntitle: Back\\slash\ndescription: Plain description\n---\n\n# Plain\n',
  );
  const outDir = await tempRoot();
  await packManual({ outDir, contentRoot });
  const index = await readFile(join(outDir, DOC_INDEX_PATH), 'utf8');
  expect(index).toContain('- [Quoted: title](quoted.md): Path C:\\data and "quotes"');
  // A plain scalar is already the value; only a JSON-quoted one is decoded.
  expect(index).toContain('- [Back\\slash](plain.md): Plain description');
});

test('unsupported navigation fails the pack instead of dropping pages', async () => {
  const contentRoot = await tempRoot('surowan-manual-content-');
  await writeFile(
    join(contentRoot, '_meta.json'),
    JSON.stringify(['index', { type: 'dir', name: 'developer', label: 'Developer' }]),
  );
  await writeFile(join(contentRoot, 'index.md'), '---\ntitle: Docs\ndescription: Docs\n---\n\n# Docs\n');
  await mkdir(join(contentRoot, 'developer', 'http'), { recursive: true });
  await writeFile(
    join(contentRoot, 'developer', '_meta.json'),
    JSON.stringify(['index', { type: 'dir', name: 'http', label: 'HTTP API' }]),
  );
  await writeFile(join(contentRoot, 'developer', 'index.md'), '---\ntitle: Dev\ndescription: Dev\n---\n\n# Dev\n');
  await writeFile(join(contentRoot, 'developer', 'http', '_meta.json'), JSON.stringify(['missing']));
  await expect(packManual({ outDir: await tempRoot(), contentRoot })).rejects.toThrow(
    'Manual page listed in navigation does not exist: developer/http/missing.md',
  );

  const noFrontmatter = await tempRoot('surowan-manual-content-');
  await writeFile(join(noFrontmatter, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(join(noFrontmatter, 'guide.md'), '# Guide\n');
  await expect(packManual({ outDir: await tempRoot(), contentRoot: noFrontmatter })).rejects.toThrow(
    'missing frontmatter',
  );

  const noNavigation = await tempRoot('surowan-manual-content-');
  await expect(packManual({ outDir: await tempRoot(), contentRoot: noNavigation })).rejects.toThrow(
    'Documentation navigation is missing or invalid',
  );
});
