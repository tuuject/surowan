import { defineConfig } from 'vitest/config';
import { SERIAL_FILES } from './test/support/serial-files.ts';

const TEST_GLOBS = [
  'test/**/*.test.ts',
  'apps/admin-next/src/**/*.test.ts',
  'packages/image-service/test/**/*.test.ts',
];

// Files that vi.mock a module other suites also evaluate (node:fs/promises,
// grammy, src/platform/subprocess.ts, @inquirer/prompts). Under a shared module registry the mock
// factory only applies while the file that registered it is running, so these
// keep per-file isolation — each gets its own worker, exactly as before.
const ISOLATED_FILES = [
  'test/admin/chats-fence.test.ts',
  'test/admin/invocation-media-failures.test.ts',
  'test/admin/invocation-media-read-window.test.ts',
  'test/image/startup.test.ts',
  'test/media/bounded-body.test.ts',
  'test/media/image.test.ts',
  'test/memo/blobs.test.ts',
  'test/memo/image.test.ts',
  'test/playground/only.test.ts',
  'test/tui-secret-ref.test.ts',
];

const SERIAL_PATHS = SERIAL_FILES.map((file) => file.path);
// A file that is both isolated and serial would otherwise run twice: once in
// the parallel `isolated` project and again in `serial`. Serial wins, so drop
// it from `isolated` as well.
const ISOLATED_PATHS = ISOLATED_FILES.filter((file) => !SERIAL_PATHS.includes(file));

export default defineConfig({
  test: {
    setupFiles: ['test/setup/pin-browser-language.ts', 'test/setup/no-real-network.ts'],
    // Workers are separate processes (`pool: 'forks'`), so process.env, chdir,
    // console/stdin spies, fake timers and module state stay inside one worker.
    // What is genuinely shared is ports, the filesystem and CPU time. Ports are
    // handled in `test/support/port.ts`; `test/support/serial-files.ts` lists
    // any file that still needs to run alone (currently none).
    pool: 'forks',
    maxWorkers: '50%',
    projects: [
      {
        test: {
          name: 'isolated',
          include: ISOLATED_PATHS,
          isolate: true,
        },
      },
      {
        test: {
          name: 'shared',
          include: TEST_GLOBS,
          exclude: [...ISOLATED_FILES, ...SERIAL_PATHS],
          // One module registry per worker: re-evaluating every module per
          // file cost ~500s, nearly half the wall time. Suite fixtures
          // register teardown through onTestFinished so cleanup binds to the
          // test that opened the resource, not to whichever file evaluated
          // the fixture module first.
          isolate: false,
        },
      },
      {
        test: {
          name: 'serial',
          include: SERIAL_PATHS,
          // One worker, one file at a time. `groupOrder: 1` runs this group
          // after the two `groupOrder: 0` projects above have finished, so a
          // serial file never overlaps a parallel one.
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
