import { catalogGroupLabels } from '../../../src/ingress/admin/catalog/pages/index.ts';
import type { DocsLocale } from '../locales.ts';
import { textEn } from './text-en.ts';
import type { CatalogText } from './text-shape.ts';
import { textZh } from './text-zh.ts';

/**
 * The page titles, group labels and legend of one locale; the route data is
 * shared. Group labels come from the runtime page table rather than a second
 * copy here, because the API catalog uses the same table to name the manual
 * section that documents a route.
 */
export const CATALOG_TEXT: Record<DocsLocale, CatalogText> = {
  zh: { ...textZh, groups: catalogGroupLabels('zh') },
  en: { ...textEn, groups: catalogGroupLabels('en') },
};
