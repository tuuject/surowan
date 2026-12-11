import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  activeChildren,
  disposeChild,
  killProcessGroup,
  sanitizedEnvironment,
  throwIfInterrupted,
  type RunResult,
} from './process.ts';

export interface StartedServer {
  readonly child: ChildProcess;
  readonly exited: Promise<RunResult>;
  readonly output: () => string;
  readonly requestShutdown: () => void;
  readonly exitedBeforeShutdown: () => boolean;
}

export function startServer(executable: string, configPath: string, cwd: string): StartedServer {
  throwIfInterrupted();
  const child = spawn(executable, ['serve', '--config', configPath], {
    cwd,
    env: sanitizedEnvironment(),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeChildren.add(child);
  let output = '';
  let shutdownRequested = false;
  let exitedBeforeShutdown = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    output += chunk;
  });
  child.on('error', (error) => {
    output += `${error.stack ?? error.message}\n`;
  });
  child.on('exit', () => {
    exitedBeforeShutdown ||= !shutdownRequested;
  });
  const exited = new Promise<RunResult>((resolveExit) => {
    child.on('close', (code, signal) => resolveExit({ code, signal, stdout: output, stderr: '' }));
  });
  return {
    child,
    exited,
    output: () => output,
    requestShutdown: () => {
      shutdownRequested = true;
    },
    exitedBeforeShutdown: () => exitedBeforeShutdown,
  };
}

export async function waitForServerReady(started: StartedServer, port: number): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const line of started.output().split(/\r?\n/)) {
      try {
        const event = JSON.parse(line) as { event?: string; host?: string; port?: number };
        if (event.event === 'admin_started') {
          assert.equal(event.host, '127.0.0.1');
          assert.equal(event.port, port);
          return;
        }
      } catch (error) {
        if (error instanceof SyntaxError) {
          continue;
        }
        throw error;
      }
    }
    const outcome = await Promise.race([
      started.exited.then((result) => ({ kind: 'exit' as const, result })),
      new Promise<{ kind: 'wait' }>((resolveWait) => setTimeout(() => resolveWait({ kind: 'wait' }), 50)),
    ]);
    if (outcome.kind === 'exit') {
      throw new Error(`serve exited before admin_started\n${started.output()}`);
    }
  }
  throw new Error(`Timed out waiting for admin_started\n${started.output()}`);
}

export async function waitForPanel(port: number, started: StartedServer): Promise<string> {
  const deadline = Date.now() + 60_000;
  let lastError = '';
  while (Date.now() < deadline) {
    const outcome = await Promise.race([
      fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1_000) })
        .then(async (response) => ({ kind: 'response' as const, response, text: await response.text() }))
        .catch((error: unknown) => ({ kind: 'error' as const, error })),
      started.exited.then((result) => ({ kind: 'exit' as const, result })),
    ]);
    if (outcome.kind === 'exit') {
      throw new Error(`serve exited after admin_started but before HTTP readiness\n${started.output()}`);
    }
    if (outcome.kind === 'response') {
      if (outcome.response.status === 200) {
        return outcome.text;
      }
      lastError = `HTTP ${outcome.response.status}`;
    } else {
      lastError = String(outcome.error);
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(`Timed out waiting for the Admin Panel: ${lastError}\n${started.output()}`);
}

export async function probeAdminJavaScript(port: number, html: string): Promise<void> {
  const tags = html.match(/<script\b[^>]*>/gi) ?? [];
  const sources = tags.flatMap((tag) => {
    const source = /\bsrc="([^"]+)"/i.exec(tag)?.[1];
    return source === undefined ? [] : [source];
  });
  assert(sources.length > 0, 'Admin index must reference external JavaScript bundles');
  assert(
    tags.some((tag) => /type="module"/i.test(tag) && /\bsrc="/i.test(tag)),
    'Admin index must reference a module JavaScript bundle',
  );
  for (const source of sources) {
    const url = new URL(source, `http://127.0.0.1:${port}/`);
    assert.equal(url.origin, `http://127.0.0.1:${port}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200, `${source} must return HTTP 200`);
    assert.match(
      response.headers.get('content-type') ?? '',
      /^(?:text|application)\/(?:x-)?javascript\b/i,
      `${source} must have a JavaScript content type`,
    );
    const body = await response.text();
    assert(body.length > 0, `${source} must not be empty`);
  }
}

export async function stopServer(started: StartedServer): Promise<void> {
  started.requestShutdown();
  // Signal the process group even if the leader already exited: descendants
  // may still be alive. An exit observed before this request is always a failure.
  killProcessGroup(started.child, 'SIGTERM');
  let timeout: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      const timeoutError = new Error(`serve shutdown exceeded its 20000 ms hard deadline\n${started.output()}`);
      let failure: Error = timeoutError;
      try {
        killProcessGroup(started.child, 'SIGKILL');
      } catch (killError) {
        failure = new AggregateError([timeoutError, killError], 'serve shutdown and cleanup failed');
      } finally {
        disposeChild(started.child);
      }
      reject(failure);
    }, 20_000);
  });
  try {
    const result = await Promise.race([started.exited, deadline]);
    if (started.exitedBeforeShutdown()) {
      throw new Error(`serve exited before the smoke test requested shutdown\n${started.output()}`);
    }
    if (result.code !== 0) {
      throw new Error(`serve shutdown exited with ${result.code ?? result.signal}\n${started.output()}`);
    }
    activeChildren.delete(started.child);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}
