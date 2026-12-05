/**
 * Pictures and files going out on Discord: one message per delivery with its
 * caption in `content`, one number per message, the same locked mentions as
 * every other request, and an upload refused before it reaches the wire when
 * Discord would refuse it.
 *
 * Driven through the real `send` and `send_reply` tools, the real host and the
 * real store; only the REST wire is a fake.
 */
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import type { ImOutgoingPart } from '../../src/platform/im-host/delivery.ts';
import { media, toolCalls } from '../../src/store/schema/index.ts';
import {
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  numbersOf,
  openChain,
  sendCall,
} from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget, expectLocked, toolAudit } from './send-fixtures.ts';
import {
  attachmentIdOf,
  GENERATION,
  generation,
  hostSendRows,
  pictureBytes,
  sendReplyCall,
  sendsUsedOf,
} from './send-media-fixtures.ts';

afterEach(closeConnectionFixtures);

test('a picture goes out as one message with its caption in content, one number, and a row the bot can read back', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }]) } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    sendCall({ kind: 'image', image_generation_id: GENERATION, text: 'a blue rectangle', reply_to_message_id: '1' }),
    finish(),
  ]);

  expect(chain.rest.sent).toHaveLength(1);
  const [request] = chain.rest.sent;
  expect(request?.channelId).toBe(CHANNEL_ID);
  expect(request?.body.content).toBe('a blue rectangle');
  expect(request?.files).toEqual([{ name: 'image-1.png', data: bytes, contentType: 'image/png' }]);
  // A reply pings the author it answers, and nothing else resolves from the text.
  expectLocked(request!, { replied: true });
  expect(request?.body.message_reference).toEqual({ message_id: MESSAGE_ID(1), fail_if_not_exists: false });

  // One message, one number, mapped to the Snowflake Discord assigned.
  expect(numbersOf(chain).map((row) => [row.no, row.id])).toEqual([
    [1n, BigInt(MESSAGE_ID(1))],
    [2n, BigInt(chain.rest.snowflakeOfSent(1))],
  ]);
  expect(hostSendRows(chain)).toEqual([{ kind: 'image', state: 'success', messageNo: 2n, code: null }]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'success', result: 'message_id=2' })]);

  // The picture is recorded under the message with the address `read_image` will use: the same
  // `<channel>:<message>:<attachment>` coordinates an inbound picture has.
  const rows = chain.store.orm.select().from(media).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    hostKind: 'discord',
    kind: 'photo',
    fileId: `${CHANNEL_ID}:${chain.rest.snowflakeOfSent(1)}:${attachmentIdOf(1)}`,
    fileUniqueId: `discord:${attachmentIdOf(1)}`,
    mimeType: 'image/png',
    width: 640n,
    height: 480n,
  });
  await chain.closeChain();
});

test('an album is one message with every picture attached and takes one number', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }, { bytes }, { bytes }]) } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  expect(chain.rest.sent).toHaveLength(1);
  const [request] = chain.rest.sent;
  expect(request?.files.map((file) => file.name)).toEqual(['image-1.png', 'image-2.png', 'image-3.png']);
  // No caption: Discord gets an empty content, not a placeholder.
  expect(request?.body.content).toBe('');
  expectLocked(request!);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n]);
  expect(hostSendRows(chain)).toEqual([{ kind: 'image', state: 'success', messageNo: 2n, code: null }]);
  // The first picture of the message is the one the bot's record keeps, as on Telegram.
  const rows = chain.store.orm.select().from(media).all();
  expect(rows.map((row) => row.fileId)).toEqual([
    `${CHANNEL_ID}:${chain.rest.snowflakeOfSent(1)}:${attachmentIdOf(1)}`,
  ]);
  await chain.closeChain();
});

test('a generated picture named without an extension goes out with the extension of its type', async () => {
  // The image service names an output after its model and leaves the extension off. Discord shows an
  // attachment inline only by its file name, so without one the picture arrives as a bare download.
  const png = await pictureBytes();
  const webp = new Uint8Array(await sharp(png).webp().toBuffer());
  const chain = await openChain(
    {},
    {
      core: {
        imageGeneration: generation([
          { bytes: png, fileName: 'Google: Nano Banana 2.1 输出 1' },
          { bytes: webp, fileName: 'Google: Nano Banana 2.1 输出 2', mime: 'image/webp' },
        ]),
      },
    },
  );
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    sendCall({ kind: 'image', image_generation_id: GENERATION, text: 'two pictures' }),
    sendCall({ kind: 'file', image_generation_id: GENERATION }),
    finish(),
  ]);

  expect(chain.rest.sent.map((request) => request.files.map((file) => [file.name, file.contentType]))).toEqual([
    [
      ['Google: Nano Banana 2.1 输出 1.png', 'image/png'],
      ['Google: Nano Banana 2.1 输出 2.webp', 'image/webp'],
    ],
    [
      ['Google: Nano Banana 2.1 输出 1.png', 'image/png'],
      ['Google: Nano Banana 2.1 输出 2.webp', 'image/webp'],
    ],
  ]);
  expect(hostSendRows(chain)).toEqual([
    { kind: 'image', state: 'success', messageNo: 2n, code: null },
    { kind: 'file', state: 'success', messageNo: 3n, code: null },
  ]);
  await chain.closeChain();
});

test('a file send is one message carrying its documents, and records no picture', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }, { bytes }]) } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    sendCall({ kind: 'file', image_generation_id: GENERATION, text: 'the originals' }),
    finish(),
  ]);

  expect(chain.rest.sent).toHaveLength(1);
  const [request] = chain.rest.sent;
  expect(request?.body.content).toBe('the originals');
  expect(request?.files.map((file) => [file.name, file.contentType])).toEqual([
    ['image-1.png', 'image/png'],
    ['image-2.png', 'image/png'],
  ]);
  expectLocked(request!);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n]);
  expect(hostSendRows(chain)).toEqual([{ kind: 'file', state: 'success', messageNo: 2n, code: null }]);
  expect(chain.store.orm.select().from(media).all()).toHaveLength(0);
  await chain.closeChain();
});

test('inbound and outbound messages interleave on one contiguous sequence', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }]) } });
  const invocationId = await chainWithInvocation(chain);
  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'nice' }));
  const { target } = deliveryTarget(chain);
  const outcome = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'thanks' }],
    sendId: 9n,
    signal: undefined,
  });

  expect(outcome).toMatchObject({ kind: 'delivered', messages: [{ messageId: 4n }] });
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n, 3n, 4n]);
  expect(new Set(numbersOf(chain).map((row) => row.id)).size).toBe(4);
  await chain.closeChain();
});

test('an original Discord would refuse is refused before any request is made, and never compressed', async () => {
  const small = await pictureBytes();
  const chain = await openChain(
    {},
    { core: { imageGeneration: generation([{ bytes: small }, { bytes: new Uint8Array(20 * 1024 * 1024 + 1) }]) } },
  );
  const invocationId = await chainWithInvocation(chain);

  // A file is the original: only a picture sent as an image is fitted to the limit.
  await chain.run(invocationId, [sendCall({ kind: 'file', image_generation_id: GENERATION }), finish()]);

  expect(chain.rest.sent).toEqual([]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_upload_too_large' })]);
  // Refused before the claim: no host row, no send spent, nothing took a number (only Alice's message holds one).
  expect(hostSendRows(chain)).toEqual([]);
  expect(sendsUsedOf(chain)).toBe(0n);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});

test('an upload at the limit goes out, one byte over does not, and an album is capped at ten attachments', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const deliver = (part: ImOutgoingPart) =>
    chain.host.delivery.deliver({ target, parts: [part], sendId: 1n, signal: undefined });
  const file = (bytes: number) => ({ bytes: new Uint8Array(bytes), fileName: 'f.bin' });

  const atLimit = await deliver({ kind: 'document', files: [file(20 * 1024 * 1024)] });
  const overLimit = await deliver({ kind: 'document', files: [file(20 * 1024 * 1024 + 1)] });
  const ten = await deliver({ kind: 'photo_album', pictures: Array.from({ length: 10 }, () => file(1)) });
  const eleven = await deliver({ kind: 'photo_album', pictures: Array.from({ length: 11 }, () => file(1)) });
  const none = await deliver({ kind: 'document', files: [] });

  expect(atLimit).toMatchObject({ kind: 'delivered' });
  expect(overLimit).toMatchObject({
    kind: 'rejected',
    failure: { reason: 'permanent', code: 'discord_upload_too_large', outcomeUnknown: false },
  });
  expect(ten).toMatchObject({ kind: 'delivered' });
  expect(eleven).toMatchObject({
    kind: 'rejected',
    failure: { reason: 'permanent', code: 'discord_too_many_attachments', outcomeUnknown: false },
  });
  expect(none).toMatchObject({ kind: 'rejected', failure: { reason: 'permanent', outcomeUnknown: false } });
  // Only the two accepted uploads were requested.
  expect(chain.rest.sent.map((request) => request.files.length)).toEqual([1, 10]);
  await chain.closeChain();
});

test('Discord rejecting an upload with 413 is a refusal of that request, not an unknown outcome', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }]) } });
  const invocationId = await chainWithInvocation(chain);
  const { DiscordAPIError } = await import('@discordjs/rest');
  chain.rest.failures.push(
    new DiscordAPIError(
      { message: 'Request entity too large', code: 40005 },
      40005,
      413,
      'POST',
      'https://discord.test/x',
      {},
    ),
  );

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_413' })]);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});

/** The `img_` ref the prompt shows for the picture Alice posted. */
function imageRefIn(context: { readonly messages: readonly unknown[] }): string {
  const match = /img_[0-9a-f]{32}/.exec(JSON.stringify(context.messages));
  if (match === null) {
    throw new Error('the prompt shows no image reference');
  }
  return match[0];
}

test('a reply that mixes text, a generated picture and a picture of the conversation publishes every part', async () => {
  const generated = await pictureBytes();
  const posted = new Uint8Array(
    await sharp({ create: { width: 8, height: 6, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .png()
      .toBuffer(),
  );
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes: generated }]) } });
  chain.rest.hold(CHANNEL_ID, MESSAGE_ID(1), [
    { id: attachmentIdOf(500), filename: 'cat.png', bytes: posted, contentType: 'image/png', width: 8, height: 6 },
  ]);
  const received = new Date();
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      content: 'make it blue',
      timestamp: received,
      attachments: [
        {
          id: attachmentIdOf(500),
          filename: 'cat.png',
          contentType: 'image/png',
          size: posted.byteLength,
          width: 8,
          height: 6,
        },
      ],
    }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }

  await chain.run(invocationId, [
    (context: { readonly messages: readonly unknown[] }) =>
      sendReplyCall({
        reply_to_message_id: '1',
        parts: [
          { text: 'here you go' },
          { kind: 'image', image_generation_id: GENERATION, text: 'blue' },
          { kind: 'file', image_ref: imageRefIn(context), text: 'and your original' },
        ],
      }),
    finish(),
  ] as never);

  // Three parts, three messages, in order; only the first answers Alice.
  expect(chain.rest.sent.map((request) => [request.body.content, request.files.map((file) => file.name)])).toEqual([
    ['here you go', []],
    ['blue', ['image-1.png']],
    // The picture goes back under the name its sender gave it.
    ['and your original', ['cat.png']],
  ]);
  expectLocked(chain.rest.sent[0]!, { replied: true });
  expectLocked(chain.rest.sent[1]!);
  expectLocked(chain.rest.sent[2]!);
  // The original of Alice's picture travelled through the real downloader and the fake CDN.
  expect(new Uint8Array(chain.rest.sent[2]?.files[0]?.data ?? [])).toEqual(posted);
  expect(chain.rest.fetched).toEqual([{ channelId: CHANNEL_ID, messageId: MESSAGE_ID(1) }]);

  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n, 3n, 4n]);
  expect(hostSendRows(chain)).toEqual([
    { kind: 'text', state: 'success', messageNo: 2n, code: null },
    { kind: 'image', state: 'success', messageNo: 3n, code: null },
    { kind: 'file', state: 'success', messageNo: 4n, code: null },
  ]);
  const calls = chain.store.orm
    .select({ name: toolCalls.toolName, state: toolCalls.state, result: toolCalls.resultText })
    .from(toolCalls)
    .orderBy(toolCalls.id)
    .all();
  expect(calls.map((call) => [call.name, call.state])).toEqual([
    ['send_reply', 'success'],
    ['send', 'success'],
    ['send', 'success'],
    ['send', 'success'],
  ]);
  await chain.closeChain();
});
