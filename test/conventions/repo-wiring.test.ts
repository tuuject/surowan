/**
 * Cross-file wiring that only drifts when someone edits one side: published
 * migrations, deployment files, workflow secrets and the skills lock.
 */
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { REPO_ROOT, readRepoFile } from './shared.ts';

const MIGRATIONS_DIR = 'src/store/migrations';
const MANIFEST = 'test/conventions/migrations.sha256';

/** SHA-256 of a migration with line endings normalized, so a CRLF checkout hashes the same. */
function migrationHash(name: string): string {
  const text = readRepoFile(`${MIGRATIONS_DIR}/${name}`).replace(/\r\n/g, '\n');
  return createHash('sha256').update(text).digest('hex');
}

describe('migrations', () => {
  const files = readdirSync(join(REPO_ROOT, MIGRATIONS_DIR)).sort();

  test('migrations are numbered NNN_name.sql, unique and contiguous from 001', () => {
    expect(files.filter((name) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(name))).toEqual([]);
    expect(files.map((name) => Number(name.slice(0, 3)))).toEqual(files.map((_, index) => index + 1));
  });

  /**
   * A migration that already ran on a deployment is history: editing it forks
   * that database from a fresh one. Add a new migration instead, then append
   * its line (printed by the failure) to the manifest.
   */
  test('published migrations are never edited', () => {
    const recorded = new Map(
      readRepoFile(MANIFEST)
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
          const [hash = '', name = ''] = line.split(/\s+/);
          return [name, hash] as const;
        }),
    );
    const edited = files.filter((name) => recorded.has(name) && recorded.get(name) !== migrationHash(name));
    expect(edited, 'write a new migration instead of editing a published one').toEqual([]);
    const missing = files.filter((name) => !recorded.has(name)).map((name) => `${migrationHash(name)}  ${name}`);
    expect(missing, `append to ${MANIFEST}`).toEqual([]);
    expect(
      [...recorded.keys()].filter((name) => !files.includes(name)),
      'published migrations are never deleted',
    ).toEqual([]);
  });
});

describe('deployment', () => {
  test('only compose marks the process as supervised; the image cannot know it', () => {
    expect(readRepoFile('Dockerfile')).not.toMatch(/^\s*ENV\b.*PLASTICWAN_SUPERVISED/m);
    expect(readRepoFile('docker-compose.yml')).toMatch(/PLASTICWAN_SUPERVISED:\s*"1"/);
  });

  test("compose waits longer than the scheduler's shutdown grace", () => {
    const compose = /stop_grace_period:\s*(\d+)s/.exec(readRepoFile('docker-compose.yml'));
    const scheduler = /async stop\(graceMilliseconds = ([\d_]+)\)/.exec(
      readRepoFile('src/orchestration/scheduler/index.ts'),
    );
    expect(compose?.[1]).toBeDefined();
    expect(scheduler?.[1]).toBeDefined();
    expect(Number(compose?.[1]) * 1000).toBeGreaterThan(Number(scheduler?.[1]?.replaceAll('_', '')));
  });

  test('the deploy workflow receives exactly the secrets it declares, never inherit', () => {
    const deploy = readRepoFile('.github/workflows/deploy.yml');
    const declared = new Set(
      /workflow_call:[\s\S]*?secrets:\n((?:\s{6}\S[^\n]*\n|\s{8}[^\n]*\n)+)/
        .exec(deploy)?.[1]
        ?.match(/^\s{6}([A-Z_]+):/gm)
        ?.map((line) => line.trim().slice(0, -1)) ?? [],
    );
    const docker = readRepoFile('.github/workflows/docker.yml');
    const passed = new Set([...docker.matchAll(/^\s+(DEPLOY_[A-Z_]+):\s*\$\{\{\s*secrets\./gm)].map((m) => m[1]));
    expect(declared.size).toBeGreaterThan(0);
    expect([...passed].sort()).toEqual([...declared].sort());
    for (const workflow of readdirSync(join(REPO_ROOT, '.github/workflows'))) {
      expect(readRepoFile(`.github/workflows/${workflow}`), workflow).not.toMatch(/^\s*secrets:\s*inherit\b/m);
    }
  });
});

describe('modules and skills', () => {
  test('invocation-context.ts stays a leaf: only type-only imports of HostKind and ChatLanguage', () => {
    const imports = [...readRepoFile('src/platform/invocation-context.ts').matchAll(/^import\b[^;]*;/gm)].map(
      (m) => m[0],
    );
    expect(imports).toEqual([
      "import type { ChatLanguage } from './chat-language.ts';",
      "import type { HostKind } from './im-host/identity.ts';",
    ]);
  });

  test('every repository skill is pinned in skills-lock.json', () => {
    const lock = JSON.parse(readRepoFile('skills-lock.json')) as { skills: Record<string, { source: string }> };
    for (const name of readdirSync(join(REPO_ROOT, 'skills'))) {
      expect(lock.skills[name]?.source, name).toBe('./skills');
    }
  });
});
