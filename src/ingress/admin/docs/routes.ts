import { json } from '../../../admin-api/http.ts';
import { DocsError } from '../mcp/docs/index.ts';
import { parseDocsLookup } from '../mcp/docs/tools.ts';
import type { DocsService } from './service.ts';

/**
 * `/api/docs*`: the packed Help Center as plain HTTP. Each route runs the same
 * lookup the matching MCP tool runs, on the same cached catalog, so the two
 * answers are identical; only the transport differs. A query parameter named
 * `dry_run` echoes the parsed arguments, exactly as the tool does.
 */

const TOOL_BY_ROUTE: Readonly<Record<string, string>> = {
  docs: 'surowan_docs_index',
  'docs/search': 'surowan_docs_search',
  'docs/read': 'surowan_docs_read',
};

const INTEGER_PARAMS: ReadonlySet<string> = new Set(['offset', 'limit']);
const BOOLEAN_PARAMS: ReadonlySet<string> = new Set(['full', 'dry_run']);

/**
 * The lookup arguments of one request. Values arrive as strings, so `offset` and
 * `limit` are turned into integers and `full` into a boolean; anything else stays
 * a string, which the shared argument rules then reject with the message the
 * tool would have given. `dry_run` and `full` are the two boolean switches.
 */
function lookupArgs(url: URL): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) {
    args[key] = value;
  }
  for (const key of INTEGER_PARAMS) {
    const value = args[key];
    if (typeof value === 'string' && /^-?\d+$/u.test(value)) {
      args[key] = Number(value);
    }
  }
  for (const key of BOOLEAN_PARAMS) {
    const value = args[key];
    if (value === 'true' || value === '1') {
      args[key] = true;
    } else if (value === 'false' || value === '0') {
      args[key] = false;
    }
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
      const tool = TOOL_BY_ROUTE[segments.join('/')];
      if (tool === undefined) {
        return undefined;
      }
      try {
        const args = lookupArgs(url);
        const lookup = parseDocsLookup(tool, args);
        if (args.dry_run === true) {
          return json({ tool, arguments: args, dry_run: true });
        }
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
