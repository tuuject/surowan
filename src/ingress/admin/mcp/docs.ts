import { Buffer } from 'node:buffer';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { SkillCatalog } from './skills.ts';

/** Packed bilingual manuals, same tree the bot document space reads. */
const BUNDLED_MANUAL_DIR = join(import.meta.dirname, '../../../manual');

/** Default page size for `surowan_docs_read`, matching the bot manual reader. */
export const DOCS_READ_DEFAULT_BYTES = 32_768;
/** Upper bound when a caller asks for a whole document in one read. */
export const DOCS_READ_MAX_BYTES = 262_144;
export const DOCS_SEARCH_DEFAULT_LIMIT = 8;
export const DOCS_SEARCH_MAX_LIMIT = 20;

const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/;
const LOCALES = ['zh', 'en'] as const;

export type DocsLocale = (typeof LOCALES)[number];
export type DocsLocaleFilter = DocsLocale | 'all';

export interface DocsIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly parent: string | null;
  readonly kind: 'category' | 'document';
}

export interface DocsSection {
  readonly id: string;
  readonly title: string;
  readonly level: number;
}

export interface DocsDocument {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly parent: string | null;
  readonly locale: DocsLocale | null;
  readonly text: string;
  readonly sections: readonly DocsSection[];
}

export interface DocsCatalog {
  readonly entries: readonly DocsIndexEntry[];
  readonly documents: ReadonlyMap<string, DocsDocument>;
  readonly manualsPacked: boolean;
}

export interface DocsSearchHit {
  readonly id: string;
  readonly title: string;
  readonly section: string | null;
  readonly snippet: string;
  readonly locale: DocsLocale | null;
  readonly score: number;
}

export interface DocsReadResult {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly parent: string | null;
  readonly locale: DocsLocale | null;
  readonly section: string | null;
  readonly sections: readonly DocsSection[];
  readonly text: string;
  readonly offset: number;
  readonly next_offset: number | null;
  readonly complete: boolean;
  readonly bytes: number;
}

export class DocsError extends Error {
  constructor(message: string) {
    super(message);
  }
}

interface ParsedMarkdown {
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

interface HeadingRange {
  readonly id: string;
  readonly title: string;
  readonly level: number;
  readonly start: number;
  readonly end: number;
}

/**
 * Loads the public product documents this MCP server may serve: the packed
 * bilingual user manual plus the Markdown files of the `surowan-mcp` skill.
 * Only those registered documents are addressable; callers never pass a
 * filesystem path.
 */
export async function loadDocsCatalog(options: {
  readonly skillCatalog: SkillCatalog;
  readonly manualRoot?: string;
}): Promise<DocsCatalog> {
  const documents = new Map<string, DocsDocument>();
  const entries: DocsIndexEntry[] = [];
  addSkillDocuments(options.skillCatalog, documents, entries);
  const manualsPacked = await addManualDocuments(options.manualRoot ?? BUNDLED_MANUAL_DIR, documents, entries);
  return { entries, documents, manualsPacked };
}

export function docsIndex(catalog: DocsCatalog): {
  readonly manuals_packed: boolean;
  readonly documents: readonly DocsIndexEntry[];
} {
  return { manuals_packed: catalog.manualsPacked, documents: catalog.entries };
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
  const locale = options.locale ?? 'all';
  if (locale !== 'all' && locale !== 'zh' && locale !== 'en') {
    throw new DocsError('locale must be zh, en, or all.');
  }
  const limit = clampLimit(options.limit);
  const terms = searchTerms(trimmed);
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

export function docsRead(
  catalog: DocsCatalog,
  input: {
    readonly id: string;
    readonly section?: string | undefined;
    readonly offset?: number | undefined;
    readonly limit?: number | undefined;
    readonly full?: boolean | undefined;
  },
): DocsReadResult {
  const id = normalizeDocId(input.id);
  const document = catalog.documents.get(id);
  if (document === undefined) {
    throw new DocsError(`Unknown document id: ${input.id}`);
  }
  const ranges = headingRanges(document.text);
  let source = document.text;
  let sectionId: string | null = null;
  if (input.section !== undefined && input.section.trim().length > 0) {
    const range = findSection(ranges, input.section);
    if (range === undefined) {
      const available = ranges.map((item) => item.title).join(', ') || '(none)';
      throw new DocsError(`Unknown section "${input.section}" in document ${id}. Available sections: ${available}`);
    }
    source = document.text.slice(range.start, range.end).replace(/\n+$/u, '\n');
    sectionId = range.id;
  }
  const bytes = Buffer.byteLength(source);
  const offset = input.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes) {
    throw new DocsError(`offset must be an integer between 0 and ${bytes}.`);
  }
  const maxBytes = input.full === true ? DOCS_READ_MAX_BYTES : DOCS_READ_DEFAULT_BYTES;
  const limit = input.limit ?? maxBytes;
  if (!Number.isInteger(limit) || limit <= 0 || limit > DOCS_READ_MAX_BYTES) {
    throw new DocsError(`limit must be an integer between 1 and ${DOCS_READ_MAX_BYTES}.`);
  }
  const slice = sliceUtf8(source, offset, limit);
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    category: document.category,
    parent: document.parent,
    locale: document.locale,
    section: sectionId,
    sections: document.sections,
    text: slice.text,
    offset: slice.start,
    next_offset: slice.end < bytes ? slice.end : null,
    complete: slice.start === 0 && slice.end >= bytes,
    bytes,
  };
}

function addSkillDocuments(
  catalog: SkillCatalog,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): void {
  const markdown = catalog.files.filter((file) => file.relativePath.toLowerCase().endsWith('.md'));
  if (markdown.length === 0) {
    return;
  }
  entries.push({
    id: 'mcp',
    title: 'MCP',
    description: 'How an external agent uses this MCP server, including the bundled surowan-mcp skill.',
    category: 'mcp',
    parent: null,
    kind: 'category',
  });
  for (const file of markdown) {
    const id = skillDocumentId(file.relativePath);
    const parsed = parseMarkdown(file.text, file.relativePath);
    const parent = skillParentId(file.relativePath);
    if (parent !== 'mcp' && !entries.some((entry) => entry.id === parent)) {
      entries.push({
        id: parent,
        title: parent.slice('mcp/'.length),
        description: `Skill documents under ${parent}.`,
        category: 'mcp',
        parent: 'mcp',
        kind: 'category',
      });
    }
    const document = toDocument({
      id,
      title: parsed.title,
      description: parsed.description,
      category: 'mcp',
      parent,
      locale: null,
      text: file.text,
    });
    documents.set(id, document);
    entries.push(indexEntry(document));
  }
}

async function addManualDocuments(
  manualRoot: string,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): Promise<boolean> {
  let packed = false;
  for (const locale of LOCALES) {
    const loaded = await loadManualLocale(manualRoot, locale, documents, entries);
    packed = packed || loaded;
  }
  return packed;
}

async function loadManualLocale(
  manualRoot: string,
  locale: DocsLocale,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): Promise<boolean> {
  const candidate = join(manualRoot, locale);
  let root: string;
  try {
    root = await realpath(candidate);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  if (!(await stat(root)).isDirectory()) {
    return false;
  }
  const localeId = `manual/${locale}`;
  entries.push({
    id: localeId,
    title: locale === 'zh' ? '用户手册（中文）' : 'User manual (English)',
    description:
      locale === 'zh'
        ? '随当前运行版本打包的中文用户手册、配置参考与开发者参考。'
        : 'The English user manual, configuration reference and developer reference packed with this runtime.',
    category: 'manual',
    parent: null,
    kind: 'category',
  });
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  const categories = new Set<string>();
  for (const path of files) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      categories.add(`${localeId}/${parts.slice(0, index).join('/')}`);
    }
  }
  for (const categoryId of [...categories].sort()) {
    const name = categoryId.slice(categoryId.lastIndexOf('/') + 1);
    const parent = categoryId.slice(0, categoryId.lastIndexOf('/'));
    entries.push({
      id: categoryId,
      title: name,
      description: locale === 'zh' ? `手册分类 ${name}` : `Manual category ${name}`,
      category: 'manual',
      parent,
      kind: 'category',
    });
  }
  for (const path of files) {
    const file = await realpath(join(root, path));
    if (!file.startsWith(`${root}${sep}`) || !(await stat(file)).isFile()) {
      continue;
    }
    const text = await readFile(file, 'utf8');
    const parsed = parseMarkdown(text, path);
    const id = `${localeId}/${path}`;
    const slash = path.lastIndexOf('/');
    const parent = slash < 0 ? localeId : `${localeId}/${path.slice(0, slash)}`;
    const document = toDocument({
      id,
      title: parsed.title,
      description: parsed.description,
      category: 'manual',
      parent,
      locale,
      text,
    });
    documents.set(id, document);
    entries.push(indexEntry(document));
  }
  return files.length > 0;
}

function skillDocumentId(relativePath: string): string {
  if (relativePath === 'SKILL.md') {
    return 'mcp/skill';
  }
  if (relativePath === 'references/tools.md') {
    return 'mcp/tools';
  }
  return `mcp/${relativePath.replace(/\.md$/iu, '')}`;
}

function skillParentId(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  if (slash < 0) {
    return 'mcp';
  }
  return `mcp/${relativePath.slice(0, slash)}`;
}

function toDocument(input: Omit<DocsDocument, 'sections'>): DocsDocument {
  return { ...input, sections: headingRanges(input.text).map(({ id, title, level }) => ({ id, title, level })) };
}

function indexEntry(document: DocsDocument): DocsIndexEntry {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    category: document.category,
    parent: document.parent,
    kind: 'document',
  };
}

function parseMarkdown(text: string, fallbackTitle: string): ParsedMarkdown {
  let body = text;
  const fallback = fallbackTitle.replace(/\.md$/u, '');
  let title = fallback;
  let description = '';
  let named = '';
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 4);
    if (end >= 0) {
      const frontmatter = text.slice(4, end);
      body = text.slice(end + 5);
      for (const rawLine of frontmatter.split('\n')) {
        const line = rawLine.trim();
        const separator = line.indexOf(':');
        if (separator <= 0) {
          continue;
        }
        const key = line.slice(0, separator).trim();
        const value = unquote(line.slice(separator + 1).trim());
        if (key === 'title' && value.length > 0) {
          title = value;
        }
        if (key === 'description' && value.length > 0) {
          description = value;
        }
        if (key === 'name' && value.length > 0) {
          named = value;
        }
      }
    }
  }
  const heading = body.match(/^#\s+(.+)$/mu)?.[1]?.trim() ?? '';
  if (title === fallback && heading.length > 0) {
    title = heading;
  } else if (title === fallback && named.length > 0) {
    title = named;
  }
  if (description.length === 0) {
    description = heading.length > 0 ? heading : title;
  }
  return { title, description, body };
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function headingRanges(text: string): readonly HeadingRange[] {
  const lines = text.split('\n');
  const headings: { title: string; level: number; start: number }[] = [];
  let offset = 0;
  let fence: string | null = null;
  for (const line of lines) {
    const fenceMatch = line.match(/^(`{3,}|~{3,})/u);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? '';
      if (fence === null) {
        fence = marker[0] ?? '`';
      } else if (marker.startsWith(fence)) {
        fence = null;
      }
    } else if (fence === null) {
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/u);
      if (heading !== null) {
        headings.push({ title: heading[2] ?? '', level: heading[1]?.length ?? 1, start: offset });
      }
    }
    offset += line.length + 1;
  }
  const used = new Map<string, number>();
  return headings.map((heading, index) => {
    const base = slugify(heading.title) || `section-${index + 1}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const next = headings[index + 1];
    return {
      id: count === 1 ? base : `${base}-${count}`,
      title: heading.title,
      level: heading.level,
      start: heading.start,
      end: next === undefined ? text.length : next.start,
    };
  });
}

function slugify(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

function findSection(ranges: readonly HeadingRange[], requested: string): HeadingRange | undefined {
  const needle = requested.trim();
  const slug = slugify(needle);
  return (
    ranges.find((range) => range.id === needle || range.id === slug) ??
    ranges.find((range) => range.title === needle) ??
    ranges.find((range) => range.title.toLowerCase() === needle.toLowerCase())
  );
}

function scoreDocument(document: DocsDocument, query: string, terms: readonly string[]): DocsSearchHit | null {
  const title = document.title.toLowerCase();
  const description = document.description.toLowerCase();
  const body = document.text.toLowerCase();
  const phrase = query.toLowerCase();
  let score = 0;
  if (title.includes(phrase)) {
    score += 50;
  }
  if (description.includes(phrase)) {
    score += 20;
  }
  const ranges = headingRanges(document.text);
  const headingHit = ranges.find((range) => range.title.toLowerCase().includes(phrase));
  if (headingHit !== undefined) {
    score += 30;
  }
  const bodyIndex = body.indexOf(phrase);
  if (bodyIndex >= 0) {
    score += 10;
  }
  for (const term of terms) {
    if (title.includes(term)) {
      score += 8;
    }
    if (description.includes(term)) {
      score += 4;
    }
    if (ranges.some((range) => range.title.toLowerCase().includes(term))) {
      score += 4;
    }
    if (body.includes(term)) {
      score += 1;
    }
  }
  if (score === 0) {
    return null;
  }
  const matchAt = firstMatchIndex(document.text, query, terms);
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

function searchTerms(query: string): readonly string[] {
  const lowered = query.toLowerCase();
  const parts = lowered.split(/[^\p{Letter}\p{Number}]+/u).filter((part) => part.length > 0);
  return parts.length === 0 ? [lowered] : [...new Set(parts)];
}

function firstMatchIndex(text: string, query: string, terms: readonly string[]): number {
  const body = text.toLowerCase();
  const phrase = body.indexOf(query.toLowerCase());
  if (phrase >= 0) {
    return phrase;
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
  return ranges.find((range) => offset >= range.start && offset < range.end) ?? ranges[0];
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

function normalizeDocId(id: string): string {
  if (!DOC_ID_PATTERN.test(id) || id.includes('..') || id.includes('//') || id.startsWith('/') || id.endsWith('/')) {
    throw new DocsError(`Unknown document id: ${id}`);
  }
  return id;
}

function sliceUtf8(
  text: string,
  offset: number,
  limit: number,
): { readonly text: string; readonly start: number; readonly end: number } {
  const encoded = Buffer.from(text, 'utf8');
  if (offset > encoded.byteLength) {
    throw new DocsError(`offset must be an integer between 0 and ${encoded.byteLength}.`);
  }
  let start = offset;
  while (start < encoded.byteLength && ((encoded[start] ?? 0) & 0xc0) === 0x80) {
    start += 1;
  }
  let end = Math.min(encoded.byteLength, start + limit);
  while (end > start && ((encoded[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return { text: encoded.subarray(start, end).toString('utf8'), start, end };
}
