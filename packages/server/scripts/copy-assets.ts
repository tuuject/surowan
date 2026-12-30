import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { copyFile, cp, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repositoryRoot = await realpath(resolve(import.meta.dirname, '../../..'));
const packageRoot = resolve(import.meta.dirname, '..');
const outputRoot = join(packageRoot, 'dist');

// `git` (the default) lists source assets from the Git index, so ignored or
// untracked local files can never reach the npm tarball. The Docker build has
// no .git in its context and opts into `build-context` explicitly: it reads the
// same roots from the directory tree, which .dockerignore has already filtered.
const assetSource = process.env.SUROWAN_ASSET_SOURCE ?? 'git';
if (assetSource !== 'git' && assetSource !== 'build-context') {
  throw new Error(`Invalid SUROWAN_ASSET_SOURCE: ${assetSource} (expected git or build-context)`);
}

async function git(args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function copyAssetFile(path: string, target = join(outputRoot, path)): Promise<void> {
  const source = resolve(repositoryRoot, path);
  const details = await lstat(source);
  if (!details.isFile()) {
    throw new Error(`Refusing to pack non-regular asset: ${path}`);
  }
  const canonicalSource = await realpath(source);
  if (canonicalSource !== source) {
    throw new Error(`Refusing to pack symlinked asset or parent directory: ${path}`);
  }
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

// Never sweep the live src tree: ignored local files can contain credentials or
// databases. Source assets come only from these explicit roots, plus every
// plugin's skills directory so a new plugin cannot be left out of the package.
const assetDirectories = [
  'src/store/migrations',
  'src/platform/prompts',
  'src/system-resources',
  'src/ingress/admin/mcp/guides/surowan-mcp',
  'src/ingress/admin/mcp/guides/surowan-mcp-minimal',
];

async function listGitAssets(): Promise<string[]> {
  const tracked = await git(['ls-files', '-z', '--', ...assetDirectories, ':(glob)src/plugins/*/skills/**']);
  return tracked.split('\0').filter((path) => path !== '');
}

async function listBuildContextAssets(): Promise<string[]> {
  const plugins = await readdir(join(repositoryRoot, 'src/plugins'), { withFileTypes: true });
  const pluginSkills = plugins
    .filter((entry) => entry.isDirectory())
    .map((entry) => `src/plugins/${entry.name}/skills`);
  const paths: string[] = [];
  for (const directory of [...assetDirectories, ...pluginSkills]) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(repositoryRoot, directory), { recursive: true, withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && pluginSkills.includes(directory)) {
        continue;
      }
      throw error;
    }
    for (const entry of entries) {
      // Symlinked directories are not directories here, so copyAssetFile rejects them.
      if (!entry.isDirectory()) {
        paths.push(relative(repositoryRoot, join(entry.parentPath, entry.name)));
      }
    }
  }
  return paths;
}

const assets = assetSource === 'git' ? await listGitAssets() : await listBuildContextAssets();
for (const path of assets.filter((path) => !/\.tsx?$/.test(path))) {
  await copyAssetFile(path);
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
// The Docker build context has no Git index to ask; .dockerignore governs it.
const adminPublic = 'apps/admin-next/public';
if (assetSource === 'git') {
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
}
await cp(join(repositoryRoot, 'apps/admin-next/dist'), join(outputRoot, 'apps/admin-next/dist'), {
  recursive: true,
});
await copyAssetFile('LICENSE', join(packageRoot, 'LICENSE'));
