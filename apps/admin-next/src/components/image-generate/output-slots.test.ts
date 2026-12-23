import { describe, expect, it } from 'vitest';
import type { ImageGenerationAttempt, ImageGenerationRecord } from '@/lib/api/images.ts';
import { outputSlots } from './output-slots.ts';

function attempt(
  itemIndex: number,
  status: ImageGenerationAttempt['status'],
  extra: Partial<ImageGenerationAttempt> = {},
): ImageGenerationAttempt {
  return {
    id: `attempt-${itemIndex}`,
    round: 1,
    itemIndex,
    status,
    startedAt: '2026-12-23T10:00:00.000Z',
    finishedAt: null,
    error: null,
    providerRequestId: null,
    usage: null,
    outputAssetId: status === 'succeeded' ? `asset-${itemIndex}` : null,
    ...extra,
  };
}

function record(
  status: ImageGenerationRecord['status'],
  outputCount: number,
  attempts: readonly ImageGenerationAttempt[],
): ImageGenerationRecord {
  return {
    id: 'generation',
    status,
    source: 'admin',
    actorName: 'admin',
    createdAt: '2026-12-23T10:00:00.000Z',
    finishedAt: null,
    snapshot: {
      authored: { authoredPrompt: 'p', modelId: 'm', aspectRatio: 'auto', resolution: 'auto', outputCount },
      resolvedPrompt: 'p',
      finalPrompt: 'p',
      promptAssets: [],
      imageAssets: [],
    },
    outputs: attempts.flatMap((entry) =>
      entry.outputAssetId === null
        ? []
        : [{ id: entry.outputAssetId, name: entry.outputAssetId, mime: 'image/png', width: 1, height: 1 }],
    ),
    attempts,
    error: null,
  };
}

const states = (generation: ImageGenerationRecord) => outputSlots(generation).map((slot) => slot.state);

describe('outputSlots', () => {
  it('lays out every requested image as waiting right after submission', () => {
    expect(states(record('queued', 3, []))).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('fills finished images in place while the rest are still coming', () => {
    const generation = record('running', 4, [attempt(0, 'succeeded'), attempt(1, 'failed'), attempt(2, 'running')]);
    expect(states(generation)).toEqual(['done', 'failed', 'running', 'waiting']);
    expect(outputSlots(generation)[0]).toMatchObject({ output: { id: 'asset-0' } });
  });

  it('carries the reason an image failed', () => {
    const error = { code: 'provider_http_error', message: '上游返回 HTTP 502' };
    const generation = record('partial', 2, [attempt(0, 'succeeded'), attempt(1, 'failed', { error })]);
    expect(outputSlots(generation)[1]).toEqual({ state: 'failed', reason: '上游返回 HTTP 502' });
  });

  it('never leaves a settled generation waiting for an image that was not requested', () => {
    const generation = record('partial', 2, [attempt(0, 'succeeded')]);
    expect(outputSlots(generation)[1]).toEqual({ state: 'failed', reason: null });
  });

  it('reads the newest round after a retry', () => {
    const generation = record('running', 2, [
      attempt(0, 'failed'),
      attempt(1, 'failed'),
      attempt(0, 'running', { round: 2 }),
    ]);
    expect(states(generation)).toEqual(['running', 'waiting']);
  });
});
