import { describe, expect, test } from 'vitest';
import type { ImageGenerationRecord } from '@/lib/api/images.ts';
import { adjustedFields, BLANK_SEED, type FormSeed, seedFrom } from './reuse-seed.ts';

/**
 * How `adjustedFields` can fail, written before the code:
 * - a supported setting is reported (false alarm on every reuse);
 * - a missing model, an unsupported ratio/quality/size or a clamped count is not reported (silent substitution);
 * - a field the user already changed is still reported, though the change is theirs;
 * - a field the user changed back to the seeded value is dropped although it is still substituted;
 * - the model falling back is mistaken for the other fields falling back, or vice versa;
 * - the names come out in an unstable order;
 * - a seeded `auto` size on a model without size control is reported although nothing differs.
 *
 * How `seedFrom` can fail: quality read from the wrong field, a missing size
 * kept as undefined instead of `auto`, reference images reordered or dropped,
 * the output count lost.
 */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const SEED: FormSeed = {
  prompt: 'p',
  modelId: 'm1',
  aspectRatio: '16:9',
  quality: 'high',
  outputSize: '2K',
  outputCount: 3,
};

function same(seed: FormSeed) {
  return {
    modelId: seed.modelId,
    aspectRatio: seed.aspectRatio,
    quality: seed.quality,
    outputSize: seed.outputSize,
    outputCount: seed.outputCount,
  };
}

describe('adjustedFields', () => {
  test('reports nothing when every seeded value is supported', () => {
    expect(adjustedFields(SEED, same(SEED), same(SEED))).toEqual([]);
  });

  test('reports a model that fell back', () => {
    expect(adjustedFields(SEED, same(SEED), { ...same(SEED), modelId: 'm2' })).toEqual(['model']);
  });

  test('reports ratio, quality, size and count individually', () => {
    expect(adjustedFields(SEED, same(SEED), { ...same(SEED), aspectRatio: 'auto' })).toEqual(['aspectRatio']);
    expect(adjustedFields(SEED, same(SEED), { ...same(SEED), quality: 'auto' })).toEqual(['quality']);
    expect(adjustedFields(SEED, same(SEED), { ...same(SEED), outputSize: 'auto' })).toEqual(['size']);
    expect(adjustedFields(SEED, same(SEED), { ...same(SEED), outputCount: 1 })).toEqual(['count']);
  });

  test('lists several fields in a fixed order', () => {
    expect(
      adjustedFields(SEED, same(SEED), {
        modelId: 'm2',
        aspectRatio: 'auto',
        quality: 'auto',
        outputSize: 'auto',
        outputCount: 1,
      }),
    ).toEqual(['model', 'aspectRatio', 'quality', 'size', 'count']);
  });

  test('does not count a field the user changed', () => {
    const stored = { ...same(SEED), aspectRatio: '1:1', outputCount: 2 };
    const effective = { ...stored, modelId: 'm2' };
    expect(adjustedFields(SEED, stored, { ...effective, aspectRatio: '1:1' })).toEqual(['model']);
  });

  test('counts a field the user set back to the seeded value', () => {
    const stored = { ...same(SEED), aspectRatio: '16:9' };
    expect(adjustedFields(SEED, stored, { ...same(SEED), aspectRatio: 'auto' })).toEqual(['aspectRatio']);
  });

  test('a seeded auto size on a model without size control is not an adjustment', () => {
    const seed = { ...SEED, outputSize: 'auto' };
    expect(adjustedFields(seed, same(seed), same(seed))).toEqual([]);
  });
});

describe('seedFrom', () => {
  const record: ImageGenerationRecord = {
    id: 'g1',
    status: 'succeeded',
    source: 'panel',
    actorName: '',
    createdAt: '2026-12-01T00:00:00Z',
    finishedAt: null,
    snapshot: {
      authored: {
        authoredPrompt: `blend {{image:${B}}}`,
        modelId: 'm1',
        aspectRatio: '16:9',
        resolution: 'high',
        outputCount: 3,
      },
      resolvedPrompt: '',
      finalPrompt: '',
      promptAssets: [],
      imageAssets: [
        { id: B, name: 'b' },
        { id: A, name: 'a' },
      ],
    },
    outputs: [],
    attempts: [],
    error: null,
  };

  test('maps the authored settings and keeps reference order', () => {
    expect(seedFrom(record)).toEqual({
      prompt: `blend {{image:${B}}}\n{{image:${A}}}`,
      modelId: 'm1',
      aspectRatio: '16:9',
      quality: 'high',
      outputSize: 'auto',
      outputCount: 3,
    });
  });

  test('keeps a stored output size', () => {
    const sized = {
      ...record,
      snapshot: { ...record.snapshot, authored: { ...record.snapshot.authored, outputSize: '2K' } },
    };
    expect(seedFrom(sized).outputSize).toBe('2K');
  });

  test('the blank seed is the empty form', () => {
    expect(BLANK_SEED).toEqual({
      prompt: '',
      modelId: '',
      aspectRatio: 'auto',
      quality: 'auto',
      outputSize: 'auto',
      outputCount: 1,
    });
  });
});
