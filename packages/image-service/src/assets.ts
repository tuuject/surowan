import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type {
  AgentAssetSummary,
  AgentPromptAsset,
  AgentPromptSummary,
  ImageAsset,
  ImageAssetSource,
  ImageListQuery,
  ListQuery,
  Page,
  PromptAsset,
} from './contracts.ts';
import { AGENT_PROMPT_PREVIEW_LENGTH, maxUploadImageBytes } from './contracts.ts';
import type { ImageDatabase } from './db.ts';
import { conflict, inputError, notFound, storageFailure } from './errors.ts';
import { type AllowedMime, decodeBase64Image, type ImageStore } from './image-store.ts';
import { images, prompts } from './schema.ts';

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * One literal-substring predicate for every list search. The pattern is a
 * bound value and the LIKE wildcards `_` and `%` are escaped with an explicit
 * `ESCAPE` clause, so a stored `IMG_1234.png` or `100%` matches itself and a
 * query never turns into a wildcard match. Without the ESCAPE clause SQLite
 * treats the backslash literally, which is why this is raw SQL and not
 * drizzle's `like()`.
 */
export function likeLiteral(column: AnySQLiteColumn | SQL, q: string): SQL {
  return sql`${column} LIKE ${`%${escapeLike(q)}%`} ESCAPE '\\'`;
}

/** Whitespace-separated terms of a list query; blank queries yield none. */
function imageAssetSearchTerms(q: string): string[] {
  return [...new Set(q.split(/\s+/u).filter((term) => term !== ''))];
}

/** One term against the image asset's four text fields. */
function imageAssetTermMatch(term: string): SQL {
  const match = or(
    likeLiteral(images.name, term),
    likeLiteral(images.description, term),
    likeLiteral(images.category, term),
    likeLiteral(images.keywords, term),
  );
  if (match === undefined) {
    throw new Error('image asset term match is empty');
  }
  return match;
}

/**
 * One already-split term against the four text fields. Generation list search
 * splits `q` itself and ANDs these predicates, so this stays a single-term
 * matcher. Empty queries match all.
 */
export function imageAssetSearch(q: string): SQL | undefined {
  return q.length === 0 ? undefined : imageAssetTermMatch(q);
}

/** How many of `terms` hit any of the four text fields. */
function imageAssetMatchScore(terms: readonly string[]): SQL {
  return terms
    .map((term) => sql`(CASE WHEN ${imageAssetTermMatch(term)} THEN 1 ELSE 0 END)`)
    .reduce((left, right) => sql`${left} + ${right}`);
}

/**
 * Image-asset list search: split `q` on whitespace, prefer rows that match every
 * term, and when none do fall back to rows that match any term, ranked by how
 * many terms they hit. A blank query matches all rows in recency order.
 */
function listImageAssetRows(
  db: ImageDatabase,
  query: ListQuery,
  scope: SQL | undefined,
): { rows: ImageRow[]; total: number } {
  const terms = imageAssetSearchTerms(query.q);
  const recency = [desc(images.createdAt), desc(images.id)] as const;
  const page = (search: SQL | undefined, order: readonly SQL[]) => {
    const where = search === undefined ? scope : scope === undefined ? search : and(scope, search);
    const total = db.select({ value: count() }).from(images).where(where).get()?.value ?? 0;
    const rows = db
      .select()
      .from(images)
      .where(where)
      .orderBy(...order)
      .limit(query.limit)
      .offset(query.offset)
      .all();
    return { rows, total };
  };

  if (terms.length === 0) {
    return page(undefined, recency);
  }

  const allMatch = and(...terms.map(imageAssetTermMatch));
  const andWhere = scope === undefined ? allMatch : and(scope, allMatch);
  const andTotal = db.select({ value: count() }).from(images).where(andWhere).get()?.value ?? 0;
  if (andTotal > 0 || terms.length === 1) {
    return page(allMatch, recency);
  }

  return page(or(...terms.map(imageAssetTermMatch)), [sql`${imageAssetMatchScore(terms)} DESC`, ...recency]);
}

function promptAssetSearch(q: string, includeBody = false): SQL | undefined {
  return q.length === 0
    ? undefined
    : or(
        likeLiteral(prompts.name, q),
        likeLiteral(prompts.description, q),
        likeLiteral(prompts.category, q),
        includeBody ? likeLiteral(prompts.body, q) : undefined,
      );
}

type PromptRow = typeof prompts.$inferSelect;
type ImageRow = typeof images.$inferSelect;

export function toPromptAsset(row: PromptRow): PromptAsset {
  return {
    id: row.id,
    name: row.name,
    body: row.body,
    description: row.description,
    category: row.category,
    agentVisible: row.agentVisible,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

/** The first `limit` UTF-16 units of a text, never ending in half a surrogate pair. */
export function clipText(text: string, limit: number): string {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
}

export function toAgentPromptSummary({ id, name, description, category, body }: AgentPromptAsset): AgentPromptSummary {
  // Keep the preview within one execute result even when JSON escaping expands the payload.
  const preview = clipText(body, AGENT_PROMPT_PREVIEW_LENGTH);
  return {
    id,
    name,
    description,
    category,
    body: preview,
    body_truncated: preview.length < body.length,
    body_length: body.length,
  };
}

export function toImageAsset(row: ImageRow): ImageAsset {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    description: row.description,
    category: row.category,
    keywords: row.keywords,
    agentVisible: row.agentVisible,
    source: row.source,
    generationId: row.generationId,
    outputIndex: row.outputIndex,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

/** The agent-facing projection: text metadata only, never bytes or file names. */
export function toAgentAssetSummary(row: ImageRow): AgentAssetSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    keywords: row.keywords,
  };
}

/** Rejects `{{` / `}}` so a prompt asset can never smuggle a recursive reference. */
function assertNoReferenceSyntax(body: string): void {
  if (body.includes('{{') || body.includes('}}')) {
    throw inputError('recursive_reference', 'Prompt 素材正文不能包含引用语法 {{ }}');
  }
}

export type PromptService = ReturnType<typeof createPromptService>;

export function createPromptService(deps: { db: ImageDatabase }) {
  const { db } = deps;

  const active = isNull(prompts.deletedAt);
  const agentVisible = and(active, eq(prompts.agentVisible, true));

  function listRows(query: ListQuery, where: SQL | undefined): Page<PromptRow> {
    const total = db.select({ value: count() }).from(prompts).where(where).get()?.value ?? 0;
    const rows = db
      .select()
      .from(prompts)
      .where(where)
      .orderBy(desc(prompts.createdAt), desc(prompts.id))
      .limit(query.limit)
      .offset(query.offset)
      .all();
    return { items: rows, total, limit: query.limit, offset: query.offset };
  }

  function list(query: ListQuery): Page<PromptAsset> {
    const page = listRows(query, and(active, promptAssetSearch(query.q)));
    return { ...page, items: page.items.map(toPromptAsset) };
  }

  function listAgentVisible(query: ListQuery): Page<AgentPromptSummary> {
    const page = listRows(query, and(agentVisible, promptAssetSearch(query.q, true)));
    return { ...page, items: page.items.map(toAgentPromptSummary) };
  }

  /** Capture all shared templates at once so replay can search their full text in memory. */
  function agentLibrary(): AgentPromptAsset[] {
    return db
      .select({
        id: prompts.id,
        name: prompts.name,
        description: prompts.description,
        category: prompts.category,
        body: prompts.body,
      })
      .from(prompts)
      .where(agentVisible)
      .orderBy(desc(prompts.createdAt), desc(prompts.id))
      .all();
  }

  function isAgentVisible(id: string): boolean {
    return (
      db
        .select({ id: prompts.id })
        .from(prompts)
        .where(and(eq(prompts.id, id), agentVisible))
        .get() !== undefined
    );
  }

  /** Archived assets stay readable so accepted generations keep their provenance. */
  function get(id: string): PromptAsset | null {
    const row = db.select().from(prompts).where(eq(prompts.id, id)).get();
    return row === undefined ? null : toPromptAsset(row);
  }

  function getActive(id: string): PromptAsset | null {
    const row = db
      .select()
      .from(prompts)
      .where(and(eq(prompts.id, id), isNull(prompts.deletedAt)))
      .get();
    return row === undefined ? null : toPromptAsset(row);
  }

  function create(input: { name: string; body: string; description: string; category: string }): PromptAsset {
    assertNoReferenceSyntax(input.body);
    const now = new Date().toISOString();
    const row: PromptRow = {
      id: randomUUID(),
      name: input.name,
      body: input.body,
      description: input.description,
      category: input.category,
      agentVisible: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    db.insert(prompts).values(row).run();
    return toPromptAsset(row);
  }

  function update(
    id: string,
    patch: {
      name?: string | undefined;
      body?: string | undefined;
      description?: string | undefined;
      category?: string | undefined;
      agentVisible?: boolean | undefined;
    },
  ): PromptAsset {
    const row = db.select().from(prompts).where(eq(prompts.id, id)).get();
    if (row === undefined) {
      throw notFound('Prompt 素材不存在');
    }
    if (row.deletedAt !== null) {
      throw conflict('asset_archived', '已归档的素材不能修改');
    }
    if (patch.body !== undefined) {
      assertNoReferenceSyntax(patch.body);
    }
    const now = new Date().toISOString();
    const next: PromptRow = {
      ...row,
      name: patch.name ?? row.name,
      body: patch.body ?? row.body,
      description: patch.description ?? row.description,
      category: patch.category ?? row.category,
      agentVisible: patch.agentVisible ?? row.agentVisible,
      updatedAt: now,
    };
    db.update(prompts).set(next).where(eq(prompts.id, id)).run();
    return toPromptAsset(next);
  }

  function remove(id: string): PromptAsset {
    const row = db.select().from(prompts).where(eq(prompts.id, id)).get();
    if (row === undefined) {
      throw notFound('Prompt 素材不存在');
    }
    if (row.deletedAt === null) {
      const now = new Date().toISOString();
      db.update(prompts).set({ deletedAt: now, updatedAt: now }).where(eq(prompts.id, id)).run();
      return toPromptAsset({ ...row, deletedAt: now, updatedAt: now });
    }
    return toPromptAsset(row);
  }

  return { list, get, getActive, create, update, remove, listAgentVisible, isAgentVisible, agentLibrary };
}

export type ImageService = ReturnType<typeof createImageService>;

export type CreateImageInput = {
  name: string;
  base64: string;
  mime: AllowedMime;
  description: string;
  category: string;
  source: ImageAssetSource;
  generationId?: string | null;
  outputIndex?: number | null;
};

export function createImageService(deps: { db: ImageDatabase; store: ImageStore }) {
  const { db, store } = deps;

  async function create(input: CreateImageInput): Promise<ImageAsset> {
    const bytes = decodeBase64Image(input.base64);
    if (bytes.length > maxUploadImageBytes) {
      throw inputError('payload_too_large', '图片超过 20MiB 上限');
    }
    const stored = await store.store({ bytes, expectedMime: input.mime });
    return persist(stored, input);
  }

  function persist(
    stored: {
      id: string;
      fileName: string;
      mime: string;
      width: number;
      height: number;
      bytes: number;
      sha256: string;
    },
    input: {
      name: string;
      description: string;
      category: string;
      source: ImageAssetSource;
      generationId?: string | null;
      outputIndex?: number | null;
    },
  ): ImageAsset {
    const now = new Date().toISOString();
    const row: ImageRow = {
      id: stored.id,
      name: input.name,
      mime: stored.mime,
      width: stored.width,
      height: stored.height,
      bytes: stored.bytes,
      sha256: stored.sha256,
      fileName: stored.fileName,
      description: input.description,
      category: input.category,
      keywords: '',
      agentVisible: false,
      source: input.source,
      generationId: input.generationId ?? null,
      outputIndex: input.outputIndex ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    db.insert(images).values(row).run();
    return toImageAsset(row);
  }

  function list(query: ImageListQuery): Page<ImageAsset> {
    const scope = and(
      isNull(images.deletedAt),
      query.sources === undefined ? undefined : inArray(images.source, [...query.sources]),
    );
    const { rows, total } = listImageAssetRows(db, query, scope);
    return { items: rows.map(toImageAsset), total, limit: query.limit, offset: query.offset };
  }

  function get(id: string): ImageAsset | null {
    const row = db.select().from(images).where(eq(images.id, id)).get();
    return row === undefined ? null : toImageAsset(row);
  }

  function update(
    id: string,
    patch: {
      name?: string | undefined;
      description?: string | undefined;
      category?: string | undefined;
      keywords?: string | undefined;
      agentVisible?: boolean | undefined;
    },
  ): ImageAsset {
    const row = db.select().from(images).where(eq(images.id, id)).get();
    if (row === undefined) {
      throw notFound('图片素材不存在');
    }
    if (row.deletedAt !== null) {
      throw conflict('asset_archived', '已归档的素材不能修改');
    }
    const now = new Date().toISOString();
    const next: ImageRow = {
      ...row,
      name: patch.name ?? row.name,
      description: patch.description ?? row.description,
      category: patch.category ?? row.category,
      keywords: patch.keywords ?? row.keywords,
      agentVisible: patch.agentVisible ?? row.agentVisible,
      updatedAt: now,
    };
    db.update(images).set(next).where(eq(images.id, id)).run();
    return toImageAsset(next);
  }

  /** Archival only: the immutable file stays on disk for history. */
  function remove(id: string): ImageAsset {
    const row = db.select().from(images).where(eq(images.id, id)).get();
    if (row === undefined) {
      throw notFound('图片素材不存在');
    }
    if (row.deletedAt === null) {
      const now = new Date().toISOString();
      db.update(images).set({ deletedAt: now, updatedAt: now }).where(eq(images.id, id)).run();
      return toImageAsset({ ...row, deletedAt: now, updatedAt: now });
    }
    return toImageAsset(row);
  }

  function readContent(id: string): { asset: ImageAsset; bytes: Buffer } {
    const asset = get(id);
    if (asset === null) {
      throw notFound('图片素材不存在');
    }
    const row = db.select().from(images).where(eq(images.id, id)).get();
    if (row === undefined) {
      throw storageFailure('image_file_missing', '图片文件不可读取');
    }
    if (!store.exists(row.fileName)) {
      throw storageFailure('image_file_missing', '图片文件不可读取');
    }
    return { asset, bytes: store.read(row.fileName) };
  }

  async function preparePreview(id: string): Promise<() => Promise<Buffer>> {
    const row = db.select({ fileName: images.fileName }).from(images).where(eq(images.id, id)).get();
    if (row === undefined) {
      throw notFound('图片素材不存在');
    }
    return await store.preparePreview(row.fileName);
  }

  function toBase64(id: string): { asset: ImageAsset; base64: string } {
    const { asset, bytes } = readContent(id);
    return { asset, base64: bytes.toString('base64') };
  }

  function listByGeneration(generationId: string): ImageAsset[] {
    return db
      .select()
      .from(images)
      .where(eq(images.generationId, generationId))
      .orderBy(images.outputIndex)
      .all()
      .map(toImageAsset);
  }

  /** The agent-visible library: promoted, non-archived assets, text metadata only. */
  function listAgentVisible(query: ListQuery): Page<AgentAssetSummary> {
    const status = and(isNull(images.deletedAt), eq(images.agentVisible, true));
    const { rows, total } = listImageAssetRows(db, query, status);
    return { items: rows.map(toAgentAssetSummary), total, limit: query.limit, offset: query.offset };
  }

  /** One agent-usable asset, or null when it is private, archived or unknown. */
  function getAgentVisible(id: string): AgentAssetSummary | null {
    const row = db
      .select()
      .from(images)
      .where(and(eq(images.id, id), isNull(images.deletedAt), eq(images.agentVisible, true)))
      .get();
    return row === undefined ? null : toAgentAssetSummary(row);
  }

  return {
    create,
    persist,
    list,
    get,
    update,
    remove,
    readContent,
    preparePreview,
    toBase64,
    listByGeneration,
    listAgentVisible,
    getAgentVisible,
  };
}
