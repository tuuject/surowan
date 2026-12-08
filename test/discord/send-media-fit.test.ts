/**
 * A generated picture sent to Discord as an image is fitted to what one upload
 * and one request may carry, instead of being refused: the request limit holds
 * for the files of an album together, transparency survives (Discord does not
 * re-encode attachments), and the checks that run before the first part of a
 * `send_reply` see the bytes that will really be uploaded. Originals sent with
 * `kind:file` are never touched and are still refused when they do not fit.
 *
 * Driven through the real `send` and `send_reply` tools, the real host and the
 * real store; only the REST wire is a fake.
 */
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import {
  DISCORD_MAX_REQUEST_BYTES,
  DISCORD_MAX_UPLOAD_BYTES,
  DISCORD_REQUEST_BASE_OVERHEAD_BYTES,
  DISCORD_REQUEST_FILE_OVERHEAD_BYTES,
} from '../../src/platform/im-host/policy.ts';
import { hostSends, media, toolCalls } from '../../src/store/schema/index.ts';
import { FIT_TEST_TIMEOUT_MS, noisePng } from '../fixtures/big-images.ts';
import { generationResolver } from '../fixtures/generated-pictures.ts';
import { closeConnectionFixtures, finish, numbersOf, openChain, sendCall } from './chain-fixtures.ts';
import { chainWithInvocation, toolAudit } from './send-fixtures.ts';
import { GENERATION, hostSendRows, sendReplyCall, sendsUsedOf } from './send-media-fixtures.ts';

afterEach(closeConnectionFixtures);

/** A resolver whose pictures know their own size, like the library's real one. */
async function pictures(images: readonly Buffer[]) {
  const described = await Promise.all(
    images.map(async (bytes, index) => {
      const { width, height } = await sharp(bytes).metadata();
      return {
        assetId: `asset-${index + 1}`,
        bytes: new Uint8Array(bytes),
        fileName: `image-${index + 1}.png`,
        mime: 'image/png',
        width: width ?? 0,
        height: height ?? 0,
      };
    }),
  );
  return generationResolver(GENERATION, described);
}

const requestJsonOf = (chain: Awaited<ReturnType<typeof openChain>>) =>
  chain.store.orm
    .select({ json: hostSends.requestJson })
    .from(hostSends)
    .orderBy(hostSends.id)
    .all()
    .map((row) => JSON.parse(row.json) as { compressed?: { asset_id: string }[] });

test(
  'one picture over 20 MiB is uploaded as a JPEG that fits, and the audit keeps both versions',
  async () => {
    const original = await noisePng(3000, 2400);
    expect(original.length).toBeGreaterThan(DISCORD_MAX_UPLOAD_BYTES);
    const chain = await openChain({}, { core: { imageGeneration: await pictures([original]) } });
    const invocationId = await chainWithInvocation(chain);

    await chain.run(invocationId, [
      sendCall({ kind: 'image', image_generation_id: GENERATION, text: 'a large one' }),
      finish(),
    ]);

    expect(chain.rest.sent).toHaveLength(1);
    const [file] = chain.rest.sent[0]?.files ?? [];
    expect(file?.name).toBe('image-1.jpg');
    expect(file?.contentType).toBe('image/jpeg');
    expect(file?.data.byteLength).toBeLessThanOrEqual(DISCORD_MAX_UPLOAD_BYTES);
    expect((await sharp(file?.data ?? new Uint8Array()).metadata()).format).toBe('jpeg');
    expect(hostSendRows(chain)).toEqual([{ kind: 'image', state: 'success', messageNo: 2n, code: null }]);
    expect(requestJsonOf(chain)[0]?.compressed).toEqual([
      {
        asset_id: 'asset-1',
        original: { bytes: original.length, mime: 'image/png', width: 3000, height: 2400 },
        delivered: expect.objectContaining({ mime: 'image/jpeg', bytes: file?.data.byteLength }),
      },
    ]);
    // The bot reads its own picture back as the JPEG that Discord holds.
    expect(chain.store.orm.select({ mime: media.mimeType }).from(media).all()).toEqual([{ mime: 'image/jpeg' }]);
    await chain.closeChain();
  },
  FIT_TEST_TIMEOUT_MS,
);

test(
  'an album whose originals pass the 25 MiB request together is fitted to one request that fits',
  async () => {
    const first = await noisePng(2400, 2000);
    const second = await noisePng(2400, 2000);
    // Each original is inside the per-file limit; together they are not inside the request.
    expect(first.length).toBeLessThan(DISCORD_MAX_UPLOAD_BYTES);
    expect(first.length + second.length).toBeGreaterThan(DISCORD_MAX_REQUEST_BYTES);
    const chain = await openChain({}, { core: { imageGeneration: await pictures([first, second]) } });
    const invocationId = await chainWithInvocation(chain);

    await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

    expect(chain.rest.sent).toHaveLength(1);
    const files = chain.rest.sent[0]?.files ?? [];
    expect(files.map((file) => file.name)).toEqual(['image-1.jpg', 'image-2.jpg']);
    const total = files.reduce((sum, file) => sum + file.data.byteLength, 0);
    expect(
      total + DISCORD_REQUEST_BASE_OVERHEAD_BYTES + files.length * DISCORD_REQUEST_FILE_OVERHEAD_BYTES,
    ).toBeLessThanOrEqual(DISCORD_MAX_REQUEST_BYTES);
    expect(requestJsonOf(chain)[0]?.compressed?.map((entry) => entry.asset_id)).toEqual(['asset-1', 'asset-2']);
    // One message, one number.
    expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n]);
    await chain.closeChain();
  },
  FIT_TEST_TIMEOUT_MS,
);

test('a picture within its budget is uploaded exactly as the library holds it', async () => {
  const small = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
  const chain = await openChain({}, { core: { imageGeneration: await pictures([small]) } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  const [file] = chain.rest.sent[0]?.files ?? [];
  expect(file).toEqual({ name: 'image-1.png', data: new Uint8Array(small), contentType: 'image/png' });
  expect(requestJsonOf(chain)[0]?.compressed).toBeUndefined();
  await chain.closeChain();
});

test(
  'transparency survives where Discord keeps it: an oversize picture with alpha becomes a WebP with alpha',
  async () => {
    const original = await noisePng(2400, 2300, { alpha: true });
    expect(original.length).toBeGreaterThan(DISCORD_MAX_UPLOAD_BYTES);
    const chain = await openChain({}, { core: { imageGeneration: await pictures([original]) } });
    const invocationId = await chainWithInvocation(chain);

    await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

    const [file] = chain.rest.sent[0]?.files ?? [];
    expect(file?.name).toBe('image-1.webp');
    expect(file?.contentType).toBe('image/webp');
    expect(file?.data.byteLength).toBeLessThanOrEqual(DISCORD_MAX_UPLOAD_BYTES);
    const delivered = sharp(file?.data ?? new Uint8Array());
    const info = await delivered.metadata();
    expect(info.format).toBe('webp');
    expect(info.hasAlpha).toBe(true);
    // The left half was fully transparent, and still is.
    const { data } = await sharp(file?.data ?? new Uint8Array())
      .ensureAlpha()
      .extract({ left: 10, top: 10, width: 4, height: 4 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
    await chain.closeChain();
  },
  FIT_TEST_TIMEOUT_MS,
);

test('kind:file over 20 MiB is still refused as before, because an original is never compressed', async () => {
  const original = await noisePng(3000, 2400);
  const chain = await openChain({}, { core: { imageGeneration: await pictures([original]) } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [sendCall({ kind: 'file', image_generation_id: GENERATION }), finish()]);

  expect(chain.rest.sent).toEqual([]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_upload_too_large' })]);
  // Refused before the claim: only the tool call is audited, no host row, no send spent, no number.
  expect(hostSendRows(chain)).toEqual([]);
  expect(sendsUsedOf(chain)).toBe(0n);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});

test(
  'send_reply validates the fitted album, so a reply that only fits once compressed is sent whole',
  async () => {
    const first = await noisePng(2400, 2000);
    const second = await noisePng(2400, 2000);
    const chain = await openChain({}, { core: { imageGeneration: await pictures([first, second]) } });
    const invocationId = await chainWithInvocation(chain);

    await chain.run(invocationId, [
      sendReplyCall({
        parts: [
          { text: 'here is the album' },
          { kind: 'image', image_generation_id: GENERATION, text: 'two pictures' },
        ],
      }),
      finish(),
    ]);

    expect(chain.rest.sent.map((request) => [request.body.content, request.files.map((file) => file.name)])).toEqual([
      ['here is the album', []],
      ['two pictures', ['image-1.jpg', 'image-2.jpg']],
    ]);
    const audit = chain.store.orm
      .select({ name: toolCalls.toolName, state: toolCalls.state, code: toolCalls.errorCode })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'send_reply'))
      .all();
    expect(audit).toEqual([{ name: 'send_reply', state: 'success', code: null }]);
    expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n, 3n]);
    await chain.closeChain();
  },
  FIT_TEST_TIMEOUT_MS,
);

test('a picture Discord cannot take as a photo is not sent to kind:file when that cannot take it either', async () => {
  const unreadable = {
    assetId: 'asset-1',
    bytes: new Uint8Array(DISCORD_MAX_UPLOAD_BYTES + 1),
    fileName: 'image-1.png',
    mime: 'image/png',
    width: 100,
    height: 100,
  };
  const chain = await openChain({}, { core: { imageGeneration: generationResolver(GENERATION, [unreadable]) } });
  const invocationId = await chainWithInvocation(chain);
  let told = '';

  await chain.run(invocationId, [
    sendCall({ kind: 'image', image_generation_id: GENERATION }),
    (context) => {
      told = JSON.stringify(context.messages.at(-1));
      return finish();
    },
  ]);

  // On Discord a photo and a file share one byte limit, so the original is over it as a file too.
  expect(told).toContain('over Discord');
  expect(told).toContain('cannot be sent as a file either');
  expect(told).not.toContain('kind:file');
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'photo_unreadable' })]);
  expect(hostSendRows(chain)).toEqual([]);
  expect(chain.rest.sent).toEqual([]);
  await chain.closeChain();
});

test('a message of more than ten attachments is refused before the claim, however small the pictures', async () => {
  const tiny = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
  const chain = await openChain(
    {},
    { core: { imageGeneration: await pictures(Array.from({ length: 11 }, () => tiny)) } },
  );
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  expect(chain.rest.sent).toEqual([]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_too_many_attachments' })]);
  expect(hostSendRows(chain)).toEqual([]);
  expect(sendsUsedOf(chain)).toBe(0n);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});
