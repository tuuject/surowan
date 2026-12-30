/**
 * The release script, end to end: every target builds, packs and checksums, and
 * the published mips64 artifacts are built for a machine without an FPU.
 *
 * The script runs twice into a directory that already exists, which is what the
 * `Client` workflow does: a re-run has to refresh the artifacts rather than fail
 * or nest a second copy inside.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { REPO_ROOT } from '../conventions/shared.ts';
import {
  CLIENT_E2E_REQUIRED,
  goAvailable,
  installClientHooks,
  makeScratchDirectory,
} from './surowan-client-harness.ts';

const go = goAvailable();

installClientHooks();

/** The targets the release publishes, as `os/arch-suffix`. */
const MANUAL_PAGES = [
  'apps/docs/content/zh/docs/developer/client-cli.md',
  'apps/docs/content/en/docs/developer/client-cli.md',
] as const;

const TARGETS = [
  'windows/amd64',
  'windows/arm64',
  'darwin/arm64',
  'linux/amd64',
  'linux/arm64',
  'linux/arm',
  'linux/mips64be',
  'linux/mips64le',
] as const;

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('surowan-client release artifacts', { timeout: 300_000 }, () => {
  let directory: string | undefined;

  beforeAll(async () => {
    // `makeScratchDirectory` creates the directory, so the first run already
    // exercises "the destination exists".
    directory = await makeScratchDirectory('surowan-client-dist-');
    const script = resolve(REPO_ROOT, 'client/scripts/build-release.sh');
    execFileSync('bash', [script, '9.9.9', directory], { cwd: REPO_ROOT, stdio: 'pipe' });
    // A re-run into the same directory must reuse it.
    execFileSync('bash', [script, '9.9.9', directory], { cwd: REPO_ROOT, stdio: 'pipe' });
  }, 300_000);

  test('every published target is packed exactly once, and nothing is nested', async () => {
    if (directory === undefined) {
      throw new Error('the artifacts were not built');
    }
    const entries = (await readdir(directory)).sort();
    const archives = entries.filter((name) => name.endsWith('.tar.gz') || name.endsWith('.zip'));
    expect(archives).toHaveLength(TARGETS.length);
    expect(entries).toContain('SHA256SUMS');
    // `find . -mindepth 1 -type d` in the workflow: the archives are all here.
    for (const name of archives) {
      expect(name.startsWith('surowan-client_9.9.9_')).toBe(true);
    }
    for (const target of TARGETS) {
      const [os, arch] = target.split('/');
      const extension = os === 'windows' ? 'zip' : 'tar.gz';
      expect(archives, target).toContain(`surowan-client_9.9.9_${os}_${arch}.${extension}`);
    }
    // The two mips64 archives are told apart by byte order, not by a bare
    // `mips64` name.
    expect(archives.some((name) => name.endsWith('_linux_mips64.tar.gz'))).toBe(false);
  });

  test('the checksum file verifies every archive and nothing else', async () => {
    if (directory === undefined) {
      throw new Error('the artifacts were not built');
    }
    const sums = await readFile(join(directory, 'SHA256SUMS'), 'utf8');
    const lines = sums
      .trim()
      .split('\n')
      .map((line) => /^([0-9a-f]{64}) {2}\.\/(.+)$/.exec(line));
    expect(lines.every((line) => line !== null)).toBe(true);
    expect(lines).toHaveLength(TARGETS.length);
    for (const [, digest, name] of lines as RegExpExecArray[]) {
      const bytes = await readFile(join(directory, name as string));
      expect(createHash('sha256').update(bytes).digest('hex'), name as string).toBe(digest);
    }
  });

  /**
   * The manual's install table is what a reader copies, so every archive name it
   * prints has to be one the script really produced — a bare `mips64` in the
   * table would 404.
   */
  test('every archive name the manual prints is one the build produced', async () => {
    if (directory === undefined) {
      throw new Error('the artifacts were not built');
    }
    const built = (await readdir(directory)).filter((name) => !name.startsWith('.'));
    let checked = 0;
    for (const page of MANUAL_PAGES) {
      const text = readFileSync(resolve(REPO_ROOT, page), 'utf8');
      for (const match of text.matchAll(/`surowan-client_<[^>]+>_([a-z0-9]+)_([a-z0-9]+)\.(tar\.gz|zip)`/gu)) {
        const [, os, arch, extension] = match;
        const name = `surowan-client_9.9.9_${os}_${arch}.${extension}`;
        expect(built, `${page}: ${name}`).toContain(name);
        checked += 1;
      }
    }
    // Eight targets, listed on both pages.
    expect(checked).toBeGreaterThanOrEqual(TARGETS.length);
  });

  test('the mips64 artifacts are built for a machine without an FPU', async () => {
    if (directory === undefined) {
      throw new Error('the artifacts were not built');
    }
    for (const arch of ['mips64be', 'mips64le']) {
      const archive = join(directory, `surowan-client_9.9.9_linux_${arch}.tar.gz`);
      const staging = await makeScratchDirectory(`surowan-client-${arch}-`);
      execFileSync('tar', ['-xzf', archive, '-C', staging], { stdio: 'pipe' });
      const binary = join(staging, 'surowan-client');
      const metadata = execFileSync('go', ['version', '-m', binary], { encoding: 'utf8' });
      expect(metadata, arch).toContain('GOARCH=mips64');
      // The default is hard-float; soft-float runs on a machine that has an FPU
      // and on one that does not.
      expect(metadata, arch).toContain('GOMIPS64=softfloat');
      expect(metadata, arch).toContain('CGO_ENABLED=0');
      expect(metadata, arch).toContain('-trimpath=true');
    }
  });

  test('the published binary reports the version the tag named', async () => {
    if (directory === undefined) {
      throw new Error('the artifacts were not built');
    }
    const staging = await makeScratchDirectory('surowan-client-linux-');
    execFileSync('tar', ['-xzf', join(directory, 'surowan-client_9.9.9_linux_amd64.tar.gz'), '-C', staging], {
      stdio: 'pipe',
    });
    const reported = execFileSync(join(staging, 'surowan-client'), ['version', '--json'], { encoding: 'utf8' });
    const document = JSON.parse(reported) as { version: string; server_protocol_versions: number[] };
    expect(document.version).toBe('9.9.9');
    expect(document.server_protocol_versions).toEqual([1]);
    // The archive carries the license the binary is distributed under.
    const listing = execFileSync('tar', ['-tzf', join(directory, 'surowan-client_9.9.9_linux_amd64.tar.gz')], {
      encoding: 'utf8',
    });
    expect(listing.trim().split('\n').sort()).toEqual(['LICENSE', 'surowan-client']);
    // A Windows archive is a zip holding the same two files.
    const stagingWindows = await makeScratchDirectory('surowan-client-windows-');
    const zip = join(stagingWindows, 'a.zip');
    await writeFile(zip, await readFile(join(directory, 'surowan-client_9.9.9_windows_amd64.zip')));
    const names = execFileSync('unzip', ['-l', zip], { encoding: 'utf8' });
    expect(names).toContain('surowan-client.exe');
    expect(names).toContain('LICENSE');
  });
});
