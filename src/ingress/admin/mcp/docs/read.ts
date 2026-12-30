import { Buffer } from 'node:buffer';
import { type DocsCatalog, DocsError, type DocsLocale, type DocsSection } from './index.ts';
import { findSection, headingRanges } from './markdown.ts';

/** Default page size for `surowan_docs_read`, matching the bot manual reader. */
export const DOCS_READ_DEFAULT_BYTES = 32_768;
/** Upper bound when a caller asks for a whole document in one read. */
export const DOCS_READ_MAX_BYTES = 262_144;
/** The widest UTF-8 character, so every page holds at least one and pagination always advances. */
export const DOCS_READ_MIN_BYTES = 4;
const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/;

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
  /** Nothing is left after this page. */
  readonly complete: boolean;
  readonly bytes: number;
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
    throw new DocsError(`Unknown document id: ${input.id}`, 404);
  }
  const ranges = headingRanges(document.text);
  let source = document.text;
  let sectionId: string | null = null;
  if (input.section !== undefined && input.section.trim().length > 0) {
    const range = findSection(ranges, input.section);
    if (range === undefined) {
      const available = ranges.map((item) => item.title).join(', ') || '(none)';
      throw new DocsError(
        `Unknown section "${input.section}" in document ${id}. Available sections: ${available}`,
        404,
      );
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
  if (!Number.isInteger(limit) || limit < DOCS_READ_MIN_BYTES || limit > DOCS_READ_MAX_BYTES) {
    throw new DocsError(`limit must be an integer between ${DOCS_READ_MIN_BYTES} and ${DOCS_READ_MAX_BYTES}.`);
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
    complete: slice.end >= bytes,
    bytes,
  };
}

function normalizeDocId(id: string): string {
  if (!DOC_ID_PATTERN.test(id) || id.includes('..') || id.includes('//') || id.startsWith('/') || id.endsWith('/')) {
    throw new DocsError(`Unknown document id: ${id}`, 404);
  }
  return id;
}

function sliceUtf8(
  text: string,
  offset: number,
  limit: number,
): { readonly text: string; readonly start: number; readonly end: number } {
  const encoded = Buffer.from(text, 'utf8');
  if (((encoded[offset] ?? 0) & 0xc0) === 0x80) {
    throw new DocsError(`offset ${offset} is inside a character; continue from the next_offset of the previous page.`);
  }
  let end = Math.min(encoded.byteLength, offset + limit);
  while (end > offset && ((encoded[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return { text: encoded.subarray(offset, end).toString('utf8'), start: offset, end };
}
