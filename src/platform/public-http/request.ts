import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { webFetchUserAgent } from '../version.ts';

export interface RequestHeaders {
  readonly accept: string;
  readonly referer?: string;
}

export type RequestResolved = (
  url: URL,
  address: string,
  headers: RequestHeaders,
  signal: AbortSignal,
) => Promise<Response>;

/**
 * One GET to an address the caller already checked. It never resolves the name
 * itself, so DNS cannot answer differently between the check and the request;
 * redirects come back as they are.
 */
export function defaultRequestResolved(
  url: URL,
  address: string,
  headers: RequestHeaders,
  signal: AbortSignal,
): Promise<Response> {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
    {
      protocol: url.protocol,
      hostname: address,
      port: url.port.length === 0 ? undefined : url.port,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      signal,
      headers: {
        accept: headers.accept,
        'accept-encoding': 'identity',
        connection: 'close',
        host: url.host,
        'user-agent': webFetchUserAgent(),
        ...(headers.referer === undefined ? {} : { referer: headers.referer }),
      },
      ...(url.protocol === 'https:' && isIP(hostname) === 0 ? { servername: hostname } : {}),
    },
    (incoming) => {
      const headers = new Headers();
      for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
        const name = incoming.rawHeaders[index];
        const value = incoming.rawHeaders[index + 1];
        if (name !== undefined && value !== undefined) {
          headers.append(name, value);
        }
      }
      const status = incoming.statusCode ?? 500;
      const hasBody = status !== 204 && status !== 205 && status !== 304;
      const body = hasBody ? (Readable.toWeb(incoming) as ReadableStream<Uint8Array>) : null;
      resolve(new Response(body, { status, statusText: incoming.statusMessage ?? '', headers }));
    },
  );
  request.once('error', reject);
  request.end();
  return promise;
}

/** Reads at most `maxBytes` and cancels the rest of the body. */
export async function readBody(response: Response, maxBytes: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  if (response.body === null) {
    return { bytes: Buffer.alloc(0), truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  while (true) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
    const available = maxBytes - size;
    if (next.value.byteLength > available) {
      if (available > 0) {
        chunks.push(next.value.subarray(0, available));
      }
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(next.value);
    size += next.value.byteLength;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}
