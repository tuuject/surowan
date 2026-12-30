import { join, resolve } from 'node:path';
import { type ServerType, serve } from '@hono/node-server';
import { AdminAuthError, json, redact } from '../../admin-api/http.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import { AdminQueryError, parseId } from '../../store/admin-query/common.ts';
import { WarningService } from '../../store/warnings.ts';
import { type ApiKeyPermissions, authenticateApiKey, invalidApiKeys, SESSION_PERMISSIONS } from './api-keys.ts';
import { AdminAuth } from './auth.ts';
import { claimPairing } from './clients/pairing.ts';
import { authenticateClientRequest } from './clients/signature.ts';
import {
  credentialLabel,
  gateProgrammaticCredential,
  isSignatureAuthorization,
  type ProgrammaticCredential,
} from './credential-gate.ts';
import { applyDisplay } from './display/index.ts';
import { DocsService } from './docs/service.ts';
import { closeServer, parseOriginHost } from './http.ts';
import { McpEndpoint, type McpEndpointDeps } from './mcp/index.ts';
import { McpOAuth, oauthDisabled } from './oauth/index.ts';
import type { AdminConfig, AdminServerOptions } from './options.ts';
import { AdminPasskeys } from './passkeys.ts';
import { withProtocolVersion } from './protocol.ts';
import { type AdminRoutes, createAdminRoutes } from './routes/index.ts';

export class AdminServer {
  readonly #admin: AdminConfig;
  readonly #options: AdminServerOptions;
  readonly #auth: AdminAuth;
  readonly #passkeys: AdminPasskeys | undefined;
  readonly #oauth: McpOAuth | undefined;
  readonly #secrets: SecretStore | undefined;
  readonly #routes: AdminRoutes;
  readonly #docs: DocsService;
  readonly #mcp: McpEndpoint;
  readonly #minimalMcp: McpEndpoint;
  #server: ServerType | undefined;

  constructor(options: AdminServerOptions) {
    this.#options = options;
    const config = options.configStore.current().config;
    const admin = config.admin;
    this.#admin = admin;
    const warnings = options.warnings ?? new WarningService(options.store.orm);
    this.#auth = new AdminAuth(options.store.orm, admin.session_ttl_hours, warnings);
    this.#passkeys =
      admin.public_url === undefined ? undefined : new AdminPasskeys(options.store.orm, this.#auth, admin.public_url);
    this.#oauth =
      admin.public_url === undefined
        ? undefined
        : new McpOAuth(options.store.orm, admin.public_url, {
            allowProxySynthetic: config.web_fetch?.allow_proxy_synthetic_addresses === true,
            ...(options.oauthCimdTransport === undefined ? {} : { cimdTransport: options.oauthCimdTransport }),
          });
    this.#secrets = options.secrets;
    // One cache for the Help Center: the MCP documentation tools and the
    // `/api/docs*` routes answer from the same catalog. The minimal endpoint
    // keeps its own, because its skill directory is a different one.
    this.#docs = new DocsService({
      ...(options.mcpSkillRoot === undefined ? {} : { skillRoot: options.mcpSkillRoot }),
      ...(options.mcpManualRoot === undefined ? {} : { manualRoot: options.mcpManualRoot }),
    });
    this.#routes = createAdminRoutes({
      options,
      staticDir: resolve(admin.static_dir ?? join(import.meta.dirname, '..', '..', '..', 'apps', 'admin-next', 'dist')),
      auth: this.#auth,
      passkeys: this.#passkeys,
      oauth: this.#oauth,
      warnings,
      docs: this.#docs,
    });
    const mcpDeps: McpEndpointDeps = {
      orm: options.store.orm,
      secrets: options.secrets,
      callAdmin: (request) => this.handle(request, 'mcp'),
      ...(options.mcpSkillRoot === undefined ? {} : { skillRoot: options.mcpSkillRoot }),
      ...(options.mcpManualRoot === undefined ? {} : { manualRoot: options.mcpManualRoot }),
      ...(this.#oauth === undefined ? {} : { oauth: this.#oauth }),
    };
    this.#mcp = new McpEndpoint({ ...mcpDeps, docs: this.#docs });
    this.#minimalMcp = new McpEndpoint(mcpDeps, 'minimal');
  }

  async start(): Promise<{ readonly hostname: string; readonly port: number }> {
    if (this.#server !== undefined) {
      throw new Error('Admin server is already listening');
    }
    this.#auth.purgeExpired();
    const invalidKeys = invalidApiKeys(this.#options.store.orm);
    if (invalidKeys.length > 0) {
      console.warn(
        JSON.stringify({
          event: 'api_key_invalid_permissions',
          count: invalidKeys.length,
          keys: invalidKeys.map((key) => ({ id: key.id, name: key.name, prefix: key.prefix })),
          at: new Date().toISOString(),
        }),
      );
    }
    const server = serve({
      // The socket address, not a forwarded header: a caller controls
      // X-Forwarded-For, so keying the login throttle on it let every attempt
      // pick a fresh bucket.
      fetch: (request, env) =>
        this.handle(request, 'incoming' in env ? (env.incoming.socket.remoteAddress ?? 'unknown') : 'unknown'),
      hostname: this.#admin.host,
      port: this.#admin.port,
      serverOptions: {
        // Idle header waiting and idle keep-alive sockets are cut at 30s, while
        // slow but actively streaming responses are not interrupted.
        headersTimeout: 30_000,
        keepAliveTimeout: 30_000,
      },
    });
    this.#server = server;
    try {
      // @hono/node-server binds asynchronously, so wait for the event before
      // treating the panel as listening. The error listener surfaces bind
      // failures such as EADDRINUSE instead of leaving only an unhandled
      // 'error' event on stderr.
      const { promise, resolve: settle, reject } = Promise.withResolvers<void>();
      server.once('listening', settle);
      server.once('error', reject);
      await promise;
    } catch (error) {
      this.#server = undefined;
      throw error;
    }
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Admin server did not report a listening address');
    }
    return { hostname: address.address, port: address.port };
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    await this.#routes.stop();
    if (server === undefined) {
      return;
    }
    await closeServer(server);
  }

  /** `clientAddress` is the transport peer; tests calling this directly share one. */
  async handle(request: Request, clientAddress = 'local'): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    try {
      const oauthPublic = await this.#handleOauthPublic(request, url);
      if (oauthPublic !== undefined) {
        return oauthPublic;
      }
      if (segments[0] === 'mcp') {
        if (segments.length === 2 && segments[1] === 'minimal') {
          return await this.#minimalMcp.handle(request);
        }
        if (segments.length === 1 || (segments.length === 2 && segments[1] === 'full')) {
          return await this.#mcp.handle(request);
        }
        return json({ error: 'not_found', message: 'Unknown MCP endpoint' }, 404);
      }
      if (segments[0] === 'api') {
        // The display wrapper sits outside the route groups on purpose: it sees
        // every answer once, so no route handler has to know that a caller asked
        // for blocks, and a route without a declaration cannot change behaviour.
        return withProtocolVersion(
          await applyDisplay(
            request,
            segments.slice(1),
            await this.#api(request, url, segments.slice(1), clientAddress),
          ),
        );
      }
      return await this.#routes.static(request, segments);
    } catch (error) {
      if (error instanceof AdminAuthError || error instanceof AdminQueryError) {
        return this.#apiOnly(
          segments,
          json(
            { error: redact(this.#secrets, error.code), message: redact(this.#secrets, error.message) },
            error.status,
          ),
        );
      }
      console.error(
        JSON.stringify({
          event: 'admin_request_failed',
          path: redact(this.#secrets, url.pathname),
          error: redact(this.#secrets, error),
          at: new Date().toISOString(),
        }),
      );
      return this.#apiOnly(segments, json({ error: 'internal_error', message: 'Admin request failed' }, 500));
    }
  }

  /**
   * The protocol version belongs to the API only: an MCP endpoint or a static
   * file is not part of it, and a refusal raised while serving one must not
   * start claiming a version.
   */
  #apiOnly(segments: readonly string[], response: Response): Response {
    return segments[0] === 'api' ? withProtocolVersion(response) : response;
  }

  /**
   * The `/api` dispatch contract: method and Origin gates, the API-key surface,
   * the session gate, then the route groups in their fixed order. A group that
   * does not recognise the path returns `undefined` and the next one runs.
   *
   * The caller of `handle` stamps the server protocol version on whatever comes
   * out of here, including every refusal below, so a client can learn the
   * version from a `401`, a `403` or a `405` and not only from a success.
   */
  async #api(request: Request, url: URL, segments: readonly string[], clientAddress: string): Promise<Response> {
    if (
      request.method !== 'GET' &&
      request.method !== 'POST' &&
      request.method !== 'PUT' &&
      request.method !== 'PATCH' &&
      request.method !== 'DELETE'
    ) {
      return json({ error: 'method_not_allowed', message: 'Unsupported method' }, 405);
    }
    if (
      request.method === 'POST' ||
      request.method === 'PUT' ||
      request.method === 'PATCH' ||
      request.method === 'DELETE'
    ) {
      const origin = request.headers.get('origin');
      if (origin !== null) {
        const originHost = parseOriginHost(origin);
        if (originHost === null) {
          return json({ error: 'bad_origin', message: 'Origin header is malformed' }, 400);
        }
        if (this.#passkeys === undefined ? originHost !== url.host : origin !== this.#passkeys.origin) {
          return json(
            {
              error: 'bad_origin',
              message:
                this.#passkeys === undefined
                  ? 'Cross-origin admin requests are rejected'
                  : 'Open the exact origin configured in admin.public_url to use this panel',
            },
            403,
          );
        }
      }
    }
    const routes = this.#routes;
    // The pairing claim is the one unauthenticated Admin API write: obtaining
    // the credential is the point, so it runs before both gates.
    if (request.method === 'POST' && segments.length === 2 && segments[0] === 'pairing' && segments[1] === 'claim') {
      return await claimPairing(this.#options.store.orm, request);
    }
    // Authorization never falls back to a panel cookie. A key or a signed
    // client authenticates, then the route's declared access decides whether
    // it may proceed; the same route groups serve both credentials.
    const authorization = request.headers.get('authorization');
    if (authorization !== null) {
      if (isSignatureAuthorization(authorization)) {
        const verified = await authenticateClientRequest(
          this.#options.store.orm,
          request,
          `${url.pathname}${url.search}`,
        );
        if (verified.kind === 'response') {
          return verified.response;
        }
        const client = verified.client;
        return await this.#authorizedRequest(verified.request, url, segments, {
          kind: 'client',
          id: client.id,
          name: client.name,
          mode: client.mode,
          permissions: client.permissions,
          fingerprint: client.fingerprint,
          secret: null,
        });
      }
      return await this.#apiKeyRequest(request, url, segments, authorization);
    }
    const authenticated = await routes.auth.handle(request, url, segments, clientAddress);
    if (authenticated.kind === 'response') {
      return authenticated.response;
    }
    const username = authenticated.session.username;
    const response = await this.#dispatchAuthenticated(
      request,
      url,
      segments,
      username,
      'session',
      SESSION_PERMISSIONS,
    );
    return response ?? json({ error: 'not_found', message: 'Unknown admin API route' }, 404);
  }

  /**
   * The authenticated dispatch shared by panel sessions and API keys. `caller`
   * is the credential class: programmatic credentials cannot reuse keychain
   * entries and must re-enter keys when they move an address. `apiKey` is the
   * caller's own plaintext key, scrubbed from inspection output even when no
   * SecretStore remembers it.
   */
  async #dispatchAuthenticated(
    request: Request,
    url: URL,
    segments: readonly string[],
    username: string,
    caller: 'session' | 'programmatic',
    permissions: ApiKeyPermissions,
    apiKey?: string,
  ): Promise<Response | undefined> {
    const routes = this.#routes;
    let response = await routes.control.handle(request, segments, username);
    response ??= await routes.tuning.handle(request, segments);
    response ??= await routes.toolModel.handle(request, segments);
    response ??= await routes.decisionGate.handle(request, url, segments, caller);
    response ??= await routes.mcpServers.handle(request, url, segments, caller);
    response ??= await routes.groupMemory.handle(request, url, segments);
    response ??= await routes.recurringAlarms.handle(request, url, segments, username);
    response ??= await routes.memory.handle(request, url, segments);
    response ??= await routes.admins.handle(request, segments);
    response ??= await routes.stickerSets.handle(request, segments);
    response ??= await routes.providers.handle(request, segments, caller);
    response ??= await routes.chats.handle(request, segments);
    // `GET prompts/global` / `prompts/group` stay on the shared inspection
    // surface; this dispatch returns `undefined` for them.
    response ??= await routes.prompts.handle(request, url, segments, username);
    response ??= await routes.mouthpiece.handle(request, segments);
    response ??= await routes.playground.handle(request, url, segments, username);
    response ??= await routes.telegram.handle(request, segments, caller);
    response ??= await routes.discord.handle(request, segments, caller);
    response ??= await routes.keychain.handle(request, url, segments);
    response ??= await routes.warnings.handle(request, url, segments);
    response ??= routes.catalog.handle(request, url, segments, permissions, caller);
    response ??= await routes.docs.handle(request, url, segments);
    response ??= await routes.live.handle(request, segments, caller);
    // After the core routes, so a plugin cannot take over one of theirs.
    response ??= await routes.plugins?.({ request, url, segments, actor: username, caller });
    if (response !== undefined) {
      return response;
    }
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed', message: 'Audit routes are read-only' }, 405);
    }
    response = await routes.inspection.inspect(request, url, segments, apiKey);
    response ??= await routes.inspection.list(url, segments, apiKey);
    return response;
  }

  /**
   * Bearer key authentication, then the shared gate. Account, credential and
   * API-key management are outside every programmatic credential's reach.
   * Unknown paths answer 403 rather than 404 so a key cannot enumerate the panel.
   */
  async #apiKeyRequest(
    request: Request,
    url: URL,
    segments: readonly string[],
    authorization: string,
  ): Promise<Response> {
    const scheme = 'Bearer ';
    const token =
      authorization.slice(0, scheme.length).toLowerCase() === scheme.toLowerCase()
        ? authorization.slice(scheme.length).trim()
        : '';
    const key = token.length === 0 ? null : authenticateApiKey(this.#options.store.orm, token);
    if (key !== null) {
      return await this.#authorizedRequest(request, url, segments, {
        kind: 'api_key',
        id: key.id,
        name: key.name,
        mode: key.mode,
        permissions: key.permissions,
        fingerprint: null,
        secret: token,
      });
    }
    const grant = token.length === 0 ? null : (this.#oauth?.authenticateAccessToken(token) ?? null);
    if (grant === null) {
      return json({ error: 'unauthenticated', message: 'A valid API key is required' }, 401);
    }
    return await this.#authorizedRequest(request, url, segments, {
      kind: 'oauth',
      id: grant.id,
      name: grant.name,
      mode: grant.mode,
      permissions: grant.permissions,
      fingerprint: null,
      secret: token,
    });
  }

  /**
   * The `AdminServer` half of the shared gate: secret registration needs this
   * instance, and the replay route plus the authenticated dispatch are here.
   * Everything else — identity document, exclusions, permission messages — is
   * decided by `gateProgrammaticCredential`.
   */
  async #authorizedRequest(
    request: Request,
    url: URL,
    segments: readonly string[],
    credential: ProgrammaticCredential,
  ): Promise<Response> {
    if (credential.secret !== null) {
      this.#secrets?.remember(credential.secret);
    }
    const gate = gateProgrammaticCredential(request, segments, credential);
    if (gate !== 'allowed') {
      return gate;
    }
    // Replay is a paid write that has no session route; it lives on the
    // inspection handler and is reachable only after the permission gate.
    if (
      segments[0] === 'invocations' &&
      segments.length === 3 &&
      segments[2] === 'replay' &&
      request.method === 'POST'
    ) {
      return await this.#routes.inspection.replay(request, parseId(segments[1] ?? '', 'id'));
    }
    const actor = credential.kind === 'client' ? 'client' : credential.kind === 'oauth' ? 'oauth' : 'api-key';
    return (
      (await this.#dispatchAuthenticated(
        request,
        url,
        segments,
        `${actor}:${credential.id.toString()}`,
        'programmatic',
        credential.permissions,
        credential.secret ?? undefined,
      )) ?? json({ error: 'forbidden', message: `${credentialLabel(credential)} cannot access this route` }, 403)
    );
  }

  async #handleOauthPublic(request: Request, url: URL): Promise<Response | undefined> {
    const oauthPath =
      url.pathname.startsWith('/.well-known/oauth-') ||
      url.pathname === '/.well-known/openid-configuration' ||
      url.pathname === '/oauth/register' ||
      url.pathname === '/oauth/token' ||
      url.pathname === '/oauth/revoke' ||
      url.pathname === '/oauth/authorize';
    if (!oauthPath) {
      return undefined;
    }
    if (url.pathname === '/oauth/authorize') {
      return this.#oauth === undefined ? oauthDisabled() : undefined;
    }
    if (this.#oauth === undefined) {
      return oauthDisabled();
    }
    return await this.#oauth.handlePublic(request, url);
  }
}
