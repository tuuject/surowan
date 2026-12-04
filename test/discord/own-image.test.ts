/**
 * The bot's own pictures, read back later. A picture the bot sent is recorded
 * with the same `<channel>:<message>:<attachment>` coordinates an inbound one
 * has, so `read_image`, a file send and the Admin panel reach it through the one
 * Discord downloader.
 */
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import { media } from '../../src/store/schema/index.ts';
import { CHANNEL_ID, closeConnectionFixtures, finish, openChain, sendCall } from './chain-fixtures.ts';
import { chainWithInvocation } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const GENERATION = '00000000-0000-4000-8000-0000000000b2';

test('a picture the bot sent is read back through the same downloader as one it was sent', async () => {
  const bytes = new Uint8Array(
    await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .png()
      .toBuffer(),
  );
  const chain = await openChain(
    {},
    {
      core: {
        imageGeneration: {
          resolve: (id: string) =>
            id === GENERATION ? [{ assetId: 'asset-1', bytes, fileName: 'image-1.png', mime: 'image/png' }] : undefined,
        },
      },
    },
  );
  const invocationId = await chainWithInvocation(chain);
  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);
  const [row] = chain.store.orm.select().from(media).all();
  if (row === undefined) {
    throw new Error('expected the sent picture to be recorded');
  }
  // Reading starts from the stored row alone: nothing the send held on to.
  chain.rest.fetched.length = 0;

  const image = await chain.media.prepareInputImage(row.id, new AbortController().signal);
  const original = await chain.media.readOriginalFile(row.id, new AbortController().signal);

  // The message is asked for again, by the coordinates the host recorded.
  expect(chain.rest.fetched).toEqual([
    { channelId: CHANNEL_ID, messageId: chain.rest.snowflakeOfSent(1) },
    { channelId: CHANNEL_ID, messageId: chain.rest.snowflakeOfSent(1) },
  ]);
  expect(chain.cdn.requests.every((request) => request.redirect === 'error')).toBe(true);
  const decoded = await sharp(Buffer.from(image.base64, 'base64')).metadata();
  expect([decoded.width, decoded.height]).toEqual([16, 12]);
  expect(image.mime).toBe('image/jpeg');
  expect(new Uint8Array(original.bytes)).toEqual(bytes);
  expect(original.mime).toBe('image/png');
  await chain.closeChain();
});
