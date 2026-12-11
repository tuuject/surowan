import { expect, test } from 'vitest';
import { readRepoFile } from './shared.ts';

interface Manifest {
  readonly dependencies?: Record<string, string>;
}

function manifest(path: string): Manifest {
  return JSON.parse(readRepoFile(path)) as Manifest;
}

test('the published server carries exactly the root and bundled-workspace runtime dependencies', () => {
  const root = manifest('package.json').dependencies ?? {};
  const expected = Object.fromEntries(Object.entries(root).filter(([name]) => !name.startsWith('@surowan/')));
  for (const name of Object.keys(root).filter((name) => name.startsWith('@surowan/'))) {
    const workspace = manifest(`packages/${name.slice('@surowan/'.length)}/package.json`);
    for (const [dependency, range] of Object.entries(workspace.dependencies ?? {})) {
      expect(expected[dependency] ?? range, `${dependency} has conflicting root/workspace ranges`).toBe(range);
      expected[dependency] = range;
    }
  }
  expect(manifest('packages/server/package.json').dependencies).toEqual(expected);
});
