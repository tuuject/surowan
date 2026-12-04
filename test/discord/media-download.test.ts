/**
 * Reading what people post on Discord: the image rows the ingestion edge stores,
 * and the downloader that turns one back into bytes.
 *
 * A signed CDN URL expires, so the edge keeps the message coordinates and the
 * downloader asks Discord for the message again. The only fakes are the two
 * wires (REST and the CDN); the store, the ingestion edge, the media service and
 * the downloader are the real ones.
 */
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import { fetchDiscordCdnBytes } from '../../src/adapters/local-monolith/discord/media.ts';
import { MediaTooLargeError, MediaUnavailableError, mediaTooLargeText } from '../../src/capabilities/media/download.ts';
import { media, messageRevisions } from '../../src/store/schema/index.ts';
import { CHANNEL_ID, closeConnectionFixtures, discordMessage, MESSAGE_ID, openChain } from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const ATTACHMENT_ID = '1300000000000000777';
const FILE_ID = `${CHANNEL_ID}:${MESSAGE_ID(1)}:${ATTACHMENT_ID}`;

async function pngBytes(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 8, height: 6, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .png()
      .toBuffer(),
  );
}

/** Alice posts a picture; Discord can be asked for the message again. */
async function chainWithPicture(options: { size?: number } = {}) {
  const chain = await openChain();
  const bytes = await pngBytes();
  chain.rest.hold(CHANNEL_ID, MESSAGE_ID(1), [
    {
      id: ATTACHMENT_ID,
      filename: 'cat.png',
      bytes,
      contentType: 'image/png',
      width: 8,
      height: 6,
      ...(options.size === undefined ? {} : { size: options.size }),
    },
  ]);
  const arrived = discordMessage({
    id: MESSAGE_ID(1),
    content: 'look',
    attachments: [
      { id: ATTACHMENT_ID, filename: 'cat.png', contentType: 'image/png', size: bytes.byteLength, width: 8, height: 6 },
    ],
  });
  await chain.create(arrived);
  const [row] = chain.store.orm.select().from(media).all();
  if (row === undefined) {
    throw new Error('expected a stored media row');
  }
  const staleUrl = arrived.attachments[0]?.url ?? '';
  return { chain, bytes, row, staleUrl };
}

const destination = (name: string): string => join(tmpdir(), `surowan-discord-${process.pid}-${name}`);
const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

test('an image attachment is stored by coordinates and read by asking Discord for the message again', async () => {
  const { chain, row } = await chainWithPicture();

  expect(row).toMatchObject({
    hostKind: 'discord',
    kind: 'photo',
    fileId: FILE_ID,
    fileUniqueId: `discord:${ATTACHMENT_ID}`,
    mimeType: 'image/png',
  });
  // The signed address Discord delivered it with is nowhere in what was stored.
  const stored = JSON.stringify(
    [chain.store.orm.select().from(media).all(), chain.store.orm.select().from(messageRevisions).all()],
    (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
  );
  expect(stored).not.toContain('cdn.discordapp.com');
  expect(stored).not.toMatch(/[?&](ex|is|hm)=/);

  const image = await chain.media.prepareInputImage(row.id, new AbortController().signal);

  expect(image.mime).toBe('image/jpeg');
  expect(Buffer.from(image.base64, 'base64').subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  expect(chain.rest.fetched).toEqual([{ channelId: CHANNEL_ID, messageId: MESSAGE_ID(1) }]);
  expect(chain.cdn.requests).toHaveLength(1);
  const [request] = chain.cdn.requests;
  expect(new URL(request?.url ?? '').hostname).toBe('cdn.discordapp.com');
  // Nothing may redirect the download elsewhere, and the bot token never goes to the CDN.
  expect(request?.redirect).toBe('error');
  expect(request?.headers).not.toHaveProperty('authorization');
  await chain.closeChain();
});

test('a signed URL that expired after the message arrived does not matter', async () => {
  const { chain, row, staleUrl } = await chainWithPicture();
  expect(staleUrl).toContain('ex=1&is=2&hm=3');

  await chain.media.prepareInputImage(row.id, new AbortController().signal);
  // Every signature minted so far lapses; the next read must sign a new one.
  chain.cdn.expireAll();
  await chain.media.prepareInputImage(row.id, new AbortController().signal);

  const urls = chain.cdn.requests.map((request) => request.url);
  expect(new Set(urls).size).toBe(2);
  expect(urls).not.toContain(staleUrl);
  expect(chain.rest.fetched).toHaveLength(2);
  await chain.closeChain();
});

const REFUSED_URLS: readonly (readonly [string, string])[] = [
  ['another host', 'https://evil.example/attachments/1/2/cat.png'],
  ['plain http', 'http://cdn.discordapp.com/attachments/1/2/cat.png'],
  ['a lookalike subdomain', 'https://cdn.discordapp.com.evil.example/attachments/1/2/cat.png'],
  ['a lookalike domain', 'https://evildiscordapp.com/attachments/1/2/cat.png'],
  ['credentials in the URL', 'https://user:secret@cdn.discordapp.com/attachments/1/2/cat.png'],
  ['another port', 'https://cdn.discordapp.com:8443/attachments/1/2/cat.png'],
  ['no URL at all', 'not a url'],
];

for (const [name, url] of REFUSED_URLS) {
  test(`a download never leaves Discord's CDN: ${name}`, async () => {
    const { chain } = await chainWithPicture();
    chain.rest.overrideAttachmentUrl(ATTACHMENT_ID, url);
    const target = destination('refused');

    await expect(chain.downloader.download(FILE_ID, target, new AbortController().signal)).rejects.toThrow(
      /Discord CDN/,
    );

    expect(chain.cdn.requests).toEqual([]);
    expect(await exists(target)).toBe(false);
    await chain.closeChain();
  });
}

test('Discord’s media host is as good as its CDN host', async () => {
  const { chain, bytes } = await chainWithPicture();
  const url = 'https://media.discordapp.net/attachments/1/2/cat.png?ex=1&is=1&hm=1';
  chain.rest.overrideAttachmentUrl(ATTACHMENT_ID, url);
  const target = destination('media-host');

  await chain.downloader.download(FILE_ID, target, new AbortController().signal);

  expect(chain.cdn.requests.map((request) => request.url)).toEqual([url]);
  expect(await exists(target)).toBe(true);
  expect((await stat(target)).size).toBe(bytes.byteLength);
  await chain.closeChain();
});

test('a redirect from the CDN is not followed', async () => {
  const { chain, bytes } = await chainWithPicture();
  const url = 'https://cdn.discordapp.com/attachments/1/2/cat.png?ex=9&is=9&hm=9';
  chain.rest.overrideAttachmentUrl(ATTACHMENT_ID, url);
  chain.cdn.redirect(url, 'https://evil.example/steal.png');
  chain.cdn.serve('https://evil.example/steal.png', bytes);
  const target = destination('redirect');

  await expect(chain.downloader.download(FILE_ID, target, new AbortController().signal)).rejects.toThrow();

  // Only the first hop was requested: the redirect target was never contacted.
  expect(chain.cdn.requests.map((request) => request.url)).toEqual([url]);
  expect(await exists(target)).toBe(false);
  await chain.closeChain();
});

test('a download cancelled while its body streams stops, reports the cancellation and leaves no file', async () => {
  const { chain } = await chainWithPicture();
  const url = 'https://cdn.discordapp.com/attachments/1/2/long.png?ex=9&is=9&hm=9';
  chain.rest.overrideAttachmentUrl(ATTACHMENT_ID, url);
  chain.cdn.serveStream(url, 1_000, 1024);
  const target = destination('cancelled');
  const controller = new AbortController();
  const reason = new Error('the run was stopped');

  const download = chain.downloader.download(FILE_ID, target, controller.signal);
  controller.abort(reason);

  await expect(download).rejects.toThrow('the run was stopped');
  expect(await exists(target)).toBe(false);
  await chain.closeChain();
});

test('a file id that is not a Discord media reference is refused before Discord is asked anything', async () => {
  const { chain } = await chainWithPicture();
  for (const fileId of [
    '',
    '1:2',
    '1:2:3:4',
    'abc:def:ghi',
    ' 12:34:56',
    '012:3:4',
    // What a Telegram media row holds.
    'AgACAgIAAxkBAAIBY2Zk',
  ]) {
    await expect(
      chain.downloader.download(fileId, destination('bad-ref'), new AbortController().signal),
    ).rejects.toThrow(/Discord media reference/);
  }
  expect(chain.rest.fetched).toEqual([]);
  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('a message that is gone, or no longer carries the attachment, cannot be read', async () => {
  const { chain } = await chainWithPicture();
  const target = destination('gone');

  // Deleted: Discord answers 404 and nothing is fetched from the CDN.
  await expect(
    chain.downloader.download(`${CHANNEL_ID}:${MESSAGE_ID(9)}:${ATTACHMENT_ID}`, target, new AbortController().signal),
  ).rejects.toBeInstanceOf(MediaUnavailableError);
  // Edited: the message is there but this attachment was removed from it.
  await expect(
    chain.downloader.download(
      `${CHANNEL_ID}:${MESSAGE_ID(1)}:1300000000000000888`,
      target,
      new AbortController().signal,
    ),
  ).rejects.toBeInstanceOf(MediaUnavailableError);
  // Anything else that goes wrong is a failure of the download, not a picture that is gone.
  chain.rest.fetchFailures.push(new Error('Discord is unreachable'));
  const failure = await chain.downloader.download(FILE_ID, target, new AbortController().signal).catch((e) => e);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(MediaUnavailableError);

  expect(chain.cdn.requests).toEqual([]);
  expect(await exists(target)).toBe(false);
  await chain.closeChain();
});

test('an attachment Discord says is over 20 MB is refused without touching the CDN', async () => {
  const { chain } = await chainWithPicture({ size: 21 * 1024 * 1024 });
  const target = destination('declared');

  const failure = await chain.downloader
    .download(FILE_ID, target, new AbortController().signal)
    .catch((e: unknown) => e);

  expect(failure).toBeInstanceOf(MediaTooLargeError);
  expect((failure as Error).message).toBe('Discord media exceeds 20 MB');
  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('a body that outgrows what Discord declared is cut off and leaves no partial file', async () => {
  const { chain } = await chainWithPicture({ size: 10 });
  const url = 'https://cdn.discordapp.com/attachments/1/2/big.png?ex=1&is=1&hm=1';
  chain.rest.overrideAttachmentUrl(ATTACHMENT_ID, url);
  // No content-length and 21 MiB of body: only the streamed count can catch it.
  chain.cdn.serveStream(url, 21, 1024 * 1024);
  const target = destination('streamed');

  const failure = await chain.downloader
    .download(FILE_ID, target, new AbortController().signal)
    .catch((e: unknown) => e);

  expect(failure).toBeInstanceOf(MediaTooLargeError);
  expect(await exists(target)).toBe(false);
  await chain.closeChain();
});

test('a stopped connection cannot download', async () => {
  const { chain } = await chainWithPicture();
  chain.holder.set(undefined);

  await expect(
    chain.downloader.download(FILE_ID, destination('stopped'), new AbortController().signal),
  ).rejects.toThrow(/no Discord media transport/);

  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('the size error names the platform of the row, and Telegram keeps its words', () => {
  expect(new MediaTooLargeError('Telegram').message).toBe('Telegram media exceeds 20 MB');
  expect(mediaTooLargeText('telegram')).toBe('Telegram media exceeds 20 MB');
  // A room's wording has always been Telegram's.
  expect(mediaTooLargeText('playground')).toBe('Telegram media exceeds 20 MB');
  expect(mediaTooLargeText('discord')).toBe('Discord media exceeds 20 MB');
  expect(mediaTooLargeText(undefined)).toBe('Media exceeds 20 MB');
});

test('an avatar over its own cap says so with that cap, while an attachment keeps the 20 MB wording', async () => {
  const { chain } = await chainWithPicture();
  const url = 'https://cdn.discordapp.com/avatars/1/abc.png?size=512';
  chain.cdn.serve(url, new Uint8Array(3 * 1024 * 1024 + 1));
  const signal = new AbortController().signal;

  const failure = await fetchDiscordCdnBytes(url, { signal, maxBytes: 3 * 1024 * 1024, fetch: chain.cdn.fetch }).catch(
    (error: unknown) => error,
  );
  // A cap that is not a whole number of MiB is reported in bytes, not rounded into a wrong figure.
  const odd = await fetchDiscordCdnBytes(url, { signal, maxBytes: 1_500_000, fetch: chain.cdn.fetch }).catch(
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(MediaTooLargeError);
  expect((failure as Error).message).toBe('Discord media exceeds 3 MB');
  expect((odd as Error).message).toBe('Discord media exceeds 1500000 bytes');
  expect(new MediaTooLargeError('Discord').message).toBe('Discord media exceeds 20 MB');
  expect(mediaTooLargeText('discord')).toBe('Discord media exceeds 20 MB');
  await chain.closeChain();
});
