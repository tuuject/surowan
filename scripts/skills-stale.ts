import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Makes `skills sync` install the external skills that skills-lock.json pins.
 *
 * `skills sync` takes a git source as installed when the lock has an entry with the same source and ref and
 * the skill's folder exists; it does not compare the folder's content. After a pull that moves the lock to a
 * new ref, the folders of the old ref therefore stay. `--drop` removes the folders of external skills whose
 * commit in the lock differs from the commit recorded at the last sync, so the sync that follows downloads
 * them; `--record` writes the commits down after a sync. A checkout without a record drops every external
 * skill once.
 *
 * Skills copied from ./skills have no commit in the lock and are never touched: `skills add` replaces them.
 */

const SKILLS_DIR = join('.agents', 'skills');
const RECORD_FILE = '.synced-commits.json';
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface LockEntry {
  commit?: unknown;
  via?: unknown;
}

/** Commit per skill that `skills sync` installed from a git source, read from skills-lock.json text. */
export function lockedCommits(lockText: string): Record<string, string> {
  const lock = JSON.parse(lockText) as { skills?: Record<string, LockEntry> };
  const commits: Record<string, string> = {};
  for (const [name, entry] of Object.entries(lock.skills ?? {})) {
    if (SKILL_NAME.test(name) && entry.via !== undefined && typeof entry.commit === 'string') {
      commits[name] = entry.commit;
    }
  }
  return commits;
}

/** The record of an earlier sync; anything unreadable counts as no record. */
export function recordedCommits(recordText: string | undefined): Record<string, string> {
  if (recordText === undefined) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(recordText);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const commits: Record<string, string> = {};
    for (const [name, commit] of Object.entries(parsed)) {
      if (typeof commit === 'string') {
        commits[name] = commit;
      }
    }
    return commits;
  } catch {
    return {};
  }
}

/** Installed external skills whose folder was not synced at the commit the lock pins. */
export function staleSkills(
  locked: Record<string, string>,
  recorded: Record<string, string>,
  installed: (name: string) => boolean,
): string[] {
  return Object.keys(locked)
    .filter((name) => installed(name) && recorded[name] !== locked[name])
    .sort();
}

function readIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function run(root: string, mode: string): void {
  const skillsDir = join(root, SKILLS_DIR);
  const recordPath = join(skillsDir, RECORD_FILE);
  const lockText = readIfPresent(join(root, 'skills-lock.json'));
  const locked = lockText === undefined ? {} : lockedCommits(lockText);
  const installed = (name: string): boolean => existsSync(join(skillsDir, name));

  if (mode === '--drop') {
    const stale = staleSkills(locked, recordedCommits(readIfPresent(recordPath)), installed);
    for (const name of stale) {
      rmSync(join(skillsDir, name), { recursive: true, force: true });
    }
    if (stale.length > 0) {
      console.log(`skills-stale: removed ${stale.length} external skill(s) to sync again: ${stale.join(', ')}`);
    }
    return;
  }

  if (!existsSync(skillsDir)) {
    return;
  }
  const synced: Record<string, string> = {};
  for (const [name, commit] of Object.entries(locked)) {
    if (installed(name)) {
      synced[name] = commit;
    }
  }
  writeFileSync(recordPath, `${JSON.stringify(synced, null, 2)}\n`);
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== '--drop' && mode !== '--record') {
    console.error('usage: skills-stale.ts --drop | --record');
    process.exit(2);
  }
  run(resolve(import.meta.dirname, '..'), mode);
}
