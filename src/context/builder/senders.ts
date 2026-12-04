import { sql } from 'drizzle-orm';
import { type HostKind, unreachableHostKind } from '../../platform/im-host/identity.ts';
import type { VisibleSender } from '../../platform/invocation-context.ts';
import type { Orm } from '../../store/store.ts';

interface SenderIdentityRow {
  readonly message_id: bigint;
  readonly sender_id: bigint | null;
  readonly display_name: string;
  readonly username: string | null;
}

/**
 * The people behind the messages of one invocation, by message id: those the
 * model may address (an alarm's caller and target). The message headers show
 * everyone who spoke; this is only who can be spoken to.
 *
 * Telegram and Discord expose the platform user id as `uid:`; a room must not,
 * because its member ids are internal. Each host keeps its own projection.
 */
export function loadSenderIdentities(
  orm: Orm,
  identity: { readonly hostKind: HostKind; readonly invocationId: bigint },
): Map<string, VisibleSender> {
  const rows = orm.all<SenderIdentityRow>(
    (() => {
      switch (identity.hostKind) {
        case 'telegram':
          return sql`SELECT im.message_id, s.host_sender_id AS sender_id, s.display_name, s.username
           FROM invocation_messages im
           JOIN message_revisions r ON r.id = im.revision_id
           JOIN senders s ON s.id = r.sender_id
           WHERE im.invocation_id = ${identity.invocationId} AND s.host_sender_type = 'user'`;
        // Discord stores an application account and a webhook as `user` senders too (flagged as bots):
        // a webhook has no user a mention could reach, and neither is a person to remind.
        case 'discord':
          return sql`SELECT im.message_id, s.host_sender_id AS sender_id, s.display_name, s.username
           FROM invocation_messages im
           JOIN message_revisions r ON r.id = im.revision_id
           JOIN senders s ON s.id = r.sender_id
           WHERE im.invocation_id = ${identity.invocationId} AND s.host_sender_type = 'user' AND s.is_bot = 0`;
        case 'playground':
          return sql`SELECT im.message_id, NULL AS sender_id, s.display_name, NULL AS username
           FROM invocation_messages im
           JOIN message_revisions r ON r.id = im.revision_id
           JOIN senders s ON s.id = r.sender_id
           WHERE im.invocation_id = ${identity.invocationId} AND s.host_kind = ${identity.hostKind}`;
        default:
          return unreachableHostKind(identity.hostKind);
      }
    })(),
  );
  const senders = new Map<string, VisibleSender>();
  for (const sender of rows) {
    if (sender.sender_id === null) {
      continue;
    }
    senders.set(sender.message_id.toString(), {
      userId: sender.sender_id,
      displayName: sender.display_name,
      username: sender.username,
    });
  }
  return senders;
}
