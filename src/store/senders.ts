import { and, desc, eq, sql } from 'drizzle-orm';
import type { HostKind } from '../platform/im-host/identity.ts';
import { senders } from './schema/index.ts';
import type { BusinessStore } from './store.ts';

/** A personal account the store has met, by the id its host gave it. */
export interface KnownUser {
  readonly id: bigint;
  readonly displayName: string;
}

/**
 * The personal account last seen under `username` (no `@`, any case), or
 * `undefined` when none of its messages is stored. A handle can move to another
 * account and the old row keeps it until that account speaks again, so the row
 * updated last is the holder. A channel identity shares the handle namespace but
 * is not a user, and is never returned.
 */
export function findUserByUsername(
  orm: BusinessStore['orm'],
  hostKind: HostKind,
  username: string,
): KnownUser | undefined {
  const row = orm
    .select({ id: senders.hostSenderId, displayName: senders.displayName })
    .from(senders)
    .where(
      and(
        eq(senders.hostKind, hostKind),
        eq(senders.hostSenderType, 'user'),
        sql`lower(${senders.username}) = ${username.toLowerCase()}`,
      ),
    )
    .orderBy(desc(senders.updatedAt), desc(senders.id))
    .limit(1)
    .get();
  return row === undefined || row.id === null ? undefined : { id: row.id, displayName: row.displayName };
}
