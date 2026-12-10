/**
 * The Admin panel's media reader serves a Discord image through the Discord
 * downloader, chosen by the media row's host, and never hands a Discord file id
 * to another host's downloader.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
import sharp from 'sharp';
import type { MediaDownloader } from '../../src/capabilities/media/download.ts';
import { AdminQueryError } from '../../src/ingress/admin/audit/shared.ts';
import { createInvocationMediaReader, listInvocationMedia } from '../../src/ingress/admin/invocation-media.ts';
import { media } from '../../src/store/schema/index.ts';
import {
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  MESSAGE_ID,
  openChain,
} from '../discord/chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const ATTACHMENT_ID = '1300000000000000555';

async function discordInvocationWithPicture() {
  const bytes = new Uint8Array(
    await sharp({ create: { width: 32, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .png()
      .toBuffer(),
  );
  const chain = await openChain();
  chain.rest.hold(CHANNEL_ID, MESSAGE_ID(1), [
    { id: ATTACHMENT_ID, filename: 'blue.png', bytes, contentType: 'image/png', width: 32, height: 16 },
  ]);
  const received = new Date();
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      content: 'a picture',
      timestamp: received,
      attachments: [
        {
          id: ATTACHMENT_ID,
          filename: 'blue.png',
          contentType: 'image/png',
          size: bytes.byteLength,
          width: 32,
          height: 16,
        },
      ],
    }),
  );
  const [invocationId] = chain.due(received);
  const [row] = chain.store.orm.select().from(media).all();
  if (invocationId === undefined || row === undefined) {
    throw new Error('expected an invocation with a stored picture');
  }
  return { chain, bytes, invocationId, mediaId: row.id };
}

test('a Discord image is served from Discord, never from the Telegram downloader', async () => {
  const { chain, bytes, invocationId, mediaId } = await discordInvocationWithPicture();
  const telegram: MediaDownloader = { download: vi.fn(() => Promise.reject(new Error('not Discord’s'))) };
  const reader = createInvocationMediaReader({
    orm: chain.store.orm,
    downloaders: { telegram, discord: chain.downloader },
    shutdownSignal: new AbortController().signal,
  });

  expect(listInvocationMedia(chain.store.orm, invocationId).items).toEqual([
    expect.objectContaining({ id: mediaId.toString(), kind: 'photo', mime_type: 'image/png' }),
  ]);
  const original = await reader(invocationId, mediaId, 'original', new AbortController().signal);
  const preview = await reader(invocationId, mediaId, 'preview', new AbortController().signal);

  expect(original).toMatchObject({ mime: 'image/png', variant: 'original' });
  expect(new Uint8Array(original.bytes)).toEqual(bytes);
  expect(preview.variant).toBe('preview');
  expect(['image/jpeg', 'image/png']).toContain(preview.mime);
  expect(telegram.download).not.toHaveBeenCalled();
  // Both reads asked Discord for the message and fetched a freshly signed URL.
  expect(chain.rest.fetched).toHaveLength(2);
  expect(chain.cdn.requests.every((request) => request.redirect === 'error')).toBe(true);
  await chain.closeChain();
});

test('a host without a downloader is a generic download failure, not a wrong host’s answer', async () => {
  const { chain, invocationId, mediaId } = await discordInvocationWithPicture();
  const telegram: MediaDownloader = { download: vi.fn(() => Promise.resolve()) };
  const reader = createInvocationMediaReader({
    orm: chain.store.orm,
    downloaders: { telegram },
    shutdownSignal: new AbortController().signal,
  });

  const failure = await reader(invocationId, mediaId, 'original', new AbortController().signal).catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(AdminQueryError);
  expect(failure).toMatchObject({ code: 'media_download_failed', status: 424 });
  expect(telegram.download).not.toHaveBeenCalled();
  await chain.closeChain();
});

test('a media row that names another host than its message is not served, whichever downloader would take it', async () => {
  const { chain, invocationId, mediaId } = await discordInvocationWithPicture();
  const telegram: MediaDownloader = { download: vi.fn(() => Promise.resolve()) };
  const reader = createInvocationMediaReader({
    orm: chain.store.orm,
    downloaders: { telegram, discord: chain.downloader },
    shutdownSignal: new AbortController().signal,
  });
  // Inconsistent data nothing here writes: the row says Telegram, its message says Discord.
  chain.store.orm.update(media).set({ hostKind: 'telegram' }).where(eq(media.id, mediaId)).run();

  expect(listInvocationMedia(chain.store.orm, invocationId).items).toEqual([]);
  const failure = await reader(invocationId, mediaId, 'original', new AbortController().signal).catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(AdminQueryError);
  expect(failure).toMatchObject({ code: 'not_found', status: 404 });
  // Neither host's client was handed the row's file id.
  expect(telegram.download).not.toHaveBeenCalled();
  expect(chain.rest.fetched).toEqual([]);
  await chain.closeChain();
});
