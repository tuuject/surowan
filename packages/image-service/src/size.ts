import type { AspectRatio, OutputSize } from './contracts.ts';

/**
 * Pixel geometry for the normalized output-size vocabulary.
 *
 * An explicit tier names a *volume* (the square of its base edge), and the
 * requested aspect ratio splits that volume: `width*height ≈ base²`, both edges
 * rounded to the 16-pixel grid diffusion models are trained on. `'auto'` has no
 * pixels of its own — the provider decides — so it returns `null`.
 *
 * The Admin SPA carries a byte-for-byte mirror of this algorithm so the panel
 * can preview the exact request; keep the arithmetic expression identical.
 */
const baseEdges: Record<Exclude<OutputSize, 'auto'>, number> = {
  '512': 512,
  '768': 768,
  '1K': 1024,
  '1.5K': 1536,
  '2K': 2048,
  '4K': 4096,
};

/** r = a/b of the `'a:b'` ratio; `'auto'` has no shape yet, so it is square. */
const ratioOf: Record<AspectRatio, number> = {
  auto: 1 / 1,
  '1:1': 1 / 1,
  '2:3': 2 / 3,
  '3:2': 3 / 2,
  '4:3': 4 / 3,
  '3:4': 3 / 4,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
};

export function pixelSizeFor(
  outputSize: OutputSize,
  aspectRatio: AspectRatio,
): { width: number; height: number } | null {
  if (outputSize === 'auto') {
    return null;
  }
  const base = baseEdges[outputSize];
  const root = Math.sqrt(ratioOf[aspectRatio]);
  return {
    width: Math.round((base * root) / 16) * 16,
    height: Math.round(base / root / 16) * 16,
  };
}
