import assert from 'node:assert/strict';
import { test } from 'vitest';
import { aspectRatios, outputSizes } from '../src/contracts.ts';
import { pixelSizeFor } from '../src/size.ts';

test('pixelSizeFor pins the resolution vocabulary to 16-pixel multiples', () => {
  // 'auto' means "let the provider decide": no explicit pixels exist.
  for (const ratio of aspectRatios) {
    assert.equal(pixelSizeFor('auto', ratio), null);
  }
  const table = [
    ['512', '1:1', 512, 512],
    ['768', '1:1', 768, 768],
    ['1K', '1:1', 1024, 1024],
    ['1.5K', '1:1', 1536, 1536],
    ['2K', 'auto', 2048, 2048],
    ['1K', '3:2', 1248, 832],
    ['2K', '16:9', 2736, 1536],
    ['4K', '9:16', 3072, 5456],
  ] as const;
  for (const [size, ratio, width, height] of table) {
    assert.deepEqual(pixelSizeFor(size, ratio), { width, height }, `${size} ${ratio}`);
  }
});

test('portrait and landscape of one tier are exact swaps and every edge stays on the 16 grid', () => {
  const pairs = [
    ['2:3', '3:2'],
    ['4:3', '3:4'],
    ['16:9', '9:16'],
  ] as const;
  for (const size of outputSizes) {
    if (size === 'auto') {
      continue;
    }
    for (const [portrait, landscape] of pairs) {
      const tall = pixelSizeFor(size, portrait);
      const wide = pixelSizeFor(size, landscape);
      assert.ok(tall !== null && wide !== null);
      assert.deepEqual({ width: tall.height, height: tall.width }, wide, `${size} ${portrait}/${landscape}`);
    }
    for (const ratio of aspectRatios) {
      const pixels = pixelSizeFor(size, ratio);
      assert.ok(pixels !== null);
      assert.equal(pixels.width % 16, 0, `${size} ${ratio} width`);
      assert.equal(pixels.height % 16, 0, `${size} ${ratio} height`);
      assert.ok(pixels.width > 0 && pixels.height > 0);
    }
  }
});
