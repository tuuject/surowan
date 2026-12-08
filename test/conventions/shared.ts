/**
 * Helpers for the convention tests: repository rules that used to live only as
 * prose in AGENTS.md. Each test scans source text, so every exception is an
 * allowlist entry with the reason it stays; a new violation fails with the
 * file and line, not with a reviewer's memory of the rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const REPO_ROOT = join(import.meta.dirname, '..', '..');

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', 'styled-system']);

/** Repo-relative POSIX paths of every file below `dir` whose name passes `keep`, sorted. */
export function listFiles(dir: string, keep: (name: string) => boolean = (name) => name.endsWith('.ts')): string[] {
  const found: string[] = [];
  const walk = (absolute: string): void => {
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name)) {
        continue;
      }
      const path = join(absolute, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (keep(entry.name)) {
        found.push(toRepoPath(path));
      }
    }
  };
  walk(join(REPO_ROOT, dir));
  return found.sort();
}

export function toRepoPath(absolute: string): string {
  return relative(REPO_ROOT, absolute).split(sep).join('/');
}

export function readRepoFile(path: string): string {
  return readFileSync(join(REPO_ROOT, path), 'utf8');
}

export interface LineHit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Every line of `files` matching `pattern`, skipping `//` and `*` comment lines. */
export function findLines(files: readonly string[], pattern: RegExp): LineHit[] {
  const hits: LineHit[] = [];
  for (const file of files) {
    const lines = readRepoFile(file).split('\n');
    lines.forEach((text, index) => {
      const trimmed = text.trimStart();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
        return;
      }
      if (pattern.test(text)) {
        hits.push({ file, line: index + 1, text: text.trim() });
      }
    });
  }
  return hits;
}

export function formatHits(hits: readonly LineHit[]): string {
  return hits.map((hit) => `${hit.file}:${hit.line}: ${hit.text}`).join('\n');
}
