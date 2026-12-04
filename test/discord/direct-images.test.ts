/**
 * The pictures of a batch, attached to the model's input. On Discord a picture
 * can be gone by the time the batch is loaded (its message was deleted, or the
 * attachment removed), and that must cost the model one picture, not the batch.
 *
 * The whole chain is real (store, ingestion edge, media service, downloader,
 * runtime); only Discord's two wires and the model are fake.
 */
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import { invocations } from '../../src/store/schema/index.ts';
import {
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  openChain,
  sendCall,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const FIRST = '1300000000000000771';
const SECOND = '1300000000000000772';
const THIRD = '1300000000000000773';

const png = async (red: number): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp({ create: { width: 8, height: 6, channels: 3, background: { r: red, g: 30, b: 30 } } })
      .png()
      .toBuffer(),
  );

interface ModelInput {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

/** What the model was handed in its newest user message, block by block. */
function newestUserBlocks(context: ModelInput): readonly { readonly type: string; readonly text?: string }[] {
  const newest = [...context.messages].reverse().find((message) => message.role === 'user');
  return Array.isArray(newest?.content) ? (newest.content as { type: string; text?: string }[]) : [];
}

/** Alice posts one picture per message, all in one batch. */
async function postPictures(
  chain: Awaited<ReturnType<typeof openChain>>,
  pictures: readonly { readonly id: string; readonly kept: boolean; readonly red: number }[],
) {
  const received = new Date();
  for (const [index, picture] of pictures.entries()) {
    const messageId = MESSAGE_ID(index + 1);
    const bytes = await png(picture.red);
    if (picture.kept) {
      chain.rest.hold(CHANNEL_ID, messageId, [
        { id: picture.id, filename: `p${index}.png`, bytes, contentType: 'image/png', width: 8, height: 6 },
      ]);
    }
    await chain.create(
      discordMessage({
        id: messageId,
        content: `picture ${index + 1}`,
        timestamp: received,
        attachments: [
          {
            id: picture.id,
            filename: `p${index}.png`,
            contentType: 'image/png',
            size: bytes.byteLength,
            width: 8,
            height: 6,
          },
        ],
      }),
    );
  }
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  return invocationId;
}

test('a picture that disappeared costs the model that picture, not the batch, and the labels do not shift', async () => {
  const chain = await openChain({}, { directImages: true });
  const invocationId = await postPictures(chain, [
    { id: FIRST, kept: false, red: 200 },
    { id: SECOND, kept: true, red: 10 },
    { id: THIRD, kept: true, red: 120 },
  ]);
  let blocks: ReturnType<typeof newestUserBlocks> = [];

  const outcome = await chain.run(invocationId, [
    (context: ModelInput) => {
      blocks = newestUserBlocks(context);
      return sendCall({ text: 'seen' });
    },
    finish(),
  ] as never);

  // The invocation ran to its end instead of dying while the batch was loaded.
  expect(outcome).toEqual({ state: 'completed', reason: 'completed' });
  const [row] = chain.store.orm.select().from(invocations).all();
  expect(row?.completionReason).not.toBe('invocation_error');
  expect(row?.errorCode ?? null).toBeNull();
  // The text of the batch names all three pictures in order.
  const text = blocks[0]?.text ?? '';
  expect(text).toContain('picture 1');
  expect(text.indexOf('figure_1')).toBeLessThan(text.indexOf('figure_2'));
  expect(text.indexOf('figure_2')).toBeLessThan(text.indexOf('figure_3'));
  // The attachments follow in figure order: the one that is gone is marked in its own place, so
  // figure_2 and figure_3 are still the second and third things the model reads.
  expect(blocks.slice(1).map((block) => block.type)).toEqual(['text', 'image', 'image']);
  expect(blocks[1]?.text).toMatch(/figure_1/);
  expect(blocks[1]?.text).toMatch(/no longer available/);
  // Only the pictures that exist were fetched from the CDN.
  expect(chain.cdn.requests).toHaveLength(2);
  await chain.closeChain();
});

test('every picture of the batch gone leaves a batch of text and markers, still a finished invocation', async () => {
  const chain = await openChain({}, { directImages: true });
  const invocationId = await postPictures(chain, [{ id: FIRST, kept: false, red: 200 }]);
  let blocks: ReturnType<typeof newestUserBlocks> = [];

  const outcome = await chain.run(invocationId, [
    (context: ModelInput) => {
      blocks = newestUserBlocks(context);
      return sendCall({ text: 'seen' });
    },
    finish(),
  ] as never);

  expect(outcome).toEqual({ state: 'completed', reason: 'completed' });
  expect(blocks.map((block) => block.type)).toEqual(['text', 'text']);
  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('a picture that fails for any other reason still fails the load, as before', async () => {
  const chain = await openChain({}, { directImages: true });
  const invocationId = await postPictures(chain, [{ id: FIRST, kept: true, red: 200 }]);
  // Discord is unreachable: that is a failure, not a picture that is gone.
  chain.rest.fetchFailures.push(new Error('Discord is unreachable'));

  const outcome = await chain
    .run(invocationId, [sendCall({ text: 'seen' }), finish()])
    .catch((error: unknown) => error);

  expect(outcome).toBeInstanceOf(Error);
  await chain.closeChain();
});
