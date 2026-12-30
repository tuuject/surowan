/**
 * The shared harness for the `surowan-client` end-to-end suites.
 *
 * It builds the Go binary once per worker and stands up a real Admin server from
 * the repository's own fixture (`test/pairing/fixtures.ts`), so every suite below
 * runs the same client against the same server. A file needs a Go toolchain; it
 * is skipped when `go` is absent, and `SUROWAN_CLIENT_E2E=1` — which CI sets —
 * turns that skip into a failure, so the client is really exercised there.
 */
import { execFileSync, spawn } from 'node:child_process';
import { cp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { access } from 'node:fs/promises';
import { afterAll } from 'vitest';
import { createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { REPO_ROOT } from '../conventions/shared.ts';
import {
  installPairingHooks,
  makeScratchDirectory,
  pairingFixture,
  parseCliDocument,
  runServerCli,
} from '../pairing/fixtures.ts';

const CLIENT_MODULE = resolve(REPO_ROOT, 'client');
/** CI requires the run; a machine without Go skips it. */
export const CLIENT_E2E_REQUIRED = process.env.SUROWAN_CLIENT_E2E === '1';
const GO = process.env.GO ?? 'go';

export interface ClientResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ClientHarness {
  /** The built binary's absolute path. */
  readonly binary: string;
  readonly baseUrl: string;
  /** An API key with every grant. */
  readonly allKey: string;
  /** An API key with read permission only. */
  readonly readKey: string;
  /** A fresh, isolated credential directory. */
  home(): Promise<string>;
  /** Runs the binary against that directory. */
  run(home: string, args: readonly string[], stdin?: string): Promise<ClientResult>;
  /** A one-time pairing code printed by the real server CLI. */
  createPairingCode(): Promise<string>;
  /** The error document a failed run printed. */
  errorOf(result: ClientResult): Record<string, unknown>;
  /** The JSON object a successful run printed. */
  jsonOf(result: ClientResult): Record<string, unknown>;
}

export function goAvailable(): boolean {
  try {
    execFileSync(GO, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let pending: Promise<ClientHarness> | undefined;

/** A scratch directory the fixture's teardown removes. */
export { makeScratchDirectory };

/**
 * Registers the per-file teardown: the directories created so far are removed
 * when the file that called this finishes.
 *
 * It is called by each suite file rather than at module scope, because a shared
 * module registry runs this module's top level once — for whichever file imported
 * it first — and a teardown bound to that file would delete the next one's
 * directories while it was running.
 */
export function installClientHooks(): void {
  installPairingHooks();
}

/**
 * Builds the binary and starts the server, once per test file.
 *
 * A shared module registry keeps this memo across files, while the previous
 * file's teardown removed the directories it holds — so a harness whose binary is
 * gone is rebuilt instead of handed out.
 */
export async function clientHarness(): Promise<ClientHarness> {
  if (pending !== undefined) {
    const existing = await pending;
    if (await exists(existing.binary)) {
      return existing;
    }
  }
  pending = start();
  return pending;
}

async function exists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false,
  );
}

async function start(): Promise<ClientHarness> {
  if (!goAvailable()) {
    throw new Error('SUROWAN_CLIENT_E2E=1 requires a Go toolchain on PATH');
  }
  const directory = await makeScratchDirectory('surowan-client-bin-');
  const binary = join(directory, process.platform === 'win32' ? 'surowan-client.exe' : 'surowan-client');
  execFileSync(GO, ['build', '-o', binary, './cmd/surowan-client'], { cwd: CLIENT_MODULE, stdio: 'pipe' });

  // A manual tree built from the pages in this checkout, so the Help Center
  // read answers the same text the repository ships.
  const manualRoot = await makeScratchDirectory('surowan-client-manual-');
  for (const locale of ['zh', 'en']) {
    await cp(
      resolve(REPO_ROOT, 'apps/docs/content', locale, 'docs/developer/http'),
      join(manualRoot, locale, 'developer/http'),
      { recursive: true },
    );
  }
  const started = await pairingFixture({ withConfigReloader: true, manualRoot });
  // `makeScratchDirectory` registers the directories; the listener is closed here
  // so a suite that finishes does not leave a socket behind.
  afterAll(async () => {
    await started.close();
  });
  const allKey = createApiKey(started.store.orm, 'e2e-all', 'all').key;
  const readKey = createApiKey(started.store.orm, 'e2e-read', 'read').key;

  return {
    binary,
    baseUrl: started.baseUrl,
    allKey,
    readKey,
    home: () => makeScratchDirectory('surowan-client-home-'),
    run: (home, args, stdin) => run(binary, home, args, stdin),
    createPairingCode: async () => {
      const created = await runServerCli(started.configPath, [
        'pairing',
        'create',
        '--name',
        'surowan-client-e2e',
        '--mode',
        'all',
      ]);
      if (created.code !== 0) {
        throw new Error(`pairing create failed: ${created.stderr}`);
      }
      const code: unknown = parseCliDocument(created).code;
      if (typeof code !== 'string') {
        throw new Error('pairing create did not print a code');
      }
      return code;
    },
    errorOf,
    jsonOf,
  };
}

/** Runs the binary on an isolated credential directory. */
function run(binary: string, home: string, args: readonly string[], stdin?: string): Promise<ClientResult> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    APPDATA: join(home, 'appdata'),
  };
  delete env.SUROWAN_ENDPOINT;
  delete env.SUROWAN_API_KEY;
  return new Promise<ClientResult>((resolveRun, reject) => {
    const child = spawn(binary, [...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
    // A command that does not read its stdin exits before the write lands, and the
    // resulting EPIPE is a normal outcome rather than a crash.
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin ?? '');
  });
}

/** The error document `run` printed, so a test can name the refusal it wants. */
export function errorOf(result: ClientResult): Record<string, unknown> {
  const parsed: unknown = JSON.parse(result.stderr);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`stderr was not a JSON document: ${result.stderr}`);
  }
  return parsed as Record<string, unknown>;
}

export function jsonOf(result: ClientResult): Record<string, unknown> {
  if (result.stderr !== '') {
    throw new Error(`stderr was not empty: ${result.stderr}`);
  }
  const parsed: unknown = JSON.parse(result.stdout);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('stdout was not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/**
 * A stand-in server that reports a protocol version, or none. The real server
 * answers `1`; this is the only way to see the refusal without a second build.
 */
export async function startVersionServer(
  header: string | undefined,
): Promise<{ readonly url: string; close(): Promise<void> }> {
  const server = createServer((_request, response) => {
    if (header !== undefined) {
      response.setHeader('x-surowan-protocol-version', header);
    }
    response.setHeader('content-type', 'application/json');
    response.end('{"groups":[]}');
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the version server did not bind');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}

/** Logs a client in with an API key, which most suites need first. */
export async function loginWithKey(harness: ClientHarness, home: string, key: string): Promise<void> {
  const saved = await harness.run(home, ['login', '--endpoint', harness.baseUrl, '--api-key', key]);
  if (saved.code !== 0) {
    throw new Error(`login failed: ${saved.stderr}`);
  }
}

/**
 * Pairs a fresh credential directory with the running server, which is what a
 * suite needs to see the signed-request path rather than the bearer one.
 */
export async function pairedHome(harness: ClientHarness): Promise<string> {
  const home = await harness.home();
  const initialised = await harness.run(home, ['auth', 'init', '--json']);
  if (initialised.code !== 0) {
    throw new Error(`auth init failed: ${initialised.stderr}`);
  }
  const code = await harness.createPairingCode();
  const paired = await harness.run(home, ['auth', 'pair', '--endpoint', harness.baseUrl, '--code', code]);
  if (paired.code !== 0) {
    throw new Error(`auth pair failed: ${paired.stderr}`);
  }
  return home;
}
