import { type AspectRatio, aspectRatios, type OutputSize, outputSizes, pixelSizeFor } from '@surowan/image-service';
import { expect, test } from 'vitest';
import { pixelSizeFor as panelPixelSizeFor } from '../../apps/admin-next/src/lib/image-size.ts';

// ---------------------------------------------------------------------------
// The Admin panel labels each resolution option with the pixels it will request
// ("2K（2736 × 1536）"), using a copy of the core's arithmetic in
// `apps/admin-next/src/lib/image-size.ts` — the panel bundle cannot import the
// server package, so the copy is the only way it can preview the body. This
// test is the drift guard between that label and the adapter's `size` body: the
// mirror must agree with `@surowan/image-service` for every tier and ratio the
// vocabulary allows, so a change to one side cannot silently mislabel the other.
// ---------------------------------------------------------------------------

test('the panel size label matches the core pixels for every tier and ratio', () => {
  const cases: Array<{ size: OutputSize; ratio: AspectRatio }> = [];
  for (const size of outputSizes) {
    for (const ratio of aspectRatios) {
      cases.push({ size, ratio });
    }
  }

  for (const { size, ratio } of cases) {
    expect(panelPixelSizeFor(size, ratio), `${size} at ${ratio}`).toEqual(pixelSizeFor(size, ratio));
  }
  // Guards against a vocabulary shrinking to nothing and the loop passing vacuously.
  expect(cases).toHaveLength(outputSizes.length * aspectRatios.length);
});

test('the panel mirror keeps the core meaning of auto, a size-free tier', () => {
  for (const ratio of aspectRatios) {
    expect(pixelSizeFor('auto', ratio), `core auto at ${ratio}`).toBeNull();
    expect(panelPixelSizeFor('auto', ratio), `panel auto at ${ratio}`).toBeNull();
  }
});
