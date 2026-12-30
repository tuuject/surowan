import { type DisplayBlock, field, pageNote, str } from '../blocks.ts';

/**
 * The shape every declaration is and the pieces several of them share: how a
 * `Page` announces itself, and how a Chat is named.
 *
 * A declaration is a plain function from the route's response body to blocks; it
 * never sees the request, the path or the caller, so it cannot change what a
 * route answers. Every one of them is deliberately total: an unexpected body
 * yields whatever it can rather than an error, because the fallback for an
 * unusable declaration is the route's ordinary JSON, not a failed request.
 */

export type Declaration = (body: unknown) => readonly DisplayBlock[];

/**
 * A page note for the routes that answer a `Page`, empty when the body is not a
 * page (a group listing has a `total` but no `limit`) or when nothing is listed.
 */
export function pageBlocks(body: unknown): readonly DisplayBlock[] {
  const limit = numberOr(field(body, 'limit'), 0);
  if (limit <= 0) {
    return [];
  }
  const offset = numberOr(field(body, 'offset'), 0);
  const total = numberOr(field(body, 'total'), 0);
  const note = pageNote({
    offset,
    limit,
    total,
    nextOffset: offset + limit < total ? offset + limit : null,
    asOf: field(body, 'as_of'),
  });
  return note === null ? [] : [note];
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The title of a Chat, or its host when the title is unknown. */
export function chatLabel(chat: unknown): string {
  const title = field(chat, 'title');
  if (typeof title === 'string' && title.length > 0) {
    return title;
  }
  const host = field(chat, 'host_kind');
  return host === undefined ? '' : `(${str(host)})`;
}
