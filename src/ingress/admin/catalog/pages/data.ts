/**
 * The data page: Memo Pad, group memory, the dictionary, alarms and scheduled tasks.
 *
 * Part of `pages/index.ts`, which assembles every page in reading order; the
 * group data lives here so no single module carries the whole table.
 */
import type { ManualPageDefinition } from './types.ts';

export const DATA_PAGE: ManualPageDefinition = {
  id: 'data',
  groups: [
    {
      id: 'memo',
      page: 'data',
      commands: ['memo list', 'memo chats', 'memo create', 'memo update', 'memo delete', 'memo blob content'],
      routes: [],
      title: { zh: 'Memo Pad', en: 'Memo Pad' },
      description: 'Memo Pad entries and their blobs.',
      reference: { zh: ['Memo Pad'], en: ['Memo Pad'] },
    },
    {
      id: 'group-memory',
      page: 'data',
      commands: [
        'group-memory list',
        'group-memory progress',
        'group-memory runs',
        'group-memory messages',
        'group-memory update',
        'group-memory delete',
      ],
      routes: [],
      title: { zh: '群聊记忆', en: 'Group memory' },
      description: 'Long-term group memory records.',
      reference: { zh: ['群聊记忆'], en: ['Group memory'] },
    },
    {
      id: 'dictionary',
      page: 'data',
      commands: [
        'dictionary list',
        'dictionary chats',
        'dictionary create',
        'dictionary update',
        'dictionary delete',
        'dictionary settings show',
        'dictionary settings update',
        'dictionary import preview',
        'dictionary import apply',
        'dictionary export',
        'dictionary merge preview',
        'dictionary merge apply',
        'tool-model set',
      ],
      routes: [],
      title: { zh: '辞典与 Tool Model', en: 'Dictionary and tool model' },
      description: 'Dictionary entries, imports, exports and the tool model.',
      reference: { zh: ['辞典'], en: ['Dictionary'] },
    },
    {
      id: 'alarms',
      page: 'data',
      commands: ['alarm list', 'alarm cancel'],
      routes: [],
      title: { zh: '一次性提醒（Alarm）', en: 'Alarms' },
      description: 'One-shot alarms.',
      reference: { zh: ['一次性提醒'], en: ['One-time alarms'] },
    },
    {
      id: 'recurring',
      page: 'data',
      commands: [
        'recurring-alarm list',
        'recurring-alarm targets',
        'recurring-alarm preview',
        'recurring-alarm create',
        'recurring-alarm get',
        'recurring-alarm update',
        'recurring-alarm delete',
        'recurring-alarm run',
      ],
      routes: [],
      title: { zh: '定时任务', en: 'Recurring alarms' },
      description: 'Recurring scheduled tasks.',
      reference: { zh: ['定时任务'], en: ['Recurring alarms'] },
    },
  ],
};
