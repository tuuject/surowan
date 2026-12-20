import { afterEach, expect, test, vi } from 'vitest';
import { CONNECTION_READ_TIMEOUT_MS, fetchDiscordConnection, fetchTelegramConnection } from './connection-query.ts';

function hangingFetch() {
  let aborted = false;
  const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      const fail = () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal?.aborted) {
        fail();
      } else {
        signal?.addEventListener('abort', fail, { once: true });
      }
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, wasAborted: () => aborted };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a connection read aborts and fails after the deadline', async () => {
  vi.useFakeTimers();
  const hanging = hangingFetch();
  const pending = fetchTelegramConnection({ signal: new AbortController().signal });
  const rejection = expect(pending).rejects.toThrow('Reading the connection settings timed out');
  await vi.advanceTimersByTimeAsync(CONNECTION_READ_TIMEOUT_MS);
  await rejection;
  expect(hanging.wasAborted()).toBe(true);
  expect(hanging.fetchMock).toHaveBeenCalledTimes(1);
});

test('the session signal cancels a connection read', async () => {
  const hanging = hangingFetch();
  const controller = new AbortController();
  const pending = fetchDiscordConnection({ signal: controller.signal });
  const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await rejection;
  expect(hanging.wasAborted()).toBe(true);
});
