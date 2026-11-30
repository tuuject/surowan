import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ModelCapability, ModelDefinition } from '../src/contracts.ts';
import { ADAPTER_VERSION, buildImageRequestBody } from '../src/openrouter.ts';
import type { ProviderInvocation } from '../src/provider.ts';

const baseModel = {
  id: 'model',
  name: 'Model',
  provider: 'openrouter',
  upstreamModel: 'openai/gpt-image-1',
  credentialRef: 'openrouter',
  providerTag: 'openai',
} as const;

function model(capabilities: Partial<ModelCapability>): ModelDefinition {
  const base: ModelCapability = {
    imageInput: false,
    maxInputImages: 0,
    maxOutputs: 4,
    aspectRatios: ['auto', '16:9'],
    resolutionClasses: ['auto', 'high'],
    ...capabilities,
  };
  return { ...baseModel, capabilities: base };
}

function invocation(target: ModelDefinition, overrides: Partial<ProviderInvocation> = {}): ProviderInvocation {
  return {
    model: target,
    credential: 'secret',
    prompt: 'landscape',
    inputImages: [],
    aspectRatio: 'auto',
    resolution: 'auto',
    outputSize: 'auto',
    extendedData: undefined,
    timeoutMs: 1000,
    signal: new AbortController().signal,
    ...overrides,
  };
}

test('pixels models send explicit size and never an aspect_ratio', () => {
  const pixels = model({ sizeControl: 'pixels', outputSizes: ['auto', '1K', '2K', '4K'] });
  assert.deepEqual(buildImageRequestBody(invocation(pixels, { aspectRatio: '16:9', outputSize: '2K' })), {
    model: 'openai/gpt-image-1',
    prompt: 'landscape',
    n: 1,
    provider: { only: ['openai'], allow_fallbacks: false },
    size: '2736x1536',
  });
  // The square case uses the tier's base edge and still omits aspect_ratio.
  assert.deepEqual(buildImageRequestBody(invocation(pixels, { outputSize: '1K' })), {
    model: 'openai/gpt-image-1',
    prompt: 'landscape',
    n: 1,
    provider: { only: ['openai'], allow_fallbacks: false },
    size: '1024x1024',
  });
  // auto keeps today's body: aspect_ratio only, no pixels.
  assert.deepEqual(buildImageRequestBody(invocation(pixels, { aspectRatio: '16:9' })), {
    model: 'openai/gpt-image-1',
    prompt: 'landscape',
    n: 1,
    provider: { only: ['openai'], allow_fallbacks: false },
    aspect_ratio: '16:9',
  });
});

test('resolution models send the normalized tier alongside aspect_ratio', () => {
  const resolution = model({ sizeControl: 'resolution', outputSizes: ['auto', '1K', '2K', '4K'] });
  assert.deepEqual(
    buildImageRequestBody(invocation(resolution, { aspectRatio: '16:9', outputSize: '2K', resolution: 'high' })),
    {
      model: 'openai/gpt-image-1',
      prompt: 'landscape',
      n: 1,
      provider: { only: ['openai'], allow_fallbacks: false },
      aspect_ratio: '16:9',
      resolution: '2K',
      quality: 'high',
    },
  );
  // auto is still today's body exactly.
  assert.deepEqual(buildImageRequestBody(invocation(resolution, { aspectRatio: '16:9' })), {
    model: 'openai/gpt-image-1',
    prompt: 'landscape',
    n: 1,
    provider: { only: ['openai'], allow_fallbacks: false },
    aspect_ratio: '16:9',
  });
});

test('models without a size control keep the adapter body unchanged', () => {
  for (const target of [model({}), model({ sizeControl: 'none', outputSizes: ['auto'] })]) {
    assert.deepEqual(buildImageRequestBody(invocation(target, { aspectRatio: '16:9', outputSize: '2K' })), {
      model: 'openai/gpt-image-1',
      prompt: 'landscape',
      n: 1,
      provider: { only: ['openai'], allow_fallbacks: false },
      aspect_ratio: '16:9',
    });
  }
});

test('extended_data cannot shadow size parameters and adapter version is bumped', () => {
  const pixels = model({ sizeControl: 'pixels', outputSizes: ['auto', '1K', '2K'] });
  const body = buildImageRequestBody(
    invocation(pixels, {
      aspectRatio: '16:9',
      outputSize: '2K',
      resolution: 'high',
      extendedData: {
        model: 'wrong/model',
        prompt: 'wrong prompt',
        n: 9,
        size: '999x999',
        aspect_ratio: '1:1',
        resolution: '4K',
        quality: 'low',
        input_references: [],
        provider: { only: ['wrong'] },
        seed: 7,
      },
    }),
  );
  assert.deepEqual(body, {
    model: 'openai/gpt-image-1',
    prompt: 'landscape',
    n: 1,
    provider: { only: ['openai'], allow_fallbacks: false },
    size: '2736x1536',
    quality: 'high',
    seed: 7,
  });
  assert.equal(ADAPTER_VERSION, 3);
});
