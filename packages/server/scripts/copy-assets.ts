import { execFile } from 'node:child_process';
import { copyFile, cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repositoryRoot = await realpath(resolve(import.meta.dirname, '../../..'));
const packageRoot = resolve(import.meta.dirname, '..');
const outputRoot = join(packageRoot, 'dist');

async function git(args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function copyTrackedFile(path: string, target = join(outputRoot, path)): Promise<void> {
  const source = resolve(repositoryRoot, path);
  const details = await lstat(source);
  if (!details.isFile()) {
    throw new Error(`Refusing to pack non-regular Git asset: ${path}`);
  }
  const canonicalSource = await realpath(source);
  if (canonicalSource !== source) {
    throw new Error(`Refusing to pack symlinked Git asset or parent directory: ${path}`);
  }
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

// Never sweep the live src tree: ignored local files can contain credentials or
// databases. Source assets come only from these explicit, Git-tracked roots.
// Plugin skills use a glob so a new plugin cannot be left out of the package.
const trackedAssetDirectories = [
  'src/store/migrations',
  'src/platform/prompts',
  'src/system-resources',
  ':(glob)src/plugins/*/skills/**',
  'skills/surowan-mcp',
] as const;
const trackedAssets = await git(['ls-files', '-z', '--', ...trackedAssetDirectories]);
for (const path of trackedAssets.split('\0').filter((path) => path !== '' && !/\.tsx?$/.test(path))) {
  await copyTrackedFile(path);
}

// manual-prepare writes only nested Markdown documents (including index.md).
// It cleans old Markdown but cannot know about stray local files, so reject
// every non-file, symlink and non-Markdown entry instead of copying them.
const manualRoot = join(repositoryRoot, 'src/manual');
const manualEntries = await readdir(manualRoot, { recursive: true, withFileTypes: true });
for (const entry of manualEntries) {
  if (entry.isDirectory()) {
    continue;
  }
  const source = join(entry.parentPath, entry.name);
  const path = relative(manualRoot, source);
  if (!entry.isFile() || !entry.name.endsWith('.md')) {
    throw new Error(`Refusing to pack unexpected generated-manual entry (only regular .md files): ${path}`);
  }
  const target = join(outputRoot, 'src/manual', path);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

// Vite copies this directory verbatim into the generated panel. Refuse local
// untracked or ignored files before they can become publishable static assets.
const adminPublic = 'apps/admin-next/public';
const [untracked, ignored] = await Promise.all([
  git(['ls-files', '--others', '-z', '--', adminPublic]),
  git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', adminPublic]),
]);
const untrackedFiles = untracked.split('\0').filter(Boolean);
const ignoredFiles = ignored.split('\0').filter(Boolean);
if (untrackedFiles.length > 0 || ignoredFiles.length > 0) {
  throw new Error(
    `Refusing to build the npm package with local files in ${adminPublic}:\n` +
      [...untrackedFiles, ...ignoredFiles].map((path) => `- ${path}`).join('\n'),
  );
}
await cp(join(repositoryRoot, 'apps/admin-next/dist'), join(outputRoot, 'apps/admin-next/dist'), {
  recursive: true,
});
await copyTrackedFile('LICENSE', join(packageRoot, 'LICENSE'));
