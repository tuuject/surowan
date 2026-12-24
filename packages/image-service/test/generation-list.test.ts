import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'vitest';
import { type GenerationListQuery, listSchema, SUMMARY_PROMPT_PREVIEW_LENGTH } from '../src/contracts.ts';
import { waitForGeneration } from './generation-fixtures.ts';
import {
  adminActor,
  createTestCore,
  defaultModel,
  fakeProvider,
  keyActor,
  parseInput,
  pngBytes,
  publishDefaultConfig,
  type TestCore,
} from './helpers.ts';

let run: TestCore;
let sequence = 0;

beforeEach(async () => {
  run = await createTestCore({ providerFetch: fakeProvider().fetchImpl });
  publishDefaultConfig(run.config, [defaultModel(), defaultModel({ id: 'other-model', name: 'Other' })]);
});

afterEach(async () => {
  await run.cleanup();
});

async function upload(name: string): Promise<string> {
  const base64 = (await pngBytes()).toString('base64');
  const asset = await run.core.images.create({
    name,
    base64,
    mime: 'image/png',
    description: '',
    category: '',
    source: 'upload',
  });
  return asset.id;
}

async function generate(
  authoredPrompt: string,
  options: { modelId?: string; inputImages?: string[]; actor?: typeof adminActor } = {},
): Promise<string> {
  const { modelId = 'gpt-image-1', inputImages = [], actor = adminActor } = options;
  sequence += 1;
  const input = parseInput({ authoredPrompt, modelId, inputImages });
  const { generation } = run.core.generations.create(input, actor, `list-${sequence}`);
  await waitForGeneration(run, generation.id);
  return generation.id;
}

function query(filters: Partial<GenerationListQuery> = {}): GenerationListQuery {
  return { ...listSchema.parse({}), ...filters };
}

/** Ids matching the filters, sorted: rows created in one millisecond have no meaningful order. */
function ids(filters: Partial<GenerationListQuery>, actor = adminActor): string[] {
  const page = run.core.generations.list(query(filters), actor);
  assert.equal(page.total, page.items.length, 'total 只计命中的行');
  return page.items.map((item) => item.id).sort();
}

test('q matches every term across the sent prompt, prompt asset names and input image metadata', async () => {
  const portrait = await upload('tcdw.png');
  const template = run.core.prompts.create({ name: '图鉴模板', body: '白底 换装图鉴', description: '', category: '' });
  const inline = await generate(`{{image:${portrait}}} {{prompt:${template.id}}}`);
  const plain = await generate('雨里的猫 100% cotton');

  assert.deepEqual(ids({ q: '换装图鉴' }), [inline], '展开后的素材正文');
  assert.deepEqual(ids({ q: '图鉴模板' }), [inline], 'Prompt 素材名');
  assert.deepEqual(ids({ q: 'TCDW' }), [inline], '输入图名称，ASCII 不分大小写');
  assert.deepEqual(ids({ q: '  换装\ttcdw  ' }), [inline], '多个词跨字段同时命中');
  assert.deepEqual(ids({ q: '换装 猫' }), [], '词之间是 AND');
  assert.deepEqual(ids({ q: '100%' }), [plain], '% 是字面量');
  assert.deepEqual(ids({ q: '1_0' }), [], '_ 是字面量');
  assert.deepEqual(ids({ q: portrait.slice(0, 8) }), [], '引用里的 UUID 不参与搜索');
  assert.deepEqual(ids({ q: '   ' }), [inline, plain].sort(), '只有空白等于不搜索');
});

test('q reads live image metadata and keeps the input name frozen at submission', async () => {
  const portrait = await upload('tcdw.png');
  const asInput = await generate('站立', { inputImages: [portrait] });
  const other = await generate('坐下');
  run.core.images.update(portrait, { name: '立绘', keywords: '雪乃碗' });
  assert.deepEqual(ids({ q: '雪乃碗' }), [asInput]);
  assert.deepEqual(ids({ q: 'tcdw.png' }), [asInput]);

  const output = run.core.generations.outputsFor(other)[0];
  assert.ok(output);
  run.core.images.update(output.id, { keywords: '衣装' });
  assert.deepEqual(ids({ q: '衣装' }), [other]);
});

test('structured filters combine and never widen what an actor may see', async () => {
  const portrait = await upload('portrait.png');
  const inline = await generate(`{{image:${portrait}}} 跑步`);
  const explicit = await generate('游泳', { inputImages: [portrait], modelId: 'other-model' });
  const theirs = await generate('客户端', { actor: keyActor });

  assert.deepEqual(ids({ inputAssetId: portrait }), [inline, explicit].sort());
  assert.deepEqual(ids({ inputAssetId: portrait, modelId: 'other-model' }), [explicit]);
  assert.deepEqual(ids({ inputAssetId: '00000000-0000-4000-8000-000000000000' }), []);
  assert.deepEqual(ids({ source: 'http' }), [theirs]);
  assert.deepEqual(ids({ source: 'admin' }, keyActor), []);
  assert.deepEqual(ids({ status: 'succeeded' }), [inline, explicit, theirs].sort());
  assert.deepEqual(ids({ status: 'failed' }), []);
});

test('the time range includes its lower bound and excludes its upper bound', async () => {
  const id = await generate('一只猫');
  const at = run.core.generations.getRow(id)?.createdAt;
  assert.ok(at);
  const later = new Date(Date.parse(at) + 1).toISOString();
  assert.deepEqual(ids({ createdFrom: at, createdTo: later }), [id]);
  assert.deepEqual(ids({ createdTo: at }), []);
  assert.deepEqual(ids({ createdFrom: later }), []);
});

test('a filtered page reports the filtered total', async () => {
  await generate('猫 一');
  await generate('猫 二');
  await generate('狗');
  const page = run.core.generations.listSummaries(query({ q: '猫', limit: 1, offset: 1 }), adminActor);
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
});

test('a summary carries ids, names and a clipped prompt but no snapshot', async () => {
  const portrait = await upload('portrait.png');
  const short = await generate('短', { inputImages: [portrait] });
  // The clip would land between the two halves of the emoji.
  const long = await generate(`${'长'.repeat(SUMMARY_PROMPT_PREVIEW_LENGTH - 1)}😋 尾巴`);
  const items = run.core.generations.listSummaries(query(), adminActor).items;

  const first = items.find((item) => item.id === short);
  assert.deepEqual(first, {
    id: short,
    status: 'succeeded',
    source: 'admin',
    createdAt: run.core.generations.getRow(short)?.createdAt,
    modelId: 'gpt-image-1',
    authoredPrompt: '短',
    authoredPromptTruncated: false,
    inputAssets: [{ id: portrait, name: 'portrait.png' }],
    outputAssetIds: run.core.generations.outputsFor(short).map((output) => output.id),
  });
  assert.equal(first?.outputAssetIds.length, 1);

  const second = items.find((item) => item.id === long);
  assert.equal(second?.authoredPrompt, '长'.repeat(SUMMARY_PROMPT_PREVIEW_LENGTH - 1));
  assert.equal(second?.authoredPromptTruncated, true);
});
