import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { CIMD_MAX_BYTES, CIMD_TIMEOUT_MS, type OauthFetch } from './constants.ts';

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

export async function fetchCimdClient(
  clientId: string,
  fetchImpl: OauthFetch,
  resolveHost: boolean,
): Promise<CimdClient> {
  const url = new URL(clientId);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '') {
    throw new Error('Client ID metadata URL must be an HTTPS URL without credentials or a fragment');
  }
  if (isIP(url.hostname) !== 0) {
    throw new Error('Client ID metadata URL must use a domain name');
  }
  if (resolveHost) {
    await assertPublicHost(url.hostname);
  }
  const response = await fetchImpl(clientId, {
    method: 'GET',
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error('Client ID metadata document could not be fetched');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > CIMD_MAX_BYTES) {
    throw new Error('Client ID metadata document is too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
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

async function assertPublicHost(hostname: string): Promise<void> {
  const results = await lookup(hostname, { all: true });
  if (results.length === 0) {
    throw new Error('Client ID metadata host did not resolve');
  }
  for (const result of results) {
    if (!isPublicAddress(result.address)) {
      throw new Error('Client ID metadata host resolved to a non-public address');
    }
  }
}

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split('.').map((part) => Number(part));
    const [a, b] = parts;
    if (a === undefined || b === undefined) {
      return false;
    }
    if (a === 0 || a === 10 || a === 127 || a >= 224) {
      return false;
    }
    if (a === 169 && b === 254) {
      return false;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return false;
    }
    if (a === 192 && b === 168) {
      return false;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return false;
    }
    return true;
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return !(
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('::ffff:')
    );
  }
  return false;
}
