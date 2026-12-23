/**
 * The parts of MCP OAuth an outsider can push on: loopback callbacks, replayed
 * codes and refresh tokens, anonymous registration and metadata URLs.
 */
import { expect, test } from 'vitest';
import type { CimdTransport } from '../../src/ingress/admin/oauth/cimd.ts';
import { CIMD_MAX_BYTES, MAX_UNUSED_DCR_CLIENTS } from '../../src/ingress/admin/oauth/constants.ts';
import {
  accessStatus,
  approve,
  clientMetadataUrl,
  fixture,
  type OauthFixture,
  pending,
  redirectUri,
  register,
  token,
} from './mcp-oauth-fixtures.ts';

const chatGpt = { client_id: clientMetadataUrl, redirect_uri: redirectUri };

function count(oauth: OauthFixture, sql: string): number {
  return Number(oauth.store.db.prepare<[], { n: bigint }>(sql).get()?.n);
}

test('a native client may use any loopback port, and only the port may differ', async () => {
  // The document Claude Code publishes; it then listens on a random port.
  const client_id = 'https://claude.ai/oauth/claude-code-client-metadata';
  const oauth = await fixture({
    transport: {
      requestResolved: async () =>
        Response.json({
          client_id,
          client_name: 'Claude Code',
          redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
        }),
    },
  });
  const callback = 'http://localhost:54321/callback';
  expect(await pending(oauth, { client_id, redirect_uri: callback })).toMatchObject({
    status: 200,
    body: { redirect_uri: callback },
  });
  const request = await approve(oauth, { client_id, redirect_uri: callback });
  // The code stays bound to the exact callback it was issued for.
  expect(await token(oauth, { ...request, redirect_uri: 'http://localhost:54322/callback' })).toMatchObject({
    error: 'invalid_grant',
  });
  expect(await token(oauth, request)).toMatchObject({ status: 200 });

  for (const redirect_uri of [
    'http://localhost:54321/other',
    'http://localhost:54321/callback?next=1',
    'http://[::1]:54321/callback',
    'https://localhost:54321/callback',
    'http://localhost.evil.example:54321/callback',
  ]) {
    expect(await pending(oauth, { client_id, redirect_uri }), redirect_uri).toMatchObject({ status: 400 });
  }
});

test('an HTTPS callback still has to match its port', async () => {
  const oauth = await fixture();
  const client_id = await register(oauth, 'https://app.example.com/cb');
  expect(await pending(oauth, { client_id, redirect_uri: 'https://app.example.com:8443/cb' })).toMatchObject({
    status: 400,
  });
});

test('replaying a rotated refresh token ends the grant for both holders', async () => {
  const oauth = await fixture();
  const first = await token(oauth, await approve(oauth, chatGpt));
  const refresh = (refresh_token: string, client_id = clientMetadataUrl) =>
    token(oauth, { grant_type: 'refresh_token', refresh_token, client_id });
  const second = await refresh(first.refresh);
  expect(await accessStatus(oauth, second.access)).toBe(200);

  // A mismatched client proves nothing about the app, so it changes nothing.
  expect(await refresh(first.refresh, 'mcp_other')).toMatchObject({ error: 'invalid_grant' });
  expect(await accessStatus(oauth, second.access)).toBe(200);

  expect(await refresh(first.refresh)).toMatchObject({ status: 400, error: 'invalid_grant' });
  expect(await accessStatus(oauth, second.access)).toBe(401);
  expect(await refresh(second.refresh)).toMatchObject({ error: 'invalid_grant' });
  expect(count(oauth, 'SELECT COUNT(*) AS n FROM mcp_oauth_grants WHERE revoked_at IS NULL')).toBe(0);
});

test('replaying an authorization code ends the grant it produced, but only with its verifier', async () => {
  const oauth = await fixture();
  const request = await approve(oauth, chatGpt);
  const bystander = await token(oauth, await approve(oauth, chatGpt));
  const issued = await token(oauth, request);

  expect(await token(oauth, { ...request, code_verifier: 'x'.repeat(43) })).toMatchObject({ error: 'invalid_grant' });
  expect(await accessStatus(oauth, issued.access)).toBe(200);

  expect(await token(oauth, request)).toMatchObject({ status: 400, error: 'invalid_grant' });
  expect(await accessStatus(oauth, issued.access)).toBe(401);
  expect(await accessStatus(oauth, bystander.access)).toBe(200);
});

test('expired tokens are deleted, while a rotated refresh token stays until it expires', async () => {
  const oauth = await fixture();
  const first = await token(oauth, await approve(oauth, chatGpt));
  oauth.store.db
    .prepare("UPDATE mcp_oauth_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'access'")
    .run();
  await token(oauth, { grant_type: 'refresh_token', refresh_token: first.refresh, client_id: clientMetadataUrl });
  expect(count(oauth, "SELECT COUNT(*) AS n FROM mcp_oauth_tokens WHERE kind = 'access'")).toBe(1);
  expect(count(oauth, "SELECT COUNT(*) AS n FROM mcp_oauth_tokens WHERE kind = 'refresh'")).toBe(2);
});

test('anonymous registrations are capped without dropping a client that was approved', async () => {
  const oauth = await fixture();
  const uri = 'https://app.example.com/cb';
  const approved = await register(oauth, uri);
  await token(oauth, await approve(oauth, { client_id: approved, redirect_uri: uri }));
  const awaitingExchange = await register(oauth, uri);
  await approve(oauth, { client_id: awaitingExchange, redirect_uri: uri });
  const oldestUnused = await register(oauth, uri);
  let newest = '';
  for (let index = 0; index < MAX_UNUSED_DCR_CLIENTS; index += 1) {
    newest = await register(oauth, uri);
  }
  expect(count(oauth, 'SELECT COUNT(*) AS n FROM mcp_oauth_clients')).toBe(MAX_UNUSED_DCR_CLIENTS + 2);
  for (const [client_id, status] of [
    [approved, 200],
    [awaitingExchange, 200],
    [newest, 200],
    [oldestUnused, 400],
  ] as const) {
    expect((await pending(oauth, { client_id, redirect_uri: uri })).status).toBe(status);
  }
});

test('an oversized metadata document is abandoned at the limit', async () => {
  let pulled = 0;
  const oauth = await fixture({
    transport: {
      requestResolved: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 1_024;
              controller.enqueue(new Uint8Array(1_024));
            },
          }),
        ),
    },
  });
  expect(await pending(oauth)).toMatchObject({ status: 400, body: { error: 'invalid_client' } });
  expect(pulled).toBeLessThanOrEqual(CIMD_MAX_BYTES + 2_048);
});

test('metadata is requested from the address that was checked, and only a public one', async () => {
  const lookups: string[] = [];
  const connected: string[] = [];
  const answering = (address: string, family: 4 | 6): Partial<CimdTransport> => ({
    resolveHostname: async (hostname) => {
      lookups.push(hostname);
      return [{ address, family }];
    },
    requestResolved: async (_url, target) => {
      connected.push(target);
      return Response.json({ client_id: clientMetadataUrl, redirect_uris: [redirectUri] });
    },
  });
  expect((await pending(await fixture({ transport: answering('203.0.114.10', 4) }))).status).toBe(200);
  expect(lookups).toEqual(['chatgpt.com']);
  expect(connected).toEqual(['203.0.114.10']);

  for (const [address, family] of [
    ['127.0.0.1', 4],
    ['198.18.0.42', 4],
    ['fe90::1', 6],
    ['64:ff9b::7f00:1', 6],
    ['ff02::1', 6],
  ] as const) {
    const oauth = await fixture({ transport: answering(address, family) });
    expect(await pending(oauth), address).toMatchObject({ status: 400, body: { error: 'invalid_client' } });
  }
  expect(connected).toHaveLength(1);

  const behindProxy = await fixture({ transport: answering('198.18.0.42', 4), allowProxySynthetic: true });
  expect((await pending(behindProxy)).status).toBe(200);
});

test('an IP literal is refused as a metadata host before any lookup', async () => {
  const oauth = await fixture({
    transport: {
      resolveHostname: async () => {
        throw new Error('unexpected lookup');
      },
    },
  });
  for (const client_id of ['https://203.0.114.10/client.json', 'https://[2606:4700::1]/client.json']) {
    expect(await pending(oauth, { client_id })).toMatchObject({
      status: 400,
      body: { message: 'Client ID metadata URL must use a domain name' },
    });
  }
});
