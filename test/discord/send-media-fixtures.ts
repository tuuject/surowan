/**
 * Shared steps of the Discord media send tests: a finished generation the send
 * tool can resolve, the pictures it carries, and the ledger rows a send leaves.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import sharp from 'sharp';
import { hostSends } from '../../src/store/schema/index.ts';
import type { openChain } from './chain-fixtures.ts';

export const GENERATION = '00000000-0000-4000-8000-0000000000a1';
/** The id the fake gives the n-th attachment it accepts. */
export const attachmentIdOf = (n: number): string => (1_400_000_000_000_000_000n + BigInt(n)).toString();

export async function pictureBytes(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 16, height: 12, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .png()
      .toBuffer(),
  );
}

/**
 * What the image generation service hands the send tool for one finished
 * generation. A picture may name itself the way the real service does, after
 * its model and without an extension (`Nano Banana 输出 1`).
 */
export function generation(
  pictures: readonly { readonly bytes: Uint8Array; readonly fileName?: string; readonly mime?: string }[],
) {
  return {
    resolve: (generationId: string) =>
      generationId === GENERATION
        ? pictures.map((picture, index) => ({
            assetId: `asset-${index + 1}`,
            bytes: picture.bytes,
            fileName: picture.fileName ?? `image-${index + 1}.png`,
            mime: picture.mime ?? 'image/png',
          }))
        : undefined,
  };
}

export const sendReplyCall = (input: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall('send_reply', input), { stopReason: 'toolUse' });

export const hostSendRows = (chain: Awaited<ReturnType<typeof openChain>>) =>
  chain.store.orm
    .select({ kind: hostSends.kind, state: hostSends.state, messageNo: hostSends.messageNo, code: hostSends.errorCode })
    .from(hostSends)
    .orderBy(hostSends.id)
    .all();
