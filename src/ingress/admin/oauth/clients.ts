import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { mcpOauthClients } from '../../../store/schema/index.ts';
import { AdminQueryError } from '../audit/shared.ts';
import { readJsonObject } from '../http.ts';
import { fetchCimdClient, isCimdClientId } from './cimd.ts';
import { CIMD_CACHE_MS, MAX_UNUSED_DCR_CLIENTS } from './constants.ts';
import { oauthError, oauthJson } from './http.ts';
import { isAllowedRedirectUri } from './redirect.ts';
import type { OauthStore, ResolvedClient } from './types.ts';

export async function registerOauthClient(store: OauthStore, request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(request, 16_384);
  } catch (error) {
    return oauthError('invalid_client_metadata', error instanceof Error ? error.message : 'Invalid registration');
  }
  const redirectUris = body.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    redirectUris.some((uri) => typeof uri !== 'string' || !isAllowedRedirectUri(uri))
  ) {
    return oauthError('invalid_redirect_uri', 'redirect_uris must be HTTPS URLs, or HTTP localhost');
  }
  const method = body.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') {
    return oauthError(
      'invalid_client_metadata',
      'Only public clients with token_endpoint_auth_method none are supported',
    );
  }
  const clientName =
    typeof body.client_name === 'string' && body.client_name.trim().length > 0
      ? body.client_name.trim().slice(0, 200)
      : 'MCP client';
  const now = new Date().toISOString();
  const clientId = `mcp_${randomBytes(16).toString('base64url')}`;
  store.orm.transaction(
    () => {
      store.orm
        .insert(mcpOauthClients)
        .values({
          clientId,
          clientName,
          redirectUrisJson: JSON.stringify(redirectUris),
          tokenEndpointAuthMethod: 'none',
          registration: 'dcr',
          createdAt: now,
          updatedAt: now,
        })
        .run();
      dropOldestUnusedClients(store);
    },
    { behavior: 'immediate' },
  );
  return oauthJson(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  );
}

export async function resolveOauthClient(store: OauthStore, clientId: string): Promise<ResolvedClient> {
  if (clientId.length === 0) {
    throw new AdminQueryError('invalid_request', 'client_id is required');
  }
  const existing = store.orm.select().from(mcpOauthClients).where(eq(mcpOauthClients.clientId, clientId)).get();
  if (isCimdClientId(clientId)) {
    const stale =
      existing === undefined ||
      Date.parse(existing.updatedAt) + CIMD_CACHE_MS <= Date.now() ||
      existing.registration !== 'cimd';
    if (!stale && existing !== undefined) {
      return {
        clientId,
        clientName: existing.clientName,
        redirectUris: parseRedirectUris(existing.redirectUrisJson),
      };
    }
    let fetched: Awaited<ReturnType<typeof fetchCimdClient>>;
    try {
      fetched = await fetchCimdClient(clientId, store.cimdTransport, store.allowProxySynthetic);
    } catch (error) {
      throw new AdminQueryError(
        'invalid_client',
        error instanceof Error ? error.message : 'Client ID metadata document could not be fetched',
      );
    }
    for (const uri of fetched.redirectUris) {
      if (!isAllowedRedirectUri(uri)) {
        throw new AdminQueryError('invalid_client', 'Client ID metadata document lists an unsupported redirect_uri');
      }
    }
    const now = new Date().toISOString();
    if (existing === undefined) {
      store.orm
        .insert(mcpOauthClients)
        .values({
          clientId,
          clientName: fetched.clientName,
          redirectUrisJson: JSON.stringify(fetched.redirectUris),
          tokenEndpointAuthMethod: 'none',
          registration: 'cimd',
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } else {
      store.orm
        .update(mcpOauthClients)
        .set({
          clientName: fetched.clientName,
          redirectUrisJson: JSON.stringify(fetched.redirectUris),
          registration: 'cimd',
          updatedAt: now,
        })
        .where(eq(mcpOauthClients.clientId, clientId))
        .run();
    }
    return fetched;
  }
  if (existing === undefined || existing.registration !== 'dcr') {
    throw new AdminQueryError('invalid_client', 'Unknown client_id');
  }
  return {
    clientId,
    clientName: existing.clientName,
    redirectUris: parseRedirectUris(existing.redirectUrisJson),
  };
}

/**
 * Anyone can register, and the rows share the bot's database. The newest
 * registrations stay and older unused ones go, rather than refusing new ones at
 * the ceiling: a refusal would let a few hundred requests lock every real client
 * out. A client with a code or a grant, even a revoked one, is never dropped,
 * because it keeps using the ID it was given.
 */
function dropOldestUnusedClients(store: OauthStore): void {
  store.orm.run(sql`
    DELETE FROM mcp_oauth_clients WHERE id IN (
      SELECT client.id FROM mcp_oauth_clients AS client
      WHERE client.registration = 'dcr'
        AND NOT EXISTS (SELECT 1 FROM mcp_oauth_grants WHERE client_id = client.client_id)
        AND NOT EXISTS (SELECT 1 FROM mcp_oauth_codes WHERE client_id = client.client_id)
      ORDER BY client.id DESC
      LIMIT -1 OFFSET ${MAX_UNUSED_DCR_CLIENTS}
    )`);
}

function parseRedirectUris(raw: string): readonly string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((uri) => typeof uri !== 'string')) {
    throw new AdminQueryError('invalid_client', 'Stored redirect URIs are invalid', 500);
  }
  return parsed as string[];
}
