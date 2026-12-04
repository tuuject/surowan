import { open, unlink } from 'node:fs/promises';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { parseHostKind } from '../../platform/im-host/identity.ts';
import { ToolError } from '../../platform/tool-error.ts';

/**
 * The transport-neutral media download contract. One implementation per host
 * whose `mediaSource` is `download` lives in that host's adapter (the Telegram
 * one is `adapters/local-monolith/telegram/media.ts`, the Discord one
 * `adapters/local-monolith/discord/media.ts`); core only ever sees the
 * interface and the size-limit error.
 */
export interface MediaDownloader {
  download(fileId: string, destination: string, signal: AbortSignal): Promise<void>;
}

/**
 * The payload is larger than the 20 MB ceiling, whether that surfaced from the
 * response `content-length` or from the streamed byte count. HTTP callers can
 * map the type to their own response, such as the Admin panel's 413
 * `media_too_large`. The message names the platform the media came from, in the
 * words that platform's wording table gives it.
 */
export class MediaTooLargeError extends ToolError {
  constructor(platform: string) {
    super(`${platform} media exceeds 20 MB`);
    this.name = 'MediaTooLargeError';
  }
}

/**
 * The size-limit message for a stored media row. A row with no host (a Memo
 * blob read from disk) came from no platform, so the text names none.
 */
export function mediaTooLargeText(hostKind: string | undefined): string {
  return hostKind === undefined
    ? 'Media exceeds 20 MB'
    : `${hostExecutionProfile(parseHostKind(hostKind)).wording.platform} media exceeds 20 MB`;
}

/** The typed size-limit error for a stored media row; see {@link mediaTooLargeText}. */
export function mediaTooLarge(hostKind: string): MediaTooLargeError {
  return new MediaTooLargeError(hostExecutionProfile(parseHostKind(hostKind)).wording.platform);
}

/**
 * Feeds a response body to `sink` chunk by chunk and stops with `tooLarge()` the
 * moment `maxBytes` is passed, however the size was announced: a declared
 * `content-length` over the limit is refused before the first byte is read, and
 * the streamed count is checked again because a server can understate it or
 * send none.
 */
export async function readBoundedBody(
  response: Response,
  maxBytes: number,
  tooLarge: () => Error,
  sink: (chunk: Uint8Array) => Promise<void> | void,
  beforeBody?: () => Promise<void>,
): Promise<void> {
  if (response.body === null) {
    throw new Error('the response has no body');
  }
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw tooLarge();
  }
  await beforeBody?.();
  const reader = response.body.getReader();
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maxBytes) {
        throw tooLarge();
      }
      await sink(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Writes a response body to `destination` under the size limit. The file is
 * created exclusively, owner-only, and removed again when the body is not
 * complete, so a refused or failed download leaves nothing behind.
 */
export async function writeBoundedBody(
  response: Response,
  destination: string,
  maxBytes: number,
  tooLarge: () => Error,
): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let completed = false;
  try {
    await readBoundedBody(
      response,
      maxBytes,
      tooLarge,
      async (chunk) => {
        await handle?.write(chunk);
      },
      async () => {
        handle = await open(destination, 'wx', 0o600);
      },
    );
    completed = true;
  } finally {
    await handle?.close();
    if (handle !== undefined && !completed) {
      await unlink(destination).catch(() => undefined);
    }
  }
}
