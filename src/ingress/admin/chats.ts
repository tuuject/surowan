import { and, eq, inArray, sql } from 'drizzle-orm';
import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import type { MemoBlobStore } from '../../context/memo-pad/blobs.ts';
import type {
  AgentSettings,
  FileChat,
  FileConfig,
  RawConfig,
  TelegramSectionConfig,
} from '../../platform/config/index.ts';
import type { ConfigEdit } from '../../platform/config/write.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { resolveProactiveReply } from '../../platform/proactive-reply.ts';
import { supportedThinkingLevels } from '../../platform/thinking-levels.ts';
import type { BusinessStore } from '../../store/store.ts';
import { telegramChatIdentity } from '../../store/chat-identity.ts';
import { telegramHostScope } from '../../store/host-scope.ts';
import { chatMigrations, chats } from '../../store/schema/index.ts';
import { conversations, invocations } from '../../store/schema/index.ts';
import { AdminQueryError } from './audit/shared.ts';
import { supervisedRestartEnabled } from './providers/read.ts';
import { resolveAgentSettings } from '../../platform/config/resolve.ts';
import { ThinkingLevelSchema } from '../../platform/config/schema-model.ts';

const ChatIdSchema = Type.String({ pattern: '^-?[1-9][0-9]{0,15}$' });
const TopicIdSchema = Type.String({ pattern: '^[1-9][0-9]{0,15}$' });
const ProbabilitySchema = Type.Number({ minimum: 0, maximum: 1 });
const ProactiveReplyBodySchema = Type.Union([
  Type.Object({ mode: Type.Literal('inherit') }, { additionalProperties: false }),
  Type.Object({ mode: Type.Literal('off') }, { additionalProperties: false }),
  Type.Object(
    {
      mode: Type.Literal('custom'),
      base_probability: ProbabilitySchema,
      increment: ProbabilitySchema,
      hard_pity: Type.Integer({ minimum: 1 }),
    },
    { additionalProperties: false },
  ),
]);
const proactiveReplyValidator = Compile(ProactiveReplyBodySchema);
const GroupMemoryBodySchema = Type.Object(
  {
    enabled: Type.Boolean(),
    idle_minutes: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1_440 }), Type.Null()])),
    thirty_hour_clock: Type.Optional(
      Type.Union([Type.Literal('off'), Type.Literal('non_overlapping'), Type.Literal('overlapping')]),
    ),
  },
  { additionalProperties: false },
);
const groupMemoryValidator = Compile(GroupMemoryBodySchema);
const SettingsProperties = {
  topic_ids: Type.Union([Type.Array(TopicIdSchema, { minItems: 1, uniqueItems: true }), Type.Null()]),
  provider: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  model: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
  thinking_level: Type.Union([ThinkingLevelSchema, Type.Null()]),
};
// An update may also confirm stopping the runs still on the model it replaces
// (see `model-switch.ts`); a new Chat has none.
const SettingsSchema = Type.Object(
  { ...SettingsProperties, abort_running: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);
const CreateSchema = Type.Object({ id: ChatIdSchema, ...SettingsProperties }, { additionalProperties: false });
const settingsValidator = Compile(SettingsSchema);
const createValidator = Compile(CreateSchema);

export type ChatSettingsBody = Static<typeof SettingsSchema>;
export type CreateChatBody = Static<typeof CreateSchema>;

/** Configuration IDs are numbers, but HTTP IDs stay strings until the safe-integer check. */
export function parseChatId(value: string): number {
  if (!/^-?[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AdminQueryError('invalid_chat_id', 'Chat ID must be a nonzero safe integer');
  }
  return Number(value);
}

export function parseChatSettings(value: unknown): ChatSettingsBody {
  if (!settingsValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected topic_ids, provider, model and thinking_level (and optionally abort_running); use null to inherit or allow all topics',
    );
  }
  return value;
}

export function parseCreateChat(value: unknown): CreateChatBody {
  if (!createValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected a string Chat ID and topic_ids, provider, model and thinking_level',
    );
  }
  return value;
}

export type GroupMemoryBody = Static<typeof GroupMemoryBodySchema>;

export function parseGroupMemory(value: unknown): GroupMemoryBody {
  if (!groupMemoryValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected { enabled: boolean, idle_minutes?: 1-1440 | null, thirty_hour_clock?: "off" | "non_overlapping" | "overlapping" }',
    );
  }
  return value;
}

export type ProactiveReplyBody = Static<typeof ProactiveReplyBodySchema>;

export function parseProactiveReply(value: unknown): ProactiveReplyBody {
  if (!proactiveReplyValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected { mode: "inherit" | "off" } or { mode: "custom", base_probability, increment, hard_pity }',
    );
  }
  return value;
}

function managedSettings(body: Omit<ChatSettingsBody, 'abort_running'>): Omit<FileChat, 'id'> {
  if ((body.provider === null) !== (body.model === null)) {
    throw new AdminQueryError('invalid_model_reference', 'provider and model must both be set or both be null');
  }
  // An inherited thinking level would tie the global default to this Chat's model:
  // a later global change could then be rejected because of a Chat it never names.
  if (body.provider !== null && body.thinking_level === null) {
    throw new AdminQueryError('thinking_level_required', 'A Chat model override must also set thinking_level');
  }
  const topicIds = body.topic_ids?.map((id) => {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new AdminQueryError('invalid_topic_id', 'Topic IDs must be positive safe integers');
    }
    return number;
  });
  return {
    ...(topicIds === undefined ? {} : { topic_ids: topicIds }),
    ...(body.provider === null ? {} : { provider: body.provider }),
    ...(body.model === null ? {} : { model: body.model }),
    ...(body.thinking_level === null ? {} : { thinking_level: body.thinking_level }),
  };
}

/** The file's Chat allowlist; a configuration without a `telegram` section has none. */
function fileChats(file: FileConfig): TelegramSectionConfig['chats'] {
  return file.telegram?.chats ?? [];
}

export function createChat(file: FileConfig, body: CreateChatBody): ConfigEdit[] {
  const id = parseChatId(body.id);
  const chats = fileChats(file);
  if (chats.some((chat) => chat.id === id)) {
    throw new AdminQueryError('chat_exists', `Chat ${id} is already configured`, 409);
  }
  return [{ path: ['telegram', 'chats', chats.length], value: { id, ...managedSettings(body) } }];
}

function chatIndex(file: FileConfig, id: number): number {
  const index = fileChats(file).findIndex((chat) => chat.id === id);
  if (index < 0) {
    throw new AdminQueryError('chat_not_found', `Chat ${id} is not configured in the file`, 404);
  }
  return index;
}

export function updateChat(file: FileConfig, id: number, body: ChatSettingsBody): ConfigEdit[] {
  const index = chatIndex(file, id);
  const current = fileChats(file)[index];
  const settings = managedSettings(body);
  const edits: ConfigEdit[] = [];
  // Edit only the managed fields, preserving instructions, participation and other Chat settings.
  for (const key of ['topic_ids', 'provider', 'model', 'thinking_level'] as const) {
    if (JSON.stringify(current?.[key]) !== JSON.stringify(settings[key])) {
      edits.push({ path: ['telegram', 'chats', index, key], value: settings[key] });
    }
  }
  return edits;
}

export function deleteChat(file: FileConfig, id: number): ConfigEdit[] {
  // Retained data must remain explicitly purgeable after a timed-out delete or
  // a file-only removal, without restoring the Chat's authorization.
  const index = fileChats(file).findIndex((chat) => chat.id === id);
  if (index < 0) {
    return [];
  }
  // The allowlist may become empty: it just means no Chat is processed until one
  // is added again. The `telegram` section itself stays, because a token may
  // still be configured and the panel never deletes the section.
  return [{ path: ['telegram', 'chats', index], value: undefined }];
}

/** Running invocation ids whose Conversation belongs to the configured Chat. */
export function runningInvocationIdsForTelegramChat(store: BusinessStore, telegramChatId: bigint): bigint[] {
  const runtimeIds = telegramChatIdentity(store, [telegramChatId]);
  return store.orm
    .select({ id: invocations.id })
    .from(invocations)
    .innerJoin(conversations, eq(conversations.id, invocations.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(and(telegramHostScope(), inArray(chats.hostChatId, runtimeIds), eq(invocations.state, 'running')))
    .all()
    .map((row) => row.id);
}

/**
 * Deletes one Telegram Chat's stored data after its configuration removal was
 * applied: Memo Pad rows and blob files, conversations, contexts, messages and
 * tasks. A configured Chat id may resolve through `chat_migrations` to the
 * runtime Chat row that actually owns the data, so every matching row is
 * removed. Files are deleted after the rows: a failed file cleanup can only
 * leave an orphan file, never a live row pointing at a missing one.
 */
export async function deleteTelegramChatData(
  store: BusinessStore,
  memoBlobs: MemoBlobStore,
  telegramChatId: bigint,
): Promise<boolean> {
  const runtimeIds = telegramChatIdentity(store, [telegramChatId]);
  const chatRows = store.orm
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.hostKind, 'telegram'), inArray(chats.hostChatId, runtimeIds)))
    .all();
  if (chatRows.length === 0) {
    return false;
  }
  const blobPaths = chatRows.flatMap((chat) => memoBlobs.storagePaths(chat.id));
  store.orm.transaction(
    () => {
      for (const chat of chatRows) {
        // Several owned rows use NO ACTION instead of a cascade, so the delete
        // order matters: host sends and context pointers first, then invocations
        // (their children cascade), then buckets, then the message/revision cycle
        // and finally the Chat itself.
        store.orm.run(sql`
          DELETE FROM host_sends
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
             OR tool_call_id IN (
               SELECT tc.id FROM tool_calls tc
               JOIN invocations i ON i.id = tc.invocation_id
               JOIN conversations v ON v.id = i.conversation_id
               WHERE v.chat_id = ${chat.id}
             )
        `);
        store.orm.run(sql`
          UPDATE conversation_contexts SET active_invocation_id = NULL
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          DELETE FROM invocations
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          UPDATE buckets SET merged_into_bucket_id = NULL
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        store.orm.run(sql`
          DELETE FROM buckets
          WHERE conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chat.id})
        `);
        // `messages.current_revision_id` points back at `message_revisions`;
        // clear it before the cascade removes both sides of the cycle.
        store.orm.run(sql`UPDATE messages SET current_revision_id = NULL WHERE chat_id = ${chat.id}`);
        store.orm.run(sql`DELETE FROM conversations WHERE chat_id = ${chat.id}`);
        store.orm.delete(chats).where(eq(chats.id, chat.id)).run();
      }
      for (const runtimeId of runtimeIds) {
        store.orm.run(sql`DELETE FROM chat_migrations WHERE old_chat_id = ${runtimeId} OR new_chat_id = ${runtimeId}`);
      }
    },
    { behavior: 'immediate' },
  );
  await memoBlobs.removeFiles(blobPaths);
  return true;
}

/** The `group_memory` of one configured chat entry, whichever host's section it came from. */
type FileGroupMemory = NonNullable<FileChat['group_memory']>;

/**
 * A host's configured chats as the file writes them, with the section name every
 * edit path starts with. A host whose chats are not configured has no section.
 */
function hostFileChats(
  file: FileConfig,
  host: HostKind,
): {
  readonly section: 'telegram' | 'discord';
  readonly chats: readonly { readonly id: number | string; readonly group_memory?: FileGroupMemory | undefined }[];
} {
  switch (host) {
    case 'telegram':
      return { section: 'telegram', chats: fileChats(file) };
    case 'discord':
      return { section: 'discord', chats: file.discord?.chats ?? [] };
    case 'playground':
      throw new AdminQueryError('invalid_host', 'A Playground room has no configured chat entry');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * Edits only the Chat's `group_memory` section, preserving every other field.
 * An omitted optional field keeps its stored value; `idle_minutes: null` and
 * `thirty_hour_clock: 'off'` remove theirs, restoring the default.
 *
 * The chat is found in its own host's section by the id the file spells it with
 * (a number for Telegram, a string for Discord), so one host's id can never
 * address the other's entry.
 */
export function updateChatGroupMemory(
  file: FileConfig,
  host: HostKind,
  id: bigint,
  body: GroupMemoryBody,
): ConfigEdit[] {
  const { section, chats: configured } = hostFileChats(file, host);
  const index = configured.findIndex((chat) => BigInt(chat.id) === id);
  if (index < 0) {
    throw new AdminQueryError('chat_not_found', `Chat ${id} is not configured in the file`, 404);
  }
  const current = configured[index]?.group_memory;
  const next = {
    enabled: body.enabled,
    idle_minutes: body.idle_minutes === null ? undefined : (body.idle_minutes ?? current?.idle_minutes),
    thirty_hour_clock:
      body.thirty_hour_clock === 'off' ? undefined : (body.thirty_hour_clock ?? current?.thirty_hour_clock),
  };
  const path = [section, 'chats', index, 'group_memory'];
  if (current === undefined) {
    return [
      {
        path,
        value: {
          enabled: next.enabled,
          ...(next.idle_minutes === undefined ? {} : { idle_minutes: next.idle_minutes }),
          ...(next.thirty_hour_clock === undefined ? {} : { thirty_hour_clock: next.thirty_hour_clock }),
        },
      },
    ];
  }
  // Field by field, so comments on the fields this write leaves alone survive.
  // An `undefined` value deletes the field; it is only sent for a field the
  // file has, since an edit that changes nothing is a write error.
  return (['enabled', 'idle_minutes', 'thirty_hour_clock'] as const)
    .filter((key) => current[key] !== next[key])
    .map((key) => ({ path: [...path, key], value: next[key] }));
}

/** Edits only the Chat's `proactive_reply` override, preserving every other field. */
export function updateChatProactiveReply(file: FileConfig, id: number, body: ProactiveReplyBody): ConfigEdit[] {
  const index = chatIndex(file, id);
  const chat = fileChats(file)[index];
  if (chat === undefined) {
    throw new AdminQueryError('chat_not_found', `Chat ${id} is not configured in the file`, 404);
  }
  if (chat.id > 0) {
    throw new AdminQueryError('invalid_body', 'Private chats cannot configure proactive replies');
  }
  const value =
    body.mode === 'inherit'
      ? undefined
      : body.mode === 'off'
        ? { enabled: false }
        : {
            enabled: true,
            base_probability: body.base_probability,
            increment: body.increment,
            hard_pity: body.hard_pity,
          };
  if (JSON.stringify(chat.proactive_reply) === JSON.stringify(value)) {
    return [];
  }
  return [{ path: ['telegram', 'chats', index, 'proactive_reply'], value }];
}

/** The API spells a missing identity field as `null`, never as an absent key. */
function agentSettingsView(config: { agent?: AgentSettings | null }, chat?: FileChat) {
  const settings = resolveAgentSettings(config, chat);
  return {
    provider: settings.provider ?? null,
    model: settings.model ?? null,
    thinking_level: settings.thinking_level ?? null,
  };
}

function chatSettings(
  config: { agent?: AgentSettings | null; telegram?: Pick<TelegramSectionConfig, 'proactive_reply'> },
  chat: FileChat | undefined,
) {
  return chat === undefined
    ? null
    : {
        topic_ids: chat.topic_ids?.map(String) ?? null,
        provider: chat.provider ?? null,
        model: chat.model ?? null,
        thinking_level: chat.thinking_level ?? null,
        participation: chat.participation ?? null,
        group_memory: chat.group_memory ?? null,
        proactive_reply: chat.proactive_reply ?? null,
        effective_proactive_reply: resolveProactiveReply({ proactive_reply: config.telegram?.proactive_reply }, chat),
        decision_gate: chat.decision_gate ?? null,
        timezone: chat.timezone ?? null,
        mcp: chat.mcp ?? null,
        effective: agentSettingsView(config, chat),
      };
}

export function listChats(
  file: FileConfig,
  active: RawConfig,
  store: BusinessStore,
  revision: string,
  restartRequired: readonly string[],
) {
  const savedChats = new Map((file.telegram?.chats ?? []).map((chat) => [chat.id, chat]));
  const activeChats = new Map(active.telegram.chats.map((chat) => [chat.id, chat]));
  return {
    revision,
    supervised: supervisedRestartEnabled(),
    restart_required: restartRequired,
    timezone: file.timezone,
    global_participation: file.telegram?.participation ?? null,
    global_proactive_reply: file.telegram?.proactive_reply ?? null,
    effective_global_proactive_reply: resolveProactiveReply({ proactive_reply: file.telegram?.proactive_reply }),
    defaults: agentSettingsView(file),
    models: Object.entries(file.providers).flatMap(([provider, definition]) =>
      definition.models
        .filter((model) => model.input.includes('text'))
        .map((model) => ({
          provider,
          model: model.id,
          name: model.name ?? model.id,
          thinking_levels: supportedThinkingLevels(model),
        })),
    ),
    items: [...new Set([...savedChats.keys(), ...activeChats.keys()])].map((id) => {
      const migration = store.orm
        .select()
        .from(chatMigrations)
        .where(eq(chatMigrations.oldChatId, BigInt(id)))
        .get();
      const runtimeId = migration?.newChatId ?? BigInt(id);
      const known = store.orm
        .select()
        .from(chats)
        .where(and(eq(chats.hostKind, 'telegram'), eq(chats.hostChatId, runtimeId)))
        .get();
      return {
        id: String(id),
        runtime_chat_id: String(runtimeId),
        title: known?.title ?? null,
        type: known?.type ?? null,
        saved: chatSettings(file, savedChats.get(id)),
        active: chatSettings(active, activeChats.get(id)),
      };
    }),
  };
}
