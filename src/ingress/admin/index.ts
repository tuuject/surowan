import { join, resolve } from 'node:path';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { type ServerType, serve } from '@hono/node-server';
import type { MediaDownloader } from '../../capabilities/media/download.ts';
import type { MemoBlobStore } from '../../context/memo-pad/blobs.ts';
import type { ImageBridge } from '../../image/bridge/index.ts';
import type { ImageService } from '../../image/service.ts';
import type { BucketScheduler } from '../../orchestration/scheduler/index.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import type { ConfigController } from '../../platform/config/write.ts';
import type { ImConnectionRegistry } from '../../platform/im-connection.ts';
import type { McpServerToolListing } from '../../capabilities/mcp/support.ts';
import type { AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import type { McpServerAvailability } from '../../platform/warning-catalog.ts';
import type { SearchProviderRule } from '../../platform/web-search.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import type { RecurringAlarmService } from '../../store/recurring-alarms/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import { WarningService } from '../../store/warnings.ts';
import { authenticateApiKey, invalidApiKeys } from './api-keys.ts';
import { AdminQueryError, parseId } from './audit/shared.ts';
import { AdminAuth, AdminAuthError } from './auth.ts';
import { claimPairing } from './clients/pairing.ts';
import { authenticateClientRequest } from './clients/signature.ts';
import {
  credentialLabel,
  gateProgrammaticCredential,
  isSignatureAuthorization,
  type ProgrammaticCredential,
} from './credential-gate.ts';
import { closeServer, json, parseOriginHost, redact } from './http.ts';
import { McpEndpoint } from './mcp/index.ts';
import { AdminPasskeys } from './passkeys.ts';
import type { PlaygroundAdminDeps } from './playground/index.ts';
import { type AdminRoutes, createAdminRoutes } from './routes/index.ts';
import type { LiveStreamOptions } from './routes/live.ts';

export type AdminConfig = NonNullable<RawConfig['admin']>;

/** Replay-only template and model overrides. Runtime protocol and other fixed prompt parts are never writable. */
export interface ReplayInvocationInput {
  readonly global_prompt?: string;
  readonly group_prompt?: string;
  readonly before_send_id?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly thinking_level?: ModelThinkingLevel;
}

/** The read-only replay selection a preflight accepts; absent model fields inherit the Chat settings. */
export type ReplayPreflightSelection = Pick<
  ReplayInvocationInput,
  'before_send_id' | 'provider' | 'model' | 'thinking_level'
>;

export interface AdminServerOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  /** Live IM connection state; absent in standalone panels, which report disabled. */
  readonly connections?: ImConnectionRegistry;
  readonly scheduler?: BucketScheduler;
  readonly tasks?: LongTaskService;
  /** Admin-defined recurring alarms; absent in panels without a Scheduler, whose routes answer 503. */
  readonly recurringAlarms?: RecurringAlarmService;
  readonly modelSwitcher?: AgentModelSwitcher;
  readonly configReloader?: ConfigController;
  /** Memo Pad blob storage; absent uses the configured `data_dir`. */
  readonly memoBlobs?: MemoBlobStore;
  /** Registers panel-supplied plaintext secrets before they are written or sent. */
  readonly secrets?: SecretStore;
  /** Image generation service; absent when the host runs without one. */
  readonly imageService?: ImageService;
  /** The image bridge; absent without image generation. */
  readonly imageBridge?: ImageBridge;
  /** Playground rooms: store, write ingress and local picture store. */
  readonly playground?: PlaygroundAdminDeps;
  /** Starts the graceful shutdown that exits with the restart code. */
  readonly requestRestart?: () => void;
  /** Replays one audit invocation; absent when the agent runtime is not wired. */
  readonly replayInvocation?: (id: bigint, input: ReplayInvocationInput, signal: AbortSignal) => Promise<unknown>;
  /** Read-only replay checks and retained editable templates; neither calls a model. */
  readonly replayPreflight?: (id: bigint, selection?: ReplayPreflightSelection) => unknown;
  readonly invocationPrompts?: (id: bigint) => unknown;
  /** Telegram bytes stay on the server; the caller can only name invocation-associated media IDs. */
  readonly mediaDownloader?: MediaDownloader;
  readonly shutdownSignal?: AbortSignal;
  /** Shared with the scheduler so invocations and login attempts feed the same warnings. */
  readonly warnings?: WarningService;
  /** Live per-alias MCP availability for the standing warnings; absent outside `serve`. */
  readonly mcpServerStates?: (() => readonly McpServerAvailability[]) | undefined;
  /** Advertised tools per MCP alias for the servers page; absent outside `serve`. */
  readonly mcpServerTools?: (() => readonly McpServerToolListing[]) | undefined;
  /** Search providers registered by the loaded plugins; absent uses the bundled set. */
  readonly searchProviders?: readonly SearchProviderRule[];
  /** Live stream timers and cap; tests shorten the intervals instead of waiting out seconds. */
  readonly liveStreams?: LiveStreamOptions;
  /** Override for the MCP skill directory; tests and packaged hosts may relocate it. */
  readonly mcpSkillRoot?: string;
}

export class AdminServer {
  readonly #admin: AdminConfig;
  readonly #options: AdminServerOptions;
  readonly #auth: AdminAuth;
  readonly #passkeys: AdminPasskeys | undefined;
  readonly #secrets: SecretStore | undefined;
  readonly #healthAbort = new AbortController();
  readonly #healthChecks = new Set<Promise<unknown>>();
  readonly #mouthpieceDrafts = new Set<Promise<unknown>>();
  readonly #routes: AdminRoutes;
  readonly #mcp: McpEndpoint;
  #server: ServerType | undefined;
  #payloadClear: Promise<number> | undefined;

  constructor(options: AdminServerOptions) {
    this.#options = options;
    const config = options.configStore.current().config;
    const admin = config.admin;
    this.#admin = admin;
    const warnings = options.warnings ?? new WarningService(options.store.orm);
    this.#auth = new AdminAuth(options.store.orm, admin.session_ttl_hours, warnings);
    this.#passkeys =
      admin.public_url === undefined ? undefined : new AdminPasskeys(options.store.orm, this.#auth, admin.public_url);
    this.#secrets = options.secrets;
    this.#routes = createAdminRoutes({
      options,
      staticDir: resolve(admin.static_dir ?? join(import.meta.dirname, '..', '..', '..', 'apps', 'admin-next', 'dist')),
      auth: this.#auth,
      passkeys: this.#passkeys,
      healthSignal: AbortSignal.any([
        this.#healthAbort.signal,
        ...(options.shutdownSignal === undefined ? [] : [options.shutdownSignal]),
      ]),
      healthChecks: this.#healthChecks,
      mouthpieceDrafts: this.#mouthpieceDrafts,
      warnings,
      payloadClear: {
        current: () => this.#payloadClear,
        set: (value) => {
          this.#payloadClear = value;
        },
      },
    });
    this.#mcp = new McpEndpoint({
      orm: options.store.orm,
      secrets: options.secrets,
      callAdmin: (request) => this.handle(request, 'mcp'),
      ...(options.mcpSkillRoot === undefined ? {} : { skillRoot: options.mcpSkillRoot }),
    });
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
    this.#healthAbort.abort(new Error('Admin server is stopping'));
    await Promise.allSettled([...this.#healthChecks, ...this.#mouthpieceDrafts]);
    await this.#payloadClear?.catch(() => undefined);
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
      if (segments[0] === 'mcp') {
        return await this.#mcp.handle(request);
      }
      if (segments[0] === 'api') {
        return await this.#api(request, url, segments.slice(1), clientAddress);
      }
      return await this.#routes.static(request, segments);
    } catch (error) {
      if (error instanceof AdminAuthError || error instanceof AdminQueryError) {
        return json(
          { error: redact(this.#secrets, error.code), message: redact(this.#secrets, error.message) },
          error.status,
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
      return json({ error: 'internal_error', message: 'Admin request failed' }, 500);
    }
  }

  /**
   * The `/api` dispatch contract: method and Origin gates, the API-key surface,
   * the session gate, then the route groups in their fixed order. A group that
   * does not recognise the path returns `undefined` and the next one runs.
   */
  async #api(request: Request, url: URL, segments: readonly string[], clientAddress: string): Promise<Response> {
    if (
      request.method !== 'GET' &&
      request.method !== 'POST' &&
      request.method !== 'PUT' &&
      request.method !== 'DELETE'
    ) {
      return json({ error: 'method_not_allowed', message: 'Unsupported method' }, 405);
    }
    if (request.method === 'POST' || request.method === 'PUT' || request.method === 'DELETE') {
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
    const response = await this.#dispatchAuthenticated(request, url, segments, username, 'session');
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
    apiKey?: string,
  ): Promise<Response | undefined> {
    const routes = this.#routes;
    let response = await routes.control.handle(request, segments, username);
    response ??= await routes.tuning.handle(request, segments);
    response ??= await routes.dictionary.handle(request, url, segments);
    response ??= await routes.search.handle(request, url, segments, caller);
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
    response ??= await routes.image.handle(request, url, segments, username, caller);
    response ??= await routes.telegram.handle(request, segments, caller);
    response ??= await routes.keychain.handle(request, url, segments);
    response ??= await routes.warnings.handle(request, url, segments);
    response ??= await routes.live.handle(request, segments, caller);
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
    if (key === null) {
      return json({ error: 'unauthenticated', message: 'A valid API key is required' }, 401);
    }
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
    const actor = credential.kind === 'client' ? 'client' : 'api-key';
    return (
      (await this.#dispatchAuthenticated(
        request,
        url,
        segments,
        `${actor}:${credential.id.toString()}`,
        'programmatic',
        credential.secret ?? undefined,
      )) ?? json({ error: 'forbidden', message: `${credentialLabel(credential)} cannot access this route` }, 403)
    );
  }
}
