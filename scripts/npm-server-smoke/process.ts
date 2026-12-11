import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:net';

export interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd: string;
  readonly expected?: readonly (number | null)[];
  readonly echo?: boolean;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

export const activeChildren = new Set<ChildProcess>();
let receivedSignal: 'SIGINT' | 'SIGTERM' | undefined;

/**
 * On SIGINT/SIGTERM, kills every tracked child process group, runs `cleanup`,
 * and exits with the conventional signal exit code. Returns a function that
 * removes the handlers again.
 */
export function installSignalHandlers(cleanup: () => Promise<void>): () => void {
  const handleSignal = (signal: 'SIGINT' | 'SIGTERM'): void => {
    if (receivedSignal !== undefined) {
      return;
    }
    receivedSignal = signal;
    const exitCode = signal === 'SIGINT' ? 130 : 143;
    process.exitCode = exitCode;
    for (const child of activeChildren) {
      try {
        killProcessGroup(child, 'SIGKILL');
      } catch (error) {
        console.error(`Failed to kill child process group after ${signal}:`, error);
      }
    }
    void cleanup()
      .catch((error: unknown) => {
        console.error('Failed to remove npm smoke temporary directory:', error);
      })
      .finally(() => process.exit(exitCode));
  };
  const onSigint = (): void => handleSignal('SIGINT');
  const onSigterm = (): void => handleSignal('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  return () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  };
}

export async function run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  throwIfInterrupted();
  const result = await new Promise<RunResult>((resolveResult, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: sanitizedEnvironment(options.env),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (options.echo) {
        process.stdout.write(chunk);
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (options.echo) {
        process.stderr.write(chunk);
      }
    });
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      const timeoutError = new Error(
        `${command} ${args.join(' ')} exceeded its ${options.timeoutMs ?? 60_000} ms hard deadline\n${stdout}${stderr}`,
      );
      let failure: Error = timeoutError;
      try {
        killProcessGroup(child, 'SIGKILL');
      } catch (killError) {
        failure = new AggregateError([timeoutError, killError], 'Command timed out and process-group cleanup failed');
      } finally {
        disposeChild(child);
      }
      // Reject now rather than waiting for close: a descendant that survived
      // with inherited stdout/stderr must not keep the command pending forever.
      reject(failure);
    }, options.timeoutMs ?? 60_000);
    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', (code, signal) => {
      activeChildren.delete(child);
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolveResult({ code, signal, stdout, stderr });
    });
  });
  const expected = options.expected ?? [0];
  if (!expected.includes(result.code)) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.code ?? result.signal}\n${result.stdout}${result.stderr}`,
    );
  }
  return result;
}

export function sanitizedEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const environment = { ...process.env, ...overrides };
  for (const key of Object.keys(environment)) {
    if (key === 'NODE_PATH' || key === 'NODE_OPTIONS' || key.toLowerCase().startsWith('npm_config_')) {
      delete environment[key];
    }
  }
  return environment;
}

export function throwIfInterrupted(): void {
  if (receivedSignal !== undefined) {
    throw new Error(`npm server smoke test interrupted by ${receivedSignal}`);
  }
}

export function disposeChild(child: ChildProcess): void {
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

export function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }
}

export async function commandWorks(command: string, cwd: string): Promise<boolean> {
  try {
    await run(command, ['-version'], { cwd, timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

export async function freePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolveListen, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolveListen);
  });
  const address = listener.address();
  assert(address !== null && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => {
    listener.close((error) => (error === undefined ? resolveClose() : reject(error)));
  });
  return port;
}
