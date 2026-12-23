import { and, desc, eq, isNull } from 'drizzle-orm';
import { mcpOauthGrants, mcpOauthTokens } from '../../../store/schema/index.ts';
import { asRunResult } from '../../../store/store.ts';
import { permissionsFromMode } from '../api-keys.ts';
import { AdminQueryError } from '../audit/shared.ts';
import { hashToken } from '../auth.ts';
import { OAUTH_ACCESS_PREFIX } from './constants.ts';
import { canonicalResource } from './resource.ts';
import type { AuthenticatedOauthGrant, OauthGrantItem, OauthStore } from './types.ts';

export function authenticateOauthAccessToken(
  store: OauthStore,
  token: string,
  now = new Date(),
): AuthenticatedOauthGrant | null {
  if (!token.startsWith(OAUTH_ACCESS_PREFIX) || token.length === 0) {
    return null;
  }
  const row = store.orm
    .select({
      tokenId: mcpOauthTokens.id,
      grantId: mcpOauthGrants.id,
      name: mcpOauthGrants.clientName,
      mode: mcpOauthGrants.mode,
      resource: mcpOauthGrants.resource,
      expiresAt: mcpOauthTokens.expiresAt,
      tokenRevokedAt: mcpOauthTokens.revokedAt,
      grantRevokedAt: mcpOauthGrants.revokedAt,
    })
    .from(mcpOauthTokens)
    .innerJoin(mcpOauthGrants, eq(mcpOauthTokens.grantId, mcpOauthGrants.id))
    .where(and(eq(mcpOauthTokens.tokenHash, hashToken(token)), eq(mcpOauthTokens.kind, 'access')))
    .get();
  if (
    row === undefined ||
    row.tokenRevokedAt !== null ||
    row.grantRevokedAt !== null ||
    row.expiresAt <= now.toISOString()
  ) {
    return null;
  }
  if (row.resource !== canonicalResource(store.origin) && row.resource !== store.origin) {
    return null;
  }
  const mode = row.mode;
  store.orm
    .update(mcpOauthGrants)
    .set({ lastUsedAt: now.toISOString() })
    .where(eq(mcpOauthGrants.id, row.grantId))
    .run();
  return { id: row.grantId, name: row.name, permissions: permissionsFromMode(mode), mode };
}

export function listOauthGrants(store: OauthStore): readonly OauthGrantItem[] {
  return store.orm
    .select({
      id: mcpOauthGrants.id,
      clientId: mcpOauthGrants.clientId,
      clientName: mcpOauthGrants.clientName,
      mode: mcpOauthGrants.mode,
      scope: mcpOauthGrants.scope,
      createdAt: mcpOauthGrants.createdAt,
      lastUsedAt: mcpOauthGrants.lastUsedAt,
      revokedAt: mcpOauthGrants.revokedAt,
    })
    .from(mcpOauthGrants)
    .orderBy(desc(mcpOauthGrants.id))
    .all()
    .map((row) => ({
      id: row.id.toString(),
      client_id: row.clientId,
      client_name: row.clientName,
      mode: row.mode,
      scope: row.scope,
      created_at: row.createdAt,
      last_used_at: row.lastUsedAt,
      revoked_at: row.revokedAt,
    }));
}

export function revokeOauthGrant(store: OauthStore, id: bigint, now = new Date()): void {
  if (!store.orm.transaction(() => endOauthGrant(store, id, now), { behavior: 'immediate' })) {
    throw new AdminQueryError('not_found', 'OAuth grant does not exist', 404);
  }
}

/** Ends a grant and all its tokens inside the caller's transaction; `false` when it was not live. */
export function endOauthGrant(store: OauthStore, id: bigint, now: Date): boolean {
  const stamp = now.toISOString();
  const result = asRunResult(
    store.orm
      .update(mcpOauthGrants)
      .set({ revokedAt: stamp })
      .where(and(eq(mcpOauthGrants.id, id), isNull(mcpOauthGrants.revokedAt)))
      .run(),
  );
  if (result.changes === 0) {
    return false;
  }
  store.orm
    .update(mcpOauthTokens)
    .set({ revokedAt: stamp })
    .where(and(eq(mcpOauthTokens.grantId, id), isNull(mcpOauthTokens.revokedAt)))
    .run();
  return true;
}
