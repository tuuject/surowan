import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { createManualPackFixture } from './manual-pack-helpers.ts';

const fixture = createManualPackFixture();
afterAll(fixture.cleanup);

test('a failed content-root build leaves the previous bundle intact', async () => {
  const outDir = await fixture.tempRoot();
  await writeFile(join(outDir, 'index.md'), '# Previous bundle\n');
  const contentRoot = await fixture.tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(join(contentRoot, 'guide.md'), '# Missing frontmatter\n');
  await expect(packManual({ outDir, contentRoot })).rejects.toThrow('missing frontmatter');
  expect(await readFile(join(outDir, 'index.md'), 'utf8')).toBe('# Previous bundle\n');
  await expect(access(join(outDir, 'guide.md'))).rejects.toThrow();
});

test('the generated-page override requires a single content root', async () => {
  const outDir = await fixture.tempRoot();
  await writeFile(join(outDir, 'index.md'), '# Previous bundle\n');
  await expect(packManual({ outDir, generatedPages: new Map() })).rejects.toThrow(
    'generatedPages requires contentRoot',
  );
  expect(await readFile(join(outDir, 'index.md'), 'utf8')).toBe('# Previous bundle\n');

  const contentRoot = await fixture.tempRoot('surowan-manual-content-');
  await writeFile(join(contentRoot, '_meta.json'), JSON.stringify(['guide']));
  await writeFile(join(contentRoot, 'guide.md'), '---\ntitle: Guide\ndescription: Guide\n---\n\n# Guide\n');
  const generatedOut = await fixture.tempRoot();
  const generated = new Map([['guide.md', '---\ntitle: Generated\ndescription: Generated\n---\n\n# Generated\n']]);
  await packManual({ outDir: generatedOut, contentRoot, generatedPages: generated });
  expect(await readFile(join(generatedOut, 'guide.md'), 'utf8')).toContain('# Generated');
});
