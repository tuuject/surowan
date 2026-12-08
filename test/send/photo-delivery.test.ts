/**
 * How a Telegram picture delivery behaves around its edges: what a refusal tells
 * the model to do next, what a cancelled run leaves behind, what the send keeps
 * between its steps, and which files of a generation it really reads.
 *
 * Driven through the real `send` / `send_reply` tools, the real Telegram host and
 * the real store; only the Telegram transport is a double that keeps the bytes it
 * was asked to upload.
 */
import { describe, expect, test } from 'vitest';
import {
  loadPictureBytes,
  planPictures,
  releasePictures,
  retainedPictureBytes,
} from '../../src/capabilities/send/photos.ts';
import { resolveConversationPolicy } from '../../src/platform/im-host/policy.ts';
import { FIT_TEST_TIMEOUT_MS, noisePng, solidPng } from '../fixtures/big-images.ts';
import { pictureRef } from '../fixtures/generated-pictures.ts';
import { sendAudit, sendsUsed, toolAudit } from './fixtures.ts';
import {
  GENERATION,
  open,
  type Picture,
  picture,
  recordingTransport,
  store,
  TELEGRAM_PHOTO_BYTES,
} from './photo-fit-fixtures.ts';

const MB = 1_000_000;
const FIRST_GENERATION = '00000000-0000-4000-8000-0000000000b1';
const SECOND_GENERATION = '00000000-0000-4000-8000-0000000000b2';

describe('what a refusal tells the model to do', () => {
  test('a picture whose original fits the file limit is pointed at kind:file', async () => {
    const strip = await picture('strip', await solidPng(4200, 100));
    const { send } = await open([strip], recordingTransport().transport);

    await expect(send.execute('image-1', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
      /kind:file sends the original as it is/,
    );
  });

  test('a picture whose original is over the file limit as well is not pointed at kind:file', async () => {
    const huge: Picture = {
      assetId: 'huge',
      bytes: new Uint8Array(50 * MB + 1),
      fileName: 'huge.png',
      mime: 'image/png',
      width: 100,
      height: 100,
    };
    const { send } = await open([huge], recordingTransport().transport);

    const refusal = await send.execute('image-1', { kind: 'image', image_generation_id: GENERATION }).then(
      () => '',
      (error: Error) => error.message,
    );

    expect(refusal).toMatch(/over Telegram's file limits as well/);
    expect(refusal).not.toContain('kind:file');
    expect(toolAudit(store())).toEqual([{ tool_call_id: 'image-1', state: 'error', error_code: 'photo_unreadable' }]);
    expect(sendAudit(store())).toEqual([]);
  });
});

describe('a run that is cancelled while pictures are being fitted', () => {
  test(
    'a send reports aborted, claims nothing and keeps nothing',
    async () => {
      const big = await picture('big', await noisePng(3000, 2400));
      const telegram = recordingTransport();
      const { send, environment, invocationId } = await open([big], telegram.transport);
      const controller = new AbortController();

      const attempt = send.execute('image-1', { kind: 'image', image_generation_id: GENERATION }, controller.signal);
      // The fit is a few encodes of a 7 million pixel picture: this lands inside it.
      setTimeout(() => controller.abort(), 30);

      await expect(attempt).rejects.toThrow(/aborted/);
      expect(toolAudit(store())).toEqual([{ tool_call_id: 'image-1', state: 'error', error_code: 'aborted' }]);
      expect(sendAudit(store())).toEqual([]);
      expect(sendsUsed(store(), invocationId)).toBe(0n);
      expect(telegram.photos).toHaveLength(0);
      expect(retainedPictureBytes(environment)).toBe(0);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  test(
    'a send_reply stops between its parts instead of fitting the rest',
    async () => {
      const first = await picture('first', await noisePng(3000, 2400));
      const second = await picture('second', await noisePng(3000, 2400));
      const telegram = recordingTransport();
      const { sendReply, environment } = await open([], telegram.transport, {
        imageGeneration: {
          resolve: (generationId) =>
            generationId === FIRST_GENERATION || generationId === SECOND_GENERATION
              ? [pictureRef(generationId === FIRST_GENERATION ? first : second)]
              : undefined,
        },
      });
      const controller = new AbortController();

      const attempt = sendReply.execute(
        'reply-1',
        {
          parts: [
            { kind: 'image', image_generation_id: FIRST_GENERATION },
            { kind: 'image', image_generation_id: SECOND_GENERATION },
          ],
        },
        controller.signal,
      );
      setTimeout(() => controller.abort(), 30);

      await expect(attempt).rejects.toThrow(/Nothing was sent/);
      expect(toolAudit(store()).map((row) => row.error_code)).toEqual(['aborted']);
      expect(sendAudit(store())).toEqual([]);
      expect(telegram.photos).toHaveLength(0);
      expect(retainedPictureBytes(environment)).toBe(0);
    },
    FIT_TEST_TIMEOUT_MS,
  );
});

describe('what a send keeps between its steps', () => {
  test(
    'nothing is left once a send is claimed, or a send_reply is done, or a refusal is final',
    async () => {
      const first = await picture('first', await noisePng(2000, 1700));
      const second = await picture('second', await noisePng(2000, 1700));
      expect(first.bytes.byteLength).toBeGreaterThan(TELEGRAM_PHOTO_BYTES);
      const telegram = recordingTransport();
      const { send, sendReply, environment } = await open([], telegram.transport, {
        imageGeneration: {
          resolve: (generationId) =>
            generationId === FIRST_GENERATION || generationId === SECOND_GENERATION
              ? [pictureRef(generationId === FIRST_GENERATION ? first : second)]
              : undefined,
        },
      });

      await send.execute('photo', { kind: 'image', image_generation_id: FIRST_GENERATION });
      expect(retainedPictureBytes(environment)).toBe(0);

      await sendReply.execute('reply', {
        parts: [{ text: 'and another' }, { kind: 'image', image_generation_id: SECOND_GENERATION }],
      });
      expect(retainedPictureBytes(environment)).toBe(0);
      expect(telegram.photos).toHaveLength(2);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  test(
    'a send held back by the barrier keeps its fit for the retry, and drops it once the retry is claimed',
    async () => {
      const big = await picture('big', await noisePng(2000, 1700));
      const telegram = recordingTransport();
      let held = true;
      const { send, environment } = await open([big], telegram.transport, { holdForNewMessages: () => held });

      await expect(send.execute('first', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
        /new messages arrived/,
      );
      expect(retainedPictureBytes(environment)).toBeGreaterThan(0);
      expect(retainedPictureBytes(environment)).toBeLessThanOrEqual(TELEGRAM_PHOTO_BYTES);

      held = false;
      await send.execute('second', { kind: 'image', image_generation_id: GENERATION });
      expect(retainedPictureBytes(environment)).toBe(0);
      expect(telegram.photos).toHaveLength(1);
    },
    FIT_TEST_TIMEOUT_MS,
  );

  test('a refusal from the host is final: its pictures are dropped', async () => {
    const original: Picture = {
      assetId: 'raw',
      bytes: new Uint8Array(50 * MB + 1),
      fileName: 'raw.png',
      mime: 'image/png',
    };
    const { send, environment } = await open([original], recordingTransport().transport);

    await expect(send.execute('file-1', { kind: 'file', image_generation_id: GENERATION })).rejects.toThrow();

    expect(retainedPictureBytes(environment)).toBe(0);
  });

  test('the memo never holds more than its bound: the oldest unused entries are forgotten first', async () => {
    const { environment } = await open([], recordingTransport().transport);
    const hundredMiB = 100 * 1024 * 1024;
    const refs = ['a', 'b', 'c', 'd'].map((assetId) =>
      pictureRef({ assetId, bytes: new Uint8Array(hundredMiB), fileName: `${assetId}.png`, mime: 'image/png' }),
    );

    for (const ref of refs) {
      loadPictureBytes(environment, ref);
    }

    expect(retainedPictureBytes(environment)).toBeLessThanOrEqual(256 * 1024 * 1024);
    expect(retainedPictureBytes(environment)).toBe(2 * hundredMiB);
    releasePictures(environment);
    expect(retainedPictureBytes(environment)).toBe(0);
  });
});

describe('which files of a generation a send reads', () => {
  const small = async (name: string) => picture(name, await solidPng(64, 48));

  /** A generation whose outputs can grow, the way a late-finishing second output does. */
  function growing(all: readonly Picture[]) {
    const reads: string[] = [];
    let visible = 1;
    return {
      reads,
      reveal: (count: number) => {
        visible = count;
      },
      resolver: {
        resolve: (generationId: string) =>
          generationId === GENERATION
            ? all.slice(0, visible).map((stub) => pictureRef({ ...stub, onRead: (assetId) => reads.push(assetId) }))
            : undefined,
      },
    };
  }

  test('a replay of what was already delivered reads nothing, and a later output reads only itself', async () => {
    const [a, b, c] = [await small('a'), await small('b'), await small('c')] as [Picture, Picture, Picture];
    const generation = growing([a, b, c]);
    const { send } = await open([], recordingTransport().transport, { imageGeneration: generation.resolver });

    await send.execute('first', { kind: 'image', image_generation_id: GENERATION });
    expect(generation.reads).toEqual(['a']);

    // Nothing new: the ledger answers, and no file is opened to learn that.
    generation.reads.length = 0;
    await send.execute('replay', { kind: 'image', image_generation_id: GENERATION });
    expect(generation.reads).toEqual([]);

    // Two more outputs arrive: only they are read, the delivered one never again.
    generation.reveal(3);
    await send.execute('rest', { kind: 'image', image_generation_id: GENERATION });
    expect(generation.reads).toEqual(['b', 'c']);
  });

  test('a send_reply reads each picture once for its pre-check and its delivery together', async () => {
    const [a, b] = [await small('a'), await small('b')] as [Picture, Picture];
    const generation = growing([a, b]);
    generation.reveal(2);
    const { sendReply } = await open([], recordingTransport().transport, { imageGeneration: generation.resolver });

    await sendReply.execute('reply', {
      parts: [{ text: 'here are two' }, { kind: 'image', image_generation_id: GENERATION }],
    });

    expect(generation.reads.sort()).toEqual(['a', 'b']);
  });

  test('a file send reads the originals once, however many times they are looked at', async () => {
    const [a, b] = [await small('a'), await small('b')] as [Picture, Picture];
    const generation = growing([a, b]);
    generation.reveal(2);
    const telegram = recordingTransport();
    const { sendReply } = await open([], telegram.transport, { imageGeneration: generation.resolver });

    await sendReply.execute('reply', {
      parts: [{ text: 'the originals' }, { kind: 'file', image_generation_id: GENERATION }],
    });

    expect(generation.reads.sort()).toEqual(['a', 'b']);
    expect(telegram.documents[0]?.map((file) => file.fileName)).toEqual(['a.png', 'b.png']);
  });

  test('an output whose file is gone fails the delivery instead of shrinking it', async () => {
    const [a, b] = [await small('a'), await small('b')] as [Picture, Picture];
    const telegram = recordingTransport();
    const { send } = await open([], telegram.transport, {
      imageGeneration: {
        resolve: (generationId) =>
          generationId === GENERATION
            ? [
                pictureRef(a),
                pictureRef({
                  ...b,
                  onRead: () => {
                    throw new Error('ENOENT');
                  },
                }),
              ]
            : undefined,
      },
    });

    await expect(send.execute('image-1', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
      /generated output files could not be read/,
    );

    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'image-1', state: 'error', error_code: 'image_generation_unavailable' },
    ]);
    expect(sendAudit(store())).toEqual([]);
    expect(telegram.photos).toHaveLength(0);
    expect(telegram.albums).toHaveLength(0);
  });

  test('a foreign generation is still refused as not authorized, without opening a file', async () => {
    const [a] = [await small('a')] as [Picture];
    const generation = growing([a]);
    const { send } = await open([], recordingTransport().transport, { imageGeneration: generation.resolver });

    await expect(
      send.execute('image-1', { kind: 'image', image_generation_id: '00000000-0000-4000-8000-0000000000ff' }),
    ).rejects.toThrow(/does not name a finished generation of this conversation/);

    expect(generation.reads).toEqual([]);
  });
});

describe('the planner on a host that takes any picture', () => {
  test('a policy without a photo budget plans the pictures as they are', async () => {
    const { environment } = await open([], recordingTransport().transport);
    const policy = {
      ...resolveConversationPolicy({
        host: 'telegram',
        scope: 'private',
        sendRate: { sendsPerWindow: 1, windowSeconds: 1 },
      }).delivery,
      photoBudget: null,
    };
    const bytes = new Uint8Array(30 * MB);
    const plan = planPictures(
      environment,
      policy,
      [pictureRef({ assetId: 'x', bytes, fileName: 'x.png', mime: 'image/png', width: 20_000, height: 5 })],
      { signal: undefined, deadline: null },
    );

    expect(plan.kind).toBe('ready');
    expect(plan.kind === 'ready' && plan.fitted.kind === 'fitted' ? plan.fitted.pictures[0]?.bytes : null).toBe(bytes);
  });
});
