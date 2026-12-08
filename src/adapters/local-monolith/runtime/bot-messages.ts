import { sql } from 'drizzle-orm';
import { hostIntakeSettings, type RawConfig } from '../../../platform/config/index.ts';
import { HOST_KINDS, type HostKind } from '../../../platform/im-host/identity.ts';
import { hostKindsSql } from '../../../store/host-scope.ts';
import type { Orm } from '../../../store/store.ts';

/** The abort reason of a run stopped because its host's bot-message policy changed. */
export const BOT_MESSAGES_CHANGED_REASON = 'process_bot_messages_changed';

/** One host whose `process_bot_messages` changed in a publish. */
export interface BotMessagePolicyChange {
  readonly host: HostKind;
  readonly enabled: boolean;
  readonly stoppedInvocations: number;
}

/**
 * Applies a published `<host>.process_bot_messages` change.
 *
 * Intake reads the switch from the published configuration for every inbound
 * message, so the next message already follows the new value. What remains is
 * the work in flight: a running invocation was started under the previous
 * policy, and its attached batches would keep mixing the two. Every running
 * invocation of the host whose switch moved stops, and the next message starts
 * a fresh one. Other hosts — including rooms, which never carry the switch —
 * are left alone; a publish that leaves the value unchanged stops nothing, so
 * a retried publication is harmless.
 */
export function publishBotMessagePolicy(
  orm: Pick<Orm, 'all'>,
  abort: (ids: readonly bigint[], reason: string) => number,
  previous: RawConfig,
  next: RawConfig,
): BotMessagePolicyChange[] {
  const changes: BotMessagePolicyChange[] = [];
  for (const host of HOST_KINDS) {
    const before = hostIntakeSettings(previous, host).process_bot_messages;
    const after = hostIntakeSettings(next, host).process_bot_messages;
    if (before === after) {
      continue;
    }
    const running = orm.all<{ id: bigint }>(sql`SELECT i.id
         FROM invocations i
         JOIN conversations c ON c.id = i.conversation_id
         JOIN chats ch ON ch.id = c.chat_id
         WHERE i.state = 'running' AND ${hostKindsSql('ch.host_kind', [host])}`);
    const stoppedInvocations =
      running.length === 0
        ? 0
        : abort(
            running.map((row) => row.id),
            BOT_MESSAGES_CHANGED_REASON,
          );
    changes.push({ host, enabled: after, stoppedInvocations });
  }
  return changes;
}
