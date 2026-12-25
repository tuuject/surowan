import { join } from 'node:path';
import { capability } from '../../capabilities/execute-tool.ts';
import { definePlugin } from '../plugin.ts';
import { createAlarmTool, createDeleteAlarmTool, createListAlarmTool } from './alarm.ts';
import { alarmPanel } from './panel.ts';
import { simulateAlarmTools } from './replay.ts';

export { createAlarmTool, createDeleteAlarmTool, createListAlarmTool } from './alarm.ts';

export default definePlugin({
  id: 'alarm',
  hosts: ['telegram', 'discord'],
  skills: [join(import.meta.dirname, 'skills', 'alarms')],
  panel: alarmPanel,
  capabilities: (scope) => [
    capability(createAlarmTool(scope), true),
    capability(createListAlarmTool(scope), false),
    capability(createDeleteAlarmTool(scope), true),
  ],
  simulate: simulateAlarmTools,
});
