import { ADMIN_SURFACE_SPECS, type EndpointSpec } from '@surowan/admin-surface';

import {
  asCatalogGroupId,
  CATALOG_PAGE_HAND_WRITTEN,
  CATALOG_PAGE_PATHS,
  CATALOG_PAGES,
  type CatalogGroupId,
  type CatalogPageId,
  catalogGroup,
  catalogGroupTitle,
} from './pages/index.ts';

/**
 * Which manual page and group documents each admin-surface command, and the
 * documentation pointer a client can follow from the API catalog.
 */

export interface CatalogAssignment {
  readonly page: CatalogPageId;
  readonly group: CatalogGroupId;
}

const BY_COMMAND = new Map<string, EndpointSpec>(ADMIN_SURFACE_SPECS.map((spec) => [spec.command, spec]));

/** The `EndpointSpec` of one command, when the surface models it. */
export function specForCommand(command: string): EndpointSpec | undefined {
  return BY_COMMAND.get(command);
}

let cached: ReadonlyMap<string, CatalogAssignment> | undefined;

/**
 * The manual page and group of every admin-surface command. A command without a
 * group, or one two groups claim, fails here, so a route added to the surface
 * cannot reach the panel without appearing in a catalog. The validated map is
 * built once: a detail answer looks a command up instead of re-checking 183 rows.
 */
export function catalogAssignment(): ReadonlyMap<string, CatalogAssignment> {
  cached ??= buildAssignment();
  return cached;
}

function buildAssignment(): ReadonlyMap<string, CatalogAssignment> {
  const assigned = new Map<string, CatalogAssignment>();
  for (const page of CATALOG_PAGES) {
    for (const group of page.groups) {
      for (const command of group.commands) {
        if (!BY_COMMAND.has(command)) {
          throw new Error(`Catalog page ${page.id} lists an unknown command: ${command}`);
        }
        if (assigned.has(command)) {
          throw new Error(`Catalog lists the command twice: ${command}`);
        }
        assigned.set(command, { page: page.id, group: asCatalogGroupId(group.id) });
      }
    }
  }
  for (const id of Object.keys(CATALOG_PAGE_PATHS) as CatalogPageId[]) {
    if (!CATALOG_PAGES.some((page) => page.id === id && page.groups.length > 0)) {
      throw new Error(`Catalog page ${id} has no groups`);
    }
  }
  const missing = [...BY_COMMAND.keys()].filter((command) => !assigned.has(command));
  if (missing.length > 0) {
    throw new Error(`Admin surface commands missing from the catalogs: ${missing.join(', ')}`);
  }
  return assigned;
}

/**
 * One pointer into the packed manual.
 *
 * `reference` is the hand-written page of the route's page: it carries the
 * request bodies, enums and error codes, which the surface table deliberately
 * does not model and the generated page therefore cannot show. `route-table` is
 * the generated page: the exhaustive list of the page's routes. A caller that
 * wants to know what to send reads the reference; one that wants to see what
 * else exists reads the route table.
 */
export interface CatalogDocumentationEntry {
  readonly kind: 'reference' | 'route-table';
  readonly locale: 'zh' | 'en';
  readonly id: string;
  /** `null` when the page is useful without a section, or the group has no section of its own. */
  readonly section: string | null;
}

/**
 * The documentation pointers of one command: for each locale, the hand-written
 * reference sections first and the generated route table last, so the entry a
 * caller acts on comes first. The ids are paths below `manual/<locale>/`, which
 * is what the Help Center addresses.
 */
export function catalogDocumentation(command: string): {
  readonly group: CatalogGroupId;
  readonly pages: readonly CatalogDocumentationEntry[];
} | null {
  const assignment = catalogAssignment().get(command);
  if (assignment === undefined) {
    return null;
  }
  const group = catalogGroup(assignment.group);
  if (group === undefined) {
    return null;
  }
  // The hand-written page sits beside the generated one; the generated path is
  // the one that names the directory.
  const generated = CATALOG_PAGE_PATHS[assignment.page];
  const referencePath = `${generated.slice(0, generated.lastIndexOf('/'))}/${CATALOG_PAGE_HAND_WRITTEN[assignment.page]}`;
  const pages: CatalogDocumentationEntry[] = [];
  for (const locale of ['zh', 'en'] as const) {
    const reference = `manual/${locale}/${referencePath}`;
    const sections = group.reference[locale];
    if (sections.length === 0) {
      pages.push({ kind: 'reference', locale, id: reference, section: null });
    } else {
      for (const section of sections) {
        pages.push({ kind: 'reference', locale, id: reference, section });
      }
    }
    pages.push({
      kind: 'route-table',
      locale,
      id: `manual/${locale}/${generated}`,
      section: catalogGroupTitle(assignment.group, locale) ?? null,
    });
  }
  return { group: assignment.group, pages };
}
