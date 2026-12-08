/**
 * A room takes a generated picture only up to what its own picture store holds
 * (10 MiB and 40 million pixels), so the room declares exactly that as its photo
 * budget: a larger picture is delivered as a smaller copy instead of being
 * refused, and a picture that fits is stored byte for byte.
 *
 * Driven through the real assembly of `image-fixtures.ts`: the real image
 * service and bridge, the real send tool, the real room host and its asset
 * store. Only the image provider's HTTP transport is a fake.
 */
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { media } from '../../src/store/schema/index.ts';
import { hostSends } from '../../src/store/schema/index.ts';
import { FIT_TEST_TIMEOUT_MS, noisePng, solidPng } from '../fixtures/big-images.ts';
import {
  enableRoomImage,
  generationRows,
  playgroundImageFixture,
  publishThroughReceipt,
  releaseRoomInput,
  settledTask,
  submitThroughRun,
} from './image-fixtures.ts';

const TEN_MIB = 10 * 1024 * 1024;

/** Runs one generation whose provider output is `image`, and publishes it into the room. */
async function deliver(image: Buffer) {
  const f = await playgroundImageFixture({ providerImage: async () => image });
  const invocationId = releaseRoomInput(f, 'ask-1');
  enableRoomImage(f, true);
  const generationId = await submitThroughRun(f, invocationId, 'call-1');
  await settledTask(f);
  await publishThroughReceipt(f, 'send-1', { generationId });
  const [row] = f.store.orm.select().from(media).all();
  if (row?.localAssetId === undefined || row.localAssetId === null) {
    throw new Error('expected the room to hold the published picture');
  }
  const stored = f.assets.resolve(row.localAssetId);
  if (stored === null) {
    throw new Error('expected a stored room asset');
  }
  const outputs = f.bridge.sendableOutputs(generationId, f.room.conversationId) ?? [];
  return { f, row, stored, library: f.bridge.assetBytes(outputs[0]?.asset_id ?? '') };
}

const requestJson = (f: Awaited<ReturnType<typeof deliver>>['f']) =>
  f.store.orm
    .select({ json: hostSends.requestJson })
    .from(hostSends)
    .all()
    .map(
      (send) =>
        JSON.parse(send.json) as { compressed?: { original: { bytes: number }; delivered: { bytes: number } }[] },
    );

describe('a generated picture delivered into a room', () => {
  test(
    'over 10 MiB is stored as a smaller copy that the room accepts, and the library keeps the original',
    async () => {
      const original = await noisePng(2400, 1500);
      expect(original.length).toBeGreaterThan(TEN_MIB);

      const { f, row, stored, library } = await deliver(original);

      expect(f.store.orm.select().from(media).all()).toHaveLength(1);
      const bytes = await readFile(stored.path);
      expect(bytes.length).toBeLessThanOrEqual(TEN_MIB);
      expect((await sharp(bytes).metadata()).format).toBe('jpeg');
      expect(row.mimeType).toBe('image/jpeg');
      expect(requestJson(f)[0]?.compressed).toEqual([
        expect.objectContaining({
          original: expect.objectContaining({ bytes: original.length }),
          delivered: expect.objectContaining({ bytes: bytes.length }),
        }),
      ]);
      // The generation archive still holds exactly what the provider returned.
      expect(library.equals(original)).toBe(true);
      expect(generationRows(f)).toHaveLength(1);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  test(
    "over 40 million pixels is shrunk to the room's pixel bound even when it is small in bytes",
    async () => {
      const original = await solidPng(7000, 6000);
      expect(original.length).toBeLessThan(TEN_MIB);

      const { f, stored } = await deliver(original);

      const delivered = await sharp(await readFile(stored.path)).metadata();
      expect((delivered.width ?? 0) * (delivered.height ?? 0)).toBeLessThanOrEqual(40_000_000);
      expect((delivered.width ?? 1) / (delivered.height ?? 1)).toBeCloseTo(7000 / 6000, 1);
      expect(requestJson(f)[0]?.compressed).toHaveLength(1);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  test('a picture that fits is stored byte for byte and nothing is recorded as compressed', async () => {
    const original = await sharp({
      create: { width: 640, height: 480, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } },
    })
      .png()
      .toBuffer();

    const { f, stored, library } = await deliver(original);

    expect((await readFile(stored.path)).equals(original)).toBe(true);
    expect(library.equals(original)).toBe(true);
    expect(requestJson(f)[0]?.compressed).toBeUndefined();
  });
});
