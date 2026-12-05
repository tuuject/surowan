import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { noisePng } from '../fixtures/big-images.ts';
import { extractRequest, fixture, useExtractFixtures } from './asset-extract-fixtures.ts';

// A picture the library stores at any size is cut down before a vision model is asked about it.

useExtractFixtures();

test('the model is shown a downscaled copy of a large picture, never the original bytes', async () => {
  const app = await fixture({ agentInput: ['text', 'image'] });
  // About 20 MB of noise at 2800x2400: legal as an upload, far past what a
  // vision request should carry, and wider than the long edge it is cut to.
  const original = await noisePng(2800, 2400);
  const asset = await app.service.core.images.create({
    name: 'big.png',
    base64: original.toString('base64'),
    mime: 'image/png',
    description: '',
    category: '',
    source: 'upload',
  });
  const seen: { data: string; mimeType: string }[] = [];
  app.agentFaux.setResponses([
    (context) => {
      const last = context.messages.at(-1) as {
        content: readonly { type: string; data?: string; mimeType?: string }[];
      };
      for (const part of last.content) {
        if (part.type === 'image' && part.data !== undefined && part.mimeType !== undefined) {
          seen.push({ data: part.data, mimeType: part.mimeType });
        }
      }
      return fauxAssistantMessage('{"name":"噪点","keywords":["噪点"]}');
    },
  ]);

  const response = await app.server.handle(extractRequest(asset.id, {}, { cookie: app.cookie }));

  expect(response.status).toBe(200);
  expect(seen).toHaveLength(1);
  const sent = Buffer.from(seen[0]?.data ?? '', 'base64');
  const decoded = await sharp(sent).metadata();
  expect(Math.max(decoded.width ?? 0, decoded.height ?? 0)).toBeLessThanOrEqual(2048);
  expect(sent.byteLength).toBeLessThanOrEqual(3 * 1024 * 1024);
  expect(seen[0]?.mimeType).toBe(`image/${decoded.format}`);
  // The library original is untouched.
  expect(app.service.core.images.readContent(asset.id).bytes.equals(original)).toBe(true);
});
