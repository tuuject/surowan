/**
 * Reading media from Discord's CDN.
 *
 * An attachment's URL is signed and expires, so a stored row holds the
 * coordinates of its message (`<channel>:<message>:<attachment>`) and this
 * downloader asks Discord for the message again to get an address that works.
 * That address is data from outside the process: it is requested only when it
 * is an `https` URL on one of Discord's own CDN hosts, with no credentials and
 * no custom port, and a redirect is an error rather than a hop, so nothing
 * Discord (or anyone who got a message past it) writes can aim this process at
 * another host. The bot token is never sent to the CDN: the address is signed.
 */

import {
  type MediaDownloader,
  MediaTooLargeError,
  MediaUnavailableError,
  readBoundedBody,
  writeBoundedBody,
} from '../../../capabilities/media/download.ts';
import { parseDiscordMediaFileId } from '../../../platform/discord-media-ref.ts';
import { versionUserAgent } from '../../../platform/version.ts';
import type { DiscordTransport } from './transport.ts';

/** The hosts Discord serves attachments and avatars from. */
export const DISCORD_CDN_HOSTS: ReadonlySet<string> = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

/** The largest attachment this process downloads, as for every other host. */
export const DISCORD_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

/** The URL when it is an address this process may request, `null` for anything else. */
export function parseDiscordCdnUrl(address: string): URL | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const plain = url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '';
  return plain && DISCORD_CDN_HOSTS.has(url.hostname) ? url : null;
}

/** One request to the CDN: checked address, no redirects, and only a success is returned. */
async function requestCdn(address: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<Response> {
  const url = parseDiscordCdnUrl(address);
  if (url === null) {
    throw new Error('the attachment address is outside Discord CDN');
  }
  const response = await fetchImpl(url.href, {
    headers: { 'user-agent': versionUserAgent() },
    signal,
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Discord CDN download failed with status ${response.status}`);
  }
  return response;
}

/**
 * The whole body of one CDN address in memory, refusing anything over
 * `maxBytes`. For small things (an avatar); an attachment goes to a file.
 */
export async function fetchDiscordCdnBytes(
  address: string,
  options: { readonly signal: AbortSignal; readonly maxBytes: number; readonly fetch?: typeof fetch },
): Promise<Uint8Array> {
  const response = await requestCdn(address, options.signal, options.fetch ?? fetch);
  const chunks: Uint8Array[] = [];
  await readBoundedBody(
    response,
    options.maxBytes,
    () => new MediaTooLargeError('Discord', options.maxBytes),
    (chunk) => {
      chunks.push(chunk);
    },
  );
  return new Uint8Array(Buffer.concat(chunks));
}

export interface DiscordMediaClientOptions {
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Injectable for tests; the process's own `fetch` otherwise. */
  readonly fetch?: typeof fetch;
}

/**
 * Downloads one stored Discord attachment. It follows the current connection
 * and refuses explicitly when there is none, exactly like the Telegram one.
 */
export class DiscordMediaClient implements MediaDownloader {
  readonly #transport: () => DiscordTransport | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: DiscordMediaClientOptions) {
    this.#transport = options.transport;
    this.#fetch = options.fetch ?? fetch;
  }

  async download(fileId: string, destination: string, signal: AbortSignal): Promise<void> {
    const ref = parseDiscordMediaFileId(fileId);
    if (ref === null) {
      throw new Error('the file id is not a Discord media reference');
    }
    const transport = this.#transport();
    if (transport === undefined) {
      throw new Error('this process has no Discord media transport');
    }
    const message = await transport.getMessage(ref.channelId, ref.messageId, signal);
    // A deleted message, a deleted channel and a removed attachment are one case:
    // the picture is gone, which is not a failure of the download.
    const attachment =
      message?.id === ref.messageId ? message.attachments.find((entry) => entry.id === ref.attachmentId) : undefined;
    if (attachment === undefined) {
      throw new MediaUnavailableError('Discord');
    }
    if (attachment.size !== null && attachment.size > DISCORD_MAX_DOWNLOAD_BYTES) {
      throw new MediaTooLargeError('Discord');
    }
    const response = await requestCdn(attachment.url, signal, this.#fetch);
    await writeBoundedBody(response, destination, DISCORD_MAX_DOWNLOAD_BYTES, () => new MediaTooLargeError('Discord'));
  }
}
