import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AdminAuthError, json, readBoundedText } from '../../../admin-api/http.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { Orm } from '../../../store/store.ts';
import { authenticateApiKey } from '../api-keys.ts';
import { DocsService, type DocsServiceOptions } from '../docs/service.ts';
import type { McpOAuth } from '../oauth/index.ts';
import { SKILL_READ_TOOL_NAME } from './docs/tools.ts';
import { MINIMAL_CATALOG, MINIMAL_INSTRUCTIONS } from './minimal.ts';
import {
  directoryResources,
  MINIMAL_SKILL_NAME,
  MINIMAL_SKILL_ROOT,
  SKILL_ROOT,
  type SkillCatalog,
  skillEntry,
  skillFile,
} from './skills.ts';
import { TOOL_CATALOG, type ToolCatalog, type ToolContext } from './tools.ts';

const SERVER_NAME = 'surowan';
const SERVER_VERSION = '0.1.0';
const MODERN_PROTOCOL_VERSION = '2026-07-28';
const LEGACY_PROTOCOL_VERSION = '2025-11-25';
const SKILL_EXTENSION = 'io.modelcontextprotocol/skills';
const CACHE_TTL_MS = 300_000;

export { SKILL_ROOT };

/**
 * The skill directory and name one endpoint variant publishes. The minimal
 * endpoint ships its own short guide, so it never shares the standard snapshot.
 */
function skillOptions(variant: 'standard' | 'minimal', deps: McpEndpointDeps): DocsServiceOptions {
  if (variant === 'minimal') {
    return { skillRoot: MINIMAL_SKILL_ROOT, skillName: MINIMAL_SKILL_NAME };
  }
  return deps.skillRoot === undefined ? {} : { skillRoot: deps.skillRoot };
}

function manualOptions(deps: McpEndpointDeps): DocsServiceOptions {
  return deps.manualRoot === undefined ? {} : { manualRoot: deps.manualRoot };
}
/**
 * The envelope wraps one Admin API body, and the largest of those is the 30 MB
 * image upload; the inner route still applies its own, tighter limit.
 */
export const MAX_MCP_BODY_BYTES = 32 * 1024 * 1024;

const skillsListSchema = z.object({
  method: z.literal('skills/list'),
  params: z
    .object({
      cursor: z.string().optional(),
      _meta: z.unknown().optional(),
    })
    .optional(),
});

const skillsGetSchema = z.object({
  method: z.literal('skills/get'),
  params: z.object({
    uri: z.string(),
    _meta: z.unknown().optional(),
  }),
});

const directoryReadSchema = z.object({
  method: z.literal('resources/directory/read'),
  params: z.object({
    uri: z.string(),
    cursor: z.string().optional(),
    _meta: z.unknown().optional(),
  }),
});

const discoverSchema = z.object({
  method: z.literal('server/discover'),
  params: z.object({ _meta: z.unknown().optional() }).optional(),
});

export interface McpEndpointDeps {
  readonly orm: Orm;
  readonly secrets: SecretStore | undefined;
  /** Sends one `/api` request back through AdminServer with the caller's key. */
  readonly callAdmin: (request: Request) => Promise<Response>;
  /** Override for the standard endpoint's skill directory; tests and packaged hosts may relocate it. */
  readonly skillRoot?: string;
  /** Override for tests; defaults to the packed bilingual manual under `src/manual`. */
  readonly manualRoot?: string;
  /** Present only when `admin.public_url` enabled MCP OAuth. */
  readonly oauth?: McpOAuth;
  /** The shared Help Center cache; absent on the minimal endpoint, which owns a different skill. */
  readonly docs?: DocsService;
}

interface Caller {
  readonly token: string;
  readonly context: ToolContext;
}

/**
 * Streamable HTTP MCP endpoint. It is dual-era: modern requests carry the
 * protocol version in `MCP-Protocol-Version`/`_meta` and are handled
 * statelessly here, while legacy `initialize` clients are delegated to the
 * SDK transport. Both share the same tool catalog and skill manifest.
 */
export class McpEndpoint {
  readonly #deps: McpEndpointDeps;
  readonly #variant: 'standard' | 'minimal';
  readonly #tools: Pick<ToolCatalog, 'tools' | 'call'>;
  readonly #instructions: string;
  readonly #docs: DocsService;

  constructor(deps: McpEndpointDeps, variant: 'standard' | 'minimal' = 'standard') {
    this.#deps = deps;
    this.#variant = variant;
    this.#tools = variant === 'minimal' ? MINIMAL_CATALOG : TOOL_CATALOG;
    this.#instructions = variant === 'minimal' ? MINIMAL_INSTRUCTIONS : instructions();
    this.#docs = deps.docs ?? new DocsService({ ...skillOptions(variant, deps), ...manualOptions(deps) });
  }

  async handle(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return json(
        { jsonrpc: '2.0', error: { code: ErrorCode.InvalidRequest, message: 'Use POST for MCP requests' }, id: null },
        405,
      );
    }
    const caller = this.#authenticate(request);
    if (caller === null) {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: ErrorCode.InvalidRequest, message: 'A valid API key is required' },
          id: null,
        }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'www-authenticate': this.#deps.oauth?.wwwAuthenticate(this.#variant) ?? 'Bearer realm="surowan"',
            'cache-control': 'no-store',
          },
        },
      );
    }
    let text: string;
    try {
      text = await readBoundedText(request, MAX_MCP_BODY_BYTES);
    } catch (error) {
      if (error instanceof AdminAuthError) {
        return json(
          { jsonrpc: '2.0', error: { code: ErrorCode.InvalidRequest, message: error.message }, id: null },
          error.status,
        );
      }
      throw error;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (payload === null || typeof payload !== 'object') {
      return json({ jsonrpc: '2.0', error: { code: ErrorCode.ParseError, message: 'Invalid JSON' }, id: null }, 400);
    }
    const headerVersion = request.headers.get('mcp-protocol-version');
    const modern =
      headerVersion === MODERN_PROTOCOL_VERSION ||
      (headerVersion === null && metaProtocolVersion(payload) === MODERN_PROTOCOL_VERSION);
    if (modern) {
      return await this.#handleModern(payload, caller);
    }
    return await this.#handleLegacy(request, payload, caller);
  }

  #authenticate(request: Request): Caller | null {
    const authorization = request.headers.get('authorization');
    if (authorization === null) {
      return null;
    }
    const scheme = 'Bearer ';
    if (authorization.slice(0, scheme.length).toLowerCase() !== scheme.toLowerCase()) {
      return null;
    }
    const token = authorization.slice(scheme.length).trim();
    if (token.length === 0) {
      return null;
    }
    const key = authenticateApiKey(this.#deps.orm, token);
    const grant = key === null ? (this.#deps.oauth?.authenticateAccessToken(token) ?? null) : null;
    const caller = key ?? grant;
    if (caller === null) {
      return null;
    }
    this.#deps.secrets?.remember(token);
    return {
      token,
      context: {
        permissions: caller.permissions,
        mode: caller.mode,
        token,
        signal: request.signal,
        callAdmin: this.#deps.callAdmin,
        docs: () => this.#docs.catalog(),
        skill: () => this.#skills(),
      },
    };
  }

  /** The one snapshot the endpoint's resources, guide and document lookups share. */
  #skills(): Promise<SkillCatalog> {
    return this.#docs.skill();
  }

  async #handleLegacy(request: Request, payload: object, caller: Caller): Promise<Response> {
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const server = await this.#createServer(caller);
    await server.connect(transport);
    try {
      // The body stream was consumed by the bounded read above.
      return await transport.handleRequest(request, { parsedBody: payload });
    } finally {
      await server.close().catch(() => undefined);
    }
  }

  async #createServer(caller: Caller): Promise<Server> {
    const catalog = await this.#skills();
    const server = new Server(
      { name: SERVER_NAME, version: SERVER_VERSION },
      {
        capabilities: {
          tools: {},
          resources: {},
          extensions: { [SKILL_EXTENSION]: { directoryRead: true } },
        },
        instructions: this.#instructions,
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.#tools.tools }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const args =
        typeof request.params.arguments === 'object' && request.params.arguments !== null
          ? request.params.arguments
          : {};
      // A client disconnect aborts the HTTP signal; the SDK's per-request signal
      // also fires when the transport closes underneath the call.
      return await this.#tools.call(request.params.name, args, {
        ...caller.context,
        signal: AbortSignal.any([caller.context.signal, extra.signal]),
      });
    });
    server.setRequestHandler(ListResourcesRequestSchema, () => ({
      resources: catalog.files.map((file) => ({
        uri: file.uri,
        name: file.relativePath,
        mimeType: file.mimeType,
      })),
    }));
    server.setRequestHandler(ReadResourceRequestSchema, (request) => {
      const file = skillFile(catalog, request.params.uri);
      return { contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }] };
    });
    server.setRequestHandler(skillsListSchema, () => ({
      resultType: 'complete',
      skills: catalog.entries,
      ttlMs: CACHE_TTL_MS,
      cacheScope: 'public',
    }));
    server.setRequestHandler(skillsGetSchema, (request) => ({
      resultType: 'complete',
      skill: skillEntry(catalog, request.params.uri),
      ttlMs: CACHE_TTL_MS,
      cacheScope: 'public',
    }));
    server.setRequestHandler(directoryReadSchema, (request) => ({
      resultType: 'complete',
      resources: directoryResources(catalog, request.params.uri),
      ttlMs: CACHE_TTL_MS,
      cacheScope: 'public',
    }));
    server.setRequestHandler(discoverSchema, () => discoverResult(catalog, this.#instructions));
    return server;
  }

  async #handleModern(payload: object, caller: Caller): Promise<Response> {
    const request: {
      readonly jsonrpc?: unknown;
      readonly id?: unknown;
      readonly method?: unknown;
      readonly params?: unknown;
    } = payload;
    const id = request.id ?? null;
    if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return jsonRpcError(id, ErrorCode.InvalidRequest, 'Invalid JSON-RPC request');
    }
    const catalog = await this.#skills();
    const params = typeof request.params === 'object' && request.params !== null ? request.params : {};
    try {
      switch (request.method) {
        case 'server/discover':
          return jsonRpcResult(id, discoverResult(catalog, this.#instructions));
        case 'tools/list':
          return jsonRpcResult(id, {
            resultType: 'complete',
            tools: this.#tools.tools,
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'private',
          });
        case 'tools/call': {
          const name = field(params, 'name');
          const args = field(params, 'arguments');
          if (typeof name !== 'string') {
            throw new McpError(ErrorCode.InvalidParams, 'tools/call requires a tool name');
          }
          if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
            throw new McpError(ErrorCode.InvalidParams, 'tools/call arguments must be an object');
          }
          const result = await this.#tools.call(name, (args ?? {}) as Record<string, unknown>, caller.context);
          return jsonRpcResult(id, { resultType: 'complete', ...result });
        }
        case 'resources/list':
          return jsonRpcResult(id, {
            resultType: 'complete',
            resources: catalog.files.map((file) => ({
              uri: file.uri,
              name: file.relativePath,
              mimeType: file.mimeType,
            })),
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'public',
          });
        case 'resources/read': {
          const uri = field(params, 'uri');
          if (typeof uri !== 'string') {
            throw new McpError(ErrorCode.InvalidParams, 'resources/read requires a URI');
          }
          const file = skillFile(catalog, uri);
          return jsonRpcResult(id, {
            resultType: 'complete',
            contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }],
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'public',
          });
        }
        case 'resources/directory/read': {
          const uri = field(params, 'uri');
          if (typeof uri !== 'string') {
            throw new McpError(ErrorCode.InvalidParams, 'resources/directory/read requires a URI');
          }
          return jsonRpcResult(id, {
            resultType: 'complete',
            resources: directoryResources(catalog, uri),
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'public',
          });
        }
        case 'skills/list':
          return jsonRpcResult(id, {
            resultType: 'complete',
            skills: catalog.entries,
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'public',
          });
        case 'skills/get': {
          const uri = field(params, 'uri');
          if (typeof uri !== 'string') {
            throw new McpError(ErrorCode.InvalidParams, 'skills/get requires a URI');
          }
          return jsonRpcResult(id, {
            resultType: 'complete',
            skill: skillEntry(catalog, uri),
            ttlMs: CACHE_TTL_MS,
            cacheScope: 'public',
          });
        }
        case 'ping':
          return jsonRpcResult(id, { resultType: 'complete' });
        default:
          throw new McpError(ErrorCode.MethodNotFound, `Unknown method: ${request.method}`);
      }
    } catch (error) {
      if (error instanceof McpError) {
        return jsonRpcError(id, error.code, error.message);
      }
      return jsonRpcError(id, ErrorCode.InternalError, error instanceof Error ? error.message : 'MCP request failed');
    }
  }
}

function field(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

function metaProtocolVersion(payload: object): string | null {
  if (!('params' in payload)) {
    return null;
  }
  const params = payload.params;
  if (typeof params !== 'object' || params === null || !('_meta' in params)) {
    return null;
  }
  const meta = params._meta;
  if (typeof meta !== 'object' || meta === null) {
    return null;
  }
  const key = 'io.modelcontextprotocol/protocolVersion';
  if (!(key in meta)) {
    return null;
  }
  const version = meta[key];
  return typeof version === 'string' ? version : null;
}

function discoverResult(catalog: SkillCatalog, instructions: string): Record<string, unknown> {
  return {
    resultType: 'complete',
    supportedVersions: [MODERN_PROTOCOL_VERSION, LEGACY_PROTOCOL_VERSION],
    capabilities: {
      tools: {},
      resources: {},
      extensions: { [SKILL_EXTENSION]: { directoryRead: true } },
    },
    _meta: { 'io.modelcontextprotocol/serverInfo': { name: SERVER_NAME, version: SERVER_VERSION } },
    instructions,
    ...(catalog.entries.length === 0 ? {} : { skills: catalog.entries.map((entry) => entry.uri) }),
    ttlMs: CACHE_TTL_MS,
    cacheScope: 'public',
  };
}

function instructions(): string {
  return [
    `Before using Surowan administration tools, call ${SKILL_READ_TOOL_NAME} with no arguments to read the complete operating guide. Do not use your client's built-in Skill reader or local filesystem tools.`,
    'Then call surowan_key_show to check the current credential. Writes require write_all, paid operations require execute_paid_operations, and write+paid routes need both.',
    'For additional documentation, use surowan_docs_search to find a topic, surowan_docs_index to browse categories, or surowan_docs_read to read a document or section.',
    'When a tool returns a permission error, stop and ask the user to enable the permission in Admin Panel → API keys. Never look for a bypass.',
    'Destructive and billed tools require confirm:true after explicit user approval. Use dry_run:true to inspect a request first.',
  ].join('\n');
}

function jsonRpcResult(id: unknown, result: unknown): Response {
  return json({ jsonrpc: '2.0', id, result });
}

function jsonRpcError(id: unknown, code: number, message: string): Response {
  return json({ jsonrpc: '2.0', id, error: { code, message } });
}
