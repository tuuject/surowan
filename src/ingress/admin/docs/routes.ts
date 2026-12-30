import { json } from '../../../admin-api/http.ts';
import { DocsError } from '../mcp/docs/index.ts';
import { parseDocsLookup } from '../mcp/docs/tools.ts';
import type { DocsService } from './service.ts';

/**
 * `/api/docs*`: the packed Help Center as plain HTTP. Each route runs the same
 * lookup the matching MCP tool runs, on the same cached catalog, so the two
 * answers are identical; only the transport differs.
 *
 * The one parameter the tools accept and these routes do not is `dry_run`: the
 * routes are read-only GETs with nothing to preview, and an echo of the parsed
 * arguments is not a result. It is refused as an unknown parameter like any
 * other undocumented one.
 */

/** A Map, not a record: a path like `/api/toString` would otherwise read an inherited key. */
const TOOL_BY_ROUTE: ReadonlyMap<string, string> = new Map<string, string>([
  ['docs', 'surowan_docs_index'],
  ['docs/search', 'surowan_docs_search'],
  ['docs/read', 'surowan_docs_read'],
]);

const INTEGER_PARAMS: ReadonlySet<string> = new Set(['offset', 'limit']);

/**
 * The lookup arguments of one request. Values arrive as strings, so `offset` and
 * `limit` are turned into integers and `full` into a boolean; anything else stays
 * a string, which the shared argument rules then reject with the message the
 * tool would have given.
 *
 * `Object.fromEntries` is what builds the dictionary: assigning `__proto__` on a
 * plain object literal would change its prototype instead of storing a value,
 * and the shared validator would then never see the unknown argument.
 */
function lookupArgs(url: URL): Record<string, unknown> {
  for (const key of url.searchParams.keys()) {
    if (url.searchParams.getAll(key).length > 1) {
      throw new DocsError(`${key} must appear at most once.`);
    }
  }
  if (url.searchParams.has('dry_run')) {
    throw new DocsError('dry_run is an MCP tool argument; the HTTP routes have no preview mode.');
  }
  const args: Record<string, unknown> = Object.fromEntries(url.searchParams);
  for (const key of INTEGER_PARAMS) {
    const value = args[key];
    if (typeof value !== 'string' || !/^-?\d+$/u.test(value)) {
      continue;
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      throw new DocsError(`${key} must be a safe integer.`);
    }
    args[key] = parsed;
  }
  const full = args.full;
  if (full === 'true' || full === '1') {
    args.full = true;
  } else if (full === 'false' || full === '0') {
    args.full = false;
  }
  return args;
}

export interface DocsAdminDeps {
  readonly docs: DocsService;
}

export function createDocsAdminHandler(deps: DocsAdminDeps) {
  return {
    async handle(request: Request, url: URL, segments: readonly string[]): Promise<Response | undefined> {
      if (request.method !== 'GET') {
        return undefined;
      }
      const tool = TOOL_BY_ROUTE.get(segments.join('/'));
      if (tool === undefined) {
        return undefined;
      }
      try {
        const lookup = parseDocsLookup(tool, lookupArgs(url));
        return json(lookup(await deps.docs.catalog()));
      } catch (error) {
        if (error instanceof DocsError) {
          return json(
            { error: error.status === 404 ? 'not_found' : 'invalid_query', message: error.message },
            error.status,
          );
        }
        throw error;
      }
    },
  };
}
