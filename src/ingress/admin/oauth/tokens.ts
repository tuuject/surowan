import { randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import { mcpOauthClients, mcpOauthCodes, mcpOauthGrants, mcpOauthTokens } from '../../../store/schema/index.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { hashToken } from '../auth.ts';
import { readBoundedText } from '../../../admin-api/http.ts';
import {
  ACCESS_TOKEN_TTL_MS,
  OAUTH_ACCESS_PREFIX,
  OAUTH_CODE_PREFIX,
  OAUTH_REFRESH_PREFIX,
  OAUTH_TOKEN_BYTES,
  REFRESH_TOKEN_TTL_MS,
} from './constants.ts';
import { endOauthGrant, revokeOauthGrant } from './grants.ts';
import { oauthError, oauthJson } from './http.ts';
import { isCodeVerifier, pkceMatches } from './pkce.ts';
import { isCurrentResource, normalizeResource } from './resource.ts';
import type { OauthStore } from './types.ts';

export async function handleOauthToken(store: OauthStore, request: Request): Promise<Response> {
  let form: URLSearchParams;
  try {
    form = await readForm(request);
  } catch (error) {
    return oauthError('invalid_request', error instanceof Error ? error.message : 'Invalid token request');
  }
  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') {
    return store.orm.transaction(() => exchangeOauthCode(store, form), { behavior: 'immediate' });
  }
  if (grantType === 'refresh_token') {
    return store.orm.transaction(() => refreshOauthToken(store, form), { behavior: 'immediate' });
  }
  return oauthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

export async function handleOauthRevoke(store: OauthStore, request: Request): Promise<Response> {
  let form: URLSearchParams;
  try {
    form = await readForm(request);
  } catch {
    return oauthJson({}, 200);
  }
  const token = form.get('token') ?? '';
  if (token.length === 0) {
    return oauthJson({}, 200);
  }
  const now = new Date();
  // Only a live token speaks for the grant. One that was rotated out or expired
  // is already invalid, which RFC 7009 section 2.2 answers with a plain 200.
  const row = store.orm
    .select({ grantId: mcpOauthTokens.grantId })
    .from(mcpOauthTokens)
    .where(
      and(
        eq(mcpOauthTokens.tokenHash, hashToken(token)),
        isNull(mcpOauthTokens.revokedAt),
        gt(mcpOauthTokens.expiresAt, now.toISOString()),
      ),
    )
    .get();
  if (row !== undefined) {
    try {
      revokeOauthGrant(store, row.grantId, now);
    } catch (error) {
      if (!(error instanceof AdminQueryError) || error.code !== 'not_found') {
        throw error;
      }
    }
  }
  return oauthJson({}, 200);
}

/**
 * Runs inside one transaction with the grant and token inserts. A replayed code
 * means two parties held it and nothing tells them apart, so the grant it
 * produced ends too (RFC 6749 section 4.1.2). The verifier is checked first: a
 * code alone, say from a proxy log, must not be enough to disconnect an app.
 */
function exchangeOauthCode(store: OauthStore, form: URLSearchParams): Response {
  const code = form.get('code') ?? '';
  const verifier = form.get('code_verifier') ?? '';
  const redirectUri = form.get('redirect_uri') ?? '';
  const clientId = form.get('client_id') ?? '';
  if (!code.startsWith(OAUTH_CODE_PREFIX) || !isCodeVerifier(verifier) || clientId.length === 0) {
    return oauthError('invalid_grant', 'Authorization code, PKCE verifier and client_id are required');
  }
  let resource: string;
  try {
    resource = normalizeResource(store.origin, form.get('resource'));
  } catch (error) {
    return oauthError('invalid_target', error instanceof Error ? error.message : 'Invalid resource');
  }
  const now = new Date();
  const row = store.orm
    .select()
    .from(mcpOauthCodes)
    .where(eq(mcpOauthCodes.codeHash, hashToken(code)))
    .get();
  if (
    row === undefined ||
    row.clientId !== clientId ||
    row.redirectUri !== redirectUri ||
    row.resource !== resource ||
    !pkceMatches(verifier, row.codeChallenge)
  ) {
    return oauthError('invalid_grant', 'Authorization code is invalid');
  }
  if (row.consumedAt !== null) {
    if (row.grantId !== null) {
      endOauthGrant(store, row.grantId, now);
    }
    return oauthError('invalid_grant', 'Authorization code is invalid');
  }
  if (row.expiresAt <= now.toISOString()) {
    return oauthError('invalid_grant', 'Authorization code is invalid');
  }
  const client = store.orm.select().from(mcpOauthClients).where(eq(mcpOauthClients.clientId, clientId)).get();
  const grant = store.orm
    .insert(mcpOauthGrants)
    .values({
      clientId,
      clientName: client?.clientName ?? clientId,
      userId: row.userId,
      mode: row.mode,
      scope: row.scope,
      resource: row.resource,
      createdAt: now.toISOString(),
    })
    .returning({ id: mcpOauthGrants.id })
    .get();
  if (grant === undefined) {
    throw new Error('Could not persist the OAuth grant');
  }
  store.orm
    .update(mcpOauthCodes)
    .set({ consumedAt: now.toISOString(), grantId: grant.id })
    .where(eq(mcpOauthCodes.id, row.id))
    .run();
  return oauthJson(issueOauthTokens(store, grant.id, row.scope, now));
}

/**
 * Rotates the pair inside one transaction. A refresh token that was already
 * rotated means a copy is in use, and the server cannot tell which holder is the
 * app, so the whole grant ends and the administrator authorizes again (RFC 9700
 * section 4.14.2).
 */
function refreshOauthToken(store: OauthStore, form: URLSearchParams): Response {
  const refresh = form.get('refresh_token') ?? '';
  const clientId = form.get('client_id') ?? '';
  if (!refresh.startsWith(OAUTH_REFRESH_PREFIX) || clientId.length === 0) {
    return oauthError('invalid_grant', 'refresh_token and client_id are required');
  }
  try {
    normalizeResource(store.origin, form.get('resource'));
  } catch (error) {
    return oauthError('invalid_target', error instanceof Error ? error.message : 'Invalid resource');
  }
  const now = new Date();
  const row = store.orm
    .select({
      tokenId: mcpOauthTokens.id,
      grantId: mcpOauthGrants.id,
      clientId: mcpOauthGrants.clientId,
      scope: mcpOauthGrants.scope,
      resource: mcpOauthGrants.resource,
      expiresAt: mcpOauthTokens.expiresAt,
      tokenRevokedAt: mcpOauthTokens.revokedAt,
      grantRevokedAt: mcpOauthGrants.revokedAt,
    })
    .from(mcpOauthTokens)
    .innerJoin(mcpOauthGrants, eq(mcpOauthTokens.grantId, mcpOauthGrants.id))
    .where(and(eq(mcpOauthTokens.tokenHash, hashToken(refresh)), eq(mcpOauthTokens.kind, 'refresh')))
    .get();
  if (
    row === undefined ||
    row.grantRevokedAt !== null ||
    row.expiresAt <= now.toISOString() ||
    row.clientId !== clientId
  ) {
    return oauthError('invalid_grant', 'Refresh token is invalid');
  }
  if (row.tokenRevokedAt !== null) {
    endOauthGrant(store, row.grantId, now);
    return oauthError('invalid_grant', 'Refresh token is invalid');
  }
  // Access tokens of this grant are refused here, so a new pair would be useless.
  if (!isCurrentResource(store.origin, row.resource)) {
    return oauthError('invalid_grant', 'Refresh token was issued for another address of this panel');
  }
  const stamp = now.toISOString();
  store.orm
    .update(mcpOauthTokens)
    .set({ revokedAt: stamp })
    .where(and(eq(mcpOauthTokens.grantId, row.grantId), isNull(mcpOauthTokens.revokedAt)))
    .run();
  return oauthJson(issueOauthTokens(store, row.grantId, row.scope, now));
}

function issueOauthTokens(store: OauthStore, grantId: bigint, scope: string, now: Date): Record<string, unknown> {
  // Rotated refresh tokens stay until they expire: reuse detection needs them.
  store.orm.delete(mcpOauthTokens).where(lte(mcpOauthTokens.expiresAt, now.toISOString())).run();
  const access = `${OAUTH_ACCESS_PREFIX}${randomBytes(OAUTH_TOKEN_BYTES).toString('base64url')}`;
  store.orm
    .insert(mcpOauthTokens)
    .values({
      grantId,
      kind: 'access',
      tokenHash: hashToken(access),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS).toISOString(),
    })
    .run();
  const refresh = `${OAUTH_REFRESH_PREFIX}${randomBytes(OAUTH_TOKEN_BYTES).toString('base64url')}`;
  store.orm
    .insert(mcpOauthTokens)
    .values({
      grantId,
      kind: 'refresh',
      tokenHash: hashToken(refresh),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS).toISOString(),
    })
    .run();
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refresh,
    scope,
  };
}

async function readForm(request: Request): Promise<URLSearchParams> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    throw new Error('Token requests must be application/x-www-form-urlencoded');
  }
  return new URLSearchParams(await readBoundedText(request, 16_384));
}
