import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { SurowanVersion } from '../../src/platform/version.ts';
import { run } from './process.ts';

export interface PublishManifest {
  readonly private?: boolean;
  readonly workspaces?: unknown;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
}

export const SMOKE_VERSION = '1.2.3';

export function validatePublishManifest(manifest: PublishManifest): void {
  assert.equal(Object.hasOwn(manifest, 'private'), false, 'Published package must not have a private field');
  assert.equal(Object.hasOwn(manifest, 'workspaces'), false, 'Published package must not have workspaces');
  for (const script of ['preinstall', 'install', 'postinstall']) {
    assert.equal(manifest.scripts?.[script], undefined, `Published package must not have ${script}`);
  }
  for (const range of Object.values(manifest.dependencies ?? {})) {
    assert(!range.startsWith('workspace:'), 'Published dependencies must not use workspace ranges');
  }
}

export async function probeInstalledAssets(
  packageRoot: string,
  runtimeDirectory: string,
  expectedVersion: SurowanVersion,
): Promise<void> {
  const probe = join(runtimeDirectory, 'installed-assets.mjs');
  await writeFile(
    probe,
    `import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const expectedVersion = JSON.parse(process.argv[3]);
assert(root);
const load = (path) => import(pathToFileURL(join(root, path)).href);
const docs = await load('dist/src/adapters/local-monolith/doc-spaces.js');
const resources = await load('dist/src/adapters/local-monolith/system-resources.js');
const { BUILTIN_PLUGINS } = await load('dist/src/plugins/builtin.js');
const { loadPlugins } = await load('dist/src/plugins/plugin.js');
const { loadSkillCatalog, SKILL_ROOT, MINIMAL_SKILL_ROOT, MINIMAL_SKILL_NAME } = await load(
  'dist/src/ingress/admin/mcp/skills.js',
);
assert.equal(typeof SKILL_ROOT, 'string', 'Installed MCP module must export SKILL_ROOT as a string');
const version = await load('dist/src/platform/version.js');
const requireInstalled = createRequire(join(root, 'package.json'));
for (const dependency of ['sharp', 'better-sqlite3', '@napi-rs/canvas']) {
  const entry = requireInstalled.resolve(dependency);
  assert(entry.startsWith(root + sep), dependency + ' must resolve under the temporary install prefix: ' + entry);
}
const plugins = loadPlugins(BUILTIN_PLUGINS);
const assets = [
  docs.BUNDLED_MANUAL_DIR,
  resources.BUNDLED_SYSTEM_RESOURCES_DIR,
  ...plugins.skillDirectories,
  SKILL_ROOT,
  MINIMAL_SKILL_ROOT,
  join(root, 'dist/apps/admin-next/dist/index.html'),
  join(root, 'dist/src/capabilities/media/lottie-render.js'),
  join(root, 'dist/version'),
];
for (const path of assets) {
  assert(path.startsWith(root + sep), 'Asset escaped install prefix: ' + path);
  assert(existsSync(path), 'Installed asset is missing: ' + path);
}
const manual = await docs.FileSystemDocSpaces.load([docs.bundledManualSpace(docs.BUNDLED_MANUAL_DIR)]);
assert.equal(manual.missing.length, 0);
for (const [language, heading] of [['en-US', '# Surowan User Manual'], ['zh-CN', '# Surowan 用户手册']]) {
  const context = { conversationId: 0n, internalChatId: 0n, language };
  const summary = (await manual.spaces(context)).find((space) => space.id === 'manual');
  assert((summary?.documents ?? 0) > 0, language + ' manual must have documents');
  const index = await manual.index(context, 'manual');
  assert.equal(index.text.split('\\n')[0], heading, language + ' manual index must be localized');
}
const coreSystem = await resources.FileSystemResources.load(resources.BUNDLED_SYSTEM_RESOURCES_DIR);
assert(coreSystem.skills.length > 0, 'Core system skills must be non-empty without plugins');
const allSystem = await resources.FileSystemResources.load(resources.BUNDLED_SYSTEM_RESOURCES_DIR, plugins.skillDirectories);
assert(allSystem.skills.length > coreSystem.skills.length);
const mcp = await loadSkillCatalog(SKILL_ROOT);
assert(mcp.entries.length > 0);
// The manifest is what an MCP client sees: a file the package left out would
// make the references/tools.md resource and the mcp/tools document disappear
// without any other probe noticing.
assert.deepEqual(
  mcp.entries[0].resources.map((resource) => resource.uri),
  ['skill://surowan-mcp/SKILL.md', 'skill://surowan-mcp/references/tools.md'],
  'Installed standard guide must publish SKILL.md and references/tools.md',
);
const { TOOL_CATALOG } = await load('dist/src/ingress/admin/mcp/tools.js');
const guide = await TOOL_CATALOG.call('surowan_skill_read', {}, {
  mode: 'read', permissions: { read_all: true, write_all: false, execute_paid_operations: false },
  skill: async () => mcp,
});
const markdown = readFileSync(join(root, 'dist/src/ingress/admin/mcp/guides/surowan-mcp/SKILL.md'), 'utf8');
assert.match(markdown, /surowan_key_show/);
assert.deepEqual(guide.content, [{ type: 'text', text: markdown }]);
const { MINIMAL_CATALOG } = await load('dist/src/ingress/admin/mcp/minimal.js');
assert.equal(MINIMAL_CATALOG.tools.length, 5);
const minimalSkill = await loadSkillCatalog(MINIMAL_SKILL_ROOT, MINIMAL_SKILL_NAME);
assert.deepEqual(
  minimalSkill.entries.map((entry) => entry.resources.map((resource) => resource.uri)),
  [['skill://surowan-mcp-minimal/SKILL.md']],
  'Installed minimal guide must publish SKILL.md only',
);
const minimal = await MINIMAL_CATALOG.call('surowan_skill_read', {}, {
  skill: async () => minimalSkill,
});
const minimalMarkdown = readFileSync(
  join(root, 'dist/src/ingress/admin/mcp/guides/surowan-mcp-minimal/SKILL.md'),
  'utf8',
);
assert.match(minimalMarkdown, /surowan_run_read/);
assert.deepEqual(minimal.content, [{ type: 'text', text: minimalMarkdown }]);
assert.deepEqual(version.currentVersion(), expectedVersion);
console.log(JSON.stringify({ status: 'ok', assets: assets.length, version: version.currentVersion() }));
`,
  );
  const result = await run(process.execPath, [probe, packageRoot, JSON.stringify(expectedVersion)], {
    cwd: runtimeDirectory,
  });
  assert.match(result.stdout, /"status":"ok"/);
  console.log(
    `Installed assets, core/plugin/MCP catalogs, and ${expectedVersion.version} ${expectedVersion.channel} version: ok`,
  );
}

export async function probeLottieRenderer(packageRoot: string, runtimeDirectory: string): Promise<void> {
  const directory = join(runtimeDirectory, 'lottie');
  await mkdir(directory, { recursive: true });
  const input = join(directory, 'fixture.tgs');
  const output = join(directory, 'fixture.png');
  const fixture = {
    v: '5.7.4',
    fr: 30,
    ip: 0,
    op: 60,
    w: 16,
    h: 8,
    nm: 'npm-smoke',
    ddd: 0,
    assets: [],
    layers: [
      {
        ddd: 0,
        ind: 1,
        ty: 1,
        nm: 'red',
        sr: 1,
        ks: {
          o: { a: 0, k: 100 },
          r: { a: 0, k: 0 },
          p: { a: 0, k: [8, 4, 0] },
          a: { a: 0, k: [8, 4, 0] },
          s: { a: 0, k: [100, 100, 100] },
        },
        ao: 0,
        sw: 16,
        sh: 8,
        sc: '#ff0000',
        ip: 0,
        op: 60,
        st: 0,
        bm: 0,
      },
    ],
  };
  await writeFile(input, gzipSync(JSON.stringify(fixture)));
  const commandProbe = join(directory, 'command.mjs');
  await writeFile(
    commandProbe,
    `import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const image = await import(pathToFileURL(join(root, 'dist/src/capabilities/media/image.js')).href);
assert.equal(typeof image.createLottieCommand, 'function', 'Installed image module must export createLottieCommand');
process.stdout.write(JSON.stringify(image.createLottieCommand(process.argv[3], process.argv[4])));
`,
  );
  const commandResult = await run(process.execPath, [commandProbe, packageRoot, input, output], {
    cwd: runtimeDirectory,
    timeoutMs: 30_000,
  });
  const command = JSON.parse(commandResult.stdout) as string[];
  assert(Array.isArray(command) && command.every((part) => typeof part === 'string'));
  const rendererExecutable = command[0];
  assert(rendererExecutable !== undefined);
  assert.equal(rendererExecutable, process.execPath);
  await run(rendererExecutable, command.slice(1), { cwd: runtimeDirectory, timeoutMs: 30_000 });
  const png = await readFile(output);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  const validate = join(directory, 'validate.mjs');
  await writeFile(
    validate,
    `import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(join(process.argv[2], 'package.json'));
const sharp = require('sharp');
const image = sharp(process.argv[3]);
const metadata = await image.metadata();
assert.equal(metadata.format, 'png');
assert.equal(metadata.width, 16);
assert.equal(metadata.height, 8);
const pixel = await image.ensureAlpha().raw().toBuffer();
assert.deepEqual([...pixel.subarray(0, 4)], [255, 0, 0, 255]);
`,
  );
  await run(process.execPath, [validate, packageRoot, output], { cwd: runtimeDirectory, timeoutMs: 30_000 });
  console.log('Installed standalone Lottie child process rendered a valid red PNG: ok');
}

export async function probeAppliedMigrations(
  packageRoot: string,
  databasePath: string,
  runtimeDirectory: string,
  expectedFiles: readonly string[],
): Promise<void> {
  const probe = join(runtimeDirectory, 'installed-migrations.cjs');
  await writeFile(
    probe,
    `const assert = require('node:assert/strict');
const { existsSync, readdirSync } = require('node:fs');
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');
const root = process.argv[2];
const requireInstalled = createRequire(join(root, 'package.json'));
const sqliteRoot = dirname(requireInstalled.resolve('better-sqlite3/package.json'));
assert.equal(existsSync(join(sqliteRoot, 'build')), false, 'better-sqlite3 native build directory must be absent');
const Database = requireInstalled('better-sqlite3');
const expectedFiles = JSON.parse(process.argv[4]);
const installedFiles = readdirSync(join(root, 'dist/src/store/migrations')).sort();
assert.deepEqual(installedFiles, expectedFiles, 'Installed migration files differ from the checkout');
const expected = expectedFiles.map((name) => Number(name.slice(0, 3)));
assert(expected.length > 0);
const database = new Database(process.argv[3], { readonly: true, fileMustExist: true });
database.defaultSafeIntegers(true);
try {
  const applied = database.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => Number(row.version));
  assert.deepEqual(applied, expected);
  console.log(JSON.stringify({ status: 'ok', migrations: applied.length }));
} finally {
  database.close();
}
`,
  );
  const result = await run(process.execPath, [probe, packageRoot, databasePath, JSON.stringify(expectedFiles)], {
    cwd: runtimeDirectory,
  });
  assert.match(result.stdout, /"status":"ok"/);
  console.log('All packaged migrations match the applied SQLite records; better-sqlite3 prebuild: ok');
}
