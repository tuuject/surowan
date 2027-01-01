import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { recurringAlarms } from '../schema/index.ts';
import type { Orm } from '../store.ts';
import { type RecurringAlarmRecord, toRecord } from './records.ts';

/** The recurring alarms of one Conversation that will fire again, soonest first; a disabled one has no next occurrence. */
export function activeRecurringAlarms(orm: Orm, conversationId: bigint): RecurringAlarmRecord[] {
  return orm
    .select()
    .from(recurringAlarms)
    .where(and(eq(recurringAlarms.conversationId, conversationId), isNotNull(recurringAlarms.nextFireAt)))
    .orderBy(asc(recurringAlarms.nextFireAt), asc(recurringAlarms.id))
    .all()
    .map(toRecord);
}
