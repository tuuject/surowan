import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { and, eq, lt, notExists, sql } from 'drizzle-orm';
import sharp, { type Metadata } from 'sharp';
import { PLAYGROUND_MAX_PICTURE_BYTES, PLAYGROUND_MAX_PICTURE_PIXELS } from '../../platform/im-host/policy.ts';
import { media, playgroundAssets } from '../../store/schema/index.ts';
import type { Orm } from '../../store/store.ts';

/** The only formats a room may hold. Everything else is refused by content. */
export type LocalImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

const IMAGE_FORMATS: Readonly<Record<LocalImageMime, string>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EXTENSIONS: Readonly<Record<LocalImageMime, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * A room image is a static still, not an animation or a document. The limits are
 * the host policy's own (`PLAYGROUND_MAX_PICTURE_*`), so what the room declares
 * as its photo budget is exactly what its store enforces.
 */
const MAX_ASSET_BYTES = PLAYGROUND_MAX_PICTURE_BYTES;
const MAX_ASSET_PIXELS = PLAYGROUND_MAX_PICTURE_PIXELS;
const ASSET_ID_PATTERN = /^[a-f0-9]{32}$/;

export type LocalAssetRejection =
  | 'empty'
  | 'too_large'
  | 'unsupported_type'
  | 'type_mismatch'
  | 'corrupt'
  | 'too_many_pixels'
  | 'animated';

export class LocalAssetRejected extends Error {
  readonly reason: LocalAssetRejection;

  constructor(reason: LocalAssetRejection, message: string) {
    super(message);
    this.name = 'LocalAssetRejected';
    this.reason = reason;
  }
}

export interface LocalAssetInput {
  readonly bytes: Uint8Array;
  /** MIME type as claimed by the uploader; must match the real content. */
  readonly declaredMime: string;
  readonly name?: string;
}

export interface LocalAsset {
  readonly id: string;
  readonly chatId: bigint;
  readonly sha256: string;
  readonly mime: LocalImageMime;
  readonly byteSize: number;
  readonly width: number;
  readonly height: number;
  /** Absolute path of the stored file; never derived from a caller string. */
  readonly path: string;
}

/**
 * Detect an image by its magic bytes.
 *
 * The uploader's claim is never trusted: an SVG, an HTML page or a `.png` that
 * is really a zip has no signature here and is refused.
 */
export function sniffImageMime(bytes: Uint8Array): LocalImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((byte, index) => bytes[index] === byte)) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface PlaygroundAssetStoreOptions {
  readonly orm: Orm;
  /** Directory that owns local room assets; files are never written elsewhere. */
  readonly root: string;
  readonly now?: () => Date;
  readonly maxBytes?: number;
  readonly maxPixels?: number;
}

/**
 * Local static images shared by room uploads and MCP tool results.
 * Existing table and directory names remain stable for stored installations.
 *
 * Validation happens on the bytes, storage is confined to `root`, and the row
 * is the only way back to a file: no caller may name a path.
 */
export class PlaygroundAssetStore {
  readonly #orm: Orm;
  readonly #root: string;
  readonly #now: () => Date;
  readonly #maxBytes: number;
  readonly #maxPixels: number;
  /**
   * Assets `ingest` handed to a second caller by content. Their creator may
   * still roll back, but someone else now holds the id, so `discard` leaves
   * them to the sweep's retention window instead.
   */
  readonly #shared = new Set<string>();

  constructor(options: PlaygroundAssetStoreOptions) {
    this.#orm = options.orm;
    this.#root = resolve(options.root);
    this.#now = options.now ?? (() => new Date());
    this.#maxBytes = options.maxBytes ?? MAX_ASSET_BYTES;
    this.#maxPixels = options.maxPixels ?? MAX_ASSET_PIXELS;
  }

  ids(chatId: bigint): string[] {
    return this.#orm
      .select({ id: playgroundAssets.id })
      .from(playgroundAssets)
      .where(eq(playgroundAssets.chatId, chatId))
      .all()
      .map((row) => row.id);
  }

  /**
   * Refuse a payload exactly as `ingest` would, without writing anything. A
   * caller storing several pictures as one unit checks them all first, so a
   * bad later picture cannot leave the earlier ones behind.
   */
  async validate(input: LocalAssetInput): Promise<void> {
    await this.#validated(input);
  }

  /**
   * Store one picture. `created` is false when the room already held the same
   * bytes: that asset belongs to someone else and must not be discarded.
   */
  async ingest(chatId: bigint, input: LocalAssetInput): Promise<LocalAsset & { readonly created: boolean }> {
    const { sniffed, width, height } = await this.#validated(input);

    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const existing = this.#byContent(chatId, sha256);
    if (existing !== undefined) {
      this.#renew(existing.id);
      this.#shared.add(existing.id);
      return { ...existing, created: false };
    }

    const id = randomBytes(16).toString('hex');
    const relativePath = join(chatId.toString(), `${id}.${EXTENSIONS[sniffed]}`);
    const absolute = this.#absolute(relativePath);
    await mkdir(dirname(absolute), { recursive: true, mode: 0o700 });
    const temporary = `${absolute}.${randomBytes(6).toString('hex')}.part`;
    await writeFile(temporary, input.bytes, { flag: 'wx', mode: 0o600 });
    await rename(temporary, absolute);

    // A concurrent upload of the same bytes may have won between the lookup
    // above and here. The content index decides: the loser drops its file and
    // returns the winner, so both submissions see one asset.
    const inserted = this.#orm
      .insert(playgroundAssets)
      .values({
        id,
        chatId,
        sha256,
        mime: sniffed,
        byteSize: BigInt(input.bytes.byteLength),
        width: BigInt(width),
        height: BigInt(height),
        storagePath: relativePath,
        state: 'staged',
        lastUsedAt: this.#now().toISOString(),
        createdAt: this.#now().toISOString(),
      })
      .onConflictDoNothing({ target: [playgroundAssets.chatId, playgroundAssets.sha256] })
      .returning({ id: playgroundAssets.id })
      .get();
    if (inserted === undefined) {
      await rm(absolute, { force: true });
      const winner = this.#byContent(chatId, sha256);
      if (winner === undefined) {
        throw new Error('Concurrent image upload left no asset row');
      }
      this.#renew(winner.id);
      this.#shared.add(winner.id);
      return { ...winner, created: false };
    }

    return {
      id,
      chatId,
      sha256,
      mime: sniffed,
      byteSize: input.bytes.byteLength,
      width,
      height,
      path: absolute,
      created: true,
    };
  }

  /**
   * Undo an `ingest` that created an asset nobody uses yet. The row is claimed
   * by deleting it only while no media row references it, exactly like the
   * sweep, so an asset that became a message meanwhile is kept. One that was
   * handed to another caller meanwhile is kept too.
   */
  async discard(assetId: string): Promise<void> {
    if (this.#shared.has(assetId)) {
      return;
    }
    const row = this.#orm
      .select({ path: playgroundAssets.storagePath })
      .from(playgroundAssets)
      .where(eq(playgroundAssets.id, assetId))
      .get();
    if (row === undefined) {
      return;
    }
    const claimed = this.#orm
      .delete(playgroundAssets)
      .where(
        and(
          eq(playgroundAssets.id, assetId),
          notExists(this.#orm.select({ id: media.id }).from(media).where(eq(media.localAssetId, playgroundAssets.id))),
          noToolImageReferences(),
        ),
      )
      .run();
    if (claimed.changes === 1) {
      await rm(this.#absolute(row.path), { force: true });
    }
  }

  async #validated(input: LocalAssetInput): Promise<{ sniffed: LocalImageMime; width: number; height: number }> {
    if (input.bytes.byteLength === 0) {
      throw new LocalAssetRejected('empty', 'Image upload is empty');
    }
    if (input.bytes.byteLength > this.#maxBytes) {
      throw new LocalAssetRejected('too_large', 'Image upload exceeds the size limit');
    }
    const declared = input.declaredMime.trim().toLowerCase();
    if (!isLocalImageMime(declared)) {
      throw new LocalAssetRejected('unsupported_type', `Unsupported image type: ${input.declaredMime}`);
    }
    const sniffed = sniffImageMime(input.bytes);
    if (sniffed === null) {
      throw new LocalAssetRejected('unsupported_type', 'Upload is not a JPEG, PNG or WebP image');
    }
    if (sniffed !== declared) {
      throw new LocalAssetRejected('type_mismatch', 'Declared image type does not match the content');
    }
    if (sniffed === 'image/png' && isAnimatedPng(input.bytes)) {
      throw new LocalAssetRejected('animated', 'Animated images are not supported');
    }
    const { width, height } = await this.#inspect(input.bytes, sniffed);
    return { sniffed, width, height };
  }

  /** Point an asset at the message media row that now owns it. */
  markAttached(assetId: string, mediaId: bigint): void {
    this.#orm
      .update(playgroundAssets)
      .set({ state: 'attached', mediaId, attachedAt: this.#now().toISOString() })
      .where(eq(playgroundAssets.id, assetId))
      .run();
  }

  /**
   * One stored asset of one room, staged or attached. A caller that names an
   * asset id gets the room's own row or nothing: ids are never resolved across
   * rooms, and the returned values are the stored ones, not the caller's.
   */
  assetFor(chatId: bigint, assetId: string): LocalAsset | null {
    if (!ASSET_ID_PATTERN.test(assetId)) {
      return null;
    }
    const row = this.#orm
      .select()
      .from(playgroundAssets)
      .where(and(eq(playgroundAssets.id, assetId), eq(playgroundAssets.chatId, chatId)))
      .get();
    if (row === undefined || !isLocalImageMime(row.mime)) {
      return null;
    }
    return {
      id: row.id,
      chatId: row.chatId,
      sha256: row.sha256,
      mime: row.mime,
      byteSize: Number(row.byteSize),
      width: Number(row.width),
      height: Number(row.height),
      path: this.#absolute(row.storagePath),
    };
  }

  /** Resolve an asset id to its stored file. Unknown ids resolve to null. */
  resolve(assetId: string): { path: string; mime: LocalImageMime; width: number; height: number } | null {
    if (!ASSET_ID_PATTERN.test(assetId)) {
      return null;
    }
    const [row] = this.#orm.select().from(playgroundAssets).where(eq(playgroundAssets.id, assetId)).all();
    if (row === undefined) {
      return null;
    }
    if (!isLocalImageMime(row.mime)) {
      return null;
    }
    return {
      path: this.#absolute(row.storagePath),
      mime: row.mime,
      width: Number(row.width),
      height: Number(row.height),
    };
  }

  async read(assetId: string): Promise<Uint8Array | null> {
    const asset = this.resolve(assetId);
    if (asset === null) {
      return null;
    }
    try {
      return await readFile(asset.path);
    } catch {
      return null;
    }
  }

  /**
   * Remove uploads that never became a message, and files whose row is gone.
   *
   * Attached assets are kept: history still references them. A staged upload is
   * disposable once the retention window has passed.
   */
  async sweep(options: { readonly staleAfterMs?: number } = {}): Promise<{ staged: number; orphans: number }> {
    const staleAfterMs = options.staleAfterMs ?? 60 * 60 * 1000;
    const cutoff = new Date(this.#now().getTime() - staleAfterMs).toISOString();
    // An asset is disposable once no media row points at it: a staged upload
    // that never became a message, or one whose every message was pruned.
    // One asset can back several messages (uploads dedupe by content), so
    // `media_id`, which names only the latest attachment, is not the test.
    // Claim the whole batch in one statement: the reference set is extracted
    // once, and the reference check and row deletion share one SQLite snapshot.
    // This is the cutoff for submissions: admission rejects a claimed asset
    // even while its file is still being removed after the first await.
    const stale = this.#orm
      .delete(playgroundAssets)
      .where(
        and(
          lt(sql`COALESCE(${playgroundAssets.lastUsedAt}, ${playgroundAssets.createdAt})`, cutoff),
          notExists(this.#orm.select({ id: media.id }).from(media).where(eq(media.localAssetId, playgroundAssets.id))),
          noToolImageReferences(),
        ),
      )
      .returning({ id: playgroundAssets.id, path: playgroundAssets.storagePath })
      .all();

    let staged = 0;
    for (const asset of stale) {
      this.#shared.delete(asset.id);
      await rm(this.#absolute(asset.path), { force: true });
      staged += 1;
    }

    const orphans = await this.#sweepOrphanFiles(cutoff);
    return { staged, orphans };
  }

  async #inspect(bytes: Uint8Array, mime: LocalImageMime): Promise<{ width: number; height: number }> {
    let metadata: Metadata;
    try {
      const image = sharp(bytes, { failOn: 'error', limitInputPixels: this.#maxPixels });
      metadata = await image.metadata();
      // `metadata()` reads only the header. Decoding every pixel here refuses
      // a truncated or corrupt payload before it becomes a room message.
      await image.stats();
    } catch {
      throw new LocalAssetRejected('corrupt', 'Image could not be decoded');
    }
    if (metadata.format !== IMAGE_FORMATS[mime]) {
      throw new LocalAssetRejected('type_mismatch', 'Decoded image format does not match the declared type');
    }
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width < 1 || height < 1) {
      throw new LocalAssetRejected('corrupt', 'Image has no usable dimensions');
    }
    if (width * height > this.#maxPixels) {
      throw new LocalAssetRejected('too_many_pixels', 'Image exceeds the pixel limit');
    }
    if ((metadata.pages ?? 1) > 1) {
      throw new LocalAssetRejected('animated', 'Animated images are not supported');
    }
    return { width, height };
  }

  /** Keep a reused staged image alive while its caller is still constructing the result. */
  #renew(id: string): void {
    this.#orm
      .update(playgroundAssets)
      .set({ lastUsedAt: this.#now().toISOString() })
      .where(eq(playgroundAssets.id, id))
      .run();
  }

  #byContent(chatId: bigint, sha256: string): LocalAsset | undefined {
    const [row] = this.#orm
      .select()
      .from(playgroundAssets)
      .where(and(eq(playgroundAssets.chatId, chatId), eq(playgroundAssets.sha256, sha256)))
      .all();
    if (row === undefined || !isLocalImageMime(row.mime)) {
      return undefined;
    }
    return {
      id: row.id,
      chatId: row.chatId,
      sha256: row.sha256,
      mime: row.mime,
      byteSize: Number(row.byteSize),
      width: Number(row.width),
      height: Number(row.height),
      path: this.#absolute(row.storagePath),
    };
  }

  #absolute(storagePath: string): string {
    const absolute = resolve(this.#root, storagePath);
    const inside = absolute === this.#root || absolute.startsWith(`${this.#root}${sep}`);
    if (!inside) {
      throw new LocalAssetRejected('unsupported_type', 'Asset path escapes the media root');
    }
    return absolute;
  }

  async #sweepOrphanFiles(cutoff: string): Promise<number> {
    let removed = 0;
    let entries: string[];
    try {
      entries = await readdir(this.#root);
    } catch {
      return 0;
    }
    for (const room of entries) {
      const roomDir = join(this.#root, room);
      let files: string[];
      try {
        const info = await stat(roomDir);
        if (!info.isDirectory()) {
          continue;
        }
        files = await readdir(roomDir);
      } catch {
        continue;
      }
      for (const file of files) {
        const path = join(roomDir, file);
        if (this.#hasRow(relative(this.#root, path))) {
          continue;
        }
        try {
          const info = await stat(path);
          if (info.mtime.toISOString() >= cutoff) {
            continue;
          }
          await rm(path, { force: true });
          removed += 1;
        } catch {}
      }
    }
    return removed;
  }

  #hasRow(storagePath: string): boolean {
    const [row] = this.#orm
      .select({ id: playgroundAssets.id })
      .from(playgroundAssets)
      .where(eq(playgroundAssets.storagePath, storagePath))
      .all();
    return row !== undefined;
  }
}

export function isLocalImageMime(value: string): value is LocalImageMime {
  return value === 'image/jpeg' || value === 'image/png' || value === 'image/webp';
}

/**
 * Whether a PNG carries an APNG animation control chunk.
 *
 * libvips decodes an APNG as its default frame and reports one page, so the
 * page count cannot tell. The `acTL` chunk must precede the first `IDAT`, so
 * only the chunks before it are walked.
 */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (type === 'acTL') {
      return true;
    }
    if (type === 'IDAT' || type === 'IEND') {
      return false;
    }
    offset += 12 + length;
  }
  return false;
}

/** Use the installed asset location for both uploads and tool images. */
export function localImageAssets(orm: Orm, dataDir: string): PlaygroundAssetStore {
  return new PlaygroundAssetStore({ orm, root: join(dataDir, 'images', 'playground') });
}

/** Audit retention must not delete bytes still referenced by canonical history. */
function noToolImageReferences() {
  // An uncorrelated UNION builds a reusable membership set once per statement.
  // Missing/null ids must be excluded: a NULL in NOT IN would retain every row.
  // context_messages is never pruned by retention, so only tool results are
  // parsed; user and assistant payloads cannot carry tool image references.
  return sql`${playgroundAssets.id} NOT IN (
    SELECT json_extract(image.value, '$.assetId') FROM context_messages cm,
      json_each(cm.payload_json, '$.details.toolImages.items') image
    WHERE cm.role = 'toolResult' AND json_extract(image.value, '$.assetId') IS NOT NULL
    UNION
    SELECT json_extract(image.value, '$.assetId') FROM tool_calls tc,
      json_each(tc.result_content_json, '$.details.toolImages.items') image
    WHERE tc.result_content_json IS NOT NULL AND json_extract(image.value, '$.assetId') IS NOT NULL
  )`;
}
