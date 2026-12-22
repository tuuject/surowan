/**
 * Cross-process hazards for file-level parallelism.
 *
 * Under `pool: 'forks'` every worker is its own process, so `process.env`,
 * console spies, fake timers and module state stay inside one worker. What is
 * genuinely shared is ports, the filesystem and CPU time. The port hazard is
 * the one pattern that races another worker for the same number: bind an
 * ephemeral port, release it, then hand the number to a server that binds it
 * later. `test/support/port.ts` is the single place that does this, and its
 * `withPortRetry` retries the one failure that collision causes (its behaviour
 * is covered by `test/support/port.test.ts`). A second `freePort`-style helper
 * duplicates the window without the retry, so it fails here.
 */
import { expect, test } from 'vitest';
import { findLines, formatHits, listFiles, readRepoFile } from './shared.ts';

const TEST_FILES = listFiles('test').filter((file) => !file.startsWith('test/conventions/'));

/** The one place allowed to bind a port, release it and hand the number on. */
const PORT_RESERVATION_ALLOWED: Readonly<Record<string, string>> = {
  'test/support/port.ts': 'the shared reservePort() helper; withPortRetry retries the bind collision',
};

test('a port-probing helper lives only in test/support/port.ts', () => {
  const named = findLines(TEST_FILES, /\bfreePort\b/i).filter(
    (hit) => PORT_RESERVATION_ALLOWED[hit.file] === undefined,
  );
  expect(named, `reserve the port through test/support/port.ts:\n${formatHits(named)}`).toEqual([]);

  // The same shape under another name: a server is bound, its address read,
  // the socket closed and the number returned. The other `.address()` callers
  // keep their fixture server open and return a base URL, so they do not match.
  const reserving = TEST_FILES.filter((file) => {
    if (PORT_RESERVATION_ALLOWED[file] !== undefined) {
      return false;
    }
    const source = readRepoFile(file);
    return (
      /\.address\(\)/.test(source) &&
      /(?:stopFixtureServer|\.close)\s*\(/.test(source) &&
      /return\s+port\b/.test(source)
    );
  });
  expect(reserving, 'bind, release and return a port only through test/support/port.ts').toEqual([]);
});
