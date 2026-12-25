import { adminPublicOrigin } from '../../../platform/config/semantics.ts';
import type { Orm } from '../../../store/store.ts';
import { json } from '../../../admin-api/http.ts';
import { consentOauthRequest, pendingOauthRequest } from './authorize.ts';
import { type CimdTransport, DEFAULT_CIMD_TRANSPORT } from './cimd.ts';
import { registerOauthClient } from './clients.ts';
import { OAUTH_SCOPE_MCP, OAUTH_SCOPES_SUPPORTED } from './constants.ts';
import { authenticateOauthAccessToken, listOauthGrants, revokeOauthGrant } from './grants.ts';
import { oauthCorsPreflight, oauthError, oauthJson, oauthMethodNotAllowed } from './http.ts';
import { canonicalResource, MINIMAL_METADATA_PATH, resourceMetadataUrl } from './resource.ts';
import { handleOauthRevoke, handleOauthToken } from './tokens.ts';
import type { AuthenticatedOauthGrant, OauthGrantItem, OauthPendingRequest, OauthStore } from './types.ts';

/**
 * MCP OAuth authorization server and resource-server helpers. Constructed only
 * when `admin.public_url` is set, the same gate Passkeys use.
 */
export class McpOAuth implements OauthStore {
  readonly origin: string;
  readonly orm: Orm;
  readonly cimdTransport: CimdTransport;
  readonly allowProxySynthetic: boolean;

  constructor(
    orm: Orm,
    publicUrl: string,
    options: { readonly allowProxySynthetic: boolean; readonly cimdTransport?: CimdTransport },
  ) {
    this.orm = orm;
    this.origin = adminPublicOrigin(publicUrl);
    this.allowProxySynthetic = options.allowProxySynthetic;
    this.cimdTransport = options.cimdTransport ?? DEFAULT_CIMD_TRANSPORT;
  }

  wwwAuthenticate(variant: 'standard' | 'minimal' = 'standard'): string {
    return `Bearer realm="surowan", resource_metadata="${resourceMetadataUrl(this.origin, variant)}", scope="${OAUTH_SCOPE_MCP}"`;
  }

  /** Answers discovery, registration, token and revocation, the requests an app sends without a session. */
  async handlePublic(request: Request, url: URL): Promise<Response> {
    if (!isOauthPublicPath(url.pathname)) {
      return oauthError('not_found', 'Unknown OAuth path', 404);
    }
    if (request.method === 'OPTIONS') {
      return oauthCorsPreflight();
    }
    if (request.method === 'GET' && isProtectedResourcePath(url.pathname)) {
      return oauthJson({
        resource:
          url.pathname === MINIMAL_METADATA_PATH ? `${this.origin}/mcp/minimal` : canonicalResource(this.origin),
        authorization_servers: [this.origin],
        scopes_supported: [OAUTH_SCOPE_MCP],
        bearer_methods_supported: ['header'],
        resource_documentation: `${this.origin}/`,
      });
    }
    if (
      request.method === 'GET' &&
      (url.pathname === '/.well-known/oauth-authorization-server' ||
        url.pathname === '/.well-known/openid-configuration')
    ) {
      return oauthJson(authorizationServerMetadata(this.origin));
    }
    if (url.pathname === '/oauth/register' && request.method === 'POST') {
      return await registerOauthClient(this, request);
    }
    if (url.pathname === '/oauth/token' && request.method === 'POST') {
      return await handleOauthToken(this, request);
    }
    if (url.pathname === '/oauth/revoke' && request.method === 'POST') {
      return await handleOauthRevoke(this, request);
    }
    return oauthMethodNotAllowed(url.pathname.startsWith('/.well-known/') ? 'GET, OPTIONS' : 'POST, OPTIONS');
  }

  authenticateAccessToken(token: string, now = new Date()): AuthenticatedOauthGrant | null {
    return authenticateOauthAccessToken(this, token, now);
  }

  async pending(url: URL): Promise<OauthPendingRequest> {
    return await pendingOauthRequest(this, url);
  }

  async consent(
    userId: bigint,
    body: Record<string, unknown>,
    now = new Date(),
  ): Promise<{ readonly redirect: string }> {
    return await consentOauthRequest(this, userId, body, now);
  }

  listGrants(): readonly OauthGrantItem[] {
    return listOauthGrants(this);
  }

  revokeGrant(id: bigint, now = new Date()): void {
    revokeOauthGrant(this, id, now);
  }
}

export function oauthDisabled(): Response {
  return json({ error: 'mcp_oauth_disabled', message: 'Configure admin.public_url to enable MCP OAuth' }, 404);
}

function authorizationServerMetadata(origin: string): Record<string, unknown> {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [...OAUTH_SCOPES_SUPPORTED],
  };
}

function isProtectedResourcePath(pathname: string): boolean {
  return (
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname === '/.well-known/oauth-protected-resource/mcp' ||
    pathname === MINIMAL_METADATA_PATH
  );
}

function isOauthPublicPath(pathname: string): boolean {
  return (
    isProtectedResourcePath(pathname) ||
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname === '/.well-known/openid-configuration' ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke'
  );
}
