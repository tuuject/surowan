import type { ImageModelInfo } from '@/lib/api/images.ts';
import type { SettingValues } from './reuse-seed.ts';

/**
 * The value the form must show for one capability list: the stored choice when
 * the model lists it, else `auto` when it does, else the model's first option.
 * A model may list no `auto` at all, and submitting an unlisted value fails
 * server-side ("模型不支持画面比例 auto").
 */
function effectiveOption(options: readonly string[], stored: string): string {
  if (options.includes(stored)) {
    return stored;
  }
  return options.includes('auto') ? 'auto' : (options[0] ?? 'auto');
}

/** What the form offers and submits once the stored choices are narrowed by the selected model. */
export interface EffectiveSettings {
  readonly model: ImageModelInfo | undefined;
  readonly ratios: readonly string[];
  readonly qualities: readonly string[];
  readonly sizeControl: 'none' | 'resolution' | 'pixels';
  readonly sizes: readonly string[];
  readonly maxOutputs: number;
  readonly effectiveRatio: string;
  readonly effectiveQuality: string;
  readonly effectiveSize: string;
  readonly effectiveCount: number;
}

export function effectiveSettings(models: readonly ImageModelInfo[], stored: SettingValues): EffectiveSettings {
  // The model is the selected id, else the first configured one, so capabilities are always known.
  const model = models.find((entry) => entry.id === stored.modelId) ?? models[0];
  const capabilities = model?.capabilities;
  const ratios = capabilities?.aspectRatios ?? ['auto'];
  const qualities = capabilities?.resolutionClasses ?? ['auto'];
  const sizeControl = capabilities?.sizeControl ?? 'none';
  const sizes = sizeControl === 'none' ? [] : (capabilities?.outputSizes ?? ['auto']);
  const maxOutputs = Math.max(1, capabilities?.maxOutputs ?? 1);
  // Everything the form offers is narrowed by the model above: a stored value it
  // cannot take falls back to `auto`, or to the model's first option if it lists
  // no `auto` (the count is clamped).
  return {
    model,
    ratios,
    qualities,
    sizeControl,
    sizes,
    maxOutputs,
    effectiveRatio: effectiveOption(ratios, stored.aspectRatio),
    effectiveQuality: effectiveOption(qualities, stored.quality),
    effectiveSize: effectiveOption(sizes, stored.outputSize),
    effectiveCount: Math.min(maxOutputs, Math.max(1, stored.outputCount)),
  };
}
