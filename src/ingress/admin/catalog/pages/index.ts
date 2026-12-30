import { AUDIT_PAGE } from './audit.ts';
import { CONFIGURATION_PAGE } from './configuration.ts';
import { DATA_PAGE } from './data.ts';
import { PLAYGROUND_PAGE } from './playground.ts';
import { SESSION_PAGE } from './session.ts';
import type { CatalogGroup, ManualPageDefinition } from './types.ts';

/**
 * Which manual page documents which Admin API command.
 *
 * This table lives in the runtime because two readers need the same answer:
 * the generated manual pages (`scripts/docs/interface-catalog/`) and the API
 * catalog the thin client browses (`src/ingress/admin/catalog/`). A route's
 * documentation pointer must name a page that really documents it, so a second,
 * drifting copy would defeat the point. Every admin-surface command belongs to
 * exactly one group, and `catalogAssignment` refuses a command no group lists
 * or one two groups claim.
 *
 * The group titles are the headings the generated pages print, so the runtime
 * can also name the section a caller should read. `description` is the one line
 * the catalog's browse view shows next to the route count; it is catalog prose,
 * not part of the published page. Each page's groups live in a module beside
 * this one; this file assembles them and owns the lookups.
 */

export type { CatalogGroup, ManualGroupDefinition, ManualPageDefinition } from './types.ts';

export const CATALOG_PAGE_PATHS = {
  audit: 'developer/http/endpoints-audit.md',
  configuration: 'developer/http/endpoints-configuration.md',
  data: 'developer/http/endpoints-data.md',
  playground: 'developer/http/endpoints-playground-images.md',
  session: 'developer/http/endpoints-session.md',
  interface: 'developer/http/endpoints-interface.md',
} as const;

export type CatalogPageId = keyof typeof CATALOG_PAGE_PATHS;

/** The hand-written page that documents the request bodies and errors of each page. */
export const CATALOG_PAGE_HAND_WRITTEN = {
  audit: 'audit.md',
  configuration: 'configuration.md',
  data: 'data.md',
  playground: 'playground-images.md',
  session: 'index.md',
  interface: 'interface.md',
} as const satisfies Record<CatalogPageId, string>;

const INTERFACE_PAGE = {
  id: 'interface',
  groups: [
    {
      id: 'interface',
      commands: [
        'catalog browse',
        'catalog group',
        'catalog search',
        'catalog show',
        'docs index',
        'docs search',
        'docs read',
      ],
      routes: [],
      title: { zh: '接口目录与 Help Center', en: 'Interface catalog and Help Center' },
      description:
        'The API catalog and the Help Center a thin client discovers at runtime; display is negotiated with a request header on these routes, not a separate API.',
      reference: {
        zh: ['服务端协议版本', '接口目录', 'Help Center', '人类可读输出'],
        en: ['The server protocol version', 'Catalog', 'Help Center', 'Human-readable output'],
      },
    },
  ],
} as const satisfies ManualPageDefinition;

/**
 * Every page, in reading order, with its groups in the order the page prints
 * them. A route that moves between pages moves in its `pages-*` module and
 * nowhere else.
 */
export const CATALOG_PAGES = [
  AUDIT_PAGE,
  CONFIGURATION_PAGE,
  DATA_PAGE,
  PLAYGROUND_PAGE,
  SESSION_PAGE,
  INTERFACE_PAGE,
] as const satisfies readonly ManualPageDefinition[];

export type CatalogGroupId = (typeof CATALOG_PAGES)[number]['groups'][number]['id'];

/** Every group, page by page and in the order each page prints it. */
export const CATALOG_GROUPS: readonly CatalogGroup[] = CATALOG_PAGES.flatMap((page) =>
  page.groups.map((group) => ({ ...group, page: page.id })),
);

const GROUP_BY_ID = new Map<string, CatalogGroup>(CATALOG_GROUPS.map((group) => [group.id, group]));

export function catalogGroup(group: string): CatalogGroup | undefined {
  return GROUP_BY_ID.get(group);
}

/** The heading of one group in one locale, for the generated page and the catalog. */
export function catalogGroupTitle(group: string, locale: 'zh' | 'en'): string | undefined {
  return GROUP_BY_ID.get(group)?.title[locale];
}

/** The label table the generated pages index by group id; a missing id is a bug, not a fallback. */
export function catalogGroupLabels(locale: 'zh' | 'en'): Record<CatalogGroupId, string> {
  return Object.fromEntries(CATALOG_GROUPS.map((group) => [group.id, group.title[locale]])) as Record<
    CatalogGroupId,
    string
  >;
}

/**
 * Narrows a group id read from the widened `ManualGroupDefinition` interface back
 * to the union the label table is keyed by. The table is the definition, so this
 * cannot reject a real entry; it keeps the label lookup honest instead of
 * silently falling back to the internal id.
 */
export function asCatalogGroupId(value: string): CatalogGroupId {
  if (!GROUP_BY_ID.has(value)) {
    throw new Error(`Unknown catalog group: ${value}`);
  }
  return value as CatalogGroupId;
}
