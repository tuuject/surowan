import { isIP } from 'node:net';
import {
  defaultResolveHostname,
  type ResolveHostname,
  resolveAllowedAddress,
} from '../../../plugins/web-fetch/address.ts';
import { defaultRequestResolved, readBody, type RequestResolved } from '../../../plugins/web-fetch/transport.ts';
import { CIMD_MAX_BYTES, CIMD_TIMEOUT_MS } from './constants.ts';

/**
 * How a metadata document is reached. The address policy sits outside these
 * hooks, so replacing them in a test never switches it off.
 */
export interface CimdTransport {
  readonly resolveHostname: ResolveHostname;
  readonly requestResolved: RequestResolved;
}

export const DEFAULT_CIMD_TRANSPORT: CimdTransport = {
  resolveHostname: defaultResolveHostname,
  requestResolved: defaultRequestResolved,
};

export interface CimdClient {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

export function isCimdClientId(clientId: string): boolean {
  try {
    const url = new URL(clientId);
    return url.protocol === 'https:' && url.pathname !== '/' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/**
 * Fetches the metadata document a client names as its ID. The URL is chosen by
 * whoever built the authorization link, so this shares `web_fetch`'s transport:
 * the name is resolved once, every answer has to be public, and the connection
 * goes to that address instead of resolving again. Redirects are not followed
 * and one deadline covers the lookup, the request and the body.
 */
export async function fetchCimdClient(
  clientId: string,
  transport: CimdTransport,
  allowProxySynthetic: boolean,
): Promise<CimdClient> {
  const url = new URL(clientId);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') {
    throw new Error('Client ID metadata URL must be an HTTPS URL without credentials or a fragment');
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) {
    throw new Error('Client ID metadata URL must use a domain name');
  }
  const signal = AbortSignal.timeout(CIMD_TIMEOUT_MS);
  const address = await beforeAbort(
    resolveAllowedAddress(url.hostname, transport.resolveHostname, { allowAll: false, allowProxySynthetic }),
    signal,
  );
  const response = await transport.requestResolved(url, address, { accept: 'application/json' }, signal);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Client ID metadata document could not be fetched');
  }
  const { bytes, truncated } = await readBody(response, CIMD_MAX_BYTES);
  if (truncated) {
    throw new Error('Client ID metadata document is too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Client ID metadata document is not JSON');
  }
  return parseCimdDocument(clientId, parsed);
}

export function parseCimdDocument(clientId: string, value: unknown): CimdClient {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Client ID metadata document must be a JSON object');
  }
  const record = value as Record<string, unknown>;
  if (record.client_id !== clientId) {
    throw new Error('Client ID metadata document client_id must match its URL');
  }
  const redirectUris = record.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    redirectUris.some((uri) => typeof uri !== 'string')
  ) {
    throw new Error('Client ID metadata document must list redirect_uris');
  }
  const clientName =
    typeof record.client_name === 'string' && record.client_name.trim().length > 0
      ? record.client_name.trim().slice(0, 200)
      : new URL(clientId).hostname;
  return { clientId, clientName, redirectUris: redirectUris as string[] };
}

/** A DNS lookup cannot be canceled, so the deadline stops waiting for it instead. */
async function beforeAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = (): void => reject(new Error('Client ID metadata host did not resolve in time'));
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([work, promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
