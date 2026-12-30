/**
 * The audit page: reads, invocations, messages, stickers, costs and runtime control.
 *
 * Part of `pages/index.ts`, which assembles every page in reading order; the
 * group data lives here so no single module carries the whole table.
 */
import type { ManualPageDefinition } from './types.ts';

export const AUDIT_PAGE: ManualPageDefinition = {
  id: 'audit',
  groups: [
    {
      id: 'reads',
      page: 'audit',
      commands: ['overview', 'usage', 'version show', 'key show', 'config view', 'models list'],
      routes: [],
      title: { zh: '概览与只读视图', en: 'Overview and read-only views' },
      description: 'Daily overview, usage series, build version, the caller key and the active model list.',
    },
    {
      id: 'prompts-read',
      page: 'audit',
      commands: ['prompt global view', 'prompt group view'],
      routes: [],
      title: { zh: 'Prompt 只读视图', en: 'Prompt read-only views' },
      description: 'The prompt templates a replay would use, read without starting one.',
    },
    {
      id: 'invocations',
      page: 'audit',
      commands: [
        'invocation list',
        'invocation show',
        'invocation prompts',
        'invocation replay-preflight',
        'invocation media',
        'invocation media content',
        'invocation tool image',
        'invocation replay',
        'invocation resume',
      ],
      routes: [],
      title: { zh: 'Invocation 与续跑', en: 'Invocations and resume' },
      description: "Invocation listings, one invocation's detail, its media and its replay.",
    },
    {
      id: 'messages',
      page: 'audit',
      commands: ['message list', 'message show', 'context list', 'context show', 'context message image'],
      routes: [],
      title: { zh: '消息与 Context', en: 'Messages and Contexts' },
      description: 'Stored messages and the retained conversation contexts.',
    },
    {
      id: 'stickers',
      page: 'audit',
      commands: ['sticker list'],
      routes: [],
      title: { zh: 'Sticker', en: 'Stickers' },
      description: 'The indexed sticker list.',
    },
    {
      id: 'costs',
      page: 'audit',
      commands: ['cost list', 'cost summary'],
      routes: [],
      title: { zh: '费用', en: 'Costs' },
      description: 'The permanent spending ledger and its bucketed summary.',
    },
    {
      id: 'runtime',
      page: 'audit',
      commands: ['session cancel', 'wake', 'restart'],
      routes: [],
      title: { zh: '运行控制', en: 'Runtime controls' },
      description: 'Cancel a running session, wake the bot and request a restart.',
    },
  ],
};
