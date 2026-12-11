import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createCanvas, LottieAnimation } from '@napi-rs/canvas';

// Keep in sync with MAX_TGS_JSON_BYTES in image.ts.
const MAX_TGS_JSON_BYTES = 8 * 1024 * 1024;
const MAX_RENDER_DIMENSION = 1024;

async function render(argumentsList: readonly string[]): Promise<void> {
  const [inputPath, outputPath, ...extra] = argumentsList;
  if (inputPath === undefined || outputPath === undefined || extra.length > 0) {
    throw new Error('Usage: lottie-render <input.tgs> <output.png>');
  }
  const compressed = await readFile(inputPath);
  const animation = LottieAnimation.loadFromData(gunzipSync(compressed, { maxOutputLength: MAX_TGS_JSON_BYTES }));
  if (
    !Number.isFinite(animation.width) ||
    !Number.isFinite(animation.height) ||
    animation.width <= 0 ||
    animation.height <= 0
  ) {
    throw new Error('Lottie animation dimensions are invalid');
  }
  const scale = Math.min(1, MAX_RENDER_DIMENSION / animation.width, MAX_RENDER_DIMENSION / animation.height);
  const width = Math.max(1, Math.floor(animation.width * scale));
  const height = Math.max(1, Math.floor(animation.height * scale));
  const canvas = createCanvas(width, height);
  animation.seek(0.5);
  animation.render(canvas.getContext('2d'), { x: 0, y: 0, width, height });
  await writeFile(outputPath, canvas.toBuffer('image/png'));
}

try {
  await render(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
