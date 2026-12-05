import { type FileHandle, open, unlink } from 'node:fs/promises';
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
  /** `limitBytes` is the ceiling that was passed; the ordinary one is 20 MB, and the message names the one in force. */
  constructor(platform: string, limitBytes: number = DEFAULT_MEDIA_LIMIT_BYTES) {
    super(`${platform} media exceeds ${describeLimit(limitBytes)}`);
    this.name = 'MediaTooLargeError';
  }
}

const DEFAULT_MEDIA_LIMIT_BYTES = 20 * 1024 * 1024;

/** A whole number of MiB reads as "N MB" (the wording this limit has always had); anything else is in bytes. */
function describeLimit(bytes: number): string {
  const mebibytes = bytes / (1024 * 1024);
  return Number.isInteger(mebibytes) ? `${mebibytes} MB` : `${bytes} bytes`;
}

/**
 * The media is gone from where its host keeps it: the message was deleted or the
 * attachment removed. Unlike a failed download it is not worth retrying, and a
 * batch that holds other pictures can go on without this one. Only a host whose
 * downloader can tell the two apart raises it; every other failure stays the
 * plain error it always was.
 */
export class MediaUnavailableError extends ToolError {
  constructor(platform: string) {
    super(`${platform} media is no longer available`);
    this.name = 'MediaUnavailableError';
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
  const { body } = response;
  if (body === null) {
    throw new Error('the response has no body');
  }
  // Whatever ends this read before the body is consumed lets the connection go.
  const release = (): Promise<void> => body.cancel().catch(() => undefined);
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await release();
    throw tooLarge();
  }
  try {
    await beforeBody?.();
  } catch (error) {
    await release();
    throw error;
  }
  const reader = body.getReader();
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

/** Writes all of `chunk`: a write may accept only part of it, and the rest is not dropped. */
async function writeFully(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) {
      throw new Error('writing the download made no progress');
    }
    offset += bytesWritten;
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
  let file: FileHandle | undefined;
  let failure: { readonly error: unknown } | undefined;
  try {
    await readBoundedBody(
      response,
      maxBytes,
      tooLarge,
      async (chunk) => {
        if (file !== undefined) {
          await writeFully(file, chunk);
        }
      },
      async () => {
        file = await open(destination, 'wx', 0o600);
      },
    );
  } catch (error) {
    failure = { error };
  }
  try {
    await file?.close();
  } catch (error) {
    // A close that fails after a stream failure must not hide it; after a
    // complete body the failed close is the failure, because the file may not
    // hold everything that was written.
    failure ??= { error };
  }
  if (failure !== undefined) {
    // Best effort: the failure being reported is the one that came first.
    if (file !== undefined) {
      await unlink(destination).catch(() => undefined);
    }
    throw failure.error;
  }
}
