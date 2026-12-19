import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { imageSchema } from '@surowan/image-service';
import { expect, test, vi } from 'vitest';
import { createImageBridge } from '../../src/image/bridge/index.ts';
import { createImageService } from '../../src/image/service.ts';
import { SearchImageAssetsInputSchema } from '../../src/plugins/image/image.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { definition, fixture, sceneRegistry } from './fixtures.ts';

test('replay does not load the prompt library when its registry omits prompt search', async () => {
  const snapshot = vi.fn(() => []);
  const f = await fixture({ agentPromptAssets: snapshot });
  f.faux.setResponses([fauxAssistantMessage('done')]);
  const before = f.rows();
  const result = await f.run();
  expect(result.error).toBeNull();
  expect(snapshot).not.toHaveBeenCalled();
  expect(f.rows()).toEqual(before);
});

test('replay prompt search refuses an unsafe integer offset', async () => {
  const f = await fixture({
    definitions: () => ({
      ...sceneRegistry(),
      capabilities: [definition('search_prompt_assets', SearchImageAssetsInputSchema)],
    }),
  });
  f.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('execute', {
          action: 'call',
          tool: 'search_prompt_assets',
          input: { offset: Number.MAX_SAFE_INTEGER + 1 },
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage('done'),
  ]);
  const before = f.rows();
  const result = await f.run();
  expect(result.tool_calls).toMatchObject([{ is_error: true }]);
  expect(f.rows()).toEqual(before);
});

test('scene replay searches the snapshotted prompt library and returns the same previews as live search', async () => {
  let bridge: ReturnType<typeof createImageBridge> | undefined;
  const snapshot = vi.fn(() => bridge?.agentPromptLibrary() ?? []);
  const f = await fixture({
    agentPromptAssets: snapshot,
    definitions: () => {
      const registry = sceneRegistry();
      return {
        ...registry,
        capabilities: [...registry.capabilities, definition('search_prompt_assets', SearchImageAssetsInputSchema)],
      };
    },
  });
  const providerFetch = vi.fn<typeof fetch>(async () => {
    throw new Error('unexpected image provider call');
  });
  const service = createImageService(f.store, f.loaded.config, { providerFetch });
  bridge = createImageBridge({
    service,
    store: f.store,
    tasks: new LongTaskService(f.store.orm, () => undefined),
    prepareInputImage: async () => {
      throw new Error('unexpected media preparation');
    },
    prepareToolImage: async () => {
      throw new Error('unexpected tool image preparation');
    },
    authorizeToolImages: () => true,
  });
  try {
    const prompts = service.core.prompts;
    const q = '100%_PAPER';
    const create = (name: string, body: string, visible: boolean) => {
      const asset = prompts.create({ name, body, description: '', category: '' });
      return visible ? prompts.update(asset.id, { agentVisible: true }) : asset;
    };
    const long = create('长模板', '水'.repeat(32_000 - q.length) + q, true);
    const visible = [long, ...['晴空', '树林', '晚霞', '远山'].map((name) => create(name, q, true))];
    create('私有', q, false);
    prompts.remove(create('已归档', q, true).id);
    create('近似但不匹配', '100ZZPAPER', true);
    const query = q.toLowerCase();
    f.faux.setResponses([
      fauxAssistantMessage(
        [0, 4].map((offset) =>
          fauxToolCall('execute', {
            action: 'call',
            tool: 'search_prompt_assets',
            input: { q: query, offset },
          }),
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
      return JSON.parse(JSON.parse(content[0]!.text).text);
    });
    expect(pages).toEqual(
      [0, 4].map((offset) => {
        const live = prompts.listAgentVisible({ q: query, limit: 4, offset });
        return { assets: live.items, total: 5, next_offset: offset === 0 ? 4 : null };
      }),
    );
    const results = pages.flatMap((page) => page.assets);
    expect(new Set(results.map((asset) => asset.id))).toEqual(new Set(visible.map(({ id }) => id)));
    expect(results.find((asset) => asset.id === long.id)).toMatchObject({
      body: '水'.repeat(600),
      body_truncated: true,
      body_length: 32_000,
    });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(result.fidelity.dispatches.filter((entry) => entry.capability === 'search_prompt_assets')).toMatchObject([
      { tool_name: 'execute', mode: 'synthetic' },
      { tool_name: 'execute', mode: 'synthetic' },
    ]);
    expect(f.rows()).toEqual(before);
    expect(f.store.orm.select().from(imageSchema.generations).all()).toEqual([]);
    expect(providerFetch).not.toHaveBeenCalled();
  } finally {
    bridge.stop();
    await service.stop();
  }
});
