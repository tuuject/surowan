import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { exampleNames } from '../../scripts/docs/prepare.ts';

export const MANUAL_EXAMPLE_PAGES = exampleNames.map(
  (name) => `examples/${name.endsWith('.md') ? name : `${name}.md`}`,
);

/** Temporary manual pack roots shared by the manual-pack suites. */
export function createManualPackFixture() {
  const directories: string[] = [];
  return {
    async tempRoot(prefix = 'surowan-manual-'): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), prefix));
      directories.push(root);
      return root;
    },
    async markdownFiles(root: string): Promise<readonly string[]> {
      return (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .sort();
    },
    async cleanup(): Promise<void> {
      await Promise.all(
        directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
      );
    },
  };
}
