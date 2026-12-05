/**
 * The one sharp helper that shrinks a trusted picture to a limit. Everything that
 * can go wrong with it is a refusal with a code (never a throw of sharp's own
 * text), and the attempts are the same ones in the same order every time.
 */
import sharp from 'sharp';
import { expect, test } from 'vitest';
import {
  FitImageError,
  fitImage,
  type ImageFitLimits,
  MAX_FIT_INPUT_PIXELS,
} from '../../src/capabilities/media/fit-image.ts';
import { headerOnlyPng, noisePng, solidPng } from '../fixtures/big-images.ts';

const LIMITS: ImageFitLimits = {
  maxBytes: 1_000_000,
  maxInputPixels: MAX_FIT_INPUT_PIXELS,
  maxDimensionSum: null,
  maxAspectRatio: null,
  maxLongEdge: null,
  displayLongEdge: null,
  alpha: 'flattened',
};

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FitImageError) {
      return error.code;
    }
    throw error;
  }
  return 'no error';
};

test('a picture that already satisfies every limit comes back as it is, not re-encoded', async () => {
  const picture = await solidPng(320, 240);

  const outcome = await fitImage(picture, LIMITS);

  expect(outcome).toEqual({
    kind: 'as_is',
    original: { bytes: picture.length, mime: 'image/png', width: 320, height: 240 },
  });
});

test('the same picture and limits always produce the same bytes', async () => {
  const picture = await noisePng(900, 700);
  const limits = { ...LIMITS, maxBytes: 300_000 };

  const first = await fitImage(picture, limits);
  const second = await fitImage(picture, limits);

  expect(first.kind).toBe('fitted');
  expect(second.kind).toBe('fitted');
  if (first.kind === 'fitted' && second.kind === 'fitted') {
    expect(first.image.bytes.equals(second.image.bytes)).toBe(true);
    expect(first.image.bytes.length).toBeLessThanOrEqual(300_000);
  }
});

test('a hard long-edge cap shrinks a picture that is small in bytes', async () => {
  const picture = await solidPng(3000, 1000);

  const outcome = await fitImage(picture, { ...LIMITS, maxLongEdge: 2048 });

  expect(outcome.kind).toBe('fitted');
  if (outcome.kind === 'fitted') {
    expect([outcome.image.width, outcome.image.height]).toEqual([2048, 683]);
    expect(outcome.image.mime).toBe('image/jpeg');
  }
});

test('transparency is flattened where the host loses it, and kept as WebP where it survives', async () => {
  const picture = await noisePng(1200, 800, { alpha: true });
  const limits = { ...LIMITS, maxBytes: 400_000 };

  const flattened = await fitImage(picture, { ...limits, alpha: 'flattened' });
  const kept = await fitImage(picture, { ...limits, alpha: 'kept' });

  expect(flattened.kind === 'fitted' ? flattened.image.mime : flattened.kind).toBe('image/jpeg');
  expect(kept.kind === 'fitted' ? kept.image.mime : kept.kind).toBe('image/webp');
  if (kept.kind === 'fitted') {
    expect((await sharp(kept.image.bytes).metadata()).hasAlpha).toBe(true);
  }
});

test('what cannot be fitted is refused with a code, whatever the reason', async () => {
  const noise = await noisePng(600, 400);

  // Not an image at all, and an image that only claims a size no decode should be asked for.
  expect(await codeOf(fitImage(Buffer.from('not an image'), LIMITS))).toBe('image_unreadable');
  expect(await codeOf(fitImage(headerOnlyPng(20_000, 20_000), LIMITS))).toBe('image_pixels_too_large');
  // A shape no amount of shrinking changes.
  expect(await codeOf(fitImage(await solidPng(4200, 100), { ...LIMITS, maxAspectRatio: 20 }))).toBe(
    'image_aspect_ratio',
  );
  // A byte limit nothing can meet: every bounded attempt is made, then the refusal.
  expect(await codeOf(fitImage(noise, { ...LIMITS, maxBytes: 100 }))).toBe('image_not_fittable');
});

test('a width + height rule starts the first attempt inside it and keeps the shape', async () => {
  const picture = await solidPng(6000, 4500);

  const outcome = await fitImage(picture, { ...LIMITS, maxDimensionSum: 10_000, displayLongEdge: null });

  expect(outcome.kind).toBe('fitted');
  if (outcome.kind === 'fitted') {
    const { width, height } = outcome.image;
    expect(width + height).toBeLessThanOrEqual(10_000);
    expect(width / height).toBeCloseTo(6000 / 4500, 1);
  }
});
