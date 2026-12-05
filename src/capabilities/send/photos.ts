/**
 * Fits generated pictures to what the host takes as a photo, before anything is
 * claimed or checked against the wire. The library original is never touched:
 * a picture that needs it gets a smaller copy for this delivery only, and the
 * audit says which copy went out in place of which original. `kind:file` does
 * not come through here, so an original is always delivered as it is.
 */

import type { ImDeliveryPolicy, ImPhotoBudget } from '../../platform/im-host/policy.ts';
import { photoByteLimit } from '../../platform/im-host/policy.ts';
import {
  type FitFailureCode,
  FitImageError,
  type FitOutcome,
  fitImage,
  fitsLimits,
  type ImageFitLimits,
  MAX_FIT_INPUT_PIXELS,
} from '../media/fit-image.ts';
import { type GeneratedPicture, type SendToolEnvironment, sendPlatform } from './support.ts';

/** What the send audit records for one picture that went out as a smaller copy. */
export interface PictureCompression {
  readonly asset_id: string;
  readonly original: { readonly bytes: number; readonly mime: string; readonly width: number; readonly height: number };
  readonly delivered: {
    readonly bytes: number;
    readonly mime: string;
    readonly width: number;
    readonly height: number;
  };
}

/** The pictures to publish, and which of them are smaller copies. */
export type FittedPictures =
  | {
      readonly kind: 'fitted';
      readonly pictures: readonly GeneratedPicture[];
      readonly compressed: readonly PictureCompression[];
    }
  | { readonly kind: 'refused'; readonly code: string; readonly message: string };

const REFUSAL_CODES: Readonly<Record<FitFailureCode, string>> = {
  image_unreadable: 'photo_unreadable',
  image_pixels_too_large: 'photo_pixels_too_large',
  image_aspect_ratio: 'photo_aspect_ratio_unsupported',
  image_not_fittable: 'photo_too_large',
};

const EXTENSIONS: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

/** The name of a copy: the same stem under the extension of its new format. */
function renamed(fileName: string, mime: string): string {
  const extension = EXTENSIONS[mime];
  const stem = fileName.replace(/\.(png|jpe?g|webp)$/i, '');
  return extension === undefined ? fileName : `${stem}.${extension}`;
}

function limitsFor(budget: ImPhotoBudget, count: number): ImageFitLimits {
  return {
    maxBytes: photoByteLimit(budget, count),
    maxInputPixels: MAX_FIT_INPUT_PIXELS,
    maxDimensionSum: budget.maxDimensionSum,
    maxAspectRatio: budget.maxAspectRatio,
    maxLongEdge: null,
    displayLongEdge: budget.displayLongEdge,
    alpha: budget.alpha,
  };
}

/**
 * What fitting one picture came to. Only a settled answer is kept: a send claims
 * its ledger row in the same synchronous step that checks the ledger, so it may
 * wait for a fit but must never have to wait inside that step. A send_reply also
 * checks its media parts before the first one is published and delivers them
 * afterwards, so the same picture is asked for twice within one run; fitting is
 * deterministic, so the first answer (or refusal) stands for the second.
 */
interface FitMemo {
  readonly settled: Map<string, FitOutcome | FitImageError>;
  readonly started: Map<string, Promise<void>>;
}

const memos = new WeakMap<SendToolEnvironment, FitMemo>();

function memoOf(environment: SendToolEnvironment): FitMemo {
  let memo = memos.get(environment);
  if (memo === undefined) {
    memo = { settled: new Map(), started: new Map() };
    memos.set(environment, memo);
  }
  return memo;
}

const keyOf = (picture: GeneratedPicture, limits: ImageFitLimits): string =>
  `${picture.assetId}:${picture.bytes.byteLength}:${JSON.stringify(limits)}`;

/** Starts fitting one picture unless that is already under way or done; resolves once its answer is kept. */
function startFit(memo: FitMemo, key: string, picture: GeneratedPicture, limits: ImageFitLimits): Promise<void> {
  let started = memo.started.get(key);
  if (started === undefined) {
    started = fitImage(picture.bytes, limits).then(
      (outcome) => {
        memo.settled.set(key, outcome);
      },
      (error: unknown) => {
        memo.settled.set(
          key,
          error instanceof FitImageError
            ? error
            : new FitImageError('image_unreadable', 'the picture could not be re-encoded'),
        );
      },
    );
    memo.started.set(key, started);
  }
  return started;
}

function refusalMessage(platform: string, picture: GeneratedPicture, code: FitFailureCode, detail: string): string {
  const original = `kind:file sends the original of ${picture.fileName} as it is, within ${platform}'s file limit`;
  switch (code) {
    case 'image_pixels_too_large':
      return `${picture.fileName} is too large to be re-encoded as a ${platform} photo (${detail}); ${original}.`;
    case 'image_aspect_ratio':
      return `${platform} refuses this shape as a photo (${detail}); ${original}.`;
    case 'image_not_fittable':
      return `${picture.fileName} cannot be reduced enough to be a ${platform} photo (${detail}); ${original}.`;
    case 'image_unreadable':
      return `${picture.fileName} could not be read to fit it as a ${platform} photo (${detail}); ${original}.`;
  }
}

/** Whether this picture has to be re-encoded for these limits; decided from its bytes and the size the library recorded. */
function needsFit(picture: GeneratedPicture, limits: ImageFitLimits): boolean {
  // The library records every picture's size, so a picture whose bytes and
  // recorded size fit is never decoded. Without a recorded size only the byte
  // limit can be judged up front.
  return picture.width === undefined || picture.height === undefined
    ? picture.bytes.byteLength > limits.maxBytes
    : !fitsLimits({ bytes: picture.bytes.byteLength, width: picture.width, height: picture.height }, limits);
}

/** The answer when every picture is settled, or the wait for the ones that are not. */
export type PictureFitting =
  | { readonly kind: 'ready'; readonly fitted: FittedPictures }
  | { readonly kind: 'pending'; readonly settled: Promise<void> };

/**
 * The pictures of one send as the host will take them, without waiting: a
 * picture that already satisfies the budget is returned as it is, the same
 * object, so what goes out is byte for byte what the library holds; a picture
 * that has to be re-encoded is `pending` until its fit has settled, and asking
 * again then gives the answer. Nothing here yields before it returns.
 */
export function planPictures(
  environment: SendToolEnvironment,
  policy: ImDeliveryPolicy,
  pictures: readonly GeneratedPicture[],
): PictureFitting {
  const budget = policy.photoBudget;
  if (budget === null) {
    return { kind: 'ready', fitted: { kind: 'fitted', pictures, compressed: [] } };
  }
  const limits = limitsFor(budget, pictures.length);
  const memo = memoOf(environment);
  const waiting = pictures.flatMap((picture) => {
    const key = keyOf(picture, limits);
    return needsFit(picture, limits) && !memo.settled.has(key) ? [startFit(memo, key, picture, limits)] : [];
  });
  if (waiting.length > 0) {
    return { kind: 'pending', settled: Promise.all(waiting).then(() => undefined) };
  }
  const out: GeneratedPicture[] = [];
  const compressed: PictureCompression[] = [];
  for (const picture of pictures) {
    const outcome = needsFit(picture, limits) ? memo.settled.get(keyOf(picture, limits)) : undefined;
    if (outcome === undefined || (!(outcome instanceof FitImageError) && outcome.kind === 'as_is')) {
      out.push(picture);
      continue;
    }
    if (outcome instanceof FitImageError) {
      return {
        kind: 'ready',
        fitted: {
          kind: 'refused',
          code: REFUSAL_CODES[outcome.code],
          message: refusalMessage(sendPlatform(environment.host), picture, outcome.code, outcome.message),
        },
      };
    }
    const { original, image } = outcome;
    out.push({
      assetId: picture.assetId,
      bytes: image.bytes,
      fileName: renamed(picture.fileName, image.mime),
      mime: image.mime,
      width: image.width,
      height: image.height,
    });
    compressed.push({
      asset_id: picture.assetId,
      original: { bytes: original.bytes, mime: original.mime, width: original.width, height: original.height },
      delivered: { bytes: image.bytes.byteLength, mime: image.mime, width: image.width, height: image.height },
    });
  }
  return { kind: 'ready', fitted: { kind: 'fitted', pictures: out, compressed } };
}

/** {@link planPictures}, waiting for whatever has to be re-encoded. */
export async function fitPictures(
  environment: SendToolEnvironment,
  policy: ImDeliveryPolicy,
  pictures: readonly GeneratedPicture[],
): Promise<FittedPictures> {
  for (;;) {
    const plan = planPictures(environment, policy, pictures);
    if (plan.kind === 'ready') {
      return plan.fitted;
    }
    await plan.settled;
  }
}
