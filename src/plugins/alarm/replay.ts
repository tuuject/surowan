import { ToolError } from '../../platform/tool-error.ts';
import { type SimulateTools, simulated } from '../replay.ts';
import { AlarmInputSchema, DeleteAlarmInputSchema, ListAlarmInputSchema } from './alarm.ts';

/** The alarm tools over a list that starts empty: a scene neither sees nor touches real alarms. */
export const simulateAlarmTools: SimulateTools = () => {
  const alarms = new Map<string, { readonly scheduledAt: string; readonly summary: string }>();
  let lastId = 0;
  return {
    alarm: simulated(AlarmInputSchema, (input) => {
      const scheduledAt = new Date(input.datetime);
      if (Number.isNaN(scheduledAt.getTime())) {
        throw new ToolError('alarm datetime is invalid');
      }
      const scheduledIso = scheduledAt.toISOString();
      lastId += 1;
      const id = lastId.toString();
      alarms.set(id, { scheduledAt: scheduledIso, summary: input.summary });
      return {
        text: `Scheduled alarm ${id} for ${scheduledIso}`,
        details: { id, scheduled_at: scheduledIso },
      };
    }),
    list_alarm: simulated(ListAlarmInputSchema, () => {
      const items = [...alarms]
        .map(([id, entry]) => ({ id, scheduled_at: entry.scheduledAt, summary: entry.summary }))
        // Alarms due at the same time keep their insertion order, which is by id.
        .sort((left, right) => Date.parse(left.scheduled_at) - Date.parse(right.scheduled_at));
      const details = { items, recurring: [] };
      return { text: JSON.stringify(details), details };
    }),
    delete_alarm: simulated(DeleteAlarmInputSchema, ({ id }) => {
      if (!alarms.delete(id)) {
        throw new ToolError('alarm not found');
      }
      return {
        text: `Cancelled alarm ${id}`,
        details: { id, state: 'cancelled', cancelled_at: new Date().toISOString() },
      };
    }),
  };
};
