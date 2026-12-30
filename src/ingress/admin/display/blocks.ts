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

/** What a value that was not reported reads as. */
export const NONE = '—';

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

export function yes(value: unknown): string {
  return value === true ? 'yes' : 'no';
}

/**
 * An ISO-8601 instant as `YYYY-MM-DD HH:MM:SSZ`; anything else passes through.
 *
 * The premise is that every route this renders reports UTC: the audit tables
 * store `Date#toISOString()`, and the rows a clock stamps are written the same
 * way. An instant carrying its own `+hh:mm` / `-hh:mm` offset is left exactly as
 * it arrived rather than rewritten into a wrong wall clock — dropping the offset
 * would silently claim a different moment.
 */
export function time(value: unknown): string {
  if (typeof value !== 'string') {
    return str(value);
  }
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value)
    ? `${value.slice(0, 19).replace('T', ' ')}Z`
    : value;
}

/**
 * A number the body may not have reported, or `null`. `Number(null)` is `0`, so
 * an absent value has to be told apart from a reported zero before coercion:
 * an unreported cache hit rate is not 0%, and an unfinished invocation did not
 * take zero milliseconds.
 */
function reportedNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** A count or a token total: integers keep their digits, a fractional value keeps four. */
export function num(value: unknown): string {
  const parsed = reportedNumber(value);
  if (parsed === null) {
    return str(value);
  }
  return Number.isInteger(parsed) ? String(parsed) : parsed.toFixed(4);
}

/**
 * Spending. A fixed number of decimals would round a charge below half a
 * millionth down to `0.000000`, which reads as a free call, so a value that
 * rounding would erase keeps its exponent instead.
 */
export function cost(value: unknown): string {
  const parsed = reportedNumber(value);
  if (parsed === null) {
    return str(value);
  }
  if (parsed === 0) {
    return '0';
  }
  const fixed = parsed.toFixed(parsed < 0.01 ? 6 : 4);
  return Number(fixed) === 0 ? parsed.toExponential(2) : fixed;
}

export function percent(value: unknown): string {
  const parsed = reportedNumber(value);
  if (parsed === null) {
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

/**
 * A text block that keeps a paginated response honest: the blocks show one page.
 *
 * `asOf` is a snapshot token the route issued. It is repeated verbatim in the
 * continuation hint, URL-encoded as a query value and never converted to a
 * number, because following the hint without it can repeat or skip rows when
 * data arrives between the two requests. The hint also says to keep the original
 * filters: a token freezes the rows, not the query, so replaying only the printed
 * parameters silently widens the list.
 */
export function pageNote(input: {
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly nextOffset: number | null;
  readonly asOf?: unknown;
}): DisplayBlock | null {
  if (input.total === 0) {
    return null;
  }
  const shown = Math.max(Math.min(input.limit, input.total - input.offset), 0);
  if (shown === 0) {
    return textBlock(`This page has no results; the list ends before offset ${input.offset}.`, 'Page');
  }
  const from = input.offset + 1;
  const to = input.offset + shown;
  const range = `Showing ${from}–${to} of ${input.total}`;
  if (input.nextOffset === null) {
    return textBlock(range, 'Page');
  }
  const asOf =
    typeof input.asOf === 'string' && input.asOf.length > 0 ? `&as_of=${encodeURIComponent(input.asOf)}` : '';
  // A token freezes the rows, not the query, so the hint also has to say to keep
  // the filters: replaying only the printed parameters would widen the list.
  const replace = asOf.length === 0 ? 'offset' : 'offset and as_of';
  return textBlock(
    `${range}; continue with offset=${input.nextOffset}${asOf}, keeping the request's other parameters and replacing only ${replace}`,
    'Page',
  );
}
