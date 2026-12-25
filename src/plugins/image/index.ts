import { join } from 'node:path';
import { definePlugin } from '../plugin.ts';
import { startImageGeneration } from './background.ts';
import { imagePanel } from './panel/index.ts';
import { simulateImageTools } from './replay.ts';

/**
 * Image generation. Everything it offers comes from its service, which runs in
 * every `serve` process: without a usable image configuration it contributes
 * neither tools nor skill, and the panel is where that changes.
 *
 * Its tables, the `image` configuration section and the access rules of
 * `/api/image` are declared in the core; the behaviour behind them is all here.
 */
export default definePlugin({
  id: 'image',
  // Every host may run the tools, but a Playground room only gets them once its
  // administrator opted in.
  hosts: ['telegram', 'playground', 'discord'],
  skills: [join(import.meta.dirname, 'skills', 'image-generation')],
  coreData: true,
  service: startImageGeneration,
  // What is left without the service: the configuration can still be read, and
  // a replayed generation is still acknowledged.
  panel: { root: 'image', create: imagePanel() },
  simulate: simulateImageTools(),
});
