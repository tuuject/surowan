/**
 * Files that run one at a time, after every other project.
 *
 * Under `pool: 'forks'` a worker is its own process, so `process.env`, console
 * spies, fake timers and module state never cross workers. The only resources
 * two workers genuinely share are ports, the filesystem and CPU time. Ports are
 * handled by `test/support/port.ts` (it retries the one bind collision) and
 * every fixture writes under its own `mkdtemp` directory, so the parallel run
 * has no known cross-process conflict and this list is empty.
 *
 * A file belongs here only when it holds a resource another worker can see —
 * name it in `reason`. Fixing the conflict is preferred over adding an entry.
 * The list only ever shrinks: adding an entry means raising the ceiling in
 * `test/conventions/serial-files.test.ts` in the same change, which makes the
 * addition visible in review; removing one lowers the ceiling again.
 */
export interface SerialFile {
  /** Repo-relative path of the test file, as vitest's include globs see it. */
  readonly path: string;
  /** The resource this file holds and the file it conflicts with. */
  readonly reason: string;
}

export const SERIAL_FILES: readonly SerialFile[] = [];
