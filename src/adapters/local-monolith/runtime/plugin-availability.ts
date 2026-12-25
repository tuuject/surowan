import { sql } from 'drizzle-orm';
import type { RawConfig } from '../../../platform/config/index.ts';
import type { LoadedPlugins } from '../../../plugins/plugin.ts';
import { hostKindsSql } from '../../../store/host-scope.ts';
import type { Orm } from '../../../store/store.ts';

/** One plugin a publish took away from the agent. */
export interface PluginWithdrawal {
  readonly pluginId: string;
  /** `<plugin>_disabled`, stored as the abort reason of the stopped invocations. */
  readonly reason: string;
  readonly stoppedInvocations: number;
}

/**
 * Stops the running invocations that were assembled with a plugin the new
 * configuration makes unavailable. Its tools and skills are gone from the next
 * context, so an invocation built with them must not keep answering; the next
 * message starts a fresh one. A plugin that becomes available, or only changes
 * its settings, stops nothing. Repeating a publication is harmless.
 */
export function publishPluginAvailability(
  orm: Pick<Orm, 'all'>,
  abort: (ids: readonly bigint[], reason: string) => number,
  plugins: Pick<LoadedPlugins, 'withdrawn'>,
  previous: RawConfig,
  next: RawConfig,
): PluginWithdrawal[] {
  return plugins.withdrawn(previous, next).map(({ id, hosts }) => {
    const reason = `${id.replaceAll('-', '_')}_disabled`;
    const running = orm.all<{ id: bigint }>(sql`SELECT i.id
         FROM invocations i
         JOIN conversations c ON c.id = i.conversation_id
         JOIN chats ch ON ch.id = c.chat_id
         WHERE i.state = 'running' AND ${hostKindsSql('ch.host_kind', hosts)}`);
    const stoppedInvocations =
      running.length === 0
        ? 0
        : abort(
            running.map((row) => row.id),
            reason,
          );
    return { pluginId: id, reason, stoppedInvocations };
  });
}
