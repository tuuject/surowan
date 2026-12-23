import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import type { CimdTransport } from '../../src/ingress/admin/oauth/cimd.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';

export const origin = 'https://example.com';
export const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const clientMetadataUrl = 'https://chatgpt.com/oauth/client.json';
const password = 'fixture-correct-horse';
const base = 'http://127.0.0.1:8899';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

const chatGptTransport: CimdTransport = {
  resolveHostname: async () => [{ address: '203.0.114.10', family: 4 }],
  requestResolved: async (url) =>
    url.href === clientMetadataUrl
      ? Response.json({
          client_id: clientMetadataUrl,
          client_name: 'ChatGPT',
          redirect_uris: [redirectUri],
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        })
      : new Response('missing', { status: 404 }),
};

export async function fixture(
  options: {
    readonly enabled?: boolean;
    readonly transport?: Partial<CimdTransport>;
    readonly allowProxySynthetic?: boolean;
  } = {},
) {
  const enabled = options.enabled ?? true;
  const directory = await mkdtemp(join(tmpdir(), 'surowan-mcp-oauth-'));
  const path = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    path,
    testConfigJsonc(directory, (config) => {
      config.admin = {
        enabled: true,
        host: '127.0.0.1',
        port: 8899,
        session_ttl_hours: 12,
        ...(enabled ? { public_url: origin } : {}),
      };
      if (options.allowProxySynthetic === true) {
        config.web_fetch = { allow_proxy_synthetic_addresses: true };
      }
    }),
  );
  const loaded = await loadConfig(path);
  const store = await SqliteStore.open(loaded.config);
  cleanups.push(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const server = new AdminServer({
    store,
    configStore: await testConfigStore(loaded),
    oauthCimdTransport: { ...chatGptTransport, ...options.transport },
  });
  await createAdminAccount(store.orm, { username: 'owner', password });
  const login = await server.handle(
    new Request(`${base}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(enabled ? { origin } : {}),
      },
      body: JSON.stringify({ username: 'owner', password }),
    }),
  );
  expect(login.status).toBe(200);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  return { store, server, cookie };
}

export type OauthFixture = Awaited<ReturnType<typeof fixture>>;

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeQuery(challenge: string, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientMetadataUrl,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
    scope: 'mcp offline_access',
    state: 'xyz',
    ...extra,
  }).toString();
}

/** What the consent page asks before it shows the request. */
export async function pending(
  { server, cookie }: OauthFixture,
  extra: Record<string, string> = {},
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await server.handle(
    new Request(`${base}/api/oauth/pending?${authorizeQuery(pkce().challenge, extra)}`, { headers: { cookie } }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

export async function register({ server }: OauthFixture, uri: string, client_name = 'Registered'): Promise<string> {
  const response = await server.handle(
    new Request(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name, redirect_uris: [uri] }),
    }),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Approves a request as the administrator and returns the token request that redeems the code. */
export async function approve(
  { server, cookie }: OauthFixture,
  client: { readonly client_id: string; readonly redirect_uri: string },
): Promise<Record<string, string>> {
  const { verifier, challenge } = pkce();
  const response = await server.handle(
    new Request(`${base}/api/oauth/consent`, {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ approve: true, mode: 'read', code_challenge: challenge, ...client }),
    }),
  );
  expect(response.status).toBe(200);
  const code = new URL(((await response.json()) as { redirect: string }).redirect).searchParams.get('code') ?? '';
  return { grant_type: 'authorization_code', code, code_verifier: verifier, ...client };
}

/** Sends a request to a public OAuth path the way an app does, without a session. */
export async function send({ server }: OauthFixture, method: string, path: string, form?: Record<string, string>) {
  return await server.handle(
    new Request(`${base}${path}`, {
      method,
      ...(form === undefined
        ? {}
        : {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(form),
          }),
    }),
  );
}

export interface TokenAnswer {
  readonly status: number;
  readonly error: string | undefined;
  readonly access: string;
  readonly refresh: string;
}

export async function token(oauth: OauthFixture, form: Record<string, string>): Promise<TokenAnswer> {
  const response = await send(oauth, 'POST', '/oauth/token', form);
  const body = (await response.json()) as { error?: string; access_token?: string; refresh_token?: string };
  return {
    status: response.status,
    error: body.error,
    access: body.access_token ?? '',
    refresh: body.refresh_token ?? '',
  };
}

/** The status `/api/key` answers for an access token: 200 while it is live, 401 after. */
export async function accessStatus({ server }: OauthFixture, access: string): Promise<number> {
  const response = await server.handle(
    new Request(`${base}/api/key`, { headers: { authorization: `Bearer ${access}` } }),
  );
  return response.status;
}
