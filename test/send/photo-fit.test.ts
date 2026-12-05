/**
 * Generated pictures sent as Telegram photos are fitted to what `sendPhoto`
 * takes (10 MB, width + height <= 10000, aspect ratio <= 20) before anything is
 * requested, while the library original stays untouched and `kind:file` still
 * delivers it. Originals over the 50 MB document limit are refused up front.
 *
 * Driven through the real `send` / `send_reply` tools, the real Telegram host
 * and the real store; only the Telegram transport is a double that keeps the
 * bytes it was asked to upload.
 */
import sharp from 'sharp';
import { afterEach, describe, expect, test } from 'vitest';
import type { TelegramTransport } from '../../src/adapters/local-monolith/telegram/host.ts';
import { createSendTools } from '../../src/capabilities/send/index.ts';
import type { SendToolEnvironment } from '../../src/capabilities/send/support.ts';
import { headerOnlyPng, noisePng, solidPng } from '../fixtures/big-images.ts';
import { invocationCapabilities, testSendToolEnv } from '../helpers.ts';
import { conversationContext, type Fixture, sendAudit, setup, toolAudit } from './fixtures.ts';

type Upload = { readonly bytes: Uint8Array; readonly fileName: string };

/** A Telegram that accepts everything and remembers what it was handed. */
function recordingTransport() {
  const photos: Upload[] = [];
  const albums: Upload[][] = [];
  const documents: Upload[][] = [];
  let ids = 700;
  const reply = (photo: boolean) => ({
    message_id: ids++,
    date: 1_700_000_100,
    chat: { id: 123456789 },
    ...(photo ? { photo: [{ file_id: 'f1', file_unique_id: 'fu1', width: 100, height: 100 }] } : {}),
  });
  const transport: TelegramTransport = {
    sendMessage: async () => reply(false),
    sendSticker: async () => reply(false),
    sendGeneratedPhoto: async (_chatId, bytes, fileName) => {
      photos.push({ bytes, fileName });
      return reply(true);
    },
    sendGeneratedPhotoGroup: async (_chatId, pictures) => {
      albums.push(pictures.map((picture) => ({ bytes: picture.bytes, fileName: picture.fileName })));
      return pictures.map(() => reply(true));
    },
    sendDocuments: async (_chatId, files) => {
      documents.push(files.map((file) => ({ bytes: file.bytes, fileName: file.fileName })));
      return files.map(() => reply(false));
    },
  };
  return { transport, photos, albums, documents };
}

type Picture = {
  readonly assetId: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
};

function generationOf(pictures: readonly Picture[]): NonNullable<SendToolEnvironment['imageGeneration']> {
  return { resolve: (generationId) => (generationId === GENERATION ? pictures : undefined) };
}

const GENERATION = '00000000-0000-4000-8000-0000000000a1';

async function picture(name: string, bytes: Buffer): Promise<Picture> {
  const { width, height, format } = await sharp(bytes).metadata();
  return {
    assetId: name,
    bytes,
    fileName: `${name}.${format === 'jpeg' ? 'jpg' : format}`,
    mime: `image/${format}`,
    width: width ?? 0,
    height: height ?? 0,
  };
}

let fixture: Fixture | undefined;

afterEach(() => {
  fixture?.close();
  fixture = undefined;
});

async function open(
  pictures: readonly Picture[],
  transport: TelegramTransport,
): Promise<ReturnType<typeof createSendTools>> {
  const opened = await setup();
  fixture = opened;
  const context = await conversationContext(opened, 1, 10, new Date('2026-08-15T00:00:00.000Z'));
  const capabilities = invocationCapabilities(opened.store, opened.config, context.header);
  return createSendTools({
    store: opened.store,
    ...testSendToolEnv(transport, context),
    context,
    capabilities,
    sendRateLimit: { sendsPerWindow: 20, windowSeconds: 300 },
    maxTextLength: undefined,
    disallowBlankLines: false,
    deadline: Date.now() + 120_000,
    bot: { id: 999n, displayName: 'Surowan', username: 'surowan' },
    imageGeneration: generationOf(pictures),
  });
}

const TELEGRAM_PHOTO_BYTES = 10_000_000;

const store = (): Fixture['store'] => {
  if (fixture === undefined) {
    throw new Error('the fixture is not open');
  }
  return fixture.store;
};

const compressedOf = (): {
  asset_id: string;
  original: Record<string, unknown>;
  delivered: Record<string, unknown>;
}[] =>
  sendAudit(store()).flatMap((row) => {
    const parsed = JSON.parse(row.request_json) as { compressed?: never[] };
    return parsed.compressed ?? [];
  });

describe('a generated picture sent as a Telegram photo', () => {
  test('over 10 MB is delivered as a JPEG inside the budget, the audit names both versions, and the original is untouched', async () => {
    const original = await picture('big', await noisePng(2000, 1700));
    expect(original.bytes.byteLength).toBeGreaterThan(TELEGRAM_PHOTO_BYTES);
    const before = Buffer.from(original.bytes);
    const telegram = recordingTransport();
    const { send } = await open([original], telegram.transport);

    const result = await send.execute('image-1', { kind: 'image', image_generation_id: GENERATION });

    expect(result.details.telegramMessageId).toBeTruthy();
    expect(telegram.photos).toHaveLength(1);
    const [sent] = telegram.photos;
    expect(sent?.bytes.byteLength).toBeLessThanOrEqual(TELEGRAM_PHOTO_BYTES);
    const decoded = await sharp(sent?.bytes ?? new Uint8Array()).metadata();
    expect(decoded.format).toBe('jpeg');
    expect(sent?.fileName).toBe('big.jpg');
    expect((decoded.width ?? 0) + (decoded.height ?? 0)).toBeLessThanOrEqual(10_000);

    expect(compressedOf()).toEqual([
      {
        asset_id: 'big',
        original: { bytes: original.bytes.byteLength, mime: 'image/png', width: 2000, height: 1700 },
        delivered: {
          bytes: sent?.bytes.byteLength,
          mime: 'image/jpeg',
          width: decoded.width,
          height: decoded.height,
        },
      },
    ]);
    expect(toolAudit(store())).toEqual([{ tool_call_id: 'image-1', state: 'success', error_code: null }]);
    // The library original is what it was.
    expect(Buffer.from(original.bytes).equals(before)).toBe(true);
  });

  test('a later kind:file of the same generation still sends the untouched original', async () => {
    const original = await picture('big', await noisePng(2000, 1700));
    const telegram = recordingTransport();
    const { send } = await open([original], telegram.transport);

    await send.execute('photo', { kind: 'image', image_generation_id: GENERATION });
    await send.execute('file', { kind: 'file', image_generation_id: GENERATION });

    expect(telegram.photos).toHaveLength(1);
    expect(telegram.documents).toHaveLength(1);
    const [file] = telegram.documents[0] ?? [];
    expect(file?.fileName).toBe('big.png');
    expect(Buffer.from(file?.bytes ?? new Uint8Array()).equals(Buffer.from(original.bytes))).toBe(true);
  });

  test('within budget goes out byte for byte under its own name, with nothing recorded as compressed', async () => {
    const small = await picture('small', await solidPng(800, 600));
    const telegram = recordingTransport();
    const { send } = await open([small], telegram.transport);

    await send.execute('image-1', { kind: 'image', image_generation_id: GENERATION });

    const [sent] = telegram.photos;
    expect(sent?.fileName).toBe('small.png');
    expect(Buffer.from(sent?.bytes ?? new Uint8Array()).equals(Buffer.from(small.bytes))).toBe(true);
    expect(compressedOf()).toEqual([]);
    expect(sendAudit(store()).map((row) => row.request_json)).not.toContain(expect.stringContaining('compressed'));
  });

  test('an album fits every photo on its own and leaves the ones that already fit alone', async () => {
    const first = await picture('first', await noisePng(2000, 1700));
    const fits = await picture('fits', await solidPng(640, 480));
    const third = await picture('third', await noisePng(2000, 1700));
    const telegram = recordingTransport();
    const { send } = await open([first, fits, third], telegram.transport);

    await send.execute('album', { kind: 'image', image_generation_id: GENERATION, text: 'three pictures' });

    expect(telegram.albums).toHaveLength(1);
    const [album] = telegram.albums;
    expect(album?.map((item) => item.fileName)).toEqual(['first.jpg', 'fits.png', 'third.jpg']);
    for (const item of album ?? []) {
      expect(item.bytes.byteLength).toBeLessThanOrEqual(TELEGRAM_PHOTO_BYTES);
    }
    expect(Buffer.from(album?.[1]?.bytes ?? new Uint8Array()).equals(Buffer.from(fits.bytes))).toBe(true);
    expect(compressedOf().map((entry) => entry.asset_id)).toEqual(['first', 'third']);
  });

  test('a small file with width + height over 10000 is shrunk until Telegram accepts its dimensions', async () => {
    const wide = await picture('wide', await solidPng(6000, 4500));
    expect(wide.bytes.byteLength).toBeLessThan(TELEGRAM_PHOTO_BYTES);
    const telegram = recordingTransport();
    const { send } = await open([wide], telegram.transport);

    await send.execute('image-1', { kind: 'image', image_generation_id: GENERATION });

    const [sent] = telegram.photos;
    const decoded = await sharp(sent?.bytes ?? new Uint8Array()).metadata();
    expect((decoded.width ?? 0) + (decoded.height ?? 0)).toBeLessThanOrEqual(10_000);
    // Still the same picture: the shape is kept, only the size shrinks.
    expect((decoded.width ?? 1) / (decoded.height ?? 1)).toBeCloseTo(6000 / 4500, 1);
    expect(decoded.format).toBe('jpeg');
    expect(sent?.fileName).toBe('wide.jpg');
    expect(compressedOf()).toHaveLength(1);
  });

  test('transparency is flattened onto white, because Telegram turns a photo into a JPEG anyway', async () => {
    const see = await picture('see', await noisePng(2000, 1400, { alpha: true }));
    expect(see.bytes.byteLength).toBeGreaterThan(TELEGRAM_PHOTO_BYTES);
    const telegram = recordingTransport();
    const { send } = await open([see], telegram.transport);

    await send.execute('image-1', { kind: 'image', image_generation_id: GENERATION });

    const [sent] = telegram.photos;
    expect((await sharp(sent?.bytes ?? new Uint8Array()).metadata()).format).toBe('jpeg');
    // The left half was fully transparent noise: it must read as white, not as noise.
    const left = await sharp(sent?.bytes ?? new Uint8Array())
      .extract({ left: 20, top: 20, width: 400, height: 400 })
      .raw()
      .toBuffer();
    expect(left.reduce((lowest, value) => Math.min(lowest, value), 255)).toBeGreaterThanOrEqual(240);
  });

  test('a picture whose shape no photo can have is refused before any request, with a code and no message id', async () => {
    const strip = await picture('strip', await solidPng(4200, 100));
    const telegram = recordingTransport();
    const { send } = await open([strip], telegram.transport);

    await expect(send.execute('image-1', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
      /kind:file/,
    );

    expect([telegram.photos.length, telegram.albums.length, telegram.documents.length]).toEqual([0, 0, 0]);
    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'image-1', state: 'error', error_code: 'photo_aspect_ratio_unsupported' },
    ]);
    expect(sendAudit(store())).toEqual([]);
  });

  test('a picture too large to decode safely is refused with its own code, not compressed', async () => {
    const huge: Picture = {
      assetId: 'huge',
      bytes: headerOnlyPng(20_000, 20_000),
      fileName: 'huge.png',
      mime: 'image/png',
      width: 20_000,
      height: 20_000,
    };
    const telegram = recordingTransport();
    const { send } = await open([huge], telegram.transport);

    await expect(send.execute('image-1', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
      /kind:file/,
    );

    expect(telegram.photos).toHaveLength(0);
    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'image-1', state: 'error', error_code: 'photo_pixels_too_large' },
    ]);
  });

  test('a picture whose bytes cannot be decoded is refused with its own code instead of being sent as it is', async () => {
    const broken: Picture = {
      assetId: 'broken',
      bytes: new Uint8Array(TELEGRAM_PHOTO_BYTES + 1),
      fileName: 'broken.png',
      mime: 'image/png',
      width: 100,
      height: 100,
    };
    const telegram = recordingTransport();
    const { send } = await open([broken], telegram.transport);

    await expect(send.execute('image-1', { kind: 'image', image_generation_id: GENERATION })).rejects.toThrow(
      /kind:file/,
    );

    expect(telegram.photos).toHaveLength(0);
    expect(toolAudit(store())).toEqual([{ tool_call_id: 'image-1', state: 'error', error_code: 'photo_unreadable' }]);
  });

  test('send_reply fits the picture of a later part before the first part is published', async () => {
    const big = await picture('big', await noisePng(2000, 1700));
    const telegram = recordingTransport();
    const { sendReply } = await open([big], telegram.transport);

    const result = await sendReply.execute('reply-1', {
      parts: [{ text: 'here it is' }, { kind: 'image', image_generation_id: GENERATION }],
    });

    expect(result.details.telegramMessageIds).toHaveLength(2);
    expect(telegram.photos).toHaveLength(1);
    expect(telegram.photos[0]?.bytes.byteLength).toBeLessThanOrEqual(TELEGRAM_PHOTO_BYTES);
    expect(compressedOf().map((entry) => entry.asset_id)).toEqual(['big']);
  });

  test('send_reply refuses an unfittable picture before its text part goes out', async () => {
    const strip = await picture('strip', await solidPng(4200, 100));
    const telegram = recordingTransport();
    const { sendReply } = await open([strip], telegram.transport);

    await expect(
      sendReply.execute('reply-1', {
        parts: [{ text: 'here it is' }, { kind: 'image', image_generation_id: GENERATION }],
      }),
    ).rejects.toThrow(/Nothing was sent/);

    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'reply-1', state: 'error', error_code: 'photo_aspect_ratio_unsupported' },
    ]);
    expect(sendAudit(store())).toEqual([]);
  });
});

describe('a picture sent as a Telegram file', () => {
  const fileOf = (bytes: number): Picture => ({
    assetId: 'raw',
    bytes: new Uint8Array(bytes),
    fileName: 'raw.png',
    mime: 'image/png',
    width: 100,
    height: 100,
  });

  test('over 50 MB is refused before any request, audited, and takes no message id', async () => {
    const telegram = recordingTransport();
    const { send } = await open([fileOf(50_000_001)], telegram.transport);

    await expect(send.execute('file-1', { kind: 'file', image_generation_id: GENERATION })).rejects.toThrow(
      /kind:image/,
    );

    expect(telegram.documents).toHaveLength(0);
    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'file-1', state: 'error', error_code: 'telegram_upload_too_large' },
    ]);
    const rows = store()
      .db.prepare<[], { kind: string; state: string; message_no: unknown; error_code: string | null }>(
        'SELECT kind, state, message_no, error_code FROM host_sends ORDER BY id',
      )
      .all();
    expect(rows).toEqual([{ kind: 'file', state: 'error', message_no: null, error_code: 'telegram_upload_too_large' }]);
  });

  test('exactly 50 MB still goes out as the original', async () => {
    const telegram = recordingTransport();
    const { send } = await open([fileOf(50_000_000)], telegram.transport);

    await send.execute('file-1', { kind: 'file', image_generation_id: GENERATION });

    expect(telegram.documents).toHaveLength(1);
    expect(telegram.documents[0]?.[0]?.bytes.byteLength).toBe(50_000_000);
  });

  test('send_reply refuses an oversize file part before its text part is published', async () => {
    const telegram = recordingTransport();
    const { sendReply } = await open([fileOf(50_000_001)], telegram.transport);

    await expect(
      sendReply.execute('reply-1', {
        parts: [{ text: 'the original' }, { kind: 'file', image_generation_id: GENERATION }],
      }),
    ).rejects.toThrow(/Nothing was sent/);

    expect(toolAudit(store())).toEqual([
      { tool_call_id: 'reply-1', state: 'error', error_code: 'telegram_upload_too_large' },
    ]);
    expect(sendAudit(store())).toEqual([]);
  });
});
