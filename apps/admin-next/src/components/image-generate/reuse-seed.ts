import type { ImageGenerationRecord } from '@/lib/api/images.ts';
import { seedPromptWithImages } from './prompt-refs.ts';

/** What the workbench form starts with; the user edits freely from here. */
export interface FormSeed {
  readonly prompt: string;
  readonly modelId: string;
  readonly aspectRatio: string;
  readonly quality: string;
  readonly outputSize: string;
  readonly outputCount: number;
}

export const BLANK_SEED: FormSeed = {
  prompt: '',
  modelId: '',
  aspectRatio: 'auto',
  quality: 'auto',
  outputSize: 'auto',
  outputCount: 1,
};

/** The form values of an earlier generation; images the prompt does not name inline are appended in the order the model got them. */
export function seedFrom(record: ImageGenerationRecord): FormSeed {
  const { authored, imageAssets } = record.snapshot;
  return {
    prompt: seedPromptWithImages(
      authored.authoredPrompt,
      imageAssets.map((asset) => asset.id),
    ),
    modelId: authored.modelId,
    aspectRatio: authored.aspectRatio,
    quality: authored.resolution,
    outputSize: authored.outputSize ?? 'auto',
    outputCount: authored.outputCount,
  };
}

/** The settings a reuse can silently change, named by the form's own labels. */
export type AdjustedField = 'model' | 'aspectRatio' | 'quality' | 'size' | 'count';

/** The values the form holds in state, or would submit once the model's capabilities are applied. */
export interface SettingValues {
  readonly modelId: string;
  readonly aspectRatio: string;
  readonly quality: string;
  readonly outputSize: string;
  readonly outputCount: number;
}

/**
 * The seeded settings the form would submit differently from the original. A
 * field only counts while its stored value is still the seeded one: once the
 * user picks a value, it is theirs.
 */
export function adjustedFields(
  seed: FormSeed,
  stored: SettingValues,
  effective: SettingValues,
): readonly AdjustedField[] {
  const adjusted: AdjustedField[] = [];
  if (stored.modelId === seed.modelId && effective.modelId !== seed.modelId) {
    adjusted.push('model');
  }
  if (stored.aspectRatio === seed.aspectRatio && effective.aspectRatio !== seed.aspectRatio) {
    adjusted.push('aspectRatio');
  }
  if (stored.quality === seed.quality && effective.quality !== seed.quality) {
    adjusted.push('quality');
  }
  if (stored.outputSize === seed.outputSize && effective.outputSize !== seed.outputSize) {
    adjusted.push('size');
  }
  if (stored.outputCount === seed.outputCount && effective.outputCount !== seed.outputCount) {
    adjusted.push('count');
  }
  return adjusted;
}
