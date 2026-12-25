import { join } from 'node:path';
import { capability } from '../../capabilities/execute-tool.ts';
import { definePlugin } from '../plugin.ts';
import {
  createImageGenerateTool,
  createListImageModelsTool,
  createSearchImageAssetsTool,
  createSearchPromptAssetsTool,
} from './image.ts';
import { simulateImageTools } from './replay.ts';

/**
 * Image generation. Contributes nothing unless the host wired an image bridge
 * and generation is enabled for the current invocation, so a runtime without
 * (or with a disabled) image configuration exposes neither the tool nor — via
 * the skill list staying empty — hints about it.
 */
export default definePlugin({
  id: 'image',
  // Both hosts may run the tools, but a Playground room only contributes them
  // once its administrator opted in.
  hosts: ['telegram', 'playground', 'discord'],
  skills: [join(import.meta.dirname, 'skills', 'image-generation')],
  capabilities: (scope) => {
    if (scope.image === undefined || !scope.image.enabledFor(scope.context.conversationId)) {
      return [];
    }
    return [
      capability(createImageGenerateTool(scope), true),
      capability(createListImageModelsTool(scope), false),
      capability(createSearchImageAssetsTool(scope), false),
      capability(createSearchPromptAssetsTool(scope), false),
    ];
  },
  simulate: simulateImageTools,
});
