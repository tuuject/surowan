import { ADMIN_SURFACE_SPECS } from '@surowan/admin-surface';

import {
  type CatalogAssignment,
  catalogAssignment as runtimeAssignment,
  specForCommand,
} from '../../../src/ingress/admin/catalog/assignment.ts';
import {
  asCatalogGroupId,
  CATALOG_PAGE_HAND_WRITTEN,
  CATALOG_PAGE_PATHS,
  CATALOG_PAGES,
  type CatalogGroupId,
  type CatalogPageId,
} from '../../../src/ingress/admin/catalog/pages/index.ts';
import { SESSION_ROUTE_BY_KEY } from './session-routes.ts';

/**
 * Which Admin API route group each generated page covers. The table itself lives
 * in the runtime (`src/ingress/admin/catalog/pages/index.ts`) because the API catalog
 * needs the same ownership to point a route at the page that documents it; this
 * module keeps the part that is only about generating pages: the route keys that
 * are not admin-surface specs, the body overrides and the size bound.
 */

export type { CatalogAssignment, CatalogGroupId, CatalogPageId };
export { asCatalogGroupId, specForCommand };

export const HTTP_CATALOG_PATHS = CATALOG_PAGE_PATHS;

export const MCP_CATALOG_PAGE = 'developer/mcp-tools.md';
export const CLI_CATALOG_PAGE = 'developer/cli-commands.md';

/** Every page must stay inside the document tools' single-read limit. */
export const CATALOG_PAGE_MAX_BYTES = 32 * 1024;

export interface HttpGroup {
  readonly id: string;
  /** Admin-surface commands of this group. */
  readonly commands?: readonly string[];
  /** Session-only routes of this group, as `METHOD /api/path`. */
  readonly routes?: readonly string[];
}

export interface HttpPageDefinition {
  readonly id: CatalogPageId;
  /** The hand-written page that documents the bodies and errors of this group. */
  readonly handWritten: string;
  readonly groups: readonly HttpGroup[];
}

/** One page of the table; iterative code sees the widened interface above. */
export type HttpPage = HttpPageDefinition;

/**
 * The page table the renderers iterate, with the hand-written page of each one.
 * The group data comes from the runtime table, so a page renders exactly the
 * groups the catalog points at.
 */
export const HTTP_PAGES: readonly HttpPage[] = CATALOG_PAGES.map((page) => ({
  id: page.id,
  handWritten: CATALOG_PAGE_HAND_WRITTEN[page.id],
  groups: page.groups,
}));

/**
 * Routes a panel session cannot reach, because only the programmatic dispatch
 * serves them: `GET /api/key` is answered by the credential gate itself, and
 * `POST /api/invocations/:id/replay` is dispatched only inside
 * `#authorizedRequest` (`src/ingress/admin/index.ts`). A cookie request gets
 * 404 / 405 for them, so the catalog names the credential class next to the
 * grant instead of pretending a session could call them.
 */
export const PROGRAMMATIC_ONLY_COMMANDS: ReadonlySet<string> = new Set(['key show', 'invocation replay']);

type RowBodyKind = 'required' | 'optional' | 'none';

/**
 * Rows whose `EndpointSpec` understates what the handler requires. `optional`
 * only means the CLI may omit the body — it sends `{}` — so each entry here was
 * checked against the handler: both routes parse a JSON object unconditionally
 * and answer `400 invalid_body` to an empty request.
 */
export const HTTP_BODY_OVERRIDES: Readonly<Record<string, RowBodyKind>> = {
  'prompt restore': 'required',
  'image generation retry': 'required',
};

/** The part of a page table that names session-only routes. */
export interface RouteOwnershipInput {
  readonly id: string;
  readonly groups: readonly HttpGroup[];
}

/**
 * Checks the manual route keys of a page table and returns which page owns each
 * one. A key must exist in `SESSION_ROUTE_BY_KEY`, must not be listed twice (the
 * coverage check alone would still pass while the row rendered twice) and must
 * not repeat an admin-surface route, which would publish one route under two
 * credential classes.
 */
export function validateManualRoutes(pages: readonly RouteOwnershipInput[]): ReadonlyMap<string, string> {
  const owner = new Map<string, string>();
  const specRoutes = new Set(ADMIN_SURFACE_SPECS.map((spec) => `${spec.method} /api/${spec.path}`));
  for (const page of pages) {
    for (const group of page.groups) {
      for (const key of group.routes ?? []) {
        if (specRoutes.has(key)) {
          throw new Error(`The manual route ${key} duplicates an admin-surface spec route`);
        }
        if (!SESSION_ROUTE_BY_KEY.has(key)) {
          throw new Error(`Catalog page ${page.id} lists an unknown session route: ${key}`);
        }
        const previous = owner.get(key);
        if (previous !== undefined) {
          throw new Error(`Catalog lists the route twice: ${key} (${previous}, ${page.id})`);
        }
        owner.set(key, page.id);
      }
    }
  }
  return owner;
}

export function catalogAssignment(): ReadonlyMap<string, CatalogAssignment> {
  const assigned = runtimeAssignment();
  const routed = validateManualRoutes(HTTP_PAGES);
  const unlisted = [...SESSION_ROUTE_BY_KEY.keys()].filter((key) => !routed.has(key));
  if (unlisted.length > 0) {
    throw new Error(`Session-only routes missing from the catalogs: ${unlisted.join(', ')}`);
  }
  return assigned;
}
