/**
 * Shared steps of the Telegram picture-delivery tests: a Telegram transport that
 * keeps the bytes it was asked to upload, library pictures built from real
 * images, and a real `send` / `send_reply` pair over a real store.
 */
import sharp from 'sharp';
import type { TelegramTransport } from '../../src/adapters/local-monolith/telegram/host.ts';
import { createSendTools } from '../../src/capabilities/send/index.ts';
import type { SendToolEnvironment } from '../../src/capabilities/send/support.ts';
import { generationResolver, type PictureStub } from '../fixtures/generated-pictures.ts';
import { afterThisTest, invocationCapabilities, testSendToolEnv } from '../helpers.ts';
import { conversationContext, type Fixture, sendAudit, setup } from './fixtures.ts';

export type Upload = { readonly bytes: Uint8Array; readonly fileName: string };

/** A Telegram that accepts everything and remembers what it was handed. */
export function recordingTransport() {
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

export type Picture = PictureStub;

export const GENERATION = '00000000-0000-4000-8000-0000000000a1';

/** A library picture made from real image bytes, named and sized after what they really are. */
export async function picture(name: string, bytes: Buffer): Promise<Picture> {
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

/**
 * The fixture of the running test. The test project shares modules between files
 * (`isolate: false`), so teardown attaches to the test that opened the fixture
 * (`afterThisTest`), never to a hook of this module.
 */
let fixture: Fixture | undefined;

export interface OpenOptions {
  /** The run's own deadline, in milliseconds from now. */
  readonly deadlineMs?: number;
  /** Leaves the `imageGeneration` resolver to the caller. */
  readonly imageGeneration?: SendToolEnvironment['imageGeneration'];
  /** The send barrier: while it answers true a send is held back for the new messages. */
  readonly holdForNewMessages?: () => boolean;
}

export async function open(pictures: readonly Picture[], transport: TelegramTransport, options: OpenOptions = {}) {
  const opened = await setup();
  fixture = opened;
  afterThisTest(
    () => {
      opened.close();
      if (fixture === opened) {
        fixture = undefined;
      }
    },
    () => undefined,
  );
  const context = await conversationContext(opened, 1, 10, new Date('2026-08-15T00:00:00.000Z'));
  const capabilities = invocationCapabilities(opened.store, opened.config, context.header);
  const environment: SendToolEnvironment = {
    store: opened.store,
    ...testSendToolEnv(transport, context),
    context,
    capabilities,
    sendRateLimit: { sendsPerWindow: 20, windowSeconds: 300 },
    maxTextLength: undefined,
    disallowBlankLines: false,
    deadline: Date.now() + (options.deadlineMs ?? 120_000),
    bot: { id: 999n, displayName: 'Surowan', username: 'surowan' },
    imageGeneration: options.imageGeneration ?? generationResolver(GENERATION, pictures),
    ...(options.holdForNewMessages === undefined ? {} : { holdForNewMessages: options.holdForNewMessages }),
  };
  return { ...createSendTools(environment), environment, invocationId: context.invocationId };
}

export const TELEGRAM_PHOTO_BYTES = 10_000_000;

export const store = (): Fixture['store'] => {
  if (fixture === undefined) {
    throw new Error('the fixture is not open');
  }
  return fixture.store;
};

/** What the send audit recorded as compressed, across every host send. */
export const compressedOf = (): {
  asset_id: string;
  original: Record<string, unknown>;
  delivered: Record<string, unknown>;
}[] =>
  sendAudit(store()).flatMap((row) => {
    const parsed = JSON.parse(row.request_json) as { compressed?: never[] };
    return parsed.compressed ?? [];
  });
