import { json, listQuery } from '../../admin-api/http.ts';
import type { PanelRoutes } from '../panel.ts';
import { cancelAlarm, listAlarms, parseAlarmId } from './admin.ts';

/** `/api/alarms`: the alarm page lists every alarm and cancels pending ones. */
export const alarmPanel: PanelRoutes = {
  root: 'alarms',
  create:
    ({ orm, tasks }) =>
    async ({ request, url, segments, actor }) => {
      const [, id] = segments;
      if (segments.length === 1 && request.method === 'GET') {
        return json(listAlarms(orm, listQuery(url)));
      }
      if (segments.length === 2 && id !== undefined && request.method === 'DELETE') {
        return json(cancelAlarm(tasks, orm, parseAlarmId(id), actor));
      }
      return undefined;
    },
};
