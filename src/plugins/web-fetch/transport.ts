import { type AddressPolicy, type ResolveHostname, resolveAllowedAddress } from '../../platform/public-http/address.ts';
import { type RequestHeaders, type RequestResolved, readBody } from '../../platform/public-http/request.ts';
import { textEncodingOf } from './charset.ts';
import { WebFetchError } from './shared.ts';

const MAX_REDIRECTS = 3;

export async function fetchWithRedirects(
  input: string,
  headers: RequestHeaders,
  signal: AbortSignal,
  resolveHostname: ResolveHostname,
  requestResolved: RequestResolved,
  policy: AddressPolicy,
  accepted: { readonly images: boolean },
): Promise<{ url: string; response: Response; kind: 'text' | 'image' }> {
  let url = parseUrl(input);
  for (let redirects = 0; ; redirects += 1) {
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const address = await resolveAllowedAddress(hostname, resolveHostname, policy);
    const response = await requestResolved(url, address, headers, signal);
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) {
      return { url: url.href, response, kind: responseKind(response, accepted.images) };
    }
    await response.body?.cancel().catch(() => undefined);
    if (redirects >= MAX_REDIRECTS) {
      throw new WebFetchError('too_many_redirects', `More than ${MAX_REDIRECTS} redirects`);
    }
    url = parseUrl(new URL(location, url).href);
  }
}

export function parseUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new WebFetchError('invalid_url', 'URL must be absolute');
  }
  const expectedPort = url.protocol === 'http:' ? '80' : url.protocol === 'https:' ? '443' : undefined;
  if (
    expectedPort === undefined ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0 ||
    (url.port.length > 0 && url.port !== expectedPort)
  ) {
    throw new WebFetchError(
      'invalid_url',
      'URL must use HTTP(S), default ports, and contain no credentials or fragment',
    );
  }
  return url;
}

/** The Referer value as a browser would send it: no credentials, no fragment. */
export function parseReferer(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new WebFetchError('invalid_referer', 'referer must be an absolute URL');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username.length > 0 || url.password.length > 0) {
    throw new WebFetchError('invalid_referer', 'referer must use HTTP(S) and contain no credentials');
  }
  url.hash = '';
  return url.href;
}

/**
 * Text is returned as text. An image is only accepted when the tool can store
 * one; SVG (`image/svg+xml`) stays text, like every other `+xml` type.
 */
function responseKind(response: Response, images: boolean): 'text' | 'image' {
  const encoding = response.headers.get('content-encoding');
  if (encoding !== null && encoding.toLowerCase() !== 'identity') {
    throw new WebFetchError('unsupported_encoding', `Unsupported content encoding: ${encoding}`);
  }
  const contentType = mediaTypeOf(response);
  if (
    contentType === undefined ||
    contentType.length === 0 ||
    contentType.startsWith('text/') ||
    contentType === 'application/json' ||
    contentType.endsWith('+json') ||
    contentType === 'application/xml' ||
    contentType.endsWith('+xml') ||
    contentType === 'application/javascript' ||
    contentType === 'application/x-javascript'
  ) {
    return 'text';
  }
  if (images && contentType.startsWith('image/')) {
    return 'image';
  }
  throw new WebFetchError('unsupported_content_type', `Unsupported content type: ${contentType}`);
}

export function mediaTypeOf(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
}

/**
 * Reads at most `maxBytes` from the wire. The decoded text can be longer in
 * UTF-8 than that: legacy charsets spend fewer bytes per character.
 */
export async function readTextBody(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const { bytes, truncated } = await readBody(response, maxBytes);
  const { encoding, declared } = textEncodingOf(bytes, response.headers.get('content-type'));
  try {
    // A declared charset decodes like a browser, bad bytes becoming U+FFFD. An undeclared
    // body must be strict UTF-8, or binary content would come back as text. Streaming holds
    // back a character the read limit cut in half instead of failing on it.
    const text = new TextDecoder(encoding, { fatal: !declared }).decode(bytes, { stream: truncated });
    return { text, truncated };
  } catch {
    throw new WebFetchError('invalid_text_encoding', 'Response is not valid UTF-8 and declares no charset');
  }
}
