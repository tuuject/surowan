import {
  ADMIN_SURFACE_SPECS,
  type AdminAccess,
  type EndpointSpec,
  type HttpMethod,
  isProgrammaticDenied,
  type PositionalArg,
  specAccess,
} from '@surowan/admin-surface';
import { searchQuery, searchScore } from '../../../platform/text-search.ts';
import { parsePageParam } from '../../../store/admin-query/listing.ts';
import { type ApiKeyPermissions, accessAllowed } from '../api-keys.ts';
import { hasDisplayDeclaration } from '../display/declarations/index.ts';
import { catalogAssignment, catalogDocumentation, specForCommand } from './assignment.ts';
import { CATALOG_GROUPS, catalogGroup } from './pages/index.ts';
import { type CatalogRevisionView, revisionDetail } from './revision.ts';
import { httpBodyKind, PROGRAMMATIC_ONLY_COMMANDS } from './rules.ts';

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
 * Every catalog answer carries its contract version in this header, in both the
 * JSON and the display form, so a client does not have to parse a field or a
 * sentence to learn which server it is talking to.
 */
export const CATALOG_CONTRACT_HEADER = 'x-surowan-catalog-contract';

export const CATALOG_DEFAULT_PAGE_SIZE = 10;
export const CATALOG_MAX_PAGE_SIZE = 50;
const MAX_QUERY_CHARS = 200;

/** A decimal page parameter: no sign, no exponent, no hexadecimal, no padding. */
const DECIMAL_PAGE_PATTERN = /^(?:0|[1-9][0-9]*)$/u;
/** A signed 64-bit decimal id, the grammar every `:id` positional accepts. */
const DECIMAL_ID_PATTERN = /^-?(?:0|[1-9][0-9]{0,18})$/u;

/** Which credential class the caller speaks; it decides two routes of the surface. */
export type CatalogCaller = 'session' | 'programmatic';

/**
 * The routes a programmatic credential may reach. This is the gate's own rule
 * (`isProgrammaticDenied`), so a route this predicate excludes is a route the
 * gate answers 403 for, whatever its grant.
 */
export function isProgrammaticReachable(spec: EndpointSpec): boolean {
  return !isProgrammaticDenied(spec.path);
}

/** Every catalog row, in surface order. */
export function catalogSpecs(): readonly EndpointSpec[] {
  return ADMIN_SURFACE_SPECS.filter(isProgrammaticReachable);
}

export interface CatalogCommandSummary {
  readonly command: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly access: AdminAccess;
  /** Whether the caller's grants allow this command; see `programmatic_only` for a session. */
  readonly allowed: boolean;
  /** True for the two routes only the programmatic dispatch serves, which a session never reaches. */
  readonly programmatic_only: boolean;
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

function allowedFor(spec: EndpointSpec, permissions: ApiKeyPermissions, caller: CatalogCaller): boolean {
  if (caller === 'session' && PROGRAMMATIC_ONLY_COMMANDS.has(spec.command)) {
    // The route is dispatched only for a programmatic credential, so a session
    // holds every grant and still cannot call it.
    return false;
  }
  return accessAllowed(permissions, specAccess(spec));
}

function summaryOf(spec: EndpointSpec, permissions: ApiKeyPermissions, caller: CatalogCaller): CatalogCommandSummary {
  return {
    command: spec.command,
    method: spec.method,
    path: `/api/${spec.path}`,
    summary: spec.summary,
    access: specAccess(spec),
    allowed: allowedFor(spec, permissions, caller),
    programmatic_only: PROGRAMMATIC_ONLY_COMMANDS.has(spec.command),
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
  const counts = new Map<string, number>();
  for (const spec of catalogSpecs()) {
    const group = catalogAssignment().get(spec.command)?.group;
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
 * One group's commands. `null` means the id is not part of the public catalog —
 * an unknown id, or a group whose routes a programmatic credential cannot reach
 * (`keychain`, `api-keys`, `auth`): browse hides those, so asking for one by id
 * answers the same 404 rather than an empty list.
 */
export function catalogGroupView(
  group: string,
  permissions: ApiKeyPermissions,
  caller: CatalogCaller,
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
    .map((spec) => summaryOf(spec, permissions, caller));
  if (commands.length === 0) {
    return null;
  }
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
  caller: CatalogCaller,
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
    commands: hits.slice(offset, offset + limit).map((hit) => summaryOf(hit.spec, permissions, caller)),
  };
}

/** A catalog argument the caller wrote in a form the route cannot accept. */
export class CatalogQueryError extends Error {}

/** One body field that deletes data another route clears behind a confirmation. */
export interface CatalogNullClearedBy {
  readonly field: string;
  readonly command: string;
  readonly method: HttpMethod;
  readonly path: string;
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
  /** Fields whose `null` deletes data: send the named command instead, with its confirmation. */
  readonly null_cleared_by: readonly CatalogNullClearedBy[];
  readonly response: NonNullable<EndpointSpec['response']>;
  readonly revision_detail: CatalogRevisionView | null;
  readonly documentation: ReturnType<typeof catalogDocumentation>;
  readonly origin: boolean;
}

function nullClearedBy(spec: EndpointSpec): readonly CatalogNullClearedBy[] {
  return Object.entries(spec.nullClearedBy ?? {}).flatMap(([field, command]) => {
    const target = specForCommand(command);
    return target === undefined ? [] : [{ field, command, method: target.method, path: `/api/${target.path}` }];
  });
}

function detailOf(spec: EndpointSpec, permissions: ApiKeyPermissions, caller: CatalogCaller): CatalogCommandDetail {
  return {
    ...summaryOf(spec, permissions, caller),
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
      kind: httpBodyKind(spec, spec.command),
      file_field: spec.fileField ?? null,
      fixed: spec.fixedBody ?? null,
    },
    null_cleared_by: nullClearedBy(spec),
    response: spec.response ?? 'json',
    revision_detail: revisionDetail(spec),
    documentation: catalogDocumentation(spec.command),
    origin: spec.origin === true,
  };
}

/**
 * The detail of every command of one route. `method` and `path` are required;
 * the path may be the template (`/api/invocations/:id`) or a filled path
 * (`/api/invocations/42`). A filled path resolves the one pattern the dispatch
 * would serve — the first match in table order — and answers every command that
 * shares it, so `PUT /api/telegram` returns both of its commands while
 * `GET /api/recurring-alarms/targets` does not also answer the `:id` row that
 * happens to match.
 */
export function catalogCommandView(
  args: { readonly method?: string | undefined; readonly path?: string | undefined },
  permissions: ApiKeyPermissions,
  caller: CatalogCaller,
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
  const template = segments.some((segment) => segment.startsWith(':'));
  const specs = template ? samePattern(method, segments) : concreteMatches(method, segments);
  const commands = specs.filter(isProgrammaticReachable).map((spec) => detailOf(spec, permissions, caller));
  return { contract_version: CATALOG_CONTRACT_VERSION, method, path, commands };
}

/** The path below `/api`; a leading `/api` and a query string are both accepted. */
function routeSegments(path: string): string[] {
  const segments = (path.split('?')[0] ?? '').split('/').filter((segment) => segment.length > 0);
  return segments[0] === 'api' ? segments.slice(1) : segments;
}

/** Every spec that declares exactly this method and template, in table order. */
function samePattern(method: string, segments: readonly string[]): readonly EndpointSpec[] {
  return ADMIN_SURFACE_SPECS.filter((spec) => {
    if (spec.method !== method) {
      return false;
    }
    const pattern = spec.path.split('/');
    return pattern.length === segments.length && pattern.every((part, index) => part === segments[index]);
  });
}

/**
 * The commands of the first declared pattern the filled path matches. The literal
 * route wins over the `:id` row that also fits, exactly as the handler does, and
 * a value its own positional rejects (`/api/prompts/typo`, an id that is not a
 * decimal) matches nothing at all.
 */
function concreteMatches(method: string, segments: readonly string[]): readonly EndpointSpec[] {
  for (const spec of ADMIN_SURFACE_SPECS) {
    if (spec.method !== method || !patternAccepts(spec, segments)) {
      continue;
    }
    return ADMIN_SURFACE_SPECS.filter((other) => other.method === method && other.path === spec.path);
  }
  return [];
}

/** Whether the declared pattern matches the filled path, including the positional grammar. */
function patternAccepts(spec: EndpointSpec, segments: readonly string[]): boolean {
  const pattern = spec.path.split('/');
  if (pattern.length !== segments.length) {
    return false;
  }
  const positionals = new Map((spec.positional ?? []).map((arg) => [arg.name, arg]));
  for (let index = 0; index < pattern.length; index += 1) {
    const part = pattern[index];
    const segment = segments[index];
    if (part === undefined || segment === undefined) {
      return false;
    }
    if (!part.startsWith(':')) {
      if (part !== segment) {
        return false;
      }
      continue;
    }
    // A decimal id stays a string: a snowflake loses digits through `Number`.
    if (!positionalAccepts(positionals.get(part.slice(1)), segment)) {
      return false;
    }
  }
  return true;
}

/** A filled path only matches a positional whose own grammar the value satisfies. */
function positionalAccepts(arg: PositionalArg | undefined, segment: string): boolean {
  if (segment.length === 0) {
    return false;
  }
  if (arg === undefined) {
    return true;
  }
  if (arg.kind === 'decimal') {
    return DECIMAL_ID_PATTERN.test(segment);
  }
  if (arg.kind === 'enum') {
    return (arg.values ?? []).includes(segment);
  }
  return true;
}

function parseInteger(
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  return parsePageParam(value, {
    fallback,
    pattern: DECIMAL_PAGE_PATTERN,
    min: minimum,
    max: maximum,
    error: (reason) =>
      new CatalogQueryError(
        reason === 'shape'
          ? `${name} must be a decimal integer without a sign, exponent or padding.`
          : `${name} must be between ${minimum} and ${maximum}.`,
      ),
  });
}
