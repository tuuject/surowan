/**
 * What a running process knows about the bot token of an IM host.
 *
 * A configuration may name a token through any SecretRef, so whether a host can
 * run is only decided after resolving it. The three outcomes are different
 * states, not different errors: no token (absent, or a SecretRef that resolves
 * to an empty value) means the user disabled the host, a token that cannot be
 * read is a configuration problem, and anything else is a token the connection
 * manager may try. The same three outcomes apply to every host with a bot
 * token, so the resolution lives here and each host only names its own
 * `token` field.
 */

import { createHash } from 'node:crypto';
import type { SecretRef } from './config/index.ts';
import type { ImConnectionState } from './im-connection.ts';
import { EmptySecretError, SecretResolutionError, type SecretStore } from './secrets.ts';

export type ImTokenSource =
  /** No token configured, or one whose value is empty: the host is disabled by choice. */
  | { readonly kind: 'disabled' }
  /** A configured SecretRef that cannot be turned into a value. */
  | { readonly kind: 'unreadable'; readonly message: string }
  /** A usable bot token. Callers must never log this value. */
  | { readonly kind: 'token'; readonly token: string };

/**
 * Resolves a configured token reference. Every secret failure is a state the
 * process runs with (`token_unreadable`), not a startup error; only an
 * unexpected resolver fault escapes.
 */
export async function resolveImTokenSource(
  reference: SecretRef | undefined,
  secrets: SecretStore,
): Promise<ImTokenSource> {
  if (reference === undefined) {
    return { kind: 'disabled' };
  }
  try {
    const token = await secrets.resolve(reference);
    return { kind: 'token', token };
  } catch (error) {
    // An empty variable or jar entry is the same "token is empty" as not
    // writing one; only a reference that cannot be read at all is broken.
    if (error instanceof EmptySecretError) {
      return { kind: 'disabled' };
    }
    if (error instanceof SecretResolutionError) {
      return { kind: 'unreadable', message: secrets.redact(error.message) };
    }
    throw error;
  }
}

/**
 * A comparable identity for one source. A reload compares this instead of the
 * SecretRef so rotating a keychain entry (the file itself did not change) is
 * also noticed; the plaintext never leaves this function in a loggable form.
 */
export function imTokenIdentity(source: ImTokenSource): string {
  switch (source.kind) {
    case 'disabled':
      return 'disabled';
    case 'unreadable':
      return 'unreadable';
    case 'token':
      return `token:${createHash('sha256').update(source.token).digest('hex').slice(0, 32)}`;
  }
}

/** The state a token source alone implies; a token means "try to connect". */
export function connectionStateOfSource(source: ImTokenSource, now: Date): ImConnectionState {
  if (source.kind === 'unreadable') {
    return { status: 'config_error', reason: 'token_unreadable', since: now.toISOString() };
  }
  return { status: 'disabled', since: now.toISOString() };
}
