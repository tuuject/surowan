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
import { pickEnv, spawnProcess } from '../platform/subprocess.ts';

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
    const output = join(directory, 'fixture.svg');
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
    await runDependency(createLottieCommand([input, output]));
    const rendered = await sharp(output).png().toBuffer({ resolveWithObject: true });
    if (rendered.info.format !== 'png') {
      throw new Error('lottie_convert.py did not produce a renderable SVG');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function runDependency(argv: readonly string[]): Promise<void> {
  const processHandle = spawnProcess(argv, { env: pickEnv(DEPENDENCY_ENV_NAMES), stdout: 'ignore' });
  const timeout = setTimeout(() => processHandle.kill(), 10_000);
  try {
    const exitCode = await processHandle.exited;
    if (exitCode !== 0) {
      throw new Error(`${argv[0] ?? 'Dependency'} probe failed with exit code ${exitCode}`);
    }
  } finally {
    clearTimeout(timeout);
  }
}

const DEPENDENCY_ENV_NAMES =
  process.platform === 'win32'
    ? ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
    : ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'];
