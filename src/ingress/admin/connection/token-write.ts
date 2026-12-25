import type { JSONPath } from 'jsonc-parser';
import type { CallerClass, SecretInput } from '../../../admin-api/secret-input.ts';
import { resolveSecretInput, SecretAllocator, sameSecretRef } from '../../../admin-api/secret-input.ts';
import type { FileConfig, SecretRef } from '../../../platform/config/index.ts';
import type { ConfigController, ConfigEdit, SecretWrite } from '../../../platform/config/write.ts';
import { secretEdit } from '../../../platform/config/write.ts';
import type { ImConnectionRegistry } from '../../../platform/im-connection.ts';
import type { SecretStore } from '../../../platform/secrets.ts';

/**
 * What one token input turns into before the single reloader call. The token
 * only route and the combined PATCH route both build their file edits and
 * keychain changes through this function so the write-only secret rules,
 * rotation and rollback stay in one place.
 */
export interface TokenWritePlan {
  /** `{token: null}` while the file has no token: no edit and no reloader call. */
  readonly idempotentClear: boolean;
  readonly edits: readonly ConfigEdit[];
  readonly secretsWrite: SecretWrite;
  /** The connection stopped on a configuration error, so this explicit save retries it. */
  readonly retry: boolean;
}

export async function planTokenWrite(input: {
  readonly section: 'telegram' | 'discord';
  readonly keychainName: string;
  readonly tokenPath: JSONPath;
  readonly tokenName: string;
  readonly input: SecretInput | null;
  readonly caller: CallerClass;
  readonly currentFile: FileConfig;
  readonly connections: Pick<ImConnectionRegistry, 'get'>;
  readonly reloader: ConfigController;
  readonly secrets: SecretStore | undefined;
}): Promise<TokenWritePlan> {
  const { section, keychainName, tokenPath, tokenName, caller, currentFile, connections, reloader, secrets } = input;
  const currentRef: SecretRef | undefined = currentFile[section]?.token;
  if (input.input === null) {
    if (currentRef === undefined) {
      return { idempotentClear: true, edits: [], secretsWrite: {}, retry: false };
    }
    return { idempotentClear: false, edits: [{ path: tokenPath, value: undefined }], secretsWrite: {}, retry: false };
  }
  const resolved = resolveSecretInput(
    input.input,
    {
      path: tokenName,
      editPath: tokenPath,
      current: currentRef,
      suggestedName: keychainName,
    },
    caller,
    new SecretAllocator(
      new Set((await reloader.keychainSnapshot()).entries.map((entry) => entry.name)),
      // The token path is the only use that matters here; a raw-file usage
      // report would answer it, but an unparsable file must not silently
      // allocate a new entry either, so the exclusive-use re-check inside
      // `writeSecretsAndApply` makes the final call.
      { [keychainName]: [tokenName] },
    ),
  );
  if (resolved.kind !== 'reuse') {
    secrets?.remember(resolved.plaintext);
  }
  const edits: ConfigEdit[] = [];
  if (resolved.kind === 'new' && !sameSecretRef(resolved.ref, currentRef)) {
    edits.push(secretEdit(tokenPath, resolved.plaintext, resolved.name));
  } else if (resolved.kind === 'reuse' && !sameSecretRef(resolved.ref, currentRef)) {
    edits.push({ path: tokenPath, value: resolved.ref });
  }
  // A repair, and an explicit name equal to the entry the file already
  // references but the key jar lacks, move no reference: no edit carries the
  // plaintext, so it is added to the key jar directly.
  const fillsDanglingEntry =
    resolved.kind === 'repair' || (resolved.kind === 'new' && sameSecretRef(resolved.ref, currentRef));
  const secretsWrite: SecretWrite = {
    ...(fillsDanglingEntry ? { add: { [resolved.name]: resolved.plaintext } } : {}),
    ...(resolved.kind === 'rotate'
      ? { replace: [{ name: resolved.name, value: resolved.plaintext, requestedBy: tokenName }] }
      : {}),
  };
  // The manager never retries a configuration error on its own (a revoked
  // token or a missing intent stays that way until someone changes it), so an
  // explicit save is the operator's retry: it reaches the manager even when
  // the token is the one it already holds. Any other state needs no nudge.
  const retry = connections.get(section).status === 'config_error';
  return { idempotentClear: false, edits, secretsWrite, retry };
}
