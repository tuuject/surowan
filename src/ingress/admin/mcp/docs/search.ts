import { searchTokens } from '../../../../platform/text-search.ts';
import { type DocsCatalog, type DocsDocument, DocsError, type DocsLocale } from './index.ts';
import { type HeadingRange, headingRanges } from './markdown.ts';

/** A search scans every document once per word, synchronously. */
export const DOCS_SEARCH_MAX_QUERY_CHARS = 200;
export const DOCS_SEARCH_DEFAULT_LIMIT = 8;
export const DOCS_SEARCH_MAX_LIMIT = 20;

export type DocsLocaleFilter = DocsLocale | 'all';

export interface DocsSearchHit {
  readonly id: string;
  readonly title: string;
  readonly section: string | null;
  readonly snippet: string;
  readonly locale: DocsLocale | null;
  readonly score: number;
}

export function docsSearch(
  catalog: DocsCatalog,
  query: string,
  options: { readonly locale?: DocsLocaleFilter | undefined; readonly limit?: number | undefined } = {},
): { readonly query: string; readonly hits: readonly DocsSearchHit[] } {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new DocsError('surowan_docs_search requires a non-empty query.');
  }
  if (trimmed.length > DOCS_SEARCH_MAX_QUERY_CHARS) {
    throw new DocsError(`query must be at most ${DOCS_SEARCH_MAX_QUERY_CHARS} characters.`);
  }
  const locale = options.locale ?? 'all';
  if (locale !== 'all' && locale !== 'zh' && locale !== 'en') {
    throw new DocsError('locale must be zh, en, or all.');
  }
  const limit = clampLimit(options.limit);
  // A tool name is one token (`surowan key show`); its words count on their own as well.
  const terms = [...new Set(searchTokens(trimmed).flatMap((token) => [token, ...token.split(' ')]))];
  const hits: DocsSearchHit[] = [];
  for (const document of catalog.documents.values()) {
    if (locale !== 'all' && document.locale !== null && document.locale !== locale) {
      continue;
    }
    const scored = scoreDocument(document, trimmed, terms);
    if (scored !== null) {
      hits.push(scored);
    }
  }
  hits.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  return { query: trimmed, hits: hits.slice(0, limit) };
}

function scoreDocument(document: DocsDocument, query: string, terms: readonly string[]): DocsSearchHit | null {
  const title = searchable(document.title);
  const description = searchable(document.description);
  const body = searchable(document.text);
  const phrase = searchable(query);
  let score = 0;
  if (title.includes(phrase)) {
    score += 50;
  }
  if (description.includes(phrase)) {
    score += 20;
  }
  const ranges = headingRanges(document.text);
  const headings = ranges.map((range) => searchable(range.title));
  if (headings.some((heading) => heading.includes(phrase))) {
    score += 30;
  }
  if (body.includes(phrase)) {
    score += 10;
  }
  for (const term of terms) {
    if (title.includes(term)) {
      score += 8;
    }
    if (description.includes(term)) {
      score += 4;
    }
    if (headings.some((heading) => heading.includes(term))) {
      score += 4;
    }
    if (body.includes(term)) {
      score += 1;
    }
  }
  if (score === 0) {
    return null;
  }
  const matchAt = firstMatchIndex(body, phrase, terms);
  const section = sectionForOffset(ranges, matchAt);
  return {
    id: document.id,
    title: document.title,
    section: section?.title ?? null,
    snippet: snippetAt(document.text, matchAt),
    locale: document.locale,
    score,
  };
}

/** Lower-cased text with `_` as a space, the form `searchTokens` gives tool names; offsets stay aligned. */
function searchable(text: string): string {
  return text.toLowerCase().replaceAll('_', ' ');
}

function firstMatchIndex(body: string, phrase: string, terms: readonly string[]): number {
  const whole = body.indexOf(phrase);
  if (whole >= 0) {
    return whole;
  }
  for (const term of terms) {
    const index = body.indexOf(term);
    if (index >= 0) {
      return index;
    }
  }
  return 0;
}

function sectionForOffset(ranges: readonly HeadingRange[], offset: number): HeadingRange | undefined {
  return ranges.findLast((range) => offset >= range.start && offset < range.end) ?? ranges[0];
}

function snippetAt(text: string, index: number): string {
  const start = Math.max(0, index - 80);
  const end = Math.min(text.length, index + 160);
  const slice = text.slice(start, end).replace(/\s+/gu, ' ').trim();
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DOCS_SEARCH_DEFAULT_LIMIT;
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new DocsError(`limit must be an integer between 1 and ${DOCS_SEARCH_MAX_LIMIT}.`);
  }
  return Math.min(limit, DOCS_SEARCH_MAX_LIMIT);
}
