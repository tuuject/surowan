/**
 * Secret rotation digests of one configuration.
 *
 * A keychain entry can change while the file stays the same, so a reload
 * compares what the references resolve to, not what the file says: provider
 * keys, image credentials and the jar references of MCP servers. Digests are
 * hashes held in memory and never leave the process.
 */

import type { RawConfig, SecretRef } from '../../../platform/config/index.ts';
import { collectSecretReferences } from '../../../platform/keychain.ts';
import { secretRefsDigest } from '../../../platform/providers.ts';
import type { SecretStore } from '../../../platform/secrets.ts';

/** Current digest of every jar entry a configuration references. */
export async function jarEntryDigests(config: RawConfig, secrets: SecretStore): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const name of collectSecretReferences(config).jars.keys()) {
    digests[name] = await secrets.digestOf({ jar: name });
  }
  return digests;
}

/** Map of MCP server alias → the jar entries its env/headers references carry. */
function mcpServerSecretRefs(config: RawConfig): ReadonlyMap<string, readonly SecretRef[]> {
  const servers = config.mcp?.servers ?? [];
  const refs = new Map<string, SecretRef[]>();
  for (const server of servers) {
    // stdio servers carry `env`, Streamable HTTP ones carry `headers`.
    const references = 'env' in server ? server.env : 'headers' in server ? server.headers : undefined;
    if (references === undefined) {
      continue;
    }
    const entries: SecretRef[] = [];
    for (const [name, reference] of Object.entries(references)) {
      void name;
      if (typeof reference === 'object' && reference !== null && 'jar' in reference) {
        entries.push(reference);
      }
    }
    if (entries.length > 0) {
      refs.set(server.alias, entries);
    }
  }
  return refs;
}

/** Per-MCP-alias digest of the jar references its env/headers carry. */
export async function mcpServerKeyDigests(config: RawConfig, secrets: SecretStore): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const [alias, references] of mcpServerSecretRefs(config)) {
    digests[alias] = await secretRefsDigest(references, secrets);
  }
  return digests;
}

/**
 * The MCP aliases whose secret references rotated since the last adopted
 * configuration. Only `jar` refs participate (an `env`/`command` value is not
 * ours to observe, and checking never executes a command); an entry that was
 * unreadable before was never adopted, so its appearance is not a rotation. A
 * reloader that started without the MCP digests seeds them on its first apply
 * instead of flagging everything as rotated.
 */
export function rotatedAliases(
  previous: Readonly<Record<string, string>>,
  candidate: Readonly<Record<string, string>>,
  seeded: boolean,
): string[] {
  if (!seeded) {
    return [];
  }
  return Object.entries(candidate)
    .filter(([alias, digest]) => {
      const before = previous[alias];
      return before !== undefined && before !== 'missing' && before !== digest;
    })
    .map(([alias]) => alias);
}
