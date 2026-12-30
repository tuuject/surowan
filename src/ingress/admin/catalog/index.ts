import {
  ADMIN_SURFACE_SPECS,
  type AdminAccess,
  type EndpointSpec,
  findSurfaceSpecs,
  specAccess,
} from '@surowan/admin-surface';

import { searchQuery, searchScore } from '../../../platform/text-search.ts';
import { type ApiKeyPermissions, accessAllowed } from '../api-keys.ts';
import { hasDisplayDeclaration } from '../display/declarations/index.ts';
import { catalogAssignment, catalogDocumentation, specForCommand } from './assignment.ts';
import { CATALOG_GROUPS, catalogGroup } from './pages/index.ts';

/**
 * The API catalog: what a thin client asks the server before it can call
 * anything. It is the same table the panel and the MCP server use
 * (`ADMIN_SURFACE_SPECS`) restricted to the routes a programmatic credential can
 * reach, so a command listed here is callable with the key the client already
 * holds, and a command left out is one the credential gate refuses outright.
 *
 * The catalog never repeats what the manual already says about a request body:
 * a detail answer carries a pointer to the page that documents the route, and
 * the client reads that page through the Help Center routes.
 */

/** Bumped when a field below changes meaning, so a newer client can refuse an older server. */
export const CATALOG_CONTRACT_VERSION = 1;

/**
 * Every catalog response carries its contract version in this header, in both
 * the JSON and the display form, so a client does not have to parse a field or a
 * sentence to learn which server it is talking to.
 */
export const CATALOG_CONTRACT_HEADER = 'x-surowan-catalog-contract';

export const CATALOG_DEFAULT_PAGE_SIZE = 10;
export const CATALOG_MAX_PAGE_SIZE = 50;
const MAX_QUERY_CHARS = 200;

/**
 * The routes a programmatic credential may reach. Mirrors
 * `gateProgrammaticCredential`, which refuses the account, credential and
 * API-key namespaces before it ever consults the surface: a route this predicate
 * excludes is a route the gate answers 403 for, whatever its grant.
 */
export function isProgrammaticReachable(spec: EndpointSpec): boolean {
  return !spec.path.startsWith('auth/') && !spec.path.startsWith('api-keys');
}

/** Every catalog row, in surface order. */
export function catalogSpecs(): readonly EndpointSpec[] {
  return ADMIN_SURFACE_SPECS.filter(isProgrammaticReachable);
}

export interface CatalogCommandSummary {
  readonly command: string;
  readonly method: EndpointSpec['method'];
  readonly path: string;
  readonly summary: string;
  readonly access: AdminAccess;
  readonly allowed: boolean;
  readonly confirm: EndpointSpec['confirm'] | null;
  readonly revision: EndpointSpec['revision'] | null;
  readonly has_display: boolean;
}

export interface CatalogGroupEntry {
  readonly id: string;
  readonly page: string;
  readonly title: string;
  readonly description: string;
  readonly count: number;
}

function summaryOf(spec: EndpointSpec, permissions: ApiKeyPermissions): CatalogCommandSummary {
  return {
    command: spec.command,
    method: spec.method,
    path: `/api/${spec.path}`,
    summary: spec.summary,
    access: specAccess(spec),
    allowed: accessAllowed(permissions, specAccess(spec)),
    confirm: spec.confirm ?? null,
    revision: spec.revision ?? null,
    has_display: hasDisplayDeclaration(spec.command),
  };
}

/** The top-level view: one row per group that holds at least one reachable route. */
export function browseCatalog(): {
  readonly contract_version: number;
  readonly groups: readonly CatalogGroupEntry[];
} {
  const assignment = catalogAssignment();
  const counts = new Map<string, number>();
  for (const spec of catalogSpecs()) {
    const group = assignment.get(spec.command)?.group;
    if (group !== undefined) {
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
  }
  return {
    contract_version: CATALOG_CONTRACT_VERSION,
    groups: CATALOG_GROUPS.filter((group) => counts.has(group.id)).map((group) => ({
      id: group.id,
      page: group.page,
      title: group.title.en,
      description: group.description,
      count: counts.get(group.id) ?? 0,
    })),
  };
}

/**
 * One group's commands. `null` means the id is not a group; the caller answers
 * 404 rather than an empty list, so a typo is visible.
 */
export function catalogGroupView(
  group: string,
  permissions: ApiKeyPermissions,
): {
  readonly contract_version: number;
  readonly group: Omit<CatalogGroupEntry, 'count'>;
  readonly commands: readonly CatalogCommandSummary[];
  readonly total: number;
} | null {
  const definition = catalogGroup(group);
  if (definition === undefined) {
    return null;
  }
  const commands = definition.commands
    .map((command) => specForCommand(command))
    .filter((spec): spec is EndpointSpec => spec !== undefined && isProgrammaticReachable(spec))
    .map((spec) => summaryOf(spec, permissions));
  return {
    contract_version: CATALOG_CONTRACT_VERSION,
    group: {
      id: definition.id,
      page: definition.page,
      title: definition.title.en,
      description: definition.description,
    },
    commands,
    total: commands.length,
  };
}

export interface CatalogSearchView {
  readonly contract_version: number;
  readonly query: string;
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly next_offset: number | null;
  readonly commands: readonly CatalogCommandSummary[];
}

/**
 * Keyword search over the catalog, ranked the way `surowan_help` ranks: the
 * command name weighs most, then its spaced form, then the summary and the path.
 */
export function searchCatalog(
  args: {
    readonly query?: string | undefined;
    readonly offset?: string | undefined;
    readonly limit?: string | undefined;
  },
  permissions: ApiKeyPermissions,
): CatalogSearchView {
  const raw = (args.query ?? '').trim();
  if (raw.length > MAX_QUERY_CHARS) {
    throw new CatalogQueryError(`query must be at most ${MAX_QUERY_CHARS} characters.`);
  }
  const offset = parseInteger(args.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseInteger(args.limit, 'limit', CATALOG_DEFAULT_PAGE_SIZE, 1, CATALOG_MAX_PAGE_SIZE);
  const query = searchQuery(raw);
  const hits = catalogSpecs()
    .map((spec) => ({
      spec,
      score:
        query.phrase === ''
          ? 1
          : searchScore(query, [
              [spec.command, 4],
              [spec.command.replaceAll('-', ' '), 3],
              [spec.summary, 1],
              [spec.path, 1],
            ]),
    }))
    .filter((hit) => hit.score > 0)
    .sort((left, right) => right.score - left.score);
  return {
    contract_version: CATALOG_CONTRACT_VERSION,
    query: raw,
    offset,
    limit,
    total: hits.length,
    next_offset: offset + limit < hits.length ? offset + limit : null,
    commands: hits.slice(offset, offset + limit).map((hit) => summaryOf(hit.spec, permissions)),
  };
}

export class CatalogQueryError extends Error {}

export interface CatalogRevisionView {
  readonly kind: NonNullable<EndpointSpec['revision']>;
  /** The route that carries the revision, or `null` when only the caller's last read knows it. */
  readonly source: string | null;
  readonly hint: string;
}

export interface CatalogCommandDetail extends CatalogCommandSummary {
  readonly positional: readonly {
    readonly name: string;
    readonly kind: 'decimal' | 'enum' | 'text';
    readonly values: readonly string[] | null;
    readonly optional: boolean;
  }[];
  readonly query: readonly { readonly key: string; readonly description: string }[];
  readonly body: {
    readonly kind: 'none' | 'required' | 'optional';
    readonly file_field: string | null;
    readonly fixed: unknown;
  };
  readonly response: NonNullable<EndpointSpec['response']>;
  readonly revision_detail: CatalogRevisionView | null;
  readonly documentation: ReturnType<typeof catalogDocumentation>;
  readonly origin: boolean;
}

function revisionDetail(spec: EndpointSpec): CatalogRevisionView | null {
  switch (spec.revision) {
    case 'config':
      return {
        kind: 'config',
        source: 'GET /api/providers',
        hint: 'The revision field of the providers response; omitting it reads the current revision before writing.',
      };
    case 'prompt':
      return {
        kind: 'prompt',
        source: 'GET /api/prompts/global, GET /api/prompts/group',
        hint: 'The content hash of the prompt for the scope the command names.',
      };
    case 'entry':
      return {
        kind: 'entry',
        source: null,
        hint: "The row's own revision, which only the caller's last read knows; the command must pass it.",
      };
    default:
      return null;
  }
}

function detailOf(spec: EndpointSpec, permissions: ApiKeyPermissions): CatalogCommandDetail {
  return {
    ...summaryOf(spec, permissions),
    positional: (spec.positional ?? []).map((arg) => ({
      name: arg.name,
      kind: arg.kind,
      values: arg.values ?? null,
      optional: arg.optional === true,
    })),
    query: (spec.params ?? []).map((entry) => {
      const key = entry.split('=')[1] ?? entry;
      return { key, description: spec.paramDocs?.[key] ?? `Query parameter ${key}` };
    }),
    body: {
      kind:
        spec.fixedBody !== undefined
          ? 'required'
          : spec.body === 'optional'
            ? 'optional'
            : spec.body === true
              ? 'required'
              : 'none',
      file_field: spec.fileField ?? null,
      fixed: spec.fixedBody ?? null,
    },
    response: spec.response ?? 'json',
    revision_detail: revisionDetail(spec),
    documentation: catalogDocumentation(spec.command),
    origin: spec.origin === true,
  };
}

/**
 * The detail of every command of one route. `method` and `path` are required;
 * the path may be the template (`/api/invocations/:id`) or a filled path
 * (`/api/invocations/42`), and a route whose method and path name two commands
 * (`PUT /api/telegram`) answers both.
 */
export function catalogCommandView(
  args: { readonly method?: string | undefined; readonly path?: string | undefined },
  permissions: ApiKeyPermissions,
): {
  readonly contract_version: number;
  readonly method: string;
  readonly path: string;
  readonly commands: readonly CatalogCommandDetail[];
} {
  const method = (args.method ?? '').trim().toUpperCase();
  if (!/^(?:GET|POST|PUT|PATCH|DELETE)$/u.test(method)) {
    throw new CatalogQueryError('method must be one of GET, POST, PUT, PATCH, DELETE.');
  }
  const path = (args.path ?? '').trim();
  if (path.length === 0) {
    throw new CatalogQueryError('path is required, for example /api/invocations/:id.');
  }
  const segments = routeSegments(path);
  const specs = segments.some((segment) => segment.startsWith(':'))
    ? templateMatches(method, segments)
    : findSurfaceSpecs(method, segments).map((match) => match.spec);
  const commands = specs.filter(isProgrammaticReachable).map((spec) => detailOf(spec, permissions));
  return { contract_version: CATALOG_CONTRACT_VERSION, method, path, commands };
}

/** The path below `/api`; a leading `/api` and a query string are both accepted. */
function routeSegments(path: string): string[] {
  const segments = (path.split('?')[0] ?? '').split('/').filter((segment) => segment.length > 0);
  return segments[0] === 'api' ? segments.slice(1) : segments;
}

/** A template path matches the declared template segment by segment. */
function templateMatches(method: string, segments: readonly string[]): readonly EndpointSpec[] {
  return ADMIN_SURFACE_SPECS.filter((spec) => {
    if (spec.method !== method) {
      return false;
    }
    const pattern = spec.path.split('/');
    return pattern.length === segments.length && pattern.every((part, index) => part === segments[index]);
  });
}

function parseInteger(
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value.length === 0) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new CatalogQueryError(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return parsed;
}
