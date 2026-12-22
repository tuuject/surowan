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

/** True when `error` is the bind failure another process taking the port causes. */
export function isPortTaken(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /EADDRINUSE|address already in use/i.test(message);
}

/**
 * Runs `attempt` with a reserved port, retrying once with a fresh port if the
 * port was taken between reserving it and the server binding. Any other error
 * propagates, so a genuine startup failure is never hidden by the retry.
 */
export async function withPortRetry<T>(attempt: (port: number) => Promise<T>): Promise<T> {
  try {
    return await attempt(await reservePort());
  } catch (error) {
    if (!isPortTaken(error)) {
      throw error;
    }
    return await attempt(await reservePort());
  }
}
