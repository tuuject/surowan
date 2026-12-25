import { randomBytes } from 'node:crypto';
import { lte } from 'drizzle-orm';
import { mcpOauthCodes } from '../../../store/schema/index.ts';
import type { ApiKeyMode } from '../api-keys.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { hashToken } from '../auth.ts';
import { resolveOauthClient } from './clients.ts';
import { AUTH_CODE_TTL_MS, OAUTH_CODE_PREFIX, OAUTH_TOKEN_BYTES } from './constants.ts';
import { isCodeChallenge } from './pkce.ts';
import { appendRedirectParams, isAllowedRedirectUri, redirectUrisInclude } from './redirect.ts';
import { normalizeResource } from './resource.ts';
import { parseScope } from './scope.ts';
import { OAUTH_MODES, type OauthPendingRequest, type OauthStore, type ResolvedClient } from './types.ts';

export async function pendingOauthRequest(store: OauthStore, url: URL): Promise<OauthPendingRequest> {
  const parsed = await parseAuthorize(store, url.searchParams);
  return {
    client_id: parsed.client.clientId,
    client_name: parsed.client.clientName,
    redirect_uri: parsed.redirectUri,
    scope: parsed.scope,
    resource: parsed.resource,
    state: parsed.state,
  };
}

export async function consentOauthRequest(
  store: OauthStore,
  userId: bigint,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<{ readonly redirect: string }> {
  const params = authorizeParamsFromBody(body);
  const parsed = await parseAuthorize(store, params);
  const approve = body.approve === true;
  if (!approve) {
    return {
      redirect: appendRedirectParams(parsed.redirectUri, {
        error: 'access_denied',
        error_description: 'The administrator denied the request',
        iss: store.origin,
        ...(parsed.state === null ? {} : { state: parsed.state }),
      }),
    };
  }
  const mode = body.mode;
  if (typeof mode !== 'string' || !OAUTH_MODES.includes(mode as ApiKeyMode)) {
    throw new AdminQueryError('invalid_body', 'mode must be read, read_write, read_paid or all');
  }
  store.orm.delete(mcpOauthCodes).where(lte(mcpOauthCodes.expiresAt, now.toISOString())).run();
  const code = `${OAUTH_CODE_PREFIX}${randomBytes(OAUTH_TOKEN_BYTES).toString('base64url')}`;
  store.orm
    .insert(mcpOauthCodes)
    .values({
      codeHash: hashToken(code),
      clientId: parsed.client.clientId,
      userId,
      redirectUri: parsed.redirectUri,
      codeChallenge: parsed.challenge,
      resource: parsed.resource,
      scope: parsed.scope,
      mode: mode as ApiKeyMode,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + AUTH_CODE_TTL_MS).toISOString(),
    })
    .run();
  return {
    redirect: appendRedirectParams(parsed.redirectUri, {
      code,
      iss: store.origin,
      ...(parsed.state === null ? {} : { state: parsed.state }),
    }),
  };
}

async function parseAuthorize(
  store: OauthStore,
  params: URLSearchParams,
): Promise<{
  readonly client: ResolvedClient;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly scope: string;
  readonly resource: string;
  readonly state: string | null;
}> {
  if (params.get('response_type') !== 'code') {
    throw new AdminQueryError('invalid_request', 'response_type must be code');
  }
  const method = params.get('code_challenge_method');
  const challenge = params.get('code_challenge') ?? '';
  if (method !== 'S256' || !isCodeChallenge(challenge)) {
    throw new AdminQueryError('invalid_request', 'PKCE S256 code_challenge is required');
  }
  const redirectUri = params.get('redirect_uri') ?? '';
  if (!isAllowedRedirectUri(redirectUri)) {
    throw new AdminQueryError('invalid_request', 'redirect_uri is not allowed');
  }
  const clientId = params.get('client_id') ?? '';
  const client = await resolveOauthClient(store, clientId);
  if (!redirectUrisInclude(client.redirectUris, redirectUri)) {
    throw new AdminQueryError('invalid_request', 'redirect_uri is not registered for this client');
  }
  let scope: string;
  let resource: string;
  try {
    scope = parseScope(params.get('scope'));
    resource = normalizeResource(store.origin, params.get('resource'));
  } catch (error) {
    throw new AdminQueryError(
      'invalid_request',
      error instanceof Error ? error.message : 'Invalid authorization request',
    );
  }
  const state = params.get('state');
  return {
    client,
    redirectUri,
    challenge,
    scope,
    resource,
    state: state === null || state.length === 0 ? null : state,
  };
}

function authorizeParamsFromBody(body: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of [
    'response_type',
    'client_id',
    'redirect_uri',
    'code_challenge',
    'code_challenge_method',
    'scope',
    'resource',
    'state',
  ]) {
    const value = body[key];
    if (typeof value === 'string') {
      params.set(key, value);
    }
  }
  if (!params.has('response_type')) {
    params.set('response_type', 'code');
  }
  if (!params.has('code_challenge_method')) {
    params.set('code_challenge_method', 'S256');
  }
  return params;
}
