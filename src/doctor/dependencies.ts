/**
 * The local dependencies the doctor probes before it touches the network: SQLite's
 * trigram tokenizer, the media converters and the Lottie renderer. Each throws a
 * message that names what is missing.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { createLottieCommand } from '../capabilities/media/image.ts';
import { pickEnv, readBoundedOutputTail, spawnProcess } from '../platform/subprocess.ts';

export function verifyFtsTrigram(): void {
  const database = new Database(':memory:');
  database.defaultSafeIntegers(true);
  try {
    database.exec("CREATE VIRTUAL TABLE probe USING fts5(value, tokenize='trigram');");
    database.prepare('INSERT INTO probe(value) VALUES (?)').run('telegram sticker');
    const result = database
      .prepare<[], { count: bigint }>("SELECT COUNT(*) AS count FROM probe WHERE probe MATCH 'stick'")
      .get();
    if (result?.count !== 1n) {
      throw new Error('SQLite FTS5 trigram probe returned an invalid result');
    }
  } finally {
    database.close();
  }
}

export async function verifyLottie(dataDir: string): Promise<void> {
  const directory = await mkdtemp(join(dataDir, 'doctor-lottie-'));
  try {
    const input = join(directory, 'fixture.tgs');
    const output = join(directory, 'fixture.png');
    const fixture = JSON.stringify({
      v: '5.7.4',
      fr: 30,
      ip: 0,
      op: 1,
      w: 1,
      h: 1,
      nm: 'doctor',
      ddd: 0,
      assets: [],
      layers: [],
    });
    await writeFile(input, gzipSync(fixture));
    await runDependency(createLottieCommand(input, output), {
      failureLabel: 'Lottie renderer',
      captureStderr: true,
    });
    const source = sharp(output, { failOn: 'error' });
    const metadata = await source.metadata();
    if (metadata.format !== 'png') {
      throw new Error('Bundled Lottie renderer did not produce a renderable PNG');
    }
    await source.raw().toBuffer();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function runDependency(
  argv: readonly string[],
  options: { failureLabel?: string; captureStderr?: boolean } = {},
): Promise<void> {
  const processHandle = spawnProcess(argv, {
    env: pickEnv(DEPENDENCY_ENV_NAMES),
    stdout: 'ignore',
    stderr: options.captureStderr === true ? 'pipe' : 'ignore',
  });
  const stderr =
    options.captureStderr === true && processHandle.stderr !== null
      ? readBoundedOutputTail(processHandle.stderr, 4 * 1024)
      : Promise.resolve('');
  const timeout = setTimeout(() => processHandle.kill(), 10_000);
  try {
    const [exitCode, errorOutput] = await Promise.all([processHandle.exited, stderr]);
    if (exitCode !== 0) {
      const label = options.failureLabel ?? argv[0] ?? 'Dependency';
      const details = errorOutput.trim();
      throw new Error(`${label} probe failed with exit code ${exitCode}${details === '' ? '' : `: ${details}`}`);
    }
  } finally {
    clearTimeout(timeout);
  }
}

const DEPENDENCY_ENV_NAMES =
  process.platform === 'win32'
    ? ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
    : ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'];
