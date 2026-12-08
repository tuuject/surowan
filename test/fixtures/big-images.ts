import { randomFillSync } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';

/**
 * Pictures that are big on the wire without being slow to build: noise is
 * incompressible, and a PNG written at compression level 0 skips deflate, so a
 * 20 MB picture takes milliseconds to make and its size is `width * height *
 * channels` plus a few hundred bytes of framing.
 */

/**
 * The timeout of a test that fits one of these pictures for real. Building the
 * picture is fast; fitting it is not: decoding an incompressible picture and
 * running mozjpeg several times takes up to about 4 s for an album on a 10-core
 * laptop, and a CI runner with fewer cores running the whole suite in parallel
 * passes Vitest's 5 s default.
 */
export const FIT_TEST_TIMEOUT_MS = 30_000;

/** An incompressible PNG. `alpha` makes the left half fully transparent and the right half opaque. */
export async function noisePng(width: number, height: number, options: { alpha?: boolean } = {}): Promise<Buffer> {
  const channels = options.alpha === true ? 4 : 3;
  const raw = randomFillSync(Buffer.alloc(width * height * channels));
  if (options.alpha === true) {
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        raw[(row * width + column) * 4 + 3] = column < width / 2 ? 0 : 255;
      }
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).png({ compressionLevel: 0 }).toBuffer();
}

/** A flat-colour PNG: huge in pixels and tiny in bytes. */
export async function solidPng(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 20, g: 120, b: 200 } } })
    .png()
    .toBuffer();
}

/**
 * A PNG that only claims its size: a header, an empty pixel stream and the end
 * marker. It is enough for anything that reads dimensions and refuses before
 * decoding, and it lets a test name a picture far too large to ever build.
 */
export function headerOnlyPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(0))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
