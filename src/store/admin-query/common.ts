/** What every panel query shares: its error, and how a parameter or a column value is read. */

/** Payload previews are truncated so one huge transcript row cannot bloat the API response. */
export const MAX_PAYLOAD_PREVIEW_LENGTH = 2_000;

export const num = (value: unknown): number | null => (value === null ? null : Number(value));
export const bit = (value: unknown): boolean => value === 1n;

/**
 * The status of a failure that belongs to a dependency rather than to the
 * request or this server: a provider, the tool model, a platform download or
 * an upstream catalog that failed or timed out. Never 502 or 504: a reverse
 * proxy in front of the panel may take those for its own gateway errors and
 * replace the JSON body with an error page, hiding what the upstream said.
 */
export const UPSTREAM_FAILURE_STATUS = 424;

export class AdminQueryError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Empty filter parameters mean "no filter"; anything else is validated by the caller. */
export function optionalFilter(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null || value.length === 0) {
    return undefined;
  }
  return value;
}

export function parseId(value: string, label: string): bigint {
  if (!/^-?\d{1,19}$/.test(value)) {
    throw new AdminQueryError(`invalid_${label}`, `${label} must be an integer`);
  }
  const id = BigInt(value);
  if (id < -9_223_372_036_854_775_808n || id > 9_223_372_036_854_775_807n) {
    throw new AdminQueryError(`invalid_${label}`, `${label} must fit in a signed 64-bit integer`);
  }
  return id;
}

export function assertToken(value: string, label: string): string {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    throw new AdminQueryError(`invalid_${label}`, `${label} filter is invalid`);
  }
  return value;
}
