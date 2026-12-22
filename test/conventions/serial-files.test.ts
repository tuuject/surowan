/**
 * The `serial` project's file list (`test/support/serial-files.ts`).
 *
 * A file is serialized only while it holds a resource another worker can see:
 * a port, a subprocess, a wall-clock deadline or worker-global state. The list
 * is a record of those exceptions, and it only ever shrinks — an entry stops
 * being valid the moment its hazard is fixed, so the fix removes the entry
 * instead of leaving it behind. This test is what keeps that true:
 *
 * - an entry that points at a file the suite does not run fails;
 * - an entry without a reason fails;
 * - an entry whose file no longer shows the hazard it was listed for fails.
 */
import { describe, expect, test } from 'vitest';
import { SERIAL_FILES } from '../support/serial-files.ts';
import { listFiles, readRepoFile } from './shared.ts';

/** Every file vitest's include globs run, as repo-relative POSIX paths. */
const TEST_FILES = new Set([
  ...listFiles('test', (name) => name.endsWith('.test.ts')),
  ...listFiles('apps/admin-next/src', (name) => name.endsWith('.test.ts')),
  ...listFiles('packages/image-service/test', (name) => name.endsWith('.test.ts')),
]);

/**
 * One of the cross-process hazards a serial file must show. `subprocess` and
 * `port` are the two OPT-7b inventoried; the others cover the worker-global
 * state that `pool: 'forks'` keeps inside a process but a file can still leak
 * to the next file in the same worker.
 */
const HAZARD_MARKERS: readonly RegExp[] = [
  /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(/,
  /\b(?:listen|reservePort|withPortRetry)\s*\(/,
  /\bperformance\.now\b|\bDate\.now\(\)\s*-|\btoBeLessThan\b/,
  /\b(?:process\.env|process\.chdir)\b|\bvi\.spyOn\(\s*globalThis\b/,
];

describe('serial project', () => {
  test('every serial entry points at a file the suite runs', () => {
    expect(SERIAL_FILES.filter((file) => !TEST_FILES.has(file.path)).map((file) => file.path)).toEqual([]);
  });

  test('every serial entry names the resource it holds', () => {
    expect(SERIAL_FILES.filter((file) => file.reason.trim().length < 20).map((file) => file.path)).toEqual([]);
  });

  test('every serial entry still shows a cross-process hazard', () => {
    const unjustified = SERIAL_FILES.filter((file) => {
      const source = readRepoFile(file.path);
      return !HAZARD_MARKERS.some((marker) => marker.test(source));
    }).map((file) => file.path);
    expect(unjustified, 'fix the conflict or remove the entry; the list only shrinks').toEqual([]);
  });
});
