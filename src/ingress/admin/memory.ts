import { and, desc, eq, gt, inArray, isNull, lte, or, type SQL } from 'drizzle-orm';
import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import { MemoPadStore } from '../../context/memo-pad/store.ts';
import {
  type MemoEntry,
  MEMO_DETAIL_MAX_LENGTH,
  MEMO_ID_PATTERN,
  MEMO_SUMMARY_MAX_LENGTH,
  MEMO_TTL_MAX_SECONDS,
  MEMO_TTL_MIN_SECONDS,
} from '../../context/memo-pad/index.ts';
import type { Orm } from '../../store/store.ts';
import { chats, memoPadEntries } from '../../store/schema/index.ts';
import { hostsWhere } from '../../platform/host-profile.ts';
import { HOST_KINDS, type HostKind } from '../../platform/im-host/identity.ts';
import { AdminQueryError, parseId } from '../../store/admin-query/common.ts';
import {
  chatIdentityFields,
  DEFAULT_ADMIN_HOST,
  parseHostChatIdOr,
  parseNativeHostScope,
} from '../../store/admin-query/hosts.ts';
import {
  type ListQuery,
  type Page,
  parseWindow,
  snapshotCounts,
  snapshotPage,
  timeSnapshot,
} from '../../store/admin-query/listing.ts';

export interface MemoryAdminItem {
  readonly id: string;
  readonly chat: {
    readonly host_kind: string;
    /** The frozen Telegram name: the chat id of a Telegram chat, null on any other host. */
    readonly telegram_chat_id: string | null;
    /** The chat id as its host knows it, a decimal string whatever the host. */
    readonly host_chat_id: string | null;
    readonly type: string;
    readonly title: string | null;
  };
  readonly summary: string;
  readonly detail: string;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly updated_at: string;
  readonly ttl_seconds: number | null;
  readonly remaining_seconds: number | null;
  readonly expired: boolean;
  readonly short_term: boolean;
}

export interface MemoryChatOption {
  readonly host_kind: string;
  readonly telegram_chat_id: string | null;
  readonly host_chat_id: string | null;
  readonly type: string;
  readonly title: string | null;
  readonly username: string | null;
}

const TtlSchema = Type.Union([
  Type.Integer({ minimum: MEMO_TTL_MIN_SECONDS, maximum: MEMO_TTL_MAX_SECONDS }),
  Type.Null(),
]);

/** The chat ids a Telegram client could always send; a Snowflake needs the wider shape of `CHAT_ID_PATTERN`. */
const LEGACY_CHAT_ID_PATTERN = /^-?[1-9][0-9]{0,15}$/;
const CHAT_ID_PATTERN = '^-?[1-9][0-9]{0,18}$';
const CreateMemoryBodySchema = Type.Object(
  {
    host_kind: Type.Optional(Type.Unsafe<HostKind>(Type.String({ enum: [...HOST_KINDS] }))),
    chat_id: Type.String({ pattern: CHAT_ID_PATTERN }),
    summary: Type.String({ minLength: 1, maxLength: MEMO_SUMMARY_MAX_LENGTH }),
    detail: Type.String({ minLength: 1, maxLength: MEMO_DETAIL_MAX_LENGTH }),
    ttl_seconds: Type.Optional(TtlSchema),
  },
  { additionalProperties: false },
);
const UpdateMemoryBodySchema = Type.Object(
  {
    summary: Type.Optional(Type.String({ minLength: 1, maxLength: MEMO_SUMMARY_MAX_LENGTH })),
    detail: Type.Optional(Type.String({ minLength: 1, maxLength: MEMO_DETAIL_MAX_LENGTH })),
    ttl_seconds: Type.Optional(TtlSchema),
  },
  { additionalProperties: false },
);
const createValidator = Compile(CreateMemoryBodySchema);
const updateValidator = Compile(UpdateMemoryBodySchema);

export type CreateMemoryBody = Static<typeof CreateMemoryBodySchema>;
export type UpdateMemoryBody = Static<typeof UpdateMemoryBodySchema>;

interface MemoryListRow {
  readonly id: string;
  readonly summary: string;
  readonly detail: string;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly updated_at: string;
  readonly chat_id: bigint;
  readonly chat_host_kind: string;
  readonly host_chat_id: bigint | null;
  readonly chat_type: string;
  readonly chat_title: string | null;
}

const MEMORY_LIST_FIELDS = {
  id: memoPadEntries.id,
  summary: memoPadEntries.summary,
  detail: memoPadEntries.detail,
  created_at: memoPadEntries.createdAt,
  expires_at: memoPadEntries.expiresAt,
  updated_at: memoPadEntries.updatedAt,
  chat_id: chats.id,
  chat_host_kind: chats.hostKind,
  host_chat_id: chats.hostChatId,
  chat_type: chats.type,
  chat_title: chats.title,
};

/**
 * Newest first. Memo ids are random, so both the order and the snapshot use
 * `created_at`; the id only breaks ties between rows written in one millisecond.
 */
export function listMemories(orm: Orm, query: ListQuery, now = new Date()): Page<MemoryAdminItem> {
  const window = parseWindow(query);
  const snapshot = timeSnapshot(orm, memoPadEntries.createdAt, memoPadEntries.createdAt, query.as_of);
  const scope = parseNativeHostScope(query);
  const conditions: SQL[] = [eq(chats.hostKind, scope.hostKind)];
  const nowIso = now.toISOString();
  if (scope.hostChatId !== undefined) {
    conditions.push(eq(chats.hostChatId, scope.hostChatId));
  }
  if (query.state !== undefined && query.state !== null && query.state.length > 0) {
    if (query.state === 'active') {
      conditions.push(or(isNull(memoPadEntries.expiresAt), gt(memoPadEntries.expiresAt, nowIso)) as SQL);
    } else if (query.state === 'expired') {
      conditions.push(lte(memoPadEntries.expiresAt, nowIso));
    } else if (query.state === 'short') {
      conditions.push(gt(memoPadEntries.expiresAt, nowIso));
    } else if (query.state === 'long') {
      conditions.push(isNull(memoPadEntries.expiresAt));
    } else {
      throw new AdminQueryError('invalid_state', 'state must be active, expired, short, or long');
    }
  }
  const count = orm
    .select(snapshotCounts(snapshot))
    .from(memoPadEntries)
    .innerJoin(chats, eq(chats.id, memoPadEntries.chatId))
    .where(and(...conditions))
    .get();
  const rows = orm
    .select(MEMORY_LIST_FIELDS)
    .from(memoPadEntries)
    .innerJoin(chats, eq(chats.id, memoPadEntries.chatId))
    .where(and(...conditions, snapshot.within))
    .orderBy(desc(memoPadEntries.createdAt), desc(memoPadEntries.id))
    .limit(window.limit)
    .offset(window.offset)
    .all();
  return snapshotPage(
    rows.map((row) => toItem(row, nowIso)),
    count,
    window,
    snapshot,
  );
}

/** The chats a memory can be filed under: Telegram's unless `?host=` names another host that has chat ids. */
export function listMemoryChats(orm: Orm, query: { readonly host?: string | null } = {}): readonly MemoryChatOption[] {
  const { hostKind } = parseNativeHostScope({ host: query.host });
  return orm
    .select({
      host_kind: chats.hostKind,
      host_chat_id: chats.hostChatId,
      type: chats.type,
      title: chats.title,
      username: chats.username,
    })
    .from(chats)
    .where(eq(chats.hostKind, hostKind))
    .orderBy(chats.hostChatId)
    .all()
    .map((row) => ({
      ...chatIdentityFields(row.host_kind, row.host_chat_id),
      type: row.type,
      title: row.title,
      username: row.username,
    }));
}

export function createMemory(orm: Orm, body: CreateMemoryBody, now = new Date()): MemoryAdminItem {
  const hostKind = body.host_kind ?? DEFAULT_ADMIN_HOST;
  // A Telegram client reads its ids as it always did; any other host's id is its own kind.
  const chatId = parseHostChatIdOr(hostKind, body.chat_id, 'chat_id', (value) => parseId(value, 'chat_id'));
  const chat = orm
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.hostKind, hostKind), eq(chats.hostChatId, chatId)))
    .get();
  if (chat === undefined) {
    throw new AdminQueryError('chat_not_found', 'This chat has not been seen by the bot', 404);
  }
  const entry = new MemoPadStore(orm).create(
    chat.id,
    {
      summary: body.summary,
      detail: body.detail,
      ttlSeconds: body.ttl_seconds === null ? undefined : body.ttl_seconds,
    },
    now,
  );
  return getItem(orm, entry.id, now);
}

/** Returns the previous detail so the caller can clean up its blobs. */
export function updateMemory(
  orm: Orm,
  id: string,
  body: UpdateMemoryBody,
  now = new Date(),
): { readonly item: MemoryAdminItem; readonly previousDetail: string; readonly chatId: bigint } {
  const existing = memoryEntry(orm, id);
  if (existing === undefined) {
    throw new AdminQueryError('not_found', 'Memory does not exist', 404);
  }
  const updated = new MemoPadStore(orm).update(
    id,
    existing.chatId,
    {
      ...(body.summary === undefined ? {} : { summary: body.summary }),
      ...(body.detail === undefined ? {} : { detail: body.detail }),
      ...(body.ttl_seconds === undefined ? {} : { ttlSeconds: body.ttl_seconds === null ? null : body.ttl_seconds }),
    },
    now,
  );
  if (updated === undefined) {
    throw new AdminQueryError('not_found', 'Memory does not exist', 404);
  }
  return { item: getItem(orm, id, now), previousDetail: existing.detail, chatId: existing.chatId };
}

/** Returns the removed entry so the caller can clean up its blobs. */
export function deleteMemory(orm: Orm, id: string): MemoEntry {
  const existing = memoryEntry(orm, id);
  if (existing === undefined) {
    throw new AdminQueryError('not_found', 'Memory does not exist', 404);
  }
  new MemoPadStore(orm).remove(id, existing.chatId);
  return existing;
}

export function parseMemoryId(value: string): string {
  if (!new RegExp(MEMO_ID_PATTERN).test(value)) {
    throw new AdminQueryError('invalid_id', 'id must be a memory id');
  }
  return value;
}

export function parseCreateMemoryBody(value: unknown): CreateMemoryBody {
  const invalid = new AdminQueryError(
    'invalid_body',
    `chat_id, summary (1-${MEMO_SUMMARY_MAX_LENGTH}), and detail (1-${MEMO_DETAIL_MAX_LENGTH}) are required`,
  );
  if (!createValidator.Check(value)) {
    throw invalid;
  }
  // Telegram ids are at most 16 digits; the wider shape exists for Snowflakes only.
  if ((value.host_kind ?? DEFAULT_ADMIN_HOST) === DEFAULT_ADMIN_HOST && !LEGACY_CHAT_ID_PATTERN.test(value.chat_id)) {
    throw invalid;
  }
  return value;
}

export function parseUpdateMemoryBody(value: unknown): UpdateMemoryBody {
  if (!updateValidator.Check(value)) {
    throw new AdminQueryError('invalid_body', 'summary, detail, or ttl_seconds is invalid');
  }
  if (value.summary === undefined && value.detail === undefined && value.ttl_seconds === undefined) {
    throw new AdminQueryError('invalid_body', 'At least one of summary, detail, or ttl_seconds is required');
  }
  return value;
}

/** The hosts whose memories the panel manages: those with configured chats of their own. */
const MEMORY_HOSTS = hostsWhere((profile) => profile.chatSource === 'config');

function memoryEntry(orm: Orm, id: string): MemoEntry | undefined {
  const row = orm
    .select(MEMORY_LIST_FIELDS)
    .from(memoPadEntries)
    .innerJoin(chats, eq(chats.id, memoPadEntries.chatId))
    .where(and(inArray(chats.hostKind, [...MEMORY_HOSTS]), eq(memoPadEntries.id, id)))
    .get();
  if (row === undefined) {
    return undefined;
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    summary: row.summary,
    detail: row.detail,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

function getItem(orm: Orm, id: string, now: Date): MemoryAdminItem {
  const row = orm
    .select(MEMORY_LIST_FIELDS)
    .from(memoPadEntries)
    .innerJoin(chats, eq(chats.id, memoPadEntries.chatId))
    .where(and(inArray(chats.hostKind, [...MEMORY_HOSTS]), eq(memoPadEntries.id, id)))
    .get();
  if (row === undefined) {
    throw new Error('Memory row vanished after write');
  }
  return toItem(row, now.toISOString());
}

function toItem(row: MemoryListRow, nowIso: string): MemoryAdminItem {
  const expiresAt = row.expires_at;
  const remainingSeconds = expiresAt === null ? null : Math.round((Date.parse(expiresAt) - Date.parse(nowIso)) / 1_000);
  return {
    id: row.id,
    chat: {
      ...chatIdentityFields(row.chat_host_kind, row.host_chat_id),
      type: row.chat_type,
      title: row.chat_title,
    },
    summary: row.summary,
    detail: row.detail,
    created_at: row.created_at,
    expires_at: expiresAt,
    updated_at: row.updated_at,
    ttl_seconds:
      expiresAt === null ? null : Math.max(0, Math.round((Date.parse(expiresAt) - Date.parse(row.created_at)) / 1_000)),
    remaining_seconds: remainingSeconds,
    expired: remainingSeconds !== null && remainingSeconds <= 0,
    short_term: expiresAt !== null,
  };
}
