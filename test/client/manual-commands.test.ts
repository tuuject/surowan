/**
 * Every `surowan-client` command the manual shows, run against a real server.
 *
 * The commands are read out of the pages themselves, so a manual line that no
 * longer works fails here rather than only for whoever copies it. Lines that
 * name a placeholder instead of a value (`<…>`, `$SECRET_KEY`, `pwp_…`, a real
 * public panel URL) are skipped: they cannot be answered by a fixture, and the
 * behaviours they stand for are covered by the other client suites.
 *
 * Two refusals count as "the command works": an id the fixture does not have
 * (`not_found`, which proves the route resolved through the catalog) and a manual
 * page this fixture does not pack. An unknown *route* is still a failure.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { REPO_ROOT } from '../conventions/shared.ts';
import {
  CLIENT_E2E_REQUIRED,
  type ClientHarness,
  clientHarness,
  goAvailable,
  installClientHooks,
  loginWithKey,
} from './surowan-client-harness.ts';

installClientHooks();

const go = goAvailable();
const PAGES = [
  'apps/docs/content/zh/docs/developer/client-cli.md',
  'apps/docs/content/zh/docs/developer/replay.md',
  'apps/docs/content/zh/docs/developer/http/audit.md',
  'apps/docs/content/en/docs/developer/client-cli.md',
  'apps/docs/content/en/docs/developer/replay.md',
  'apps/docs/content/en/docs/developer/http/audit.md',
] as const;

/**
 * A line that stands for a value the fixture cannot supply. A command
 * substitution is skipped too: it reads a file that does not exist here, and the
 * body shape it builds is covered by the client's own tests.
 */
const PLACEHOLDER = /<[^\s>]*>|\$[A-Z_]+|\$\(|pwp_…|panel\.example\.com|\[flags\]/u;

/** One shell-like split that keeps a quoted value intact. */
export function splitCommand(command: string): readonly string[] {
  const words: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  for (const character of command) {
    if (quote === undefined && (character === '"' || character === "'")) {
      quote = character;
      continue;
    }
    if (character === quote) {
      quote = undefined;
      continue;
    }
    if (quote === undefined && /\s/u.test(character)) {
      if (current !== '') {
        words.push(current);
        current = '';
      }
      continue;
    }
    current += character;
  }
  if (current !== '') {
    words.push(current);
  }
  return words;
}

/** The `surowan-client` commands in the page's bash blocks, in order. */
export function manualCommands(page: string): readonly string[] {
  const commands: string[] = [];
  let fenced = false;
  let pending = '';
  for (const line of page.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) {
      continue;
    }
    // A trailing backslash continues the command on the next line.
    const text = line
      .trim()
      .replace(/^\$ /u, '')
      .replace(/\s+#.*$/u, '')
      .trim();
    if (text.endsWith('\\')) {
      pending = `${pending}${text.slice(0, -1)} `;
      continue;
    }
    const command = `${pending}${text}`.trim();
    pending = '';
    if (command === '' || !command.startsWith('surowan-client ') || PLACEHOLDER.test(command)) {
      continue;
    }
    commands.push(command);
  }
  return commands;
}

const commands = PAGES.flatMap((page) => manualCommands(readFileSync(resolve(REPO_ROOT, page), 'utf8')));

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('the manual client commands', { timeout: 300_000 }, () => {
  let harness: ClientHarness | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    harness = await clientHarness();
    home = await harness.home();
    await loginWithKey(harness, home, harness.allKey);
  }, 300_000);

  test('every page documents commands that were extracted', () => {
    // A regex change that stopped matching would silently leave a page
    // unverified, so the extraction itself is pinned.
    for (const page of PAGES) {
      const extracted = manualCommands(readFileSync(resolve(REPO_ROOT, page), 'utf8'));
      expect(extracted.length, page).toBeGreaterThan(0);
    }
    const joined = commands.join('\n');
    for (const expected of ['version', 'auth init', 'auth status', 'doctor', 'help search', 'docs read', 'exec']) {
      expect(joined, expected).toContain(expected);
    }
  });

  test.each(commands.map((command, index) => [index, command] as const))(
    'command #%i runs: %s',
    async (_index, command) => {
      if (harness === undefined || home === undefined) {
        throw new Error('the fixture did not start');
      }
      // Each case starts from the same saved API key, so a command in the page
      // that logs out or re-pairs cannot change what the next one sees.
      await loginWithKey(harness, home, harness.allKey);
      const args = splitCommand(command.slice('surowan-client '.length).trim());
      const result = await harness.run(home, args);
      // A row or a manual page this fixture does not have proves the command
      // parsed, resolved the credential and reached the route; nothing else does.
      const notInFixture =
        result.stderr.includes('Unknown document id') || result.stderr.includes('"error":"not_found"');
      expect(result.code === 0 || notInFixture, `${command}\n${result.stdout}\n${result.stderr}`).toBe(true);
      if (notInFixture) {
        return;
      }
      expect(result.stderr, command).toBe('');
      expect(result.stdout.trim().length, command).toBeGreaterThan(0);
      expect(result.stdout, command).not.toContain('pwk_');
    },
  );
});
