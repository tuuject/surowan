import type { CatalogPageId } from './index.ts';

/**
 * The shape of the manual page table: one page holds groups, and a group names
 * the admin-surface commands and the session-only routes it documents.
 */

export interface ManualGroupDefinition {
  readonly id: string;
  readonly page: CatalogPageId;
  /** Admin-surface commands of this group. */
  readonly commands: readonly string[];
  /** Session-only routes of this group, as `METHOD /api/path`. */
  readonly routes: readonly string[];
  /** The heading the generated page prints, per locale. */
  readonly title: { readonly zh: string; readonly en: string };
  /** One line the catalog's browse view shows; English, like a spec summary. */
  readonly description: string;
}

export interface ManualPageDefinition {
  readonly id: CatalogPageId;
  readonly groups: readonly ManualGroupDefinition[];
}
