/**
 * Test time has one base: derived from the clock (`Date.now()` ± offset) or a
 * fixed value whose meaning cannot change (an "already expired" row). A
 * literal date that is still in the future carries "not yet / still valid"
 * meaning that flips when the real clock passes it, and the test fails on its
 * own that day. This scan flags date literals later than today.
 */
import { expect, test } from 'vitest';
import { findLines, listFiles } from './shared.ts';

/** `file|literal` pairs that are safe, with the reason. */
const ALLOWED: Readonly<Record<string, string>> = {
  'test/group-memory/day.test.ts|2026-12-31': 'pure calendar arithmetic on a fixed input',
  'test/group-memory/day.test.ts|2027-01-01': 'pure calendar arithmetic on a fixed input',
  'test/playground/delivery-identity.test.ts|2027-06-01':
    'passed in as the purge clock, not compared with the real one',
  'test/invocations/cli.test.ts|2026-13-01': 'an invalid date the CLI must reject',
  'test/scene/retention.test.ts|2026-12-31': 'passed in as the purge clock, with rows seeded relative to it',
  'test/schema/migrations-admin-web-pairings.test.ts|2999-01-01': 'sentinel far-future expiry on a pending pairing',
  'test/replay/http.test.ts|2099-01-01': 'replay input echoed back, never scheduled against the clock',
  'test/cut/mcp-cutover/shared.ts|2099-01-01': 'sentinel far-future expiry on a seeded ref',
  'test/tasks/migration-fixtures.ts|2099-01-01': 'sentinel far-future expiry on a migrated row',
};

test('test fixtures do not use future calendar dates as "still valid"', () => {
  const today = new Date().toISOString().slice(0, 10);
  const files = [
    ...listFiles('test').filter((file) => !file.startsWith('test/conventions/')),
    ...listFiles('packages/image-service/test'),
    ...listFiles('apps/admin-next/e2e'),
  ];
  const offenders: string[] = [];
  for (const hit of findLines(files, /\b2\d{3}-[01]\d-[0-3]\d/)) {
    for (const match of hit.text.matchAll(/\b2\d{3}-[01]\d-[0-3]\d/g)) {
      const literal = match[0];
      // ISO dates compare correctly as strings.
      if (literal <= today || ALLOWED[`${hit.file}|${literal}`] !== undefined) {
        continue;
      }
      offenders.push(`${hit.file}:${hit.line}: ${literal}`);
    }
  }
  expect(offenders, 'derive future times from Date.now() instead').toEqual([]);
});
