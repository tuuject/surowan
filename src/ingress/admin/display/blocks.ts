/**
 * The human-readable document a route may return instead of its JSON body.
 *
 * The server decides both what to show and how: every cell, value and paragraph
 * here is already a string, so the client only picks one of four formatters and
 * never interprets a business field. A route without a declaration keeps
 * returning its JSON, which is why the fallback is the ordinary response rather
 * than an error.
 */

export type DisplayBlock =
  | { readonly format: 'text'; readonly title?: string; readonly text: string }
  | {
      readonly format: 'table';
      readonly title?: string;
      readonly columns: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly format: 'key-value'; readonly title?: string; readonly items: readonly DisplayItem[] }
  | { readonly format: 'markdown'; readonly title?: string; readonly markdown: string };

export interface DisplayItem {
  readonly key: string;
  readonly value: string;
}

export interface DisplayDocument {
  readonly blocks: readonly DisplayBlock[];
}

/** `application/vnd.surowan.display+json`: the caller asked for blocks and got them. */
export const DISPLAY_MEDIA_TYPE = 'application/vnd.surowan.display+json';

export const DISPLAY_HEADER_VALUE = DISPLAY_MEDIA_TYPE;

export function textBlock(text: string, title?: string): DisplayBlock {
  return withTitle({ format: 'text', text }, title);
}

export function tableBlock(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  title?: string,
): DisplayBlock {
  return withTitle({ format: 'table', columns, rows }, title);
}

export function keyValueBlock(items: readonly DisplayItem[], title?: string): DisplayBlock {
  return withTitle({ format: 'key-value', items }, title);
}

export function markdownBlock(markdown: string, title?: string): DisplayBlock {
  return withTitle({ format: 'markdown', markdown }, title);
}

function withTitle<T extends DisplayBlock>(block: T, title: string | undefined): T {
  return title === undefined ? block : ({ ...block, title } as T);
}

const NONE = '—';

/** One scalar as display text: `null` and a missing key read the same way. */
export function str(value: unknown): string {
  if (value === null || value === undefined) {
    return NONE;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return JSON.stringify(value);
}

/** A shorter `str` for list bodies: an absent value stays empty so a table keeps its shape. */
export function cell(value: unknown): string {
  return value === null || value === undefined ? '' : str(value);
}

export function yes(value: unknown): string {
  return value === true ? 'yes' : 'no';
}

/** An ISO-8601 instant as `YYYY-MM-DD HH:MM:SSZ`; anything else passes through. */
export function time(value: unknown): string {
  if (typeof value !== 'string') {
    return str(value);
  }
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u.test(value) ? `${value.slice(0, 19).replace('T', ' ')}Z` : value;
}

/** A count or a token total: integers keep their digits, a fractional value keeps four. */
export function num(value: unknown): string {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return str(value);
  }
  return Number.isInteger(parsed) ? String(parsed) : parsed.toFixed(4);
}

/** Spending: never rounded away to zero when it is small. */
export function cost(value: unknown): string {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return str(value);
  }
  if (parsed === 0) {
    return '0';
  }
  return parsed.toFixed(parsed < 0.01 ? 6 : 4);
}

export function percent(value: unknown): string {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return str(value);
  }
  return `${(parsed * 100).toFixed(1)}%`;
}

export function truncate(value: unknown, max = 100): string {
  const rendered = str(value).replaceAll('\n', ' ');
  return rendered.length <= max ? rendered : `${rendered.slice(0, max - 1)}…`;
}

/**
 * A comma list of the ids of an array of objects; a plain array of strings joins
 * as is. An empty array reads `—`: a key-value block that printed an empty string
 * looked like the field was missing rather than empty.
 */
export function list(value: unknown, key = 'id'): string {
  if (!Array.isArray(value)) {
    return str(value);
  }
  if (value.length === 0) {
    return NONE;
  }
  return value
    .map((entry) => {
      if (entry !== null && typeof entry === 'object' && key in entry) {
        return str(Reflect.get(entry, key));
      }
      return str(entry);
    })
    .join(', ');
}

/**
 * One top-level string field of a response object, for a declaration that must
 * tolerate a body whose shape changed under it.
 */
export function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && key in value ? Reflect.get(value, key) : undefined;
}

/** An array field, empty when the body does not carry one. */
export function items(value: unknown, key: string): readonly unknown[] {
  const found = field(value, key);
  return Array.isArray(found) ? found : [];
}

/** A text block that keeps a paginated response honest: the blocks show one page. */
export function pageNote(input: {
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly nextOffset: number | null;
}): DisplayBlock | null {
  const shown = input.limit === 0 ? 0 : Math.min(input.limit, Math.max(input.total - input.offset, 0));
  if (input.total === 0) {
    return null;
  }
  const from = input.offset + 1;
  const to = input.offset + shown;
  return textBlock(
    input.nextOffset === null
      ? `Showing ${from}–${to} of ${input.total}`
      : `Showing ${from}–${to} of ${input.total}; continue with offset=${input.nextOffset}`,
    'Page',
  );
}
