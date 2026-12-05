import { createHash } from 'node:crypto';
import type { SecretRef } from './config/index.ts';
import { readKeychain } from './keychain.ts';
import { pickEnv, readBoundedOutput, type SpawnedProcess, spawnProcess } from './subprocess.ts';

const MAX_SECRET_BYTES = 4_096;
const SECRET_TIMEOUT_MS = 5_000;
/**
 * Redaction replaces every occurrence of a known value, so a very short one
 * would mask ordinary words and digits and make the output useless without
 * protecting anything: nothing that short is a credential.
 */
const MIN_REDACTED_LENGTH = 6;
/**
 * How many plaintext values submitted through an API may be remembered. A
 * configured SecretRef lives as long as the process, but submissions arrive with
 * requests and must not accumulate without limit.
 */
const MAX_SUBMITTED_SECRETS = 64;

/**
 * A SecretRef that cannot be turned into a value: a missing environment
 * variable or keychain entry, a failing command, or an empty result. Callers
 * that can report it as a configuration problem rather than a crash
 * distinguish it by type.
 */
export class SecretResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretResolutionError';
  }
}

/**
 * A SecretRef that resolved, but to an empty value. Most callers treat it as
 * any other unusable secret; one whose feature is optional (the Telegram token)
 * may read it as "nothing configured".
 */
export class EmptySecretError extends SecretResolutionError {
  constructor() {
    super('Resolved secret is empty');
    this.name = 'EmptySecretError';
  }
}

export class SecretStore {
  readonly #keychainPath: string | undefined;
  readonly #values = new Set<string>();
  readonly #submitted: string[] = [];

  /**
   * `keychainPath` is the jar of the configuration being served (`keychainPath()` in
   * `keychain.ts`); a store without one only redacts and resolves no keychain entry.
   * The jar is read on every resolve, so a reload sees entries added since.
   */
  constructor(keychainPath?: string) {
    this.#keychainPath = keychainPath;
  }

  async resolve(reference: SecretRef): Promise<string> {
    let value: string;
    if ('jar' in reference) {
      value = await this.#resolveJar(reference.jar);
    } else if ('env' in reference) {
      const resolved = process.env[reference.env];
      if (resolved === undefined) {
        throw new SecretResolutionError(`Secret environment variable is not set: ${reference.env}`);
      }
      value = resolved;
    } else {
      value = await resolveCommand(reference.command);
    }
    if (value.length === 0) {
      throw new EmptySecretError();
    }
    this.#values.add(value);
    return value;
  }

  async #resolveJar(name: string): Promise<string> {
    if (this.#keychainPath === undefined) {
      throw new SecretResolutionError(`No keychain is configured to resolve entry ${name}`);
    }
    let jar: Awaited<ReturnType<typeof readKeychain>>;
    try {
      jar = await readKeychain(this.#keychainPath);
    } catch (error) {
      throw new SecretResolutionError(error instanceof Error ? error.message : String(error));
    }
    if (jar === null) {
      throw new SecretResolutionError(`Keychain does not exist: ${this.#keychainPath}`);
    }
    const entry = Object.hasOwn(jar, name) ? jar[name] : undefined;
    if (entry === undefined) {
      throw new SecretResolutionError(`Keychain has no entry ${name}: ${this.#keychainPath}`);
    }
    return entry.value;
  }

  /**
   * The entry's value for digesting, or `null` when the keychain cannot name
   * one: the file is absent, unreadable or still in the old format, or the
   * entry does not exist. Digests drive connection reuse only; the resolve
   * path reports the underlying problem when a rebuild actually needs the
   * value.
   */
  async #peekJar(name: string): Promise<string | null> {
    if (this.#keychainPath === undefined) {
      return null;
    }
    let jar: Awaited<ReturnType<typeof readKeychain>>;
    try {
      jar = await readKeychain(this.#keychainPath);
    } catch {
      return null;
    }
    const entry = jar === null ? undefined : Object.hasOwn(jar, name) ? jar[name] : undefined;
    return entry?.value ?? null;
  }

  /**
   * A content digest of what one SecretRef currently resolves to, without
   * resolving it: a keychain entry hashes to the SHA-256 of its value, an
   * `env` or `command` reference digests to the empty string because its value
   * is not ours to observe. The digest never leaves memory: it is not logged,
   * persisted or returned by any API. A `missing` marker stands for "the
   * entry (or the whole file) cannot be read right now" and can never equal a
   * hex digest.
   */
  async digestOf(reference: SecretRef): Promise<string> {
    if (!('jar' in reference)) {
      return '';
    }
    const value = await this.#peekJar(reference.jar);
    if (value === null) {
      return 'missing';
    }
    return createHash('sha256').update(value).digest('hex');
  }

  /**
   * Remembers plaintext that arrived with a request (the Admin Panel's API key
   * and header fields) so it can be redacted before it is written or sent
   * anywhere. The oldest entry is dropped once the bound is reached, which keeps
   * repeated submissions — a mistyped key, a probing session — from growing the
   * store and slowing every later redaction down.
   */
  remember(value: string): void {
    const existing = this.#submitted.indexOf(value);
    if (existing >= 0) {
      this.#submitted.splice(existing, 1);
    }
    this.#submitted.push(value);
    if (this.#submitted.length > MAX_SUBMITTED_SECRETS) {
      this.#submitted.shift();
    }
  }

  /**
   * Matches every known value against the original text and replaces the
   * merged spans at once. Replacing value by value let an earlier replacement
   * break a later match: with `abcdef` and `abcdef123456` both known, the
   * longer one came out as `[REDACTED]123456`.
   */
  redact(text: string): string {
    const spans: [number, number][] = [];
    for (const value of [...this.#values, ...this.#submitted]) {
      if (value.length < MIN_REDACTED_LENGTH) {
        continue;
      }
      for (let start = text.indexOf(value); start >= 0; start = text.indexOf(value, start + 1)) {
        spans.push([start, start + value.length]);
      }
    }
    if (spans.length === 0) {
      return text;
    }
    spans.sort((left, right) => left[0] - right[0]);
    let redacted = '';
    let cursor = 0;
    let [spanStart, spanEnd] = spans[0] ?? [0, 0];
    for (const [start, end] of spans.slice(1)) {
      if (start <= spanEnd) {
        spanEnd = Math.max(spanEnd, end);
        continue;
      }
      redacted += `${text.slice(cursor, spanStart)}[REDACTED]`;
      cursor = spanEnd;
      [spanStart, spanEnd] = [start, end];
    }
    return `${redacted}${text.slice(cursor, spanStart)}[REDACTED]${text.slice(spanEnd)}`;
  }

  redactError(error: unknown): string {
    return this.redact(formatErrorDetail(error));
  }
}

function formatErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    const detail = error.stack ?? `${error.name}: ${error.message}`;
    return error.cause === undefined ? detail : `${detail}\nCaused by: ${formatErrorDetail(error.cause)}`;
  }
  if (typeof error === 'string') {
    return error;
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Runs a secret command and returns its first line of output.
 *
 * Every way a command can fail to produce a value (it cannot be started, it
 * fails, it prints too much or something that is not text) is a
 * `SecretResolutionError` with a fixed message: the argument vector and the
 * output may carry the secret, so neither ever reaches an error message.
 */
async function resolveCommand(argv: readonly string[]): Promise<string> {
  let processHandle: SpawnedProcess;
  try {
    processHandle = spawnProcess(argv, {
      env: pickEnv(
        process.platform === 'win32'
          ? ['PATH', 'SystemRoot', 'WINDIR', 'USERPROFILE', 'TEMP', 'TMP']
          : ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR'],
      ),
      stdout: 'pipe',
    });
  } catch {
    throw new SecretResolutionError('Secret command could not be started');
  }
  // `exited` rejects the moment the command cannot start, which can be before
  // anything awaits it: observing it from the start keeps a missing executable
  // from surfacing as an unhandled rejection that ends the process.
  const exit = processHandle.exited.then(
    (code) => ({ started: true as const, code }),
    () => ({ started: false as const }),
  );
  if (processHandle.stdout === null) {
    processHandle.kill();
    throw new SecretResolutionError('Secret command output is unavailable');
  }
  const timeout = setTimeout(() => processHandle.kill(), SECRET_TIMEOUT_MS);
  try {
    let stdout: string;
    try {
      stdout = await readBoundedOutput(processHandle.stdout, MAX_SECRET_BYTES, () => {
        processHandle.kill();
        return new SecretResolutionError(`Secret command stdout exceeds ${MAX_SECRET_BYTES} bytes`);
      });
    } catch (error) {
      if (error instanceof SecretResolutionError) {
        throw error;
      }
      throw new SecretResolutionError('Secret command output is not valid text');
    }
    const result = await exit;
    if (!result.started) {
      throw new SecretResolutionError('Secret command could not be started');
    }
    if (result.code !== 0) {
      throw new SecretResolutionError(`Secret command failed with exit code ${result.code}`);
    }
    return stdout.replace(/\r?\n$/, '');
  } finally {
    clearTimeout(timeout);
  }
}
