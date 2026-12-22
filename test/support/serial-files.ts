/**
 * Files that run one at a time, after every other project.
 *
 * Under `pool: 'forks'` a worker is its own process, so `process.env`, console
 * spies, fake timers and module state never cross workers. The only resources
 * two workers genuinely share are ports, the filesystem and CPU time. The port
 * hazard was removed in OPT-7b (`test/support/port.ts` retries the one bind
 * collision), and every fixture writes under its own `mkdtemp` directory, so
 * the parallel run has no known cross-process conflict and this list is empty.
 *
 * A file belongs here only when it holds a resource another worker can see —
 * name it in `reason`. Fixing the conflict is preferred over adding an entry;
 * once the conflict is gone the entry must be removed, which is why the list
 * only ever shrinks. `test/conventions/serial-files.test.ts` enforces both.
 */
export interface SerialFile {
  /** Repo-relative path of the test file, as vitest's include globs see it. */
  readonly path: string;
  /** The resource this file holds and the file it conflicts with. */
  readonly reason: string;
}

export const SERIAL_FILES: readonly SerialFile[] = [];
