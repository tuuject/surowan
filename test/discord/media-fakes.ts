/**
 * Discord's CDN as the media downloader sees it: a `fetch` that serves only the
 * URLs it was told about, refuses everything else the way an expired signature
 * is refused (403), and records every request exactly as the downloader made it.
 *
 * A redirect behaves like undici's: with `redirect: 'error'` the request fails,
 * with any other mode it is followed. That is the only difference a test needs
 * to tell a downloader that refuses redirects from one that follows them.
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

  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    this.requests.push({
      url,
      redirect: init?.redirect,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    const location = this.#redirects.get(url);
    if (location !== undefined) {
      if (init?.redirect === 'error') {
        return Promise.reject(new TypeError('fetch failed', { cause: new Error('unexpected redirect') }));
      }
      return this.fetch(location, init);
    }
    const stream = this.#streams.get(url);
    if (stream !== undefined) {
      let sent = 0;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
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
  };
}
