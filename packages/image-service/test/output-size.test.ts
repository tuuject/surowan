import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { test } from 'vitest';
import type { GenerationSnapshot, ModelCapability } from '../src/contracts.ts';
import { imageSchema } from '../src/schema.ts';
import { finished } from './execution-helpers.ts';
import {
  adminActor,
  createTestCore,
  defaultModel,
  fakeProvider,
  parseInput,
  publishDefaultConfig,
  waitFor,
} from './helpers.ts';

const pixelCapabilities: ModelCapability = {
  imageInput: false,
  maxInputImages: 0,
  maxOutputs: 2,
  aspectRatios: ['auto', '16:9'],
  resolutionClasses: ['auto'],
  sizeControl: 'pixels',
  outputSizes: ['auto', '1K', '2K', '4K'],
};

test('pixels models expand the resolution tier into explicit size and drop aspect_ratio', async () => {
  const provider = fakeProvider();
  const run = await createTestCore({ providerFetch: provider.fetchImpl });
  try {
    publishDefaultConfig(run.config, [defaultModel({ id: 'pixel-model', capabilities: pixelCapabilities })]);
    const created = run.core.generations.create(
      parseInput({
        authoredPrompt: 'landscape',
        modelId: 'pixel-model',
        aspectRatio: '16:9',
        outputSize: '2K',
      }),
      adminActor,
      'pixels-2k',
    );
    const generation = await finished(run, created.generation.id);
    assert.equal(generation.status, 'succeeded');
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0]?.body.size, '2736x1536');
    assert.equal(provider.calls[0]?.body.aspect_ratio, undefined);
    assert.equal(provider.calls[0]?.body.resolution, undefined);
    assert.equal(generation.snapshot.authored.outputSize, '2K');
    assert.equal(generation.snapshot.requestSemantics.adapterVersion, 3);
  } finally {
    await run.cleanup();
  }
});

test('resolution models send the normalized tier and keep aspect_ratio', async () => {
  const provider = fakeProvider();
  const run = await createTestCore({ providerFetch: provider.fetchImpl });
  try {
    publishDefaultConfig(run.config, [
      defaultModel({
        id: 'resolution-model',
        capabilities: {
          imageInput: false,
          maxInputImages: 0,
          maxOutputs: 2,
          aspectRatios: ['auto', '16:9'],
          resolutionClasses: ['auto'],
          sizeControl: 'resolution',
          outputSizes: ['auto', '1K', '2K', '4K'],
        },
      }),
    ]);
    const created = run.core.generations.create(
      parseInput({
        authoredPrompt: 'landscape',
        modelId: 'resolution-model',
        aspectRatio: '16:9',
        outputSize: '2K',
      }),
      adminActor,
      'resolution-2k',
    );
    const generation = await finished(run, created.generation.id);
    assert.equal(generation.status, 'succeeded');
    assert.equal(provider.calls[0]?.body.resolution, '2K');
    assert.equal(provider.calls[0]?.body.aspect_ratio, '16:9');
    assert.equal(provider.calls[0]?.body.size, undefined);
  } finally {
    await run.cleanup();
  }
});

test('unsupported size tiers and quality classes are rejected before any paid call', async () => {
  const provider = fakeProvider();
  const run = await createTestCore({ providerFetch: provider.fetchImpl });
  try {
    publishDefaultConfig(run.config, [
      defaultModel({ id: 'pixel-model', capabilities: { ...pixelCapabilities, outputSizes: ['auto', '1K'] } }),
    ]);
    for (const [patch, message] of [
      [{ outputSize: '4K' }, '模型不支持分辨率 4K'],
      [{ resolution: 'high' }, '模型不支持质量档位 high'],
    ] as const) {
      assert.throws(
        () =>
          run.core.generations.create(
            parseInput({ authoredPrompt: 'landscape', modelId: 'pixel-model', ...patch }),
            adminActor,
            `rejected-${message}`,
          ),
        (error: { code?: string; message?: string }) =>
          error.code === 'unsupported_capability' && error.message === message,
      );
    }
    assert.equal(provider.calls.length, 0);
    assert.equal(run.core.generations.list({ q: '', limit: 30, offset: 0 }, adminActor).total, 0);
  } finally {
    await run.cleanup();
  }
});

test('stored snapshots without outputSize keep working as auto', async () => {
  const provider = fakeProvider();
  const run = await createTestCore({ providerFetch: provider.fetchImpl, startWorker: false });
  try {
    publishDefaultConfig(run.config, [defaultModel({ id: 'pixel-model', capabilities: pixelCapabilities })]);
    const created = run.core.generations.create(
      parseInput({ authoredPrompt: 'legacy', modelId: 'pixel-model', aspectRatio: '16:9' }),
      adminActor,
      'legacy-snapshot',
    );
    // Rewrite the stored row exactly like an adapter-2 snapshot: no outputSize.
    const row = run.core.generations.getRow(created.generation.id);
    assert.ok(row !== null);
    const legacy = JSON.parse(JSON.stringify(row.snapshot)) as {
      authored: { outputSize?: unknown };
      requestSemantics: { adapterVersion: number };
    };
    delete legacy.authored.outputSize;
    legacy.requestSemantics.adapterVersion = 2;
    run.db
      .update(imageSchema.generations)
      .set({ snapshot: legacy as unknown as GenerationSnapshot })
      .where(eq(imageSchema.generations.id, row.id))
      .run();

    run.core.worker.start();
    const generation = await waitFor(() => {
      const reloaded = run.core.generations.getRow(created.generation.id);
      return reloaded === null || reloaded.status === 'queued' || reloaded.status === 'running' ? null : reloaded;
    });
    assert.equal(generation.status, 'succeeded');
    assert.equal(provider.calls[0]?.body.size, undefined);
    assert.equal(provider.calls[0]?.body.aspect_ratio, '16:9');
  } finally {
    await run.cleanup();
  }
});
