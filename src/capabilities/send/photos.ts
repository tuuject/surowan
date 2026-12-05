/**
 * Prepares the generated pictures of one send: reads the bytes of the pictures
 * that will really go out, and fits to the host's photo budget those that exceed
 * it, before anything is claimed or checked against the wire. The library
 * original is never touched: a picture that needs it gets a smaller copy for
 * this delivery only, and the audit says which copy went out in place of which
 * original. `kind:file` never fits anything, so an original is always delivered
 * as it is; it only shares the byte memo below.
 */

import type { ImDeliveryPolicy, ImPhotoBudget } from '../../platform/im-host/policy.ts';
import { photoByteLimit, uploadsFit } from '../../platform/im-host/policy.ts';
import {
  type FitControl,
  FitCancelledError,
  type FitFailureCode,
  FitImageError,
  type FitOutcome,
  fitImage,
  fitsLimits,
  type ImageFitLimits,
  MAX_FIT_INPUT_PIXELS,
} from '../media/fit-image.ts';
import { stopReason } from './guards.ts';
import type { GeneratedPicture, GeneratedPictureRef } from './picture-types.ts';
import { type SendToolEnvironment, sendPlatform } from './support.ts';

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

/** The pictures to publish and which of them are smaller copies; or why there are none. */
export type FittedPictures =
  | {
      readonly kind: 'fitted';
      readonly pictures: readonly GeneratedPicture[];
      readonly compressed: readonly PictureCompression[];
    }
  | { readonly kind: 'refused'; readonly code: string; readonly message: string }
  /** The run was cancelled or its deadline passed before the pictures were ready. */
  | { readonly kind: 'stopped'; readonly reason: 'aborted' | 'deadline_exceeded' };

const REFUSAL_CODES: Readonly<Record<FitFailureCode, string>> = {
  image_unreadable: 'photo_unreadable',
  image_pixels_too_large: 'photo_pixels_too_large',
  image_aspect_ratio: 'photo_aspect_ratio_unsupported',
  image_not_fittable: 'photo_too_large',
};

const UNAVAILABLE_CODE = 'image_generation_unavailable';
const UNAVAILABLE_TEXT = 'image_generation_unavailable: generated output files could not be read';

/** A stored output whose file could not be read: a delivery fails instead of shrinking the set. */
class PictureUnavailableError extends Error {}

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
    maxPixels: budget.maxPixels,
    maxLongEdge: null,
    displayLongEdge: budget.displayLongEdge,
    alpha: budget.alpha,
  };
}

/* -------------------------------------------------------------------------- */
/* The memo                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What one send keeps between its steps. A send_reply checks its media parts
 * before the first one is published and delivers them afterwards, and a send that
 * is held back by the barrier is made again: the memo lets those steps share one
 * read and one fit of a picture instead of repeating them. Fitting is
 * deterministic, so the first answer (or refusal) stands for the next.
 *
 * It is not a cache of the library. A claimed send, a send that was refused for
 * good and every send_reply drop what they used (`releasePictures`), and the
 * memo never holds more than {@link MEMO_MAX_BYTES} of bytes: the oldest entries
 * that no current send is using are forgotten first, and a forgotten entry is
 * simply read or fitted again.
 */
const MEMO_MAX_BYTES = 256 * 1024 * 1024;

type FitResult = FitOutcome | FitImageError | PictureUnavailableError;

interface MemoEntry {
  readonly assetId: string;
  readonly size: number;
  readonly value: FitResult | Uint8Array;
}

interface PictureMemo {
  /** Fitted answers and the bytes of pictures that go out as they are, oldest first. */
  readonly entries: Map<string, MemoEntry>;
  /** Fits in flight, so a second asker waits for the first instead of starting another. */
  readonly started: Map<string, Promise<void>>;
  /** Fits run one at a time: each decodes a whole picture, so they never pile up. */
  chain: Promise<void>;
  /** The assets the send in progress is using; eviction never takes these. */
  pinned: ReadonlySet<string>;
  retained: number;
}

const memos = new WeakMap<SendToolEnvironment, PictureMemo>();

function memoOf(environment: SendToolEnvironment): PictureMemo {
  let memo = memos.get(environment);
  if (memo === undefined) {
    memo = { entries: new Map(), started: new Map(), chain: Promise.resolve(), pinned: new Set(), retained: 0 };
    memos.set(environment, memo);
  }
  return memo;
}

const fitKey = (ref: GeneratedPictureRef, limits: ImageFitLimits): string =>
  `fit:${ref.assetId}:${ref.byteSize}:${JSON.stringify(limits)}`;
const bytesKey = (assetId: string): string => `bytes:${assetId}`;

function remember(memo: PictureMemo, key: string, entry: MemoEntry): void {
  const previous = memo.entries.get(key);
  if (previous !== undefined) {
    memo.retained -= previous.size;
    memo.entries.delete(key);
  }
  memo.entries.set(key, entry);
  memo.retained += entry.size;
  for (const [oldKey, old] of memo.entries) {
    if (memo.retained <= MEMO_MAX_BYTES) {
      break;
    }
    if (oldKey !== key && !memo.pinned.has(old.assetId)) {
      memo.entries.delete(oldKey);
      memo.retained -= old.size;
    }
  }
}

/** The bytes of a stored output, read once per send and kept until the send is claimed. */
export function loadPictureBytes(environment: SendToolEnvironment, ref: GeneratedPictureRef): Uint8Array {
  const memo = memoOf(environment);
  const held = memo.entries.get(bytesKey(ref.assetId))?.value;
  if (held instanceof Uint8Array) {
    return held;
  }
  const bytes = ref.read();
  remember(memo, bytesKey(ref.assetId), { assetId: ref.assetId, size: bytes.byteLength, value: bytes });
  return bytes;
}

/**
 * Forgets what a send held for these assets, or everything when none are named.
 * Called once a send is claimed or has failed for good; whatever it still needs
 * afterwards it reads or fits again.
 */
export function releasePictures(environment: SendToolEnvironment, assetIds?: readonly string[]): void {
  const memo = memos.get(environment);
  if (memo === undefined) {
    return;
  }
  const named = assetIds === undefined ? undefined : new Set(assetIds);
  for (const [key, entry] of memo.entries) {
    if (named === undefined || named.has(entry.assetId)) {
      memo.entries.delete(key);
      memo.retained -= entry.size;
    }
  }
}

/** How many bytes of pictures the memo of this send environment holds right now. */
export function retainedPictureBytes(environment: SendToolEnvironment): number {
  return memos.get(environment)?.retained ?? 0;
}

/** What a fit of one picture may be told about the run it works for. */
export function fitControl(environment: SendToolEnvironment, signal: AbortSignal | undefined): FitControl {
  return { signal, deadline: environment.deadline };
}

/** Queues the fit of one picture unless it is already under way; resolves once its answer is kept or the run stopped. */
function startFit(
  memo: PictureMemo,
  key: string,
  ref: GeneratedPictureRef,
  limits: ImageFitLimits,
  control: FitControl,
): Promise<void> {
  const running = memo.started.get(key);
  if (running !== undefined) {
    return running;
  }
  const run = memo.chain.then(async () => {
    let result: FitResult;
    let original: Uint8Array;
    try {
      original = ref.read();
    } catch {
      remember(memo, key, { assetId: ref.assetId, size: 0, value: new PictureUnavailableError() });
      return;
    }
    try {
      result = await fitImage(original, limits, control);
    } catch (error) {
      if (error instanceof FitCancelledError) {
        // Neither fitted nor refused: whoever asks next, under a live run, fits it.
        return;
      }
      result =
        error instanceof FitImageError
          ? error
          : new FitImageError('image_unreadable', 'the picture could not be re-encoded');
    }
    remember(memo, key, {
      assetId: ref.assetId,
      size: !(result instanceof Error) && result.kind === 'fitted' ? result.image.bytes.byteLength : 0,
      value: result,
    });
  });
  const tracked = run.finally(() => {
    memo.started.delete(key);
  });
  memo.started.set(key, tracked);
  memo.chain = tracked;
  return tracked;
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What to tell the model when a picture cannot be a photo: only ever suggests
 * `kind:file` when the originals of these pictures fit this host's file limits,
 * because a byte refusal on a host whose photo and file limits are the same
 * would otherwise send the model into a second refusal.
 */
function fileAdvice(
  environment: SendToolEnvironment,
  policy: ImDeliveryPolicy,
  refs: readonly GeneratedPictureRef[],
): string {
  const platform = sendPlatform(environment.host);
  if (policy.fileBudget === null) {
    return `${platform} delivers no files here, so this picture cannot be sent at this size`;
  }
  return uploadsFit(
    policy.fileBudget,
    refs.map((ref) => ref.byteSize),
  )
    ? `kind:file sends the original as it is, within ${platform}'s file limits`
    : `the original is over ${platform}'s file limits as well, so it cannot be sent as a file either`;
}

function refusalMessage(
  environment: SendToolEnvironment,
  policy: ImDeliveryPolicy,
  refs: readonly GeneratedPictureRef[],
  ref: GeneratedPictureRef,
  code: FitFailureCode,
  detail: string,
): string {
  const platform = sendPlatform(environment.host);
  const advice = fileAdvice(environment, policy, refs);
  switch (code) {
    case 'image_pixels_too_large':
      return `${ref.fileName} is too large to be re-encoded as a ${platform} photo (${detail}); ${advice}.`;
    case 'image_aspect_ratio':
      return `${platform} refuses this shape as a photo (${detail}); ${advice}.`;
    case 'image_not_fittable':
      return `${ref.fileName} cannot be reduced enough to be a ${platform} photo (${detail}); ${advice}.`;
    case 'image_unreadable':
      return `${ref.fileName} could not be read to fit it as a ${platform} photo (${detail}); ${advice}.`;
  }
}

/** Whether this picture has to be re-encoded for these limits, decided from what the library recorded: never decoded. */
function needsFit(ref: GeneratedPictureRef, limits: ImageFitLimits): boolean {
  return !fitsLimits({ bytes: ref.byteSize, width: ref.width, height: ref.height }, limits);
}

const loaded = (ref: GeneratedPictureRef, bytes: Uint8Array): GeneratedPicture => ({
  assetId: ref.assetId,
  bytes,
  fileName: ref.fileName,
  mime: ref.mime,
  width: ref.width,
  height: ref.height,
});

const unavailable: FittedPictures = { kind: 'refused', code: UNAVAILABLE_CODE, message: UNAVAILABLE_TEXT };

/** The answer when every picture is settled, or the wait for the ones that are not. */
export type PictureFitting =
  | { readonly kind: 'ready'; readonly fitted: FittedPictures }
  | { readonly kind: 'pending'; readonly settled: Promise<void> };

/**
 * The pictures of one send as the host will take them, without waiting: a
 * picture that already satisfies the budget is read once and returned as it is,
 * byte for byte what the library holds; a picture that has to be re-encoded is
 * `pending` until its fit has settled, and asking again then gives the answer.
 * The files of a picture that is only going to be fitted are read by the fit
 * itself, one at a time. Nothing here yields before it returns.
 */
export function planPictures(
  environment: SendToolEnvironment,
  policy: ImDeliveryPolicy,
  refs: readonly GeneratedPictureRef[],
  control: FitControl,
): PictureFitting {
  const memo = memoOf(environment);
  memo.pinned = new Set(refs.map((ref) => ref.assetId));
  const budget = policy.photoBudget;
  const limits = budget === null ? undefined : limitsFor(budget, refs.length);
  const fits = (ref: GeneratedPictureRef): boolean => limits !== undefined && needsFit(ref, limits);

  const waiting = limits === undefined ? [] : refs.filter((ref) => fits(ref) && !memo.entries.has(fitKey(ref, limits)));
  if (limits !== undefined && waiting.length > 0) {
    const stopped = stopReason(environment, control.signal);
    if (stopped !== undefined) {
      return { kind: 'ready', fitted: { kind: 'stopped', reason: stopped } };
    }
    return {
      kind: 'pending',
      settled: Promise.all(waiting.map((ref) => startFit(memo, fitKey(ref, limits), ref, limits, control))).then(
        () => undefined,
      ),
    };
  }

  const out: GeneratedPicture[] = [];
  const compressed: PictureCompression[] = [];
  for (const ref of refs) {
    const answer = limits !== undefined && fits(ref) ? memo.entries.get(fitKey(ref, limits))?.value : undefined;
    if (answer instanceof PictureUnavailableError) {
      return { kind: 'ready', fitted: unavailable };
    }
    if (answer instanceof FitImageError) {
      return {
        kind: 'ready',
        fitted: {
          kind: 'refused',
          code: REFUSAL_CODES[answer.code],
          message: refusalMessage(environment, policy, refs, ref, answer.code, answer.message),
        },
      };
    }
    if (answer === undefined || answer instanceof Uint8Array || answer.kind === 'as_is') {
      try {
        out.push(loaded(ref, loadPictureBytes(environment, ref)));
      } catch {
        return { kind: 'ready', fitted: unavailable };
      }
      continue;
    }
    const { original, image } = answer;
    out.push({
      assetId: ref.assetId,
      bytes: image.bytes,
      fileName: renamed(ref.fileName, image.mime),
      mime: image.mime,
      width: image.width,
      height: image.height,
    });
    compressed.push({
      asset_id: ref.assetId,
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
  refs: readonly GeneratedPictureRef[],
  control: FitControl,
): Promise<FittedPictures> {
  for (;;) {
    const plan = planPictures(environment, policy, refs, control);
    if (plan.kind === 'ready') {
      return plan.fitted;
    }
    await plan.settled;
  }
}
