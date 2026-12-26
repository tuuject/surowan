import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { imageSchema, listSchema } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { createImageBridge } from '../../src/plugins/image/bridge/index.ts';
import { SearchImageAssetsInputSchema } from '../../src/plugins/image/image.ts';
import { createImageService } from '../../src/plugins/image/service.ts';
import { pluginTasks } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { noToolImages } from '../fixtures/image-plugin.ts';
import { definition, fixture, sceneRegistry } from './fixtures.ts';

/** Oldest first; each one is a minute newer than the one before. */
const LIBRARY = [
  { name: '蓝色大肥鱼', description: '三视图', keywords: 'whale girl, whale tail, blue hair' },
  { name: '雪乃碗', description: '三视图', keywords: 'bowl' },
  { name: '合照', description: '雪乃碗和蓝色大肥鱼在海边', keywords: '' },
  { name: '鲸鱼背景', description: '深海', keywords: 'ocean, blue' },
  { name: '蓝天', description: '', keywords: 'blue sky' },
  { name: '蓝墙', description: '', keywords: 'blue wall' },
  { name: '水彩', description: '', keywords: 'watercolor' },
];

const SEARCHES = [
  // Every term matches somewhere: partial matches stay out.
  { q: '雪乃 碗', offset: 0, names: ['合照', '雪乃碗'], total: 2 },
  { q: '雪乃碗 蓝色大肥鱼', offset: 0, names: ['合照'], total: 1 },
  // No asset has `missing`: any term counts, most matched terms first, then newest.
  { q: 'BLUE whale missing', offset: 0, names: ['蓝色大肥鱼', '蓝墙', '蓝天', '鲸鱼背景'], total: 4 },
  { q: 'blue 三视图 碗 missing', offset: 0, names: ['雪乃碗', '蓝色大肥鱼', '蓝墙', '蓝天'], total: 6 },
  { q: 'blue 三视图 碗 missing', offset: 4, names: ['鲸鱼背景', '合照'], total: 6 },
  { q: 'missing absent', offset: 0, names: [], total: 0 },
  // Blank queries list the library.
  { q: ' \t', offset: 4, names: ['合照', '雪乃碗', '蓝色大肥鱼'], total: 7 },
];

test('scene replay finds and ranks image assets the same way as live search', async () => {
  let bridge: ReturnType<typeof createImageBridge> | undefined;
  const f = await fixture({
    agentImageAssets: () => bridge?.agentAssetLibrary() ?? [],
    definitions: () => {
      const registry = sceneRegistry();
      return {
        ...registry,
        capabilities: [...registry.capabilities, definition('search_image_assets', SearchImageAssetsInputSchema)],
      };
    },
  });
  const providerFetch = vi.fn<typeof fetch>(async () => {
    throw new Error('unexpected image provider call');
  });
  const service = createImageService(f.store, f.loaded.config, { providerFetch });
  bridge = createImageBridge({
    service,
    orm: f.store.orm,
    tasks: pluginTasks(new LongTaskService(f.store.orm), 'image'),
    toolImages: noToolImages,
  });
  try {
    const { images } = service.core;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#101010' } })
      .png()
      .toBuffer();
    for (const [index, { name, description, keywords }] of LIBRARY.entries()) {
      const { id } = await images.create({
        name,
        base64: png.toString('base64'),
        mime: 'image/png',
        description,
        category: '',
        source: 'upload',
      });
      images.update(id, { keywords, agentVisible: true });
      f.store.orm
        .update(imageSchema.images)
        .set({ createdAt: `2026-01-01T00:0${index}:00.000Z` })
        .where(eq(imageSchema.images.id, id))
        .run();
    }
    f.faux.setResponses([
      fauxAssistantMessage(
        SEARCHES.map(({ q, offset }) =>
          fauxToolCall('execute', { action: 'call', tool: 'search_image_assets', input: { q, offset } }),
        ),
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('done'),
    ]);
    const before = f.rows();
    const result = await f.run();
    const pages = result.tool_calls.map((call) => {
      expect(call.is_error).toBe(false);
      const { content } = call.result as { content: { type: string; text: string }[] };
      return JSON.parse(JSON.parse(content[0]!.text).text) as { assets: { name: string }[]; total: number };
    });
    expect(pages.map(({ assets, total }) => ({ names: assets.map(({ name }) => name), total }))).toEqual(
      SEARCHES.map(({ names, total }) => ({ names, total })),
    );
    expect(pages.map(({ assets, total }) => ({ assets, total }))).toEqual(
      SEARCHES.map(({ q, offset }) => {
        const live = images.listAgentVisible(listSchema.parse({ q, limit: 4, offset }));
        return { assets: live.items, total: live.total };
      }),
    );
    expect(f.rows()).toEqual(before);
    expect(providerFetch).not.toHaveBeenCalled();
  } finally {
    bridge.stop();
    await service.stop();
  }
});
