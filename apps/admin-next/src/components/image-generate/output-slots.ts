import type { ImageGenerationOutput, ImageGenerationRecord } from '@/lib/api/images.ts';

/**
 * One requested image and how far it got. A generation is submitted with a
 * fixed count and the worker settles its images one at a time, so the page lays
 * out every slot at once and fills each in place.
 */
export type OutputSlot =
  | { readonly state: 'waiting' }
  | { readonly state: 'running' }
  | { readonly state: 'done'; readonly output: ImageGenerationOutput }
  /** `reason` is null when nothing was recorded: the image was never requested, or its file is gone. */
  | { readonly state: 'failed'; readonly reason: string | null };

/** Whether the generation can still change. */
export function isActive(generation: Pick<ImageGenerationRecord, 'status'>): boolean {
  return generation.status === 'queued' || generation.status === 'running';
}

/** The slots in the order the images were asked for; only the newest round's attempts count. */
export function outputSlots(generation: ImageGenerationRecord): readonly OutputSlot[] {
  const round = Math.max(0, ...generation.attempts.map((attempt) => attempt.round));
  const attempts = new Map(
    generation.attempts.filter((attempt) => attempt.round === round).map((attempt) => [attempt.itemIndex, attempt]),
  );
  return Array.from({ length: generation.snapshot.authored.outputCount }, (_, index): OutputSlot => {
    const attempt = attempts.get(index);
    if (attempt === undefined) {
      return isActive(generation) ? { state: 'waiting' } : { state: 'failed', reason: null };
    }
    if (attempt.status === 'running') {
      return { state: 'running' };
    }
    const output = generation.outputs.find((entry) => entry.id === attempt.outputAssetId);
    return output === undefined
      ? { state: 'failed', reason: attempt.error?.message ?? null }
      : { state: 'done', output };
  });
}
