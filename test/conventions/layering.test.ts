/**
 * src/ depends top-down. A module may import its own top-level directory or
 * any directory below it in LAYERS; an upward import is either moved or listed
 * in UPWARD_ALLOWED with the reason it stays.
 */
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { listFiles, REPO_ROOT, readRepoFile, toRepoPath } from './shared.ts';

/** Top-level entries of src/, highest first. Entries on one row are peers. */
const LAYERS: ReadonlyArray<readonly string[]> = [
  ['cli', 'tui', 'doctor'],
  ['adapters'],
  ['cli-options'],
  ['ingress'],
  ['image'],
  ['orchestration'],
  ['plugins'],
  ['capabilities'],
  ['context'],
  ['store'],
  ['platform', 'system-resources'],
];

/** `importing file -> imported top-level dir`, with the reason the upward edge stays. */
const UPWARD_ALLOWED: Readonly<Record<string, string>> = {
  'src/ingress/admin/account.ts -> adapters': 'offline admin-account command opens config and database itself',
  'src/ingress/admin/clients/cli.ts -> adapters': 'offline clients command opens config and database itself',
  'src/ingress/admin/clients/cli.ts -> cli-options': 'shares the parsed credential command type with cli.ts',
  'src/plugins/dictionary/admin.ts -> ingress': 'plugin admin routes reuse the audit query helpers',
  'src/plugins/alarm/admin.ts -> ingress': 'plugin admin routes reuse the audit query helpers',
  'src/platform/config/projection.ts -> store': 'config projection resolves host chat identity rows',
  'src/platform/invocation-policy.ts -> store': 'type-only Orm import for the policy reader',
};

const RANK = new Map<string, number>(LAYERS.flatMap((row, index) => row.map((name) => [name, index] as const)));
const SRC = join(REPO_ROOT, 'src');

function topLevel(absolute: string): string {
  const [first = '', second] = toRepoPath(absolute).slice('src/'.length).split('/');
  return second === undefined ? first.replace(/\.ts$/, '') : first;
}

test('every top-level src entry has a layer', () => {
  const entries = new Set(listFiles('src', () => true).map((file) => topLevel(join(REPO_ROOT, file))));
  const unranked = [...entries].filter((entry) => !RANK.has(entry) && entry !== 'manual');
  expect(unranked, 'add new top-level src entries to LAYERS').toEqual([]);
});

test('src imports only point down the layer list', () => {
  const upward: string[] = [];
  const used = new Set<string>();
  for (const file of listFiles('src')) {
    const absolute = join(REPO_ROOT, file);
    const from = topLevel(absolute);
    for (const match of readRepoFile(file).matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(absolute), match[1] ?? '');
      if (!target.startsWith(`${SRC}/`)) {
        continue;
      }
      const to = topLevel(target);
      const fromRank = RANK.get(from);
      const toRank = RANK.get(to);
      if (from === to || fromRank === undefined || toRank === undefined || toRank >= fromRank) {
        continue;
      }
      const edge = `${file} -> ${to}`;
      if (UPWARD_ALLOWED[edge] === undefined) {
        upward.push(edge);
      } else {
        used.add(edge);
      }
    }
  }
  expect(upward, 'move the import or the shared code down a layer').toEqual([]);
  expect(
    Object.keys(UPWARD_ALLOWED).filter((edge) => !used.has(edge)),
    'remove allowlist entries that no longer match',
  ).toEqual([]);
});
