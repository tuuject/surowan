import { createImageConfigSnapshot, imageSchema, type ModelDefinition } from '@surowan/image-service';
import { expect, test } from 'vitest';
import { createExecuteTool } from '../../src/capabilities/execute-tool.ts';
import { createImageGenerateTool } from '../../src/plugins/image/image.ts';
import imagePlugin from '../../src/plugins/image/index.ts';
import { toolCalls } from '../../src/store/schema/index.ts';
import { createToolAudit } from '../../src/store/tool-audit.ts';
import { fakeScope, fixture, type ImageAgentFixture, installImageAgentHooks, waitFor } from './agent-fixtures.ts';

// ---------------------------------------------------------------------------
// The agent-facing output size: `output_size` becomes the generation intent
// `outputSize`, and the chosen model's `sizeControl` decides whether the tier
// travels as explicit `size` pixels or as the normalized `resolution` enum. A
// tier the model does not advertise is refused before anything is created,
// queued or billed.
// ---------------------------------------------------------------------------

installImageAgentHooks();

/**
 * The size fixture's models, shaped like the catalog samples: a pixel tier
 * model, a normalized-resolution model, and a section written before the
 * feature existed (no `sizeControl`, no `outputSizes`).
 */
function sizeModels(fixtureRef: ImageAgentFixture): ModelDefinition[] {
  const base = fixtureRef.service.core.config.current().models[0]!;
  return [
    {
      ...base,
      id: 'pixel-image',
      name: 'Pixel Image',
      upstreamModel: 'sourceful/riverflow-v2.6-pro',
      providerTag: 'riverflow',
      capabilities: {
        imageInput: false,
        maxInputImages: 0,
        maxOutputs: 2,
        aspectRatios: ['auto', '16:9'],
        resolutionClasses: ['auto'],
        sizeControl: 'pixels',
        outputSizes: ['auto', '1K', '2K', '4K'],
      },
    },
    {
      ...base,
      id: 'resolution-image',
      name: 'Resolution Image',
      upstreamModel: 'google/gemini-3-pro-image',
      providerTag: 'google-ai-studio',
      capabilities: {
        imageInput: false,
        maxInputImages: 0,
        maxOutputs: 2,
        aspectRatios: ['auto', '16:9'],
        resolutionClasses: ['auto'],
        sizeControl: 'resolution',
        outputSizes: ['auto', '1K', '2K', '4K'],
      },
    },
    {
      ...base,
      id: 'legacy-image',
      name: 'Legacy Image',
      upstreamModel: 'openai/gpt-image-2',
      providerTag: 'openai',
      capabilities: {
        imageInput: false,
        maxInputImages: 0,
        maxOutputs: 1,
        aspectRatios: ['auto', '16:9'],
        resolutionClasses: ['auto'],
      },
    },
  ];
}

/** Publishes the size directory and returns the execute gateway over the real plugin tools. */
function sizeDirectory(fixtureRef: ImageAgentFixture) {
  fixtureRef.service.publishConfig(
    createImageConfigSnapshot({
      version: 'output-size',
      models: sizeModels(fixtureRef),
      credentials: { openrouter: 'sk-image-v1' },
    }),
  );
  const audit = createToolAudit(fixtureRef.store, 7n);
  const scope = { ...fakeScope(fixtureRef.pluginBridge), audit };
  const execute = createExecuteTool({ audit, capabilities: imagePlugin.capabilities?.(scope) ?? [] });
  return { execute, audit };
}

/** The settled generation submitted with this prompt, once the worker finished. */
async function settledGeneration(fixtureRef: ImageAgentFixture, prompt: string) {
  return waitFor(() => {
    const row = fixtureRef.store.orm
      .select()
      .from(imageSchema.generations)
      .all()
      .find((candidate) => candidate.snapshot.authored.authoredPrompt === prompt);
    return row?.status === 'succeeded' ? row : null;
  });
}

function imageGenerateAudit(fixtureRef: ImageAgentFixture) {
  return fixtureRef.store.orm
    .select()
    .from(toolCalls)
    .all()
    .filter((row) => row.toolName === 'image_generate');
}

test('an explicit output_size on a pixel model is authoritative size pixels without the aspect ratio', async () => {
  const fixtureRef = await fixture();
  const { execute } = sizeDirectory(fixtureRef);
  const prompt = 'a quiet harbor at dusk, wide';
  await execute.execute('pixels', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt, model_id: 'pixel-image', output_size: '2K', aspect_ratio: '16:9' },
  });

  const generation = await settledGeneration(fixtureRef, prompt);
  expect(generation.snapshot.authored).toMatchObject({ outputSize: '2K', aspectRatio: '16:9' });
  expect(fixtureRef.calls).toHaveLength(1);
  expect(fixtureRef.calls[0]?.body).toMatchObject({ model: 'sourceful/riverflow-v2.6-pro', size: '2736x1536' });
  // Explicit pixels are authoritative upstream: a ratio beside them would 400.
  expect(fixtureRef.calls[0]?.body).not.toHaveProperty('aspect_ratio');
  expect(fixtureRef.calls[0]?.body).not.toHaveProperty('resolution');
  expect(imageGenerateAudit(fixtureRef)).toEqual([
    expect.objectContaining({ state: 'success', sideEffect: true, errorCode: null }),
  ]);
});

test('an explicit output_size on a resolution model rides beside the aspect ratio as the tier', async () => {
  const fixtureRef = await fixture();
  const { execute } = sizeDirectory(fixtureRef);
  const prompt = 'a lighthouse on a cliff';
  await execute.execute('resolution', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt, model_id: 'resolution-image', output_size: '1K', aspect_ratio: '16:9' },
  });

  const generation = await settledGeneration(fixtureRef, prompt);
  expect(generation.snapshot.authored.outputSize).toBe('1K');
  expect(fixtureRef.calls).toHaveLength(1);
  expect(fixtureRef.calls[0]?.body).toMatchObject({
    model: 'google/gemini-3-pro-image',
    resolution: '1K',
    aspect_ratio: '16:9',
  });
  expect(fixtureRef.calls[0]?.body).not.toHaveProperty('size');
  expect(imageGenerateAudit(fixtureRef)).toEqual([expect.objectContaining({ state: 'success', errorCode: null })]);
});

test('omitting output_size keeps the pre-feature request body and snapshots auto', async () => {
  const fixtureRef = await fixture();
  const { execute } = sizeDirectory(fixtureRef);
  const prompt = 'a paper boat in a puddle';
  await execute.execute('omitted', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt, model_id: 'pixel-image', aspect_ratio: '16:9' },
  });

  const generation = await settledGeneration(fixtureRef, prompt);
  expect(generation.snapshot.authored.outputSize).toBe('auto');
  expect(fixtureRef.calls).toHaveLength(1);
  expect(fixtureRef.calls[0]?.body).toEqual({
    model: 'sourceful/riverflow-v2.6-pro',
    prompt,
    n: 1,
    provider: { only: ['riverflow'], allow_fallbacks: false },
    aspect_ratio: '16:9',
  });
});

test('a size the model does not advertise is refused before any generation, task or paid call', async () => {
  const fixtureRef = await fixture();
  const { execute } = sizeDirectory(fixtureRef);
  await expect(
    execute.execute('legacy-4k', {
      action: 'call',
      tool: 'image_generate',
      input: { prompt: 'a lighthouse', model_id: 'legacy-image', output_size: '4K' },
    }),
  ).rejects.toThrow(/模型不支持分辨率 4K/);

  // The tool audit records the refusal; nothing downstream exists.
  expect(imageGenerateAudit(fixtureRef)).toEqual([
    expect.objectContaining({ state: 'error', sideEffect: true, errorCode: 'image_generate_error' }),
  ]);
  expect(fixtureRef.store.orm.select().from(imageSchema.generations).all()).toHaveLength(0);
  expect(fixtureRef.tasks.scoped('image', 42n).list()).toHaveLength(0);
  expect(fixtureRef.calls).toHaveLength(0);
});

test('an unknown size literal never reaches the tool and is audited as invalid input', async () => {
  const fixtureRef = await fixture();
  const { execute } = sizeDirectory(fixtureRef);
  await expect(
    execute.execute('unknown-size', {
      action: 'call',
      tool: 'image_generate',
      input: { prompt: 'a lighthouse', output_size: '8K' },
    }),
  ).rejects.toThrow(/does not match the schema of image_generate/);
  expect(fixtureRef.store.orm.select().from(toolCalls).all().at(-1)).toMatchObject({
    toolName: 'execute',
    state: 'error',
    errorCode: 'invalid_arguments',
  });

  // The tool's own guard reports the same literal as its input rejection.
  const tool = createImageGenerateTool({
    ...fakeScope(fixtureRef.pluginBridge),
    audit: createToolAudit(fixtureRef.store, 7n),
  });
  const directInput = { prompt: 'a lighthouse', output_size: '8K' };
  // @ts-expect-error -- '8K' is outside the output-size vocabulary, at both layers.
  await expect(tool.execute('direct-8k', directInput)).rejects.toThrow(/input is invalid/);
  expect(imageGenerateAudit(fixtureRef)).toEqual([
    expect.objectContaining({ state: 'error', sideEffect: true, errorCode: 'image_generate_input_invalid' }),
  ]);
  expect(fixtureRef.calls).toHaveLength(0);
});
