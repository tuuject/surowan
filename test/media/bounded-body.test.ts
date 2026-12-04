/**
 * The bounded download helper both downloaders share (Telegram and Discord):
 * every early exit releases the response body, a short write is never silently
 * accepted, and a failed close cannot hide the failure that came first or leave
 * its partial file behind.
 *
 * `writeBoundedBody` runs for real over real `Response` bodies; only the file
 * handle is wrapped so a test can make a write short or a close fail.
 */
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { MediaTooLargeError, writeBoundedBody } from '../../src/capabilities/media/download.ts';
import { trackTempDirectory } from '../helpers.ts';
import { directories } from './fixtures.ts';

/** What the wrapped file handle does; reset before every test. */
const handle = vi.hoisted(() => ({
  /** Accepts at most this many bytes per `write` call; unlimited while 0. */
  writeAtMost: 0,
  /** Writes that reported zero bytes written, in a row, before one succeeds. */
  stalls: 0,
  failClose: false,
  failUnlink: false,
  writeCalls: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const file = await real.open(...args);
      return new Proxy(file, {
        get(target, property) {
          if (property === 'write') {
            return async (chunk: Uint8Array, offset = 0, length = chunk.byteLength - offset) => {
              handle.writeCalls += 1;
              if (handle.stalls > 0) {
                handle.stalls -= 1;
                return { bytesWritten: 0, buffer: chunk };
              }
              const accepted = handle.writeAtMost === 0 ? length : Math.min(length, handle.writeAtMost);
              return await target.write(chunk, offset, accepted);
            };
          }
          if (property === 'close') {
            return async () => {
              await target.close();
              if (handle.failClose) {
                throw new Error('close failed');
              }
            };
          }
          const value = Reflect.get(target, property) as unknown;
          return typeof value === 'function' ? (value as (...rest: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
    unlink: async (...args: Parameters<typeof real.unlink>) => {
      if (handle.failUnlink) {
        throw new Error('unlink failed');
      }
      return await real.unlink(...args);
    },
  };
});

afterEach(() => {
  handle.writeAtMost = 0;
  handle.stalls = 0;
  handle.failClose = false;
  handle.failUnlink = false;
  handle.writeCalls = 0;
});

async function workDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-bounded-body-'));
  trackTempDirectory(directories, directory);
  return directory;
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const tooLarge = (): Error => new MediaTooLargeError('Test');

/** A response whose body reports when the consumer let go of it. */
function watchedResponse(
  chunks: readonly Uint8Array[],
  headers: Record<string, string> = {},
): { readonly response: Response; readonly cancelled: () => boolean } {
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }),
    { status: 200, headers },
  );
  return { response, cancelled: () => cancelled };
}

test('a declared length over the limit releases the body before any byte is read', async () => {
  const destination = join(await workDirectory(), 'payload');
  const { response, cancelled } = watchedResponse([new Uint8Array(8)], { 'content-length': '999' });

  await expect(writeBoundedBody(response, destination, 100, tooLarge)).rejects.toBeInstanceOf(MediaTooLargeError);

  expect(cancelled()).toBe(true);
  // The refusal came before the file was created.
  expect(await exists(destination)).toBe(false);
});

test('a destination that cannot be created releases the body and reports that failure', async () => {
  const destination = join(await workDirectory(), 'missing-directory', 'payload');
  const { response, cancelled } = watchedResponse([new Uint8Array(8)]);

  await expect(writeBoundedBody(response, destination, 100, tooLarge)).rejects.toMatchObject({ code: 'ENOENT' });

  expect(cancelled()).toBe(true);
});

test('a destination that already exists is not overwritten and releases the body', async () => {
  const destination = join(await workDirectory(), 'payload');
  const first = watchedResponse([new Uint8Array([1, 2, 3])]);
  await writeBoundedBody(first.response, destination, 100, tooLarge);
  const second = watchedResponse([new Uint8Array([9, 9, 9])]);

  await expect(writeBoundedBody(second.response, destination, 100, tooLarge)).rejects.toMatchObject({
    code: 'EEXIST',
  });

  expect(second.cancelled()).toBe(true);
  expect([...(await readFile(destination))]).toEqual([1, 2, 3]);
});

test('a write that accepts only part of a chunk is repeated for the rest, so the file is complete', async () => {
  const destination = join(await workDirectory(), 'payload');
  const bytes = Uint8Array.from({ length: 10 }, (_unused, index) => index + 1);
  handle.writeAtMost = 3;

  await writeBoundedBody(new Response(bytes), destination, 100, tooLarge);

  expect([...(await readFile(destination))]).toEqual([...bytes]);
  // 10 bytes at most 3 at a time: the remainder was written, not dropped.
  expect(handle.writeCalls).toBe(4);
});

test('a write that makes no progress fails the download instead of looping, and leaves no file', async () => {
  const destination = join(await workDirectory(), 'payload');
  handle.stalls = 1_000;
  const { response, cancelled } = watchedResponse([new Uint8Array(8), new Uint8Array(8)]);

  await expect(writeBoundedBody(response, destination, 100, tooLarge)).rejects.toThrow(/no progress/);

  expect(handle.writeCalls).toBeLessThan(1_000);
  expect(cancelled()).toBe(true);
  expect(await exists(destination)).toBe(false);
});

test('a failed close after a stream failure keeps the stream failure and still removes the partial file', async () => {
  const destination = join(await workDirectory(), 'payload');
  handle.failClose = true;
  // The second chunk passes the limit: the primary failure is the size.
  const { response } = watchedResponse([new Uint8Array(60), new Uint8Array(60)]);

  await expect(writeBoundedBody(response, destination, 100, tooLarge)).rejects.toBeInstanceOf(MediaTooLargeError);

  expect(await exists(destination)).toBe(false);
});

test('a failed unlink after a failed download does not replace the failure that came first', async () => {
  const destination = join(await workDirectory(), 'payload');
  handle.failUnlink = true;
  const { response } = watchedResponse([new Uint8Array(60), new Uint8Array(60)]);

  await expect(writeBoundedBody(response, destination, 100, tooLarge)).rejects.toBeInstanceOf(MediaTooLargeError);
});

test('a close that fails after a complete body fails the download and removes the file', async () => {
  const destination = join(await workDirectory(), 'payload');
  handle.failClose = true;

  await expect(writeBoundedBody(new Response(new Uint8Array(8)), destination, 100, tooLarge)).rejects.toThrow(
    'close failed',
  );

  expect(await exists(destination)).toBe(false);
});

test('a download inside the limit still writes exactly the body', async () => {
  const destination = join(await workDirectory(), 'payload');
  const bytes = Uint8Array.from({ length: 64 }, (_unused, index) => index);

  await writeBoundedBody(new Response(bytes, { headers: { 'content-length': '64' } }), destination, 64, tooLarge);

  expect([...(await readFile(destination))]).toEqual([...bytes]);
});
