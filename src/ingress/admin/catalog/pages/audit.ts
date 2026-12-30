/**
 * The audit page: reads, invocations, messages, stickers, costs and runtime control.
 *
 * Part of `pages/index.ts`, which assembles every page in reading order; the
 * group data lives here so no single module carries the whole table.
 */
import type { ManualPageDefinition } from './types.ts';

export const AUDIT_PAGE = {
  id: 'audit',
  groups: [
    {
      id: 'reads',
      commands: ['overview', 'usage', 'version show', 'key show', 'config view', 'models list'],
      routes: [],
      title: { zh: '概览与只读视图', en: 'Overview and read-only views' },
      description: 'Daily overview, usage series, build version, the caller key and the active model list.',
      reference: {
        zh: ['概览与用量', '配置、Prompt 与模型视图'],
        en: ['Overview and usage', 'Configuration, prompt and model views'],
      },
    },
    {
      id: 'prompts-read',
      commands: ['prompt global view', 'prompt group view'],
      routes: [],
      title: { zh: 'Prompt 只读视图', en: 'Prompt read-only views' },
      description: 'The prompt templates a replay would use, read without starting one.',
      reference: { zh: ['配置、Prompt 与模型视图'], en: ['Configuration, prompt and model views'] },
    },
    {
      id: 'invocations',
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
      reference: {
        zh: ['Invocation', '媒体与导出', '续跑一次失败的运行'],
        en: ['Invocations', 'Media and exports', 'Resume a failed run'],
      },
    },
    {
      id: 'messages',
      commands: ['message list', 'message show', 'context list', 'context show', 'context message image'],
      routes: [],
      title: { zh: '消息与 Context', en: 'Messages and Contexts' },
      description: 'Stored messages and the retained conversation contexts.',
      reference: {
        zh: ['消息、Context 与 Sticker', '媒体与导出'],
        en: ['Messages, Contexts and stickers', 'Media and exports'],
      },
    },
    {
      id: 'stickers',
      commands: ['sticker list'],
      routes: [],
      title: { zh: 'Sticker', en: 'Stickers' },
      description: 'The indexed sticker list.',
      reference: {
        zh: ['消息、Context 与 Sticker', '媒体与导出'],
        en: ['Messages, Contexts and stickers', 'Media and exports'],
      },
    },
    {
      id: 'costs',
      commands: ['cost list', 'cost summary'],
      routes: [],
      title: { zh: '费用', en: 'Costs' },
      description: 'The permanent spending ledger and its bucketed summary.',
      reference: { zh: ['费用'], en: ['Costs'] },
    },
    {
      id: 'runtime',
      commands: ['session cancel', 'wake', 'restart'],
      routes: [],
      title: { zh: '运行控制', en: 'Runtime controls' },
      description: 'Abort every running and queued invocation, wake the sleeping bot and request a restart.',
      reference: { zh: ['本页的运行控制'], en: ['Runtime controls on this page'] },
    },
  ],
} as const satisfies ManualPageDefinition;
