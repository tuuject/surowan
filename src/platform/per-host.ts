import type { HostKind } from './im-host/identity.ts';

/**
 * A value that may differ by host: either one value every host shares, or a
 * function that answers for the host asked about.
 *
 * The bot is one such value. Each host connection has its own account, so the
 * id, name and username the runtime records and compares against belong to the
 * conversation's host; a runtime built for a single identity (a test, a
 * deployment with one host) passes the plain value.
 */
export type PerHost<T extends object> = T | ((host: HostKind) => T);

/** The value for one host. */
export function forHost<T extends object>(source: PerHost<T>, host: HostKind): T {
  return typeof source === 'function' ? source(host) : source;
}
