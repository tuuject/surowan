/**
 * Shared steps of the Discord media send tests: a finished generation the send
 * tool can resolve, the pictures it carries, and the ledger rows a send leaves.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import sharp from 'sharp';
import { hostSends, invocations } from '../../src/store/schema/index.ts';
import { generationResolver } from '../fixtures/generated-pictures.ts';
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
 * generation: each output as the library records it, its bytes read on demand.
 * A picture may name itself the way the real service does, after its model and
 * without an extension (`Nano Banana 输出 1`). The recorded size is a 16 x 12
 * picture unless a test says otherwise, which is what `pictureBytes()` really is.
 */
export function generation(
  pictures: readonly {
    readonly bytes: Uint8Array;
    readonly fileName?: string;
    readonly mime?: string;
    readonly width?: number;
    readonly height?: number;
    readonly onRead?: (assetId: string) => void;
  }[],
) {
  return generationResolver(
    GENERATION,
    pictures.map((picture, index) => ({
      assetId: `asset-${index + 1}`,
      bytes: picture.bytes,
      fileName: picture.fileName ?? `image-${index + 1}.png`,
      mime: picture.mime ?? 'image/png',
      width: picture.width ?? 16,
      height: picture.height ?? 12,
      ...(picture.onRead === undefined ? {} : { onRead: picture.onRead }),
    })),
  );
}

export const sendReplyCall = (input: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall('send_reply', input), { stopReason: 'toolUse' });

/** How many sends the invocations of the chain have spent: a refusal before the claim spends none. */
export const sendsUsedOf = (chain: Awaited<ReturnType<typeof openChain>>): bigint =>
  chain.store.orm
    .select({ used: invocations.sendsUsed })
    .from(invocations)
    .all()
    .reduce((sum, row) => sum + row.used, 0n);

export const hostSendRows = (chain: Awaited<ReturnType<typeof openChain>>) =>
  chain.store.orm
    .select({ kind: hostSends.kind, state: hostSends.state, messageNo: hostSends.messageNo, code: hostSends.errorCode })
    .from(hostSends)
    .orderBy(hostSends.id)
    .all();
