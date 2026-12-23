import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';

const origin = 'https://example.com';
const password = 'fixture-correct-horse';
const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
const clientMetadataUrl = 'https://chatgpt.com/oauth/client.json';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function fixture(enabled = true) {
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
    oauthFetch: async (input) => {
      if (input !== clientMetadataUrl) {
        return new Response('missing', { status: 404 });
      }
      return Response.json({
        client_id: clientMetadataUrl,
        client_name: 'ChatGPT',
        redirect_uris: [redirectUri],
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      });
    },
  });
  await createAdminAccount(store.orm, { username: 'owner', password });
  const login = await server.handle(
    new Request('http://127.0.0.1:8899/api/auth/login', {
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

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function authorizeQuery(challenge: string, extra: Record<string, string> = {}): string {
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

test('MCP OAuth stays closed until admin.public_url is set', async () => {
  const { server } = await fixture(false);
  const metadata = await server.handle(new Request('http://127.0.0.1:8899/.well-known/oauth-protected-resource'));
  expect(metadata.status).toBe(404);
  expect(await metadata.json()).toMatchObject({ error: 'mcp_oauth_disabled' });
  const denied = await server.handle(
    new Request('http://127.0.0.1:8899/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
  );
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toBe('Bearer realm="surowan"');
});

test('configured public_url publishes discovery metadata and a ChatGPT-compatible challenge', async () => {
  const { server } = await fixture();
  const resource = await server.handle(new Request('http://127.0.0.1:8899/.well-known/oauth-protected-resource/mcp'));
  expect(resource.status).toBe(200);
  expect(await resource.json()).toMatchObject({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
  });
  const as = await server.handle(new Request('http://127.0.0.1:8899/.well-known/oauth-authorization-server'));
  expect(await as.json()).toMatchObject({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
  const denied = await server.handle(
    new Request('http://127.0.0.1:8899/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
  );
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toContain(
    `resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  );
});

test('CIMD authorization code with PKCE issues a token that can call MCP', async () => {
  const { server, cookie } = await fixture();
  const { verifier, challenge } = pkce();
  const pending = await server.handle(
    new Request(`http://127.0.0.1:8899/api/oauth/pending?${authorizeQuery(challenge)}`, {
      headers: { cookie },
    }),
  );
  expect(pending.status).toBe(200);
  expect(await pending.json()).toMatchObject({ client_name: 'ChatGPT', redirect_uri: redirectUri });

  const consent = await server.handle(
    new Request('http://127.0.0.1:8899/api/oauth/consent', {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        approve: true,
        mode: 'read',
        client_id: clientMetadataUrl,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: `${origin}/mcp`,
        scope: 'mcp offline_access',
        state: 'xyz',
        response_type: 'code',
      }),
    }),
  );
  expect(consent.status).toBe(200);
  const { redirect } = (await consent.json()) as { redirect: string };
  const redirected = new URL(redirect);
  expect(redirected.origin + redirected.pathname).toBe(redirectUri);
  expect(redirected.searchParams.get('iss')).toBe(origin);
  expect(redirected.searchParams.get('state')).toBe('xyz');
  const code = redirected.searchParams.get('code');
  expect(code).toMatch(/^pwo_/);

  const tokenResponse = await server.handle(
    new Request('http://127.0.0.1:8899/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code ?? '',
        redirect_uri: redirectUri,
        client_id: clientMetadataUrl,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    }),
  );
  expect(tokenResponse.status).toBe(200);
  const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token: string };
  expect(tokens.access_token).toMatch(/^pwa_/);
  expect(tokens.refresh_token).toMatch(/^pwr_/);

  const ping = await server.handle(
    new Request('http://127.0.0.1:8899/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'surowan_key_show',
          arguments: {},
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
        },
      }),
    }),
  );
  expect(ping.status).toBe(200);
  expect(await ping.json()).toMatchObject({
    result: { structuredContent: { mode: 'read', kind: 'oauth' } },
  });

  const grants = await server.handle(new Request('http://127.0.0.1:8899/api/oauth/grants', { headers: { cookie } }));
  const listed = (await grants.json()) as { items: { id: string; client_name: string }[] };
  expect(listed.items).toEqual([expect.objectContaining({ client_name: 'ChatGPT' })]);

  const refresh = await server.handle(
    new Request('http://127.0.0.1:8899/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientMetadataUrl,
        resource: `${origin}/mcp`,
      }),
    }),
  );
  expect(refresh.status).toBe(200);
  const rotated = (await refresh.json()) as { access_token: string };
  expect(rotated.access_token).not.toBe(tokens.access_token);

  const revoke = await server.handle(
    new Request(`http://127.0.0.1:8899/api/oauth/grants/${listed.items[0]?.id}`, {
      method: 'DELETE',
      headers: { cookie, origin },
    }),
  );
  expect(revoke.status).toBe(200);
  const after = await server.handle(
    new Request('http://127.0.0.1:8899/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${rotated.access_token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    }),
  );
  expect(after.status).toBe(401);

  const revokedAgain = await server.handle(
    new Request('http://127.0.0.1:8899/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: rotated.access_token }),
    }),
  );
  expect(revokedAgain.status).toBe(200);
});

test('dynamic client registration still works for clients that cannot use CIMD', async () => {
  const { server, cookie } = await fixture();
  const registered = await server.handle(
    new Request('http://127.0.0.1:8899/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Cursor',
        redirect_uris: ['https://cursor.com/oauth/callback'],
        token_endpoint_auth_method: 'none',
      }),
    }),
  );
  expect(registered.status).toBe(201);
  const client = (await registered.json()) as { client_id: string };
  const { challenge } = pkce();
  const pending = await server.handle(
    new Request(
      `http://127.0.0.1:8899/api/oauth/pending?${authorizeQuery(challenge, {
        client_id: client.client_id,
        redirect_uri: 'https://cursor.com/oauth/callback',
      })}`,
      { headers: { cookie } },
    ),
  );
  expect(pending.status).toBe(200);
  expect(await pending.json()).toMatchObject({ client_name: 'Cursor' });
});

test('API keys still authenticate MCP after OAuth is enabled', async () => {
  const { server, cookie } = await fixture();
  const created = await server.handle(
    new Request('http://127.0.0.1:8899/api/api-keys', {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'cli', mode: 'read' }),
    }),
  );
  expect(created.status).toBe(200);
  const key = ((await created.json()) as { key: string }).key;
  const ping = await server.handle(
    new Request('http://127.0.0.1:8899/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      }),
    }),
  );
  expect(ping.status).toBe(200);
});
