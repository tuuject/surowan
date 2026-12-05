/**
 * What Discord refuses about an upload before any request is made, and what
 * becomes of an accepted answer that is only partly readable: the limit of the
 * whole request (the files of one message share it), the same checks run for
 * every part of a `send_reply` before its first part is published, and an album
 * whose first attachment Discord's answer does not describe.
 *
 * Driven through the real `send` and `send_reply` tools, the real host and the
 * real store; only the REST wire is a fake.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import type { ImOutgoingPart } from '../../src/platform/im-host/delivery.ts';
import { media, toolCalls } from '../../src/store/schema/index.ts';
import { closeConnectionFixtures, finish, numbersOf, openChain, sendCall } from './chain-fixtures.ts';
import {
  attachmentIdOf,
  generation,
  GENERATION,
  hostSendRows,
  pictureBytes,
  sendReplyCall,
  sendsUsedOf,
} from './send-media-fixtures.ts';
import { pictureRef } from '../fixtures/generated-pictures.ts';
import { chainWithInvocation, deliveryTarget, toolAudit } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const MIB = 1024 * 1024;
/** What each request carried, by name: a failing comparison must never print the bytes themselves. */
const sentNames = (chain: Awaited<ReturnType<typeof openChain>>) =>
  chain.rest.sent.map((request) => request.files.map((file) => file.name));

test('a message whose files together pass the 25 MiB request limit is refused before any request, as one refusal', async () => {
  const chain = await openChain(
    {},
    {
      core: {
        imageGeneration: generation([{ bytes: new Uint8Array(15 * MIB) }, { bytes: new Uint8Array(15 * MIB) }]),
      },
    },
  );
  const invocationId = await chainWithInvocation(chain);

  // Files are originals, which are never compressed to fit the request (a picture
  // sent as an image is: see send-media-fit.test.ts).
  await chain.run(invocationId, [sendCall({ kind: 'file', image_generation_id: GENERATION }), finish()]);

  // Each file is inside the 20 MiB limit; the request they make together is not.
  expect(sentNames(chain)).toEqual([]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_request_too_large' })]);
  // Refused before the claim, like a picture refusal: no host row and no send spent.
  expect(hostSendRows(chain)).toEqual([]);
  expect(sendsUsedOf(chain)).toBe(0n);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});

test('the request limit leaves room for the multipart envelope, and one message stays one message and one number', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const deliver = (part: ImOutgoingPart) =>
    chain.host.delivery.deliver({ target, parts: [part], sendId: 1n, signal: undefined });
  const file = (bytes: number, fileName = 'f.bin') => ({ bytes: new Uint8Array(bytes), fileName });

  const inside = await deliver({ kind: 'document', files: [file(12 * MIB, 'a.bin'), file(12 * MIB, 'b.bin')] });
  // Exactly 25 MiB of file bytes leaves nothing for the JSON part and the part headers.
  const exact = await deliver({ kind: 'document', files: [file(15 * MIB, 'a.bin'), file(10 * MIB, 'b.bin')] });
  const over = await deliver({ kind: 'photo_album', pictures: [file(13 * MIB, 'a.png'), file(13 * MIB, 'b.png')] });

  expect(inside).toMatchObject({ kind: 'delivered', messages: [{ messageId: 2n }] });
  expect(exact).toMatchObject({
    kind: 'rejected',
    failure: { reason: 'permanent', code: 'discord_request_too_large', outcomeUnknown: false },
  });
  expect(over).toMatchObject({
    kind: 'rejected',
    failure: { reason: 'permanent', code: 'discord_request_too_large', outcomeUnknown: false },
  });
  expect(chain.rest.sent.map((request) => request.files.length)).toEqual([2]);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n]);
  await chain.closeChain();
});

test('send_reply refuses a later part Discord would refuse before any earlier part is published', async () => {
  const chain = await openChain(
    {},
    {
      core: {
        imageGeneration: generation([{ bytes: new Uint8Array(15 * MIB) }, { bytes: new Uint8Array(15 * MIB) }]),
      },
    },
  );
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    sendReplyCall({
      parts: [{ text: 'here are the files' }, { kind: 'file', image_generation_id: GENERATION, text: 'two originals' }],
    }),
    finish(),
  ]);

  expect(sentNames(chain)).toEqual([]);
  const audit = chain.store.orm
    .select({ name: toolCalls.toolName, state: toolCalls.state, code: toolCalls.errorCode })
    .from(toolCalls)
    .where(eq(toolCalls.toolName, 'send_reply'))
    .all();
  expect(audit).toEqual([{ name: 'send_reply', state: 'error', code: 'discord_request_too_large' }]);
  // Nothing was published and nothing took a number.
  expect(hostSendRows(chain)).toEqual([]);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n]);
  await chain.closeChain();
});

test('send_reply checks a file part against the same per-file limit, and a part that is fine is not held back', async () => {
  const chain = await openChain(
    {},
    {
      core: { imageGeneration: generation([{ bytes: new Uint8Array(20 * MIB + 1) }]) },
    },
  );
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    sendReplyCall({ parts: [{ text: 'the original' }, { kind: 'file', image_generation_id: GENERATION }] }),
    finish(),
  ]);

  expect(sentNames(chain)).toEqual([]);
  expect(
    chain.store.orm
      .select({ code: toolCalls.errorCode })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'send_reply'))
      .all(),
  ).toEqual([{ code: 'discord_upload_too_large' }]);
  await chain.closeChain();
});

test('send_reply validates the pictures that would actually go out, not those a ledger says were already delivered', async () => {
  const small = await pictureBytes();
  let outputs = [{ bytes: small }];
  const chain = await openChain(
    {},
    {
      core: {
        imageGeneration: {
          resolve: (generationId: string) =>
            generationId === GENERATION
              ? outputs.map((picture, index) =>
                  pictureRef({
                    assetId: `asset-${index + 1}`,
                    bytes: picture.bytes,
                    fileName: `image-${index + 1}.png`,
                    mime: 'image/png',
                    width: 16,
                    height: 12,
                  }),
                )
              : undefined,
        },
      },
    },
  );
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    // The first output goes out alone; the generation then finishes a second, large one.
    sendCall({ kind: 'image', image_generation_id: GENERATION }),
    () => {
      outputs = [{ bytes: new Uint8Array(15 * MIB) }, { bytes: new Uint8Array(15 * MIB) }];
      return sendReplyCall({
        parts: [{ text: 'and the rest' }, { kind: 'image', image_generation_id: GENERATION }],
      });
    },
    finish(),
  ] as never);

  // Together the two outputs would pass the request limit, but asset-1 was delivered: only asset-2 goes.
  expect(chain.rest.sent.map((request) => [request.body.content, request.files.map((file) => file.name)])).toEqual([
    ['', ['image-1.png']],
    ['and the rest', []],
    ['', ['image-2.png']],
  ]);
  await chain.closeChain();
});

test('an accepted album whose first attachment cannot be read is still one numbered message, with no picture recorded', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }, { bytes }, { bytes }]) } });
  const invocationId = await chainWithInvocation(chain);
  // Discord answers, but the entry for the first file is not one the host can read.
  chain.rest.shapeCreatedAttachments = (attachments) => [null, ...attachments.slice(1)];

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  expect(chain.rest.sent).toHaveLength(1);
  expect(numbersOf(chain).map((row) => row.no)).toEqual([1n, 2n]);
  expect(hostSendRows(chain)).toEqual([{ kind: 'image', state: 'success', messageNo: 2n, code: null }]);
  // The second attachment is not the first upload: nothing is recorded under the first one's type.
  expect(chain.store.orm.select().from(media).all()).toEqual([]);
  await chain.closeChain();
});

test('an album whose first attachment is readable keeps it, with the type Discord reported or else the upload’s own', async () => {
  const bytes = await pictureBytes();
  const chain = await openChain({}, { core: { imageGeneration: generation([{ bytes }, { bytes }]) } });
  const invocationId = await chainWithInvocation(chain);
  chain.rest.shapeCreatedAttachments = (attachments) =>
    attachments.map((attachment) => ({ ...attachment, contentType: null }));

  await chain.run(invocationId, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);

  const rows = chain.store.orm.select().from(media).all();
  expect(rows.map((row) => [row.fileUniqueId, row.mimeType])).toEqual([[`discord:${attachmentIdOf(1)}`, 'image/png']]);
  await chain.closeChain();
});
