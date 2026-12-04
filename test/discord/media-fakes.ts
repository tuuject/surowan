/**
 * Discord's CDN as the media downloader sees it: a `fetch` that serves only the
 * URLs it was told about, refuses everything else the way an expired signature
 * is refused (403), and records every request exactly as the downloader made it.
 *
 * A redirect behaves like undici's: with `redirect: 'error'` the request fails,
 * with `'manual'` the 3xx is handed back, and with any other mode it is
 * followed, at most {@link MAX_REDIRECTS} times. The options of a call are
 * those of its `Request` with `init` laid over them, and a call (or a body in
 * flight) whose signal aborted is cancelled, so what a downloader does with
 * redirects, headers and cancellation is what a test sees.
 */

interface ServedFile {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

/** One request the downloader made. */
export interface CdnRequest {
  readonly url: string;
  readonly redirect: RequestInit['redirect'];
  readonly headers: Readonly<Record<string, string>>;
}

export class FakeCdn {
  readonly requests: CdnRequest[] = [];
  readonly #files = new Map<string, ServedFile>();
  readonly #streams = new Map<string, { readonly chunks: number; readonly chunkBytes: number }>();
  readonly #redirects = new Map<string, string>();

  /** Makes `url` answer with these bytes. */
  serve(url: string, bytes: Uint8Array, contentType = 'application/octet-stream'): void {
    this.#files.set(url, { bytes, contentType });
  }

  /** Makes `url` answer with a body of `chunks` × `chunkBytes` that states no length up front. */
  serveStream(url: string, chunks: number, chunkBytes: number): void {
    this.#streams.set(url, { chunks, chunkBytes });
  }

  /** Makes `url` answer with a redirect to `location`. */
  redirect(url: string, location: string): void {
    this.#redirects.set(url, location);
  }

  /** The signatures expire: nothing served so far is served any more. */
  expireAll(): void {
    this.#files.clear();
    this.#streams.clear();
  }

  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => this.#serve(input, init, 0);

  /**
   * What a real client does with one call: options come from the `Request` when
   * one is given and `init` overrides them, a call that was cancelled before it
   * started never starts, and a followed redirect chain is bounded.
   */
  #serve(input: string | URL | Request, init: RequestInit | undefined, hops: number): Promise<Response> {
    const request = input instanceof Request ? input : undefined;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const redirect = init?.redirect ?? request?.redirect;
    const signal = init?.signal ?? request?.signal ?? undefined;
    // Headers given in `init` replace those of the Request, as `new Request(request, init)` does.
    const headers = new Headers(init?.headers ?? request?.headers);
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason as Error);
    }
    this.requests.push({ url, redirect, headers: Object.fromEntries(headers.entries()) });
    const location = this.#redirects.get(url);
    if (location !== undefined) {
      if (redirect === 'error') {
        return Promise.reject(new TypeError('fetch failed', { cause: new Error('unexpected redirect') }));
      }
      if (redirect === 'manual') {
        return Promise.resolve(new Response(null, { status: 302, headers: { location } }));
      }
      if (hops >= MAX_REDIRECTS) {
        return Promise.reject(new TypeError('fetch failed', { cause: new Error('redirect count exceeded') }));
      }
      // Followed: the next hop is a request of its own, with the options of this one.
      return this.#serve(
        location,
        { headers, ...(redirect === undefined ? {} : { redirect }), ...(signal === undefined ? {} : { signal }) },
        hops + 1,
      );
    }
    const stream = this.#streams.get(url);
    if (stream !== undefined) {
      let sent = 0;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              // A body in flight is cut off the moment the call is cancelled, whatever it still had queued.
              if (signal?.aborted === true) {
                controller.error(signal.reason);
                return;
              }
              signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
            },
            pull(controller) {
              if (sent >= stream.chunks) {
                controller.close();
                return;
              }
              sent += 1;
              controller.enqueue(new Uint8Array(stream.chunkBytes));
            },
          }),
          { status: 200 },
        ),
      );
    }
    const file = this.#files.get(url);
    if (file === undefined) {
      return Promise.resolve(new Response('expired', { status: 403 }));
    }
    return Promise.resolve(
      new Response(Buffer.from(file.bytes), {
        status: 200,
        headers: { 'content-type': file.contentType, 'content-length': String(file.bytes.byteLength) },
      }),
    );
  }
}

/** Most redirects a followed request takes before it gives up, as a real client does (undici stops at 20). */
const MAX_REDIRECTS = 20;
