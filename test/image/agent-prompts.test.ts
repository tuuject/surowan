import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { imageSchema } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { createExecuteTool } from '../../src/capabilities/execute-tool.ts';
import { createImageBridge } from '../../src/image/bridge/index.ts';
import imagePlugin from '../../src/plugins/image/index.ts';
import { toolCalls } from '../../src/store/schema/index.ts';
import { createToolAudit } from '../../src/store/tool-audit.ts';
import { fakeScope, fixture, type ImageAgentFixture, installImageAgentHooks } from './agent-fixtures.ts';

installImageAgentHooks();

function gateway(f: ImageAgentFixture, bridge = f.pluginBridge, resolveMedia?: (ref: string) => bigint | undefined) {
  const audit = createToolAudit(f.store, 7n);
  const scope = { ...fakeScope(bridge, resolveMedia), audit };
  return createExecuteTool({ audit, capabilities: imagePlugin.capabilities?.(scope) ?? [] });
}

function expectNoSubmission(f: ImageAgentFixture): void {
  expect(f.store.orm.select().from(imageSchema.generations).all()).toEqual([]);
  expect(f.store.orm.select().from(imageSchema.idempotencyKeys).all()).toEqual([]);
  expect(f.tasks.scoped('image', 42n).list()).toEqual([]);
  expect(f.calls).toEqual([]);
}

function addPrompt(f: ImageAgentFixture, name: string, body: string, agentVisible: boolean) {
  const asset = f.service.core.prompts.create({ name, body, description: '柔和的画面', category: '水彩' });
  expect(asset.agentVisible).toBe(false);
  if (agentVisible) {
    f.service.core.prompts.update(asset.id, { agentVisible });
  }
  return asset;
}

function callsFor(f: ImageAgentFixture, toolName: string) {
  return f.store.orm
    .select()
    .from(toolCalls)
    .all()
    .filter((row) => row.toolName === toolName);
}

async function search(execute: ReturnType<typeof gateway>, id: string, input: { q?: string; offset?: number }) {
  const result = await execute.execute(id, { action: 'call', tool: 'search_prompt_assets', input });
  const envelope = JSON.parse(result.content.find((entry) => entry.type === 'text')?.text ?? '{}');
  return JSON.parse(envelope.text) as {
    assets: {
      id: string;
      name: string;
      body: string;
      description: string;
      category: string;
      body_truncated: boolean;
      body_length: number;
    }[];
    total: number;
    next_offset: number | null;
  };
}

test('search_prompt_assets lists only visible, active prompts and matches the literal text of their bodies', async () => {
  const f = await fixture();
  const execute = gateway(f);
  const visible = ['山谷', '晴空', '远山', '树林', '晚霞'].map((name, index) =>
    addPrompt(f, name, index === 0 ? '100%_水彩\\纸' : '100XX水彩纸', true),
  );
  addPrompt(f, '私有', '100%_水彩\\纸', false);
  const archived = addPrompt(f, '归档', '100%_水彩\\纸', true);
  f.service.core.prompts.remove(archived.id);

  const first = await search(execute, 'first', {});
  expect(first).toMatchObject({ total: 5, next_offset: 4 });
  expect(first.assets).toHaveLength(4);
  const second = await search(execute, 'second', { offset: first.next_offset! });
  expect(second).toMatchObject({ total: 5, next_offset: null });
  expect(new Set([...first.assets, ...second.assets].map(({ id }) => id))).toEqual(
    new Set(visible.map(({ id }) => id)),
  );
  const matched = await search(execute, 'literal-body', { q: '%_水彩\\' });
  expect(matched.assets).toEqual([
    {
      id: visible[0]?.id,
      name: '山谷',
      body: '100%_水彩\\纸',
      body_truncated: false,
      body_length: 9,
      description: '柔和的画面',
      category: '水彩',
    },
  ]);
  expect(callsFor(f, 'search_prompt_assets')).toMatchObject([
    { state: 'success', sideEffect: false },
    { state: 'success', sideEffect: false },
    { state: 'success', sideEffect: false },
  ]);
  expectNoSubmission(f);
});

test('an oversized promoted prompt returns a preview and the next page stays reachable', async () => {
  const f = await fixture();
  const execute = gateway(f);
  const small = ['山谷', '树林', '晚霞', '晴空'].map((name) => addPrompt(f, name, '风景', true));
  const tail = '隐藏在末尾的风格';
  const body = '水'.repeat(32_000 - tail.length) + tail;
  const big = addPrompt(f, '长提示词', body, true);
  // Pin the large prompt above the other matches even if they were written in the same millisecond.
  f.store.orm
    .update(imageSchema.prompts)
    .set({ createdAt: new Date(Date.now() + 1_000).toISOString() })
    .where(eq(imageSchema.prompts.id, big.id))
    .run();
  for (const asset of [big, ...small]) {
    f.service.core.prompts.update(asset.id, { description: String.fromCharCode(1).repeat(2_000) });
  }

  const first = await search(execute, 'first-long', {});
  expect(first.total).toBe(5);
  expect(first.assets[0]).toMatchObject({
    id: big.id,
    body: '水'.repeat(600),
    body_truncated: true,
    body_length: 32_000,
  });
  // Escaped metadata still consumes part of the execute budget.
  expect(first.assets.length).toBeLessThan(4);
  expect(first.next_offset).toBe(first.assets.length);
  const seen = first.assets.map((asset) => asset.id);
  let offset = first.next_offset;
  while (offset !== null && seen.length < first.total) {
    const page = await search(execute, `next-${offset}`, { offset });
    expect(page.assets.length).toBeGreaterThan(0);
    expect(page.assets[0]).toMatchObject({ body: '风景', body_truncated: false, body_length: 2 });
    seen.push(...page.assets.map((asset) => asset.id));
    offset = page.next_offset;
  }
  expect(offset).toBeNull();
  expect(seen).toHaveLength(5);
  expect(new Set(seen)).toEqual(new Set([big, ...small].map(({ id }) => id)));
  expect((await search(execute, 'body-tail', { q: tail })).assets.map((asset) => asset.id)).toEqual([big.id]);
  expect(callsFor(f, 'search_prompt_assets').every((row) => row.state === 'success' && !row.sideEffect)).toBe(true);

  f.service.publishConfig(undefined);
  await expect(search(execute, 'disabled', {})).rejects.toThrow(/not enabled/);
  expect(callsFor(f, 'search_prompt_assets').at(-1)).toMatchObject({
    errorCode: 'image_generation_disabled',
    sideEffect: false,
  });
  expectNoSubmission(f);
});

test('image_generate refuses private, archived and unknown inline prompts before submission', async () => {
  const f = await fixture();
  const execute = gateway(f);
  const visible = addPrompt(f, '公开', '柔光', true);
  const privateAsset = addPrompt(f, '私有', '仅供管理员使用', false);
  const archived = addPrompt(f, '归档', '旧素材', true);
  f.service.core.prompts.remove(archived.id);

  for (const id of [privateAsset.id, archived.id, randomUUID()]) {
    await expect(
      execute.execute(id, {
        action: 'call',
        tool: 'image_generate',
        input: { prompt: `画一幅山景 {{prompt:${visible.id}}} {{prompt:${id}}}` },
      }),
    ).rejects.toThrow(/prompt asset .* is not available to the agent/);
    expectNoSubmission(f);
  }
  const audited = callsFor(f, 'image_generate');
  expect(audited).toHaveLength(3);
  expect(audited.every((row) => row.errorCode === 'prompt_asset_unauthorized' && row.sideEffect)).toBe(true);
});

test('image_generate rejects a repeated expansion past 32,000 characters and accepts the exact limit', async () => {
  const f = await fixture();
  const execute = gateway(f, f.pluginBridge, () => 1n);
  const style = addPrompt(f, '长模板', '水彩'.repeat(8_000), true);
  const prompt = `{{prompt:${style.id}}}`.repeat(2);
  const submit = (id: string, text: string) =>
    execute.execute(id, {
      action: 'call',
      tool: 'image_generate',
      input: { prompt: text, input_image_refs: ['img_1234567890abcdef'] },
    });
  const before = await readdir(f.service.imageDir);
  await expect(submit('too-long', `${prompt}。`)).rejects.toThrow('展开后的提示词不能超过 32000 字符');
  expectNoSubmission(f);
  expect(f.store.orm.select().from(imageSchema.images).all()).toEqual([]);
  expect(await readdir(f.service.imageDir)).toEqual(before);
  expect(callsFor(f, 'image_generate')).toMatchObject([
    { state: 'error', errorCode: 'prompt_too_long', sideEffect: true },
  ]);

  await submit('at-limit', prompt);
  expect(f.store.orm.select().from(imageSchema.generations).get()?.snapshot.finalPrompt).toBe(style.body.repeat(2));
  expect(f.tasks.scoped('image', 42n).list()).toHaveLength(1);
  expect(callsFor(f, 'image_generate').at(-1)).toMatchObject({ state: 'success', sideEffect: true });
});

test('image_generate checks the length again when a template grows during media preparation', async () => {
  const f = await fixture();
  const style = addPrompt(f, '待修改的模板', '水彩', true);
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#101010' } })
    .png()
    .toBuffer();
  const bridge = createImageBridge({
    service: f.service,
    store: f.store,
    tasks: f.tasks,
    prepareInputImage: async () => {
      f.service.core.prompts.update(style.id, { body: '水'.repeat(32_000) });
      return { base64: png.toString('base64'), mime: 'image/png' };
    },
    prepareToolImage: async () => {
      throw new Error('unexpected tool image preparation');
    },
    authorizeToolImages: () => true,
  });
  try {
    const execute = gateway(f, bridge, () => 1n);
    await expect(
      execute.execute('template-grew', {
        action: 'call',
        tool: 'image_generate',
        input: {
          prompt: `内容：{{prompt:${style.id}}}`,
          input_image_refs: ['img_1234567890abcdef'],
        },
      }),
    ).rejects.toThrow('展开后的提示词不能超过 32000 字符');
    expectNoSubmission(f);
    expect(callsFor(f, 'image_generate')).toMatchObject([{ state: 'error', errorCode: 'prompt_too_long' }]);
  } finally {
    bridge.stop();
  }
});

test('image_generate expands promoted prompt assets inline and freezes the body in the generation', async () => {
  const f = await fixture();
  const execute = gateway(f);
  const style = addPrompt(f, '风格', '柔和的插画', true);
  const colors = addPrompt(f, '色彩', '粉色与浅金色', true);
  const prompt = `画一座灯塔，风格为 {{prompt:${style.id}}}，配色用 {{prompt:${colors.id}}}。`;
  await execute.execute('submit', { action: 'call', tool: 'image_generate', input: { prompt } });
  f.service.core.prompts.update(style.id, { agentVisible: false, body: '新正文' });
  const generation = f.store.orm.select().from(imageSchema.generations).get();
  expect(generation?.snapshot).toMatchObject({
    finalPrompt: '画一座灯塔，风格为 柔和的插画，配色用 粉色与浅金色。',
    promptAssets: [
      { id: style.id, body: style.body },
      { id: colors.id, body: colors.body },
    ],
  });
  expect(f.tasks.scoped('image', 42n).list()).toHaveLength(1);
  expect(callsFor(f, 'image_generate')).toMatchObject([{ state: 'success', sideEffect: true }]);
});

test.each(['demote', 'archive'] as const)(
  'image_generate audits a prompt discarded by %s during media preparation',
  async (change) => {
    const f = await fixture();
    const asset = addPrompt(f, '风格', '柔和的插画', true);
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#101010' } })
      .png()
      .toBuffer();
    const bridge = createImageBridge({
      service: f.service,
      store: f.store,
      tasks: f.tasks,
      prepareInputImage: async () => {
        if (change === 'demote') {
          f.service.core.prompts.update(asset.id, { agentVisible: false });
        } else {
          f.service.core.prompts.remove(asset.id);
        }
        return { base64: png.toString('base64'), mime: 'image/png' };
      },
      prepareToolImage: async () => {
        throw new Error('unexpected tool image preparation');
      },
      authorizeToolImages: () => true,
    });
    try {
      const execute = gateway(f, bridge, () => 1n);
      await expect(
        execute.execute('race', {
          action: 'call',
          tool: 'image_generate',
          input: {
            prompt: `用这个风格修图 {{prompt:${asset.id}}}`,
            input_image_refs: ['img_1234567890abcdef'],
          },
        }),
      ).rejects.toThrow(/prompt asset .* is not available to the agent/);
      expect(f.service.core.prompts.isAgentVisible(asset.id)).toBe(false);
      expectNoSubmission(f);
      expect(callsFor(f, 'image_generate')).toMatchObject([
        { state: 'error', errorCode: 'prompt_asset_unauthorized', sideEffect: true },
      ]);
    } finally {
      bridge.stop();
    }
  },
);
