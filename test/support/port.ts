/**
 * Ephemeral loopback ports for fixtures that hand a port to a server which
 * starts later.
 *
 * Picking a port by binding it and releasing it leaves a window in which
 * another process can take it; under file-level parallelism every worker is a
 * separate process, so that window is real. The port is still reserved with
 * `listen(0)` (the OS picks a free one), and the one place that starts a server
 * on the reserved port retries exactly once when the bind reports the port was
 * taken. Only that failure is retried: a real startup error must still fail the
 * test, so `withPortRetry` rethrows everything else untouched.
 */
import { createServer } from 'node:net';

/** Binds an ephemeral loopback port, then releases it and returns the number. */
export async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('reserved port did not report a listening address');
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return port;
}

/** True when `error` is the failure to bind `port`.
 *
 * Only the text form is recognised: `serve` redacts its message and throws a
 * fresh error, and a child process hands us its output, so both paths carry
 * Node's own `listen EADDRINUSE` diagnostic (a child wraps it in JSON). The
 * port is read from that same diagnostic — up to its line or closing quote —
 * not from elsewhere in the output: an unrelated line that happens to mention
 * `port` must not turn a different startup failure into a port collision.
 */
export function isPortTaken(error: unknown, port: number): boolean {
  const message = error instanceof Error ? error.message : String(error);
  for (const match of message.matchAll(/listen EADDRINUSE/g)) {
    const rest = message.slice((match.index ?? 0) + match[0].length);
    const end = rest.search(/["\r\n]/);
    const diagnostic = end === -1 ? rest : rest.slice(0, end);
    const reported = [...diagnostic.matchAll(/:(\d+)\b/g)].at(-1)?.[1];
    if (reported !== undefined && Number(reported) === port) {
      return true;
    }
  }
  return false;
}

/**
 * Runs `attempt` with a reserved port, retrying once with a fresh port if the
 * port was taken between reserving it and the server binding. Only that bind
 * failure is retried: any other error propagates, so a genuine startup failure
 * is never hidden by the retry.
 */
export async function withPortRetry<T>(attempt: (port: number) => Promise<T>): Promise<T> {
  // The first reservation is not retried: `listen(0)` itself reports EADDRINUSE
  // when the ephemeral range is exhausted, and the server under test has not
  // bound anything yet, so retrying it would only mask that.
  const first = await reservePort();
  try {
    return await attempt(first);
  } catch (error) {
    if (!isPortTaken(error, first)) {
      throw error;
    }
    return await attempt(await reservePort());
  }
}
