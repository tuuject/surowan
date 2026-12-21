/**
 * Catalog contract for the Chinese translation. English (`src/locales/en/**`)
 * is the source: a translation must carry every key with the same nesting and
 * the same leaf type, so key drift or a typo in a nested object fails `tsc`
 * instead of silently falling back to English at runtime.
 */
export type Catalog<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : T[K] extends object ? Catalog<T[K]> : T[K];
};
