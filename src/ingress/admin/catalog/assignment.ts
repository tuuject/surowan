import { ADMIN_SURFACE_SPECS, type EndpointSpec } from '@surowan/admin-surface';

import {
  asCatalogGroupId,
  CATALOG_PAGE_PATHS,
  CATALOG_PAGES,
  type CatalogGroupId,
  type CatalogPageId,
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

/**
 * The manual page and group of every admin-surface command. A command without a
 * group, or one two groups claim, fails here, so a route added to the surface
 * cannot reach the panel without appearing in a catalog.
 */
export function catalogAssignment(): ReadonlyMap<string, CatalogAssignment> {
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
 * The documentation pointer of one command: the manual page that documents its
 * route, in both locales, with the group heading to read as its section. The id
 * is the path below `manual/<locale>/`, which is what the Help Center addresses.
 */
export function catalogDocumentation(command: string): {
  readonly group: CatalogGroupId;
  readonly pages: readonly { readonly locale: 'zh' | 'en'; readonly id: string; readonly section: string }[];
} | null {
  const assignment = catalogAssignment().get(command);
  if (assignment === undefined) {
    return null;
  }
  const path = CATALOG_PAGE_PATHS[assignment.page];
  return {
    group: assignment.group,
    pages: (['zh', 'en'] as const).map((locale) => ({
      locale,
      id: `manual/${locale}/${path}`,
      section: catalogGroupTitle(assignment.group, locale) ?? assignment.group,
    })),
  };
}
