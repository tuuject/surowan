/**
 * The `serial` project's file list (`test/support/serial-files.ts`).
 *
 * A file is serialized only while it holds a resource another worker can see.
 * The list is a record of those exceptions and it only ever shrinks. This test
 * keeps that true with a ceiling on the list's length: adding an entry means
 * raising `MAX_SERIAL_FILES` in the same change, so the addition is visible in
 * review; removing an entry means lowering it again.
 *
 * - an entry that points at a file the suite does not run fails;
 * - an entry without a reason fails;
 * - the list growing past `MAX_SERIAL_FILES` fails.
 */
import { describe, expect, test } from 'vitest';
import { SERIAL_FILES } from '../support/serial-files.ts';
import { listFiles } from './shared.ts';

/**
 * The most serial entries allowed. Raise it in the change that adds an entry
 * (with its reason in `test/support/serial-files.ts`); lower it when one is
 * removed. The list is currently empty.
 */
const MAX_SERIAL_FILES = 0;

/** Every file vitest's include globs run, as repo-relative POSIX paths. */
const TEST_FILES = new Set([
  ...listFiles('test', (name) => name.endsWith('.test.ts')),
  ...listFiles('apps/admin-next/src', (name) => name.endsWith('.test.ts')),
  ...listFiles('packages/image-service/test', (name) => name.endsWith('.test.ts')),
]);

describe('serial project', () => {
  test('every serial entry points at a file the suite runs', () => {
    expect(SERIAL_FILES.filter((file) => !TEST_FILES.has(file.path)).map((file) => file.path)).toEqual([]);
  });

  test('every serial entry names the resource it holds', () => {
    expect(SERIAL_FILES.filter((file) => file.reason.trim().length < 20).map((file) => file.path)).toEqual([]);
  });

  test('the serial list stays within its ceiling', () => {
    expect(
      SERIAL_FILES.length,
      'raise MAX_SERIAL_FILES in this file in the same change, or fix the conflict',
    ).toBeLessThanOrEqual(MAX_SERIAL_FILES);
  });
});
