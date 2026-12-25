import type { SecretInput } from '../../admin-api/secret-input.ts';
import { KEYCHAIN_NAME_PATTERN } from '../../platform/keychain.ts';
import { AdminQueryError } from '../../store/admin-query/common.ts';

/** Names that are keys of every object; a new entry is never filed under one, whatever the pattern allows. */
const PROTOTYPE_KEY_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The only body a token write accepts: a secret input, or `null` to clear it. */
export function parseToken(body: Record<string, unknown>): SecretInput | null {
  const keys = Object.keys(body);
  if (keys.length !== 1 || !Object.hasOwn(body, 'token')) {
    throw new AdminQueryError('invalid_body', 'Expected { token: SecretInput | null }');
  }
  return parseTokenValue(body.token);
}

/** Validates one `token` value, shared by the token-only and combined patch routes. */
export function parseTokenValue(token: unknown): SecretInput | null {
  if (token === null) {
    return null;
  }
  if (typeof token === 'string') {
    validatePlaintextToken(token);
    return token;
  }
  if (typeof token === 'object' && token !== null && !Array.isArray(token)) {
    const record = token as Record<string, unknown>;
    if (typeof record.value === 'string') {
      validatePlaintextToken(record.value);
      if (record.name !== undefined && (typeof record.name !== 'string' || !KEYCHAIN_NAME_PATTERN.test(record.name))) {
        throw new AdminQueryError('invalid_body', 'token.name must use 1-64 letters, digits, "_" or "-"');
      }
      if (typeof record.name === 'string' && PROTOTYPE_KEY_NAMES.has(record.name)) {
        throw new AdminQueryError('invalid_body', `token.name cannot be ${record.name}; choose another entry name`);
      }
      return record.name === undefined ? { value: record.value } : { value: record.value, name: record.name };
    }
    if (typeof record.entry === 'string' && KEYCHAIN_NAME_PATTERN.test(record.entry)) {
      return { entry: record.entry };
    }
  }
  throw new AdminQueryError(
    'invalid_body',
    'token must be a string, { value, name? } or { entry }, or null to clear it',
  );
}

/** A bot token never carries whitespace or control characters; accepting them would only produce a valid file that the platform rejects forever. */
function validatePlaintextToken(token: string): void {
  if (token.length === 0 || token.length > 4_096 || /\s/u.test(token) || /\p{Cc}/u.test(token)) {
    throw new AdminQueryError(
      'invalid_body',
      'token must be a non-empty string without whitespace, or null to clear it',
    );
  }
}
