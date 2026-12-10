import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The root postinstall's Coding Agent skill step: runs `pnpm run skills:sync`
 * in a local git checkout.
 *
 * It skips CI and copies without a .git (the Docker build context, source
 * archives), where skills/ is absent and no agent reads the result, and a
 * failed sync only warns: agent skills must not fail `pnpm install` when
 * GitHub is unreachable. `pnpm run skills:sync` exits non-zero on any problem.
 */

const root = resolve(import.meta.dirname, '..');

if (process.env.CI) {
  console.log('skills-postinstall: skipped in CI; run `pnpm run skills:sync` to install agent skills');
} else if (!existsSync(join(root, '.git'))) {
  console.log(
    'skills-postinstall: skipped outside a local git checkout; run `pnpm run skills:sync` to install agent skills',
  );
} else {
  // pnpm is a .cmd shim on Windows, which only a shell can start.
  const sync = spawnSync('pnpm', ['run', 'skills:sync'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (sync.status !== 0) {
    const reason = sync.error === undefined ? `exit status ${String(sync.status)}` : String(sync.error);
    console.warn(`skills-postinstall: skills:sync failed (${reason})`);
    console.warn('skills-postinstall: install continues; fix the above and run `pnpm run skills:sync`');
  }
}
