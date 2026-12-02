const CANONICAL_ID = /^[1-9][0-9]{0,18}$/;
const MAX_ID = 9_223_372_036_854_775_807n;

/**
 * A canonical decimal id that fits SQLite's int64. The route validator filters
 * links built by the router; the page also runs this on the search it reads, so
 * a hand-written URL can never hand an out-of-range id to the API.
 */
export function playgroundIdParam(value: unknown): string | undefined {
  return typeof value === 'string' && CANONICAL_ID.test(value) && BigInt(value) <= MAX_ID ? value : undefined;
}
