import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { HostKind } from '../platform/im-host/identity.ts';
import { chats } from './schema/index.ts';

/**
 * Host scoping for readers of the shared Message/Context store.
 *
 * `chats`, `senders` and `messages` hold rows for more than one host, and the
 * Telegram identity columns are only populated on Telegram rows. A reader that
 * cannot do anything meaningful with a virtual row has two honest options, and
 * both are explicit: restrict the query with `telegramHostScope()`, or type the
 * identity as nullable and decide what the virtual case means.
 *
 * What is not allowed is reading a Telegram identity column and assuming it is
 * present, because that turns "the same database mixes hosts" into a crash in a
 * read-only surface.
 */
export function telegramHostScope(column: AnySQLiteColumn = chats.hostKind): SQL {
  return eq(column, 'telegram');
}

/**
 * `telegramHostScope()` for statements written with the `sql` template:
 * `telegramHostSql('ch.host_kind')`. The expression is always a code literal
 * naming the aliased column — never user input.
 */
export function telegramHostSql(hostKindExpression: string): SQL {
  return sql.raw(`${hostKindExpression} = 'telegram'`);
}

/**
 * `<expr> IN (...)` over the hosts a trait predicate selects, for statements
 * written with the `sql` template: `hostKindsSql('c.host_kind', hostsWhere(p => p.sleep))`.
 * The expression is always a code literal naming the aliased column — never
 * user input. An empty host list matches nothing instead of degrading into an
 * unscoped read.
 */
export function hostKindsSql(hostKindExpression: string, hosts: readonly HostKind[]): SQL {
  if (hosts.length === 0) {
    return sql`1 = 0`;
  }
  return sql`${sql.raw(hostKindExpression)} IN (${sql.join(
    hosts.map((host) => sql`${host}`),
    sql`, `,
  )})`;
}

/**
 * The `chats` rows of one host whose native ids are `hostChatIds`: both halves
 * of the identity, so a numerically equal id of another host never matches.
 * Every lookup of `chats` by `host_chat_id` goes through here, for any host;
 * `message_no` is the one id that is unique inside its internal Chat alone and
 * needs no host.
 */
export function hostChatScope(host: HostKind, hostChatIds: readonly bigint[]): SQL {
  if (hostChatIds.length === 0) {
    return sql`1 = 0`;
  }
  return sql`${and(eq(chats.hostKind, host), inArray(chats.hostChatId, [...hostChatIds]))}`;
}

/**
 * Reads a Telegram identity column in a query that carries an explicit
 * `telegramHostScope()`. The predicate is what makes the column non-NULL, so the
 * invariant is asserted here with a message that names the column and the fix,
 * instead of a bare `!` that would silently ship a wrong identity if the
 * predicate were ever dropped.
 */
export function telegramIdentity<T>(value: T | null, column: string): T {
  if (value === null) {
    throw new Error(`${column} is NULL: scope this reader with telegramHostScope() or type the identity as nullable`);
  }
  return value;
}
