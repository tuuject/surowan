import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { parseHostKind, unreachableHostKind } from '../../platform/im-host/identity.ts';
import { mediaTooLargeText } from './download.ts';
import { MAX_DOWNLOAD_BYTES } from './image.ts';
import { createWorkDirectory, type MediaImageInputDeps, selectMediaRow } from './image-input.ts';

/**
 * One stored picture exactly as its host keeps it, for a send that delivers it
 * as a file. Unlike the image-input paths nothing is normalized: re-encoding
 * would defeat the point of sending the file. Stickers are not pictures a
 * user saves, so they are refused.
 */
export async function readOriginalFile(
  deps: MediaImageInputDeps,
  mediaId: bigint,
  signal: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly fileName: string; readonly mime: string }> {
  const media = selectMediaRow(deps.store.orm, mediaId);
  if (media === undefined || media.kind === 'sticker') {
    throw new Error('Media is unavailable as a file');
  }
  if (media.fileSize !== null && media.fileSize > BigInt(MAX_DOWNLOAD_BYTES)) {
    throw new Error(mediaTooLargeText(media.hostKind));
  }
  const mime = media.mimeType ?? 'image/jpeg';
  const hostKind = parseHostKind(media.hostKind);
  const fileName =
    hostExecutionProfile(hostKind).storedFileName(media.telegramJson) ?? `${media.kind}-${media.id.toString()}`;
  const mediaSource = hostExecutionProfile(hostKind).mediaSource;
  switch (mediaSource) {
    case 'local_asset': {
      const asset = media.localAssetId === null ? null : (deps.localAssets?.resolve(media.localAssetId) ?? null);
      if (asset === null) {
        throw new Error('Room media is unavailable');
      }
      return { bytes: await readFile(asset.path), fileName, mime };
    }
    case 'download': {
      const directory = await createWorkDirectory(deps.configStore, 'file-');
      try {
        const path = join(directory, 'original');
        const downloader = deps.downloaders[hostKind];
        if (downloader === undefined) {
          throw new Error(`No media downloader for host ${hostKind}`);
        }
        await downloader.download(media.fileId, path, signal);
        return { bytes: await readFile(path), fileName, mime };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    default:
      return unreachableHostKind(mediaSource);
  }
}
