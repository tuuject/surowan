import sharp, { type Metadata } from 'sharp';

/**
 * The one place a trusted local picture is made smaller to fit a limit: the
 * photo budget of a host (a generated picture sent as a photo) and the size a
 * vision model is shown (asset keyword extraction) both go through it, so the
 * project has a single answer to "how is this picture shrunk".
 *
 * It never touches the original. The caller keeps its bytes and gets a smaller
 * copy back, or the reason there is none.
 */

/**
 * The most decoded pixels an input may have. A decode costs about three bytes
 * a pixel, so this is the most one request may ask of the process (about
 * 300 MB). It is far above anything a provider returns (4K is 8.3 million
 * pixels, a 8192 x 8192 square 67 million) and equals 10000 x 10000, the
 * largest frame a photo could ever have. The 40 million bound used elsewhere
 * belongs to pictures other people send; these are our own.
 */
export const MAX_FIT_INPUT_PIXELS = 100_000_000;

/** What a result has to satisfy; a `null` rule is not enforced. */
export interface ImageFitLimits {
  /** Most bytes the result may carry. */
  readonly maxBytes: number;
  readonly maxInputPixels: number;
  /** Most width + height. */
  readonly maxDimensionSum: number | null;
  /** Most long-side to short-side ratio. Shrinking cannot change it. */
  readonly maxAspectRatio: number | null;
  /** Most width x height of the result. */
  readonly maxPixels: number | null;
  /** The long edge every result is cut to when it is longer. */
  readonly maxLongEdge: number | null;
  /**
   * The long edge the destination shows at most. A picture that has to be
   * re-encoded anyway starts here, since pixels past it are never seen; one
   * that already fits is left as it is.
   */
  readonly displayLongEdge: number | null;
  /** `flattened` composites transparency onto white; `kept` keeps it where the output format can. */
  readonly alpha: 'flattened' | 'kept';
}

export type FitFailureCode =
  | 'image_unreadable'
  | 'image_pixels_too_large'
  | 'image_aspect_ratio'
  | 'image_not_fittable';

/**
 * What a caller that can be cancelled hands in: the signal of its run and the
 * moment it may no longer start work. Both are looked at before the picture is
 * touched and between encode attempts, never in the middle of one (sharp cannot
 * be interrupted), so a cancelled fit stops after at most one more attempt.
 */
export interface FitControl {
  readonly signal: AbortSignal | undefined;
  /** Epoch milliseconds, or `null` for none. */
  readonly deadline: number | null;
}

/** The fit was stopped by its {@link FitControl}; the picture is neither fitted nor refused. */
export class FitCancelledError extends Error {
  constructor() {
    super('the picture fit was cancelled');
    this.name = 'FitCancelledError';
  }
}

export function fitStopped(control: FitControl | undefined): boolean {
  return (
    control !== undefined &&
    (control.signal?.aborted === true || (control.deadline !== null && Date.now() >= control.deadline))
  );
}

export class FitImageError extends Error {
  readonly code: FitFailureCode;

  constructor(code: FitFailureCode, message: string) {
    super(message);
    this.name = 'FitImageError';
    this.code = code;
  }
}

export interface ImageFacts {
  readonly bytes: number;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
}

export interface FittedImage {
  readonly bytes: Buffer;
  readonly mime: 'image/jpeg' | 'image/webp';
  readonly width: number;
  readonly height: number;
}

export type FitOutcome =
  | { readonly kind: 'as_is'; readonly original: ImageFacts }
  | { readonly kind: 'fitted'; readonly original: ImageFacts; readonly image: FittedImage };

/** Quality steps of the first rung; a smaller rung needs fewer, since it has already shrunk the picture. */
const FIRST_RUNG_QUALITIES = [85, 75, 65, 55] as const;
const LATER_RUNG_QUALITIES = [75, 55] as const;
/** Long edges tried, largest first, after the starting one. 16 encodes at most. */
const RUNG_EDGES = [2048, 1600, 1280, 1024, 768, 512] as const;

/** Whether one picture's measures already satisfy every limit. */
export function fitsLimits(facts: { bytes: number; width: number; height: number }, limits: ImageFitLimits): boolean {
  const { width, height } = facts;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  return (
    facts.bytes <= limits.maxBytes &&
    (limits.maxDimensionSum === null || width + height <= limits.maxDimensionSum) &&
    (limits.maxAspectRatio === null || long / short <= limits.maxAspectRatio) &&
    (limits.maxPixels === null || width * height <= limits.maxPixels) &&
    (limits.maxLongEdge === null || long <= limits.maxLongEdge)
  );
}

/**
 * The picture shrunk to fit `limits`, `as_is` when it already does. The same
 * input and limits always produce the same attempts in the same order: JPEG at
 * stepped quality, then a smaller long edge at fewer steps, until a result is
 * within the byte limit.
 */
export async function fitImage(input: Uint8Array, limits: ImageFitLimits, control?: FitControl): Promise<FitOutcome> {
  if (fitStopped(control)) {
    throw new FitCancelledError();
  }
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  let metadata: Metadata;
  try {
    // Header only: the pixel guard below, not sharp's own, names the refusal.
    metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: false }).metadata();
  } catch {
    throw new FitImageError('image_unreadable', 'the picture could not be decoded');
  }
  const oriented = (metadata.orientation ?? 1) >= 5;
  const width = (oriented ? metadata.height : metadata.width) ?? 0;
  const height = (oriented ? metadata.width : metadata.height) ?? 0;
  if (metadata.format === undefined || width <= 0 || height <= 0) {
    throw new FitImageError('image_unreadable', 'the picture has no readable size');
  }
  const original: ImageFacts = { bytes: bytes.byteLength, mime: `image/${metadata.format}`, width, height };
  if (width * height > limits.maxInputPixels) {
    throw new FitImageError(
      'image_pixels_too_large',
      `the picture has ${width * height} pixels, more than the ${limits.maxInputPixels} that can be re-encoded`,
    );
  }
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (limits.maxAspectRatio !== null && long / short > limits.maxAspectRatio) {
    throw new FitImageError(
      'image_aspect_ratio',
      `the picture is ${width} x ${height}, a ratio over ${limits.maxAspectRatio} that shrinking cannot change`,
    );
  }
  if (fitsLimits({ bytes: bytes.byteLength, width, height }, limits)) {
    return { kind: 'as_is', original };
  }

  const translucent = metadata.hasAlpha === true && (await hasRealAlpha(bytes));
  const format = translucent && limits.alpha === 'kept' ? 'webp' : 'jpeg';
  const start = startingEdge(long, width, height, limits);
  const rungs = [start, ...RUNG_EDGES.filter((edge) => edge < start)];
  for (const [index, edge] of rungs.entries()) {
    // The long side is exactly `edge` (or the picture's own, when it is shorter); the short side follows the shape.
    const longTarget = Math.min(long, edge);
    const scale = longTarget / long;
    const target =
      width >= height
        ? { width: longTarget, height: Math.max(1, Math.round(height * scale)) }
        : { width: Math.max(1, Math.round(width * scale)), height: longTarget };
    for (const quality of index === 0 ? FIRST_RUNG_QUALITIES : LATER_RUNG_QUALITIES) {
      // Every encode is the costly step, so a run that was cancelled or timed out stops before the next one.
      if (fitStopped(control)) {
        throw new FitCancelledError();
      }
      const result = await encode(bytes, limits, target, format, quality);
      if (result === undefined) {
        throw new FitImageError('image_unreadable', 'the picture could not be re-encoded');
      }
      // A result only counts when it meets every rule as measured, not as planned.
      if (fitsLimits({ bytes: result.bytes.byteLength, width: result.width, height: result.height }, limits)) {
        return { kind: 'fitted', original, image: result };
      }
    }
  }
  throw new FitImageError('image_not_fittable', `the picture cannot be reduced under ${limits.maxBytes} bytes`);
}

/** The longest edge the first attempt may have: every size rule and the display edge applied to the source. */
function startingEdge(long: number, width: number, height: number, limits: ImageFitLimits): number {
  let edge = long;
  if (limits.maxDimensionSum !== null && width + height > limits.maxDimensionSum) {
    edge = Math.min(edge, Math.floor((long * limits.maxDimensionSum) / (width + height)));
  }
  if (limits.maxPixels !== null && width * height > limits.maxPixels) {
    edge = Math.min(edge, Math.floor(long * Math.sqrt(limits.maxPixels / (width * height))));
  }
  if (limits.maxLongEdge !== null) {
    edge = Math.min(edge, limits.maxLongEdge);
  }
  if (limits.displayLongEdge !== null) {
    edge = Math.min(edge, limits.displayLongEdge);
  }
  return Math.max(1, edge);
}

async function hasRealAlpha(bytes: Buffer): Promise<boolean> {
  try {
    const stats = await sharp(bytes, { failOn: 'error', limitInputPixels: false }).ensureAlpha().stats();
    const alpha = stats.channels[3];
    return alpha !== undefined && alpha.min < 255;
  } catch {
    return false;
  }
}

async function encode(
  bytes: Buffer,
  limits: ImageFitLimits,
  target: { readonly width: number; readonly height: number },
  format: 'jpeg' | 'webp',
  quality: number,
): Promise<FittedImage | undefined> {
  try {
    const pipeline = sharp(bytes, { failOn: 'error', limitInputPixels: limits.maxInputPixels })
      .autoOrient()
      .resize({ width: target.width, height: target.height, fit: 'fill' });
    const out =
      format === 'webp'
        ? pipeline.webp({ quality })
        : pipeline.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
    const { data, info } = await out.toBuffer({ resolveWithObject: true });
    return {
      bytes: data,
      mime: format === 'webp' ? 'image/webp' : 'image/jpeg',
      width: info.width,
      height: info.height,
    };
  } catch {
    return undefined;
  }
}
