import type { CatalogPageId } from './index.ts';

/**
 * The shape of the manual page table: one page holds groups, and a group names
 * the admin-surface commands and the session-only routes it documents.
 */

export interface ManualGroupDefinition {
  readonly id: string;
  /** Admin-surface commands of this group. */
  readonly commands: readonly string[];
  /** Session-only routes of this group, as `METHOD /api/path`. */
  readonly routes: readonly string[];
  /** The heading the generated page prints, per locale. */
  readonly title: { readonly zh: string; readonly en: string };
  /** One line the catalog's browse view shows; English, like a spec summary. */
  readonly description: string;
  /**
   * The sections of the page's hand-written reference that document this group's
   * request bodies, enums and errors, per locale. Empty when the reference page
   * has no section of its own for the group, which leaves the pointer naming the
   * page without a section. The generated route table never carries those fields,
   * so this is the part of a documentation pointer that a caller acts on.
   */
  readonly reference: { readonly zh: readonly string[]; readonly en: readonly string[] };
}

export interface ManualPageDefinition {
  readonly id: CatalogPageId;
  readonly groups: readonly ManualGroupDefinition[];
}

/**
 * A group with the id of the page that owns it. The page is derived when the
 * table is flattened, so it cannot disagree with the page the group lives in.
 */
export interface CatalogGroup extends ManualGroupDefinition {
  readonly page: CatalogPageId;
}
