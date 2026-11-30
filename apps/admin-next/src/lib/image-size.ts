/**
 * The pixels one output-size tier renders at for one aspect ratio.
 *
 * This mirrors `pixelSizeFor` in `packages/image-service/src/size.ts`, which is
 * the source of truth: the panel only uses the copy to label the size options,
 * so what it shows is exactly what the core will request.
 */

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** Base edge of each size tier, in pixels. `auto` has none: the model decides. */
const BASE_EDGES: Readonly<Record<string, number>> = {
  '512': 512,
  '768': 768,
  '1K': 1024,
  '1.5K': 1536,
  '2K': 2048,
  '4K': 4096,
};

/** `16:9` → 16/9; `auto` and anything malformed → 1, the square. */
function ratioOf(aspectRatio: string): number {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspectRatio);
  const width = match?.[1];
  const height = match?.[2];
  if (width === undefined || height === undefined) {
    return 1;
  }
  const a = Number(width);
  const b = Number(height);
  return a > 0 && b > 0 ? a / b : 1;
}

/**
 * Width and height in pixels for `size` at `aspectRatio`, both rounded to the
 * nearest multiple of 16; `null` when the size has no fixed base edge (`auto`).
 */
export function pixelSizeFor(size: string, aspectRatio: string): PixelSize | null {
  const base = BASE_EDGES[size];
  if (base === undefined) {
    return null;
  }
  const ratio = Math.sqrt(ratioOf(aspectRatio));
  return {
    width: Math.round((base * ratio) / 16) * 16,
    height: Math.round(base / ratio / 16) * 16,
  };
}
