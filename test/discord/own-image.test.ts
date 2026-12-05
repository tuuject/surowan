/**
 * The bot's own pictures, read back later. A picture the bot sent is recorded
 * with the same `<channel>:<message>:<attachment>` coordinates an inbound one
 * has, so `read_image`, a file send and the Admin panel reach it through the one
 * Discord downloader.
 */
import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import { dailyUsage, mediaAnalyses, modelCalls, toolCalls } from '../../src/store/schema/index.ts';
import { media } from '../../src/store/schema/index.ts';
import {
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  openChain,
  sendCall,
} from './chain-fixtures.ts';
import { callCapability } from './plugin-fixtures.ts';
import { generationResolver } from '../fixtures/generated-pictures.ts';
import { chainWithInvocation, settleInvocation } from './send-fixtures.ts';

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
        imageGeneration: generationResolver(GENERATION, [
          { assetId: 'asset-1', bytes, fileName: 'image-1.png', mime: 'image/png', width: 16, height: 12 },
        ]),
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

/** The `img_` ref the prompt shows for the one picture in the conversation. */
function imageRefIn(context: { readonly messages: readonly unknown[] }): string {
  const match = /img_[0-9a-f]{32}/.exec(JSON.stringify(context.messages));
  if (match === null) {
    throw new Error('the prompt shows no image reference');
  }
  return match[0];
}

test('the model reads the bot’s own picture with read_image through execute, and the vision call is audited', async () => {
  const bytes = new Uint8Array(
    await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .png()
      .toBuffer(),
  );
  const chain = await openChain(
    {},
    {
      readImage: true,
      core: {
        imageGeneration: generationResolver(GENERATION, [
          { assetId: 'asset-1', bytes, fileName: 'image-1.png', mime: 'image/png', width: 16, height: 12 },
        ]),
      },
    },
  );
  const first = await chainWithInvocation(chain);
  await chain.run(first, [sendCall({ kind: 'image', image_generation_id: GENERATION }), finish()]);
  settleInvocation(chain, first);
  // A later question: the picture is in the history the next invocation shows, under an img_ ref.
  const asked = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'what did you draw?', timestamp: asked }));
  const [second] = chain.due(asked);
  if (second === undefined) {
    throw new Error('expected a second invocation');
  }
  chain.rest.fetched.length = 0;
  let visionSaw: unknown;

  const outcome = await chain.run(second, [
    ((context: { readonly messages: readonly unknown[] }) =>
      callCapability('read_image', { image_ref: imageRefIn(context) })) as never,
    // The vision model: the same fake provider answers the analysis the capability asks for.
    ((context: { readonly messages: readonly { readonly content: unknown }[] }) => {
      visionSaw = context.messages.at(-1)?.content;
      return fauxAssistantMessage('A small blue rectangle.');
    }) as never,
    sendCall({ text: 'a blue rectangle' }),
    finish(),
  ] as never);

  expect(outcome).toEqual({ state: 'completed', reason: 'completed' });
  // The vision model was handed a picture it could read: the bot's own, fetched back by its coordinates.
  expect(JSON.stringify(visionSaw)).toContain('"type":"image"');
  expect(chain.rest.fetched).toEqual([{ channelId: CHANNEL_ID, messageId: chain.rest.snowflakeOfSent(1) }]);
  expect(chain.cdn.requests.every((request) => request.redirect === 'error')).toBe(true);
  // The capability call, the analysis it produced and the model call behind it are all on the record.
  const calls = chain.store.orm
    .select({
      name: toolCalls.toolName,
      state: toolCalls.state,
      code: toolCalls.errorCode,
      result: toolCalls.resultText,
    })
    .from(toolCalls)
    .where(eq(toolCalls.invocationId, second))
    .orderBy(toolCalls.id)
    .all();
  expect(calls.map((call) => [call.name, call.state])).toEqual([
    ['execute', 'success'],
    ['read_image', 'success'],
    ['send', 'success'],
  ]);
  expect(calls[1]?.result).toContain('A small blue rectangle.');
  expect(chain.store.orm.select().from(mediaAnalyses).all()).toEqual([
    expect.objectContaining({ kind: 'image', state: 'success', description: 'A small blue rectangle.' }),
  ]);
  expect(
    chain.store.orm
      .select({ role: modelCalls.role, state: modelCalls.state })
      .from(modelCalls)
      .where(eq(modelCalls.role, 'vision_chat'))
      .all(),
  ).toEqual([{ role: 'vision_chat', state: 'success' }]);
  // Its spend lands on Discord's ledger, under the channel, not on another host's.
  const usage = chain.store.orm
    .select({ scope: dailyUsage.scope, resource: dailyUsage.resource })
    .from(dailyUsage)
    .all();
  expect(usage).toContainEqual({ scope: 'discord', resource: CHANNEL_ID });
  await chain.closeChain();
});
