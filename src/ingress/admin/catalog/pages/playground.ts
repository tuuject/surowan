/**
 * The Playground page: rooms, image configuration, assets and generations.
 *
 * Part of `pages/index.ts`, which assembles every page in reading order; the
 * group data lives here so no single module carries the whole table.
 */
import type { ManualPageDefinition } from './types.ts';

export const PLAYGROUND_PAGE: ManualPageDefinition = {
  id: 'playground',
  groups: [
    {
      id: 'playground',
      page: 'playground',
      commands: [
        'room list',
        'room create',
        'room show',
        'room messages',
        'room send',
        'room participant add',
        'room hold',
        'room release',
        'room release show',
        'room release retry',
        'room asset list',
        'room asset upload',
        'room asset content',
        'room capabilities',
        'room invocations',
        'room invocation show',
      ],
      routes: [],
      title: { zh: '虚拟房间', en: 'Virtual rooms' },
      description: 'Virtual rooms, their messages, participants and invocations.',
      reference: { zh: ['房间'], en: ['Rooms'] },
    },
    {
      id: 'image-config',
      page: 'playground',
      commands: [
        'image status',
        'image config show',
        'image config update',
        'image model list',
        'image model endpoints',
      ],
      routes: [],
      title: { zh: '图片设置与模型', en: 'Image settings and models' },
      description: 'Image providers, models and credentials.',
      reference: { zh: ['图片设置与模型'], en: ['Image settings and models'] },
    },
    {
      id: 'image-assets',
      page: 'playground',
      commands: [
        'image prompt list',
        'image prompt show',
        'image prompt create',
        'image prompt update',
        'image prompt archive',
        'image asset list',
        'image asset show',
        'image asset content',
        'image asset upload',
        'image asset update',
        'image asset extract',
        'image asset archive',
      ],
      routes: [],
      title: { zh: '提示词素材与生图素材', en: 'Prompt and image assets' },
      description: 'Image prompts, generated assets and uploads.',
      reference: { zh: ['提示词素材与生图素材'], en: ['Prompt assets and image assets'] },
    },
    {
      id: 'image-generations',
      page: 'playground',
      commands: [
        'image generation resolve',
        'image generation list',
        'image generation show',
        'image generation create',
        'image generation retry',
      ],
      routes: [],
      title: { zh: '生图记录', en: 'Image generations' },
      description: 'Image generation jobs and their results.',
      reference: { zh: ['生图记录'], en: ['Generations'] },
    },
    {
      id: 'mouthpiece',
      page: 'playground',
      commands: ['mouthpiece draft'],
      routes: [],
      title: { zh: '嘴替草稿', en: 'Mouthpiece drafts' },
      description: 'Billed draft replies that are never published.',
      reference: { zh: [], en: [] },
    },
  ],
};
