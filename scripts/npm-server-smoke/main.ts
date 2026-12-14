import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyEdits, modify } from 'jsonc-parser';
import { parseVersion } from '../../src/platform/version.ts';
import {
  probeAppliedMigrations,
  probeInstalledAssets,
  probeLottieRenderer,
  SMOKE_VERSION,
  validatePublishManifest,
  type PublishManifest,
} from './probes.ts';
import { commandWorks, freePort, installSignalHandlers, killProcessGroup, pathExists, run } from './process.ts';
import { probeAdminJavaScript, startServer, stopServer, waitForPanel, waitForServerReady } from './server.ts';

const repositoryRoot = resolve(import.meta.dirname, '../..');

async function packTarball(packDirectory: string): Promise<string> {
  console.log(`Packing @tuuject/surowan as runtime ${SMOKE_VERSION}...`);
  await run('pnpm', ['--filter', '@tuuject/surowan', 'pack', '--pack-destination', packDirectory], {
    cwd: repositoryRoot,
    env: { SUROWAN_VERSION: SMOKE_VERSION },
    timeoutMs: 600_000,
  });
  const tarballs = (await readdir(packDirectory)).filter((name) => name.endsWith('.tgz'));
  assert.equal(tarballs.length, 1, 'The pack must produce exactly one tarball');
  const tarballName = tarballs[0];
  assert(tarballName !== undefined);
  return join(packDirectory, tarballName);
}

export async function main(): Promise<void> {
  if (process.platform === 'win32') {
    throw new Error('The npm server smoke test is POSIX-only; it uses detached process groups and POSIX signals.');
  }

  const temporaryRoot = await mkdtemp(join(tmpdir(), 'surowan-npm-server-smoke-'));
  let server: ChildProcess | undefined;
  let cleanupPromise: Promise<void> | undefined;
  const cleanupTemporaryRoot = (): Promise<void> => {
    cleanupPromise ??= rm(temporaryRoot, { recursive: true, force: true });
    return cleanupPromise;
  };
  const removeSignalHandlers = installSignalHandlers(cleanupTemporaryRoot);

  try {
    const packDirectory = join(temporaryRoot, 'pack');
    const installPrefix = join(temporaryRoot, 'prefix');
    const runtimeDirectory = join(temporaryRoot, 'runtime');
    const configDirectory = join(temporaryRoot, 'config');
    const dataDirectory = join(temporaryRoot, 'data');
    await Promise.all([
      mkdir(packDirectory, { recursive: true }),
      mkdir(runtimeDirectory, { recursive: true }),
      mkdir(configDirectory, { recursive: true, mode: 0o700 }),
      mkdir(dataDirectory, { recursive: true, mode: 0o700 }),
    ]);

    // The publish workflow passes the tarball it is about to stage, with the runtime
    // version it was packed with, so the smoke covers that exact file.
    // Only an unset variable packs a fresh tarball: a set but empty one is a caller bug.
    const providedTarball = process.env.SUROWAN_SMOKE_TARBALL;
    assert(providedTarball !== '', 'SUROWAN_SMOKE_TARBALL must name a tarball when set');
    const expectedVersion = parseVersion(
      providedTarball === undefined ? SMOKE_VERSION : (process.env.SUROWAN_VERSION ?? ''),
    );
    assert(expectedVersion !== undefined, 'SUROWAN_SMOKE_TARBALL requires the SUROWAN_VERSION it was packed with');
    const tarball = providedTarball === undefined ? await packTarball(packDirectory) : resolve(providedTarball);
    const archive = await run('tar', ['-tzf', tarball], { cwd: runtimeDirectory });
    const archiveFiles = archive.stdout
      .trim()
      .split(/\r?\n/)
      .filter((name) => name.length > 0 && !name.endsWith('/'));
    assert(
      archiveFiles.every((name) => !/\.tsx?$/.test(name)),
      'The tarball must not contain TypeScript sources',
    );
    assert(archiveFiles.includes('package/LICENSE'), 'The tarball must contain the Apache-2.0 LICENSE');
    const packedManifestResult = await run('tar', ['-xOf', tarball, 'package/package.json'], {
      cwd: runtimeDirectory,
    });
    const packedManifest = JSON.parse(packedManifestResult.stdout) as PublishManifest;
    validatePublishManifest(packedManifest);
    const packedLicense = await run('tar', ['-xOf', tarball, 'package/LICENSE'], { cwd: runtimeDirectory });
    assert.equal(packedLicense.stdout, await readFile(join(repositoryRoot, 'LICENSE'), 'utf8'));
    console.log(`Tarball: ${(await stat(tarball)).size} bytes, ${archiveFiles.length} files; manifest and LICENSE: ok`);

    console.log(`Installing into isolated prefix ${installPrefix}...`);
    await run('npm', ['install', '-g', '--prefix', installPrefix, tarball, '--no-audit', '--no-fund'], {
      cwd: runtimeDirectory,
      echo: true,
      timeoutMs: 600_000,
    });

    const executable = join(installPrefix, 'bin/surowan');
    const packageRoot = join(installPrefix, 'lib/node_modules/@tuuject/surowan');
    const installedManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as PublishManifest;
    assert.deepEqual(installedManifest, packedManifest);
    assert.equal(
      await pathExists(join(packageRoot, 'node_modules/better-sqlite3/build')),
      false,
      'better-sqlite3 must use its shipped prebuild, not a native build directory',
    );

    const usage = await run(executable, [], { cwd: runtimeDirectory, expected: [1] });
    assert.match(`${usage.stdout}${usage.stderr}`, /Usage: surowan/);
    console.log('Installed binary usage: ok');

    const configPath = join(configDirectory, 'config.jsonc');
    let config = await readFile(join(repositoryRoot, 'apps/docs/examples/config.minimal.example.jsonc'), 'utf8');
    const replacements: readonly [(string | number)[], unknown][] = [
      [['data_dir'], dataDirectory],
      [['paths', 'database'], join(dataDirectory, 'surowan.sqlite')],
      [['paths', 'media_cache'], join(dataDirectory, 'media-cache')],
      [['paths', 'backups'], join(dataDirectory, 'backups')],
      [['admin', 'host'], '127.0.0.1'],
      [['admin', 'port'], 8787],
    ];
    for (const [path, value] of replacements) {
      config = applyEdits(
        config,
        modify(config, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
      );
    }
    await writeFile(configPath, config, { mode: 0o600 });

    const checked = await run(executable, ['check-config', '--config', configPath], { cwd: runtimeDirectory });
    assert.match(checked.stdout, /"status":"ok"/);
    console.log('check-config: ok');

    await probeInstalledAssets(packageRoot, runtimeDirectory, expectedVersion);
    await probeLottieRenderer(packageRoot, runtimeDirectory);

    // Bind the port at the last possible moment; no build or dependency probe is
    // allowed to widen the free-port race before this child launches.
    const port = await freePort();
    config = applyEdits(
      config,
      modify(config, ['admin', 'port'], port, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
    );
    await writeFile(configPath, config, { mode: 0o600 });
    console.log(`Starting serve on 127.0.0.1:${port}...`);
    const started = startServer(executable, configPath, runtimeDirectory);
    server = started.child;
    let serveFailure: unknown;
    try {
      await waitForServerReady(started, port);
      const html = await waitForPanel(port, started);
      assert.match(html, /<html/i);
      assert.match(html, /<div id="root">/);
      await probeAdminJavaScript(port, html);
      console.log('Admin Panel HTML and referenced JavaScript: ok');
    } catch (error) {
      serveFailure = error;
    }
    let cleanupFailure: unknown;
    try {
      await stopServer(started);
      server = undefined;
    } catch (error) {
      cleanupFailure = error;
    }
    if (serveFailure !== undefined && cleanupFailure !== undefined) {
      throw new AggregateError([serveFailure, cleanupFailure], 'serve readiness and shutdown both failed');
    }
    if (serveFailure !== undefined) {
      throw serveFailure;
    }
    if (cleanupFailure !== undefined) {
      throw cleanupFailure;
    }

    const migrationFiles = (await readdir(join(repositoryRoot, 'src/store/migrations')))
      .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
      .sort();
    assert(migrationFiles.length > 0);
    await probeAppliedMigrations(packageRoot, join(dataDirectory, 'surowan.sqlite'), runtimeDirectory, migrationFiles);

    const mediaToolsAvailable =
      (await commandWorks('ffmpeg', runtimeDirectory)) && (await commandWorks('ffprobe', runtimeDirectory));
    console.log(
      mediaToolsAvailable
        ? 'Running doctor with local-only minimal configuration...'
        : 'FFmpeg/FFprobe unavailable; running doctor through its native SQLite and sharp probes...',
    );
    const doctor = await run(executable, ['doctor', '--config', configPath], {
      cwd: runtimeDirectory,
      echo: true,
      expected: mediaToolsAvailable ? [0] : [0, 1],
      timeoutMs: 120_000,
    });
    if (mediaToolsAvailable) {
      assert.match(doctor.stdout, /"status":"ok"/);
      console.log('doctor local dependency probes: ok');
    } else if (doctor.code === 1) {
      assert.match(`${doctor.stdout}${doctor.stderr}`, /"error":"spawn (?:ffmpeg|ffprobe) ENOENT"/);
      console.log('doctor reached the expected missing system media tool; the standalone Lottie probe already passed');
    } else {
      console.log('doctor completed without the media tools on PATH');
    }

    console.log('npm server smoke test passed');
  } finally {
    try {
      if (server !== undefined) {
        // The leader may already have exited while a descendant still owns the
        // group or open pipes. Cleanup must signal the group regardless.
        killProcessGroup(server, 'SIGKILL');
      }
    } finally {
      try {
        await cleanupTemporaryRoot();
      } finally {
        removeSignalHandlers();
      }
    }
  }
}
