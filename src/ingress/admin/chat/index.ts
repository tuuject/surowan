import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import type { DiscordFileChat, FileChat, FileConfig, TelegramSectionConfig } from '../../../platform/config/index.ts';
import { ThinkingLevelSchema } from '../../../platform/config/schema-model.ts';
import { ChatLanguageSchema, DISCORD_ID_PATTERN } from '../../../platform/config/schema-sections.ts';
import type { ConfigEdit } from '../../../platform/config/write.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { parseSnowflake } from '../../../store/admin-query/hosts.ts';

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
const LanguageProperty = Type.Optional(Type.Union([ChatLanguageSchema, Type.Null()]));
const PauseByMembersProperty = Type.Optional(Type.Boolean());
const SettingsProperties = {
  topic_ids: Type.Union([Type.Array(TopicIdSchema, { minItems: 1, uniqueItems: true }), Type.Null()]),
  language: LanguageProperty,
  pause_by_members: PauseByMembersProperty,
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

// A Discord channel has no Topics, so its settings are the model override alone.
// Its id is a Snowflake: a decimal string the whole way, never a number.
const DiscordSettingsProperties = {
  language: LanguageProperty,
  pause_by_members: PauseByMembersProperty,
  provider: SettingsProperties.provider,
  model: SettingsProperties.model,
  thinking_level: SettingsProperties.thinking_level,
};
const DiscordSettingsSchema = Type.Object(
  { ...DiscordSettingsProperties, abort_running: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);
const DiscordCreateSchema = Type.Object(
  { id: Type.String({ pattern: DISCORD_ID_PATTERN }), ...DiscordSettingsProperties },
  { additionalProperties: false },
);
const discordSettingsValidator = Compile(DiscordSettingsSchema);
const discordCreateValidator = Compile(DiscordCreateSchema);

export type ChatSettingsBody = Static<typeof SettingsSchema>;
export type CreateChatBody = Static<typeof CreateSchema>;
export type DiscordChatSettingsBody = Static<typeof DiscordSettingsSchema>;
export type DiscordCreateChatBody = Static<typeof DiscordCreateSchema>;
/** The settings body of whichever host's chat is written; Discord's lacks `topic_ids`. */
export type AnyChatSettingsBody = ChatSettingsBody | DiscordChatSettingsBody;
export type AnyCreateChatBody = CreateChatBody | DiscordCreateChatBody;

/** The id a chat's configured entry spells it with: a number for Telegram, the Snowflake string for Discord. */
export type ConfiguredChatId = number | string;

/**
 * A chat id from an API path, in the shape its host's section spells it. Telegram
 * ids are numbers (and keep their own grammar and messages); a Snowflake stays a
 * string, because a number would lose its low digits.
 */
export function parseConfiguredChatId(host: HostKind, value: string): ConfiguredChatId {
  switch (host) {
    case 'telegram':
      return parseChatId(value);
    case 'discord':
      return parseSnowflake(value, 'chat_id').toString();
    case 'playground':
      throw new AdminQueryError('invalid_host', 'A Playground room has no configured chat entry');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/** Configuration IDs are numbers, but HTTP IDs stay strings until the safe-integer check. */
export function parseChatId(value: string): number {
  if (!/^-?[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AdminQueryError('invalid_chat_id', 'Chat ID must be a nonzero safe integer');
  }
  return Number(value);
}

export function parseChatSettings(value: unknown, host: HostKind = 'telegram'): AnyChatSettingsBody {
  if (host === 'discord') {
    if (!discordSettingsValidator.Check(value)) {
      throw new AdminQueryError(
        'invalid_body',
        'Expected provider, model and thinking_level (and optionally language, pause_by_members or abort_running); use null to inherit',
      );
    }
    return value;
  }
  if (!settingsValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected topic_ids, provider, model and thinking_level (and optionally language, pause_by_members or abort_running); use null to inherit or allow all topics',
    );
  }
  return value;
}

export function parseCreateChat(value: unknown, host: HostKind = 'telegram'): AnyCreateChatBody {
  if (host === 'discord') {
    if (!discordCreateValidator.Check(value)) {
      throw new AdminQueryError(
        'invalid_body',
        'Expected a string Chat ID; provider, model and thinking_level; optional language and pause_by_members',
      );
    }
    return value;
  }
  if (!createValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected a string Chat ID; topic_ids, provider, model and thinking_level; optional language and pause_by_members',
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

function checkModelOverride(body: {
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinking_level: unknown;
}): void {
  if ((body.provider === null) !== (body.model === null)) {
    throw new AdminQueryError('invalid_model_reference', 'provider and model must both be set or both be null');
  }
  // An inherited thinking level would tie the global default to this Chat's model:
  // a later global change could then be rejected because of a Chat it never names.
  if (body.provider !== null && body.thinking_level === null) {
    throw new AdminQueryError('thinking_level_required', 'A Chat model override must also set thinking_level');
  }
}

function managedSettings(body: Omit<ChatSettingsBody, 'abort_running'>): Omit<FileChat, 'id'> {
  checkModelOverride(body);
  const topicIds = body.topic_ids?.map((id) => {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new AdminQueryError('invalid_topic_id', 'Topic IDs must be positive safe integers');
    }
    return number;
  });
  return {
    ...(topicIds === undefined ? {} : { topic_ids: topicIds }),
    ...(body.language === undefined || body.language === null ? {} : { language: body.language }),
    ...(body.pause_by_members === true ? { pause_by_members: true } : {}),
    ...(body.provider === null ? {} : { provider: body.provider }),
    ...(body.model === null ? {} : { model: body.model }),
    ...(body.thinking_level === null ? {} : { thinking_level: body.thinking_level }),
  };
}

function managedDiscordSettings(body: Omit<DiscordChatSettingsBody, 'abort_running'>): Omit<DiscordFileChat, 'id'> {
  checkModelOverride(body);
  return {
    ...(body.language === undefined || body.language === null ? {} : { language: body.language }),
    ...(body.pause_by_members === true ? { pause_by_members: true } : {}),
    ...(body.provider === null ? {} : { provider: body.provider }),
    ...(body.model === null ? {} : { model: body.model }),
    ...(body.thinking_level === null ? {} : { thinking_level: body.thinking_level }),
  };
}

/** The file's Chat allowlist; a configuration without a `telegram` section has none. */
function fileChats(file: FileConfig): TelegramSectionConfig['chats'] {
  return file.telegram?.chats ?? [];
}

/** The settings keys the panel manages on one host's chat entry; the rest of the entry is never touched. */
const MANAGED_KEYS: Readonly<
  Record<'telegram' | 'discord', readonly ('topic_ids' | 'provider' | 'model' | 'thinking_level')[]>
> = {
  telegram: ['topic_ids', 'provider', 'model', 'thinking_level'],
  discord: ['provider', 'model', 'thinking_level'],
};

/** One host's section name and its configured chats, as the file spells them. */
interface FileSection {
  readonly section: 'telegram' | 'discord';
  readonly chats: readonly (FileChat | DiscordFileChat)[];
}

/** The section the chats of `host` live in. A Playground room has no configured entry to write. */
export function fileSection(file: FileConfig, host: HostKind): FileSection {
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

export function createChat(file: FileConfig, host: HostKind, body: AnyCreateChatBody): ConfigEdit[] {
  const { section, chats } = fileSection(file, host);
  const id = parseConfiguredChatId(host, body.id);
  if (chats.some((chat) => chat.id === id)) {
    throw new AdminQueryError('chat_exists', `Chat ${id} is already configured`, 409);
  }
  checkPauseByMembers(host, id, body);
  const settings = 'topic_ids' in body ? managedSettings(body) : managedDiscordSettings(body);
  return [{ path: [section, 'chats', chats.length], value: { id, ...settings } }];
}

function chatIndex(file: FileConfig, host: HostKind, id: ConfiguredChatId): number {
  const index = fileSection(file, host).chats.findIndex((chat) => chat.id === id);
  if (index < 0) {
    throw new AdminQueryError('chat_not_found', `Chat ${id} is not configured in the file`, 404);
  }
  return index;
}

type SharedSettingsKey = 'language' | 'pause_by_members' | 'provider' | 'model' | 'thinking_level';
type ManagedChatSettings = Partial<Pick<FileChat, 'topic_ids' | SharedSettingsKey>> &
  Partial<Pick<DiscordFileChat, SharedSettingsKey>>;

/** A private Chat's one member could pause it for good: only an administrator can resume. */
function checkPauseByMembers(host: HostKind, id: ConfiguredChatId, body: AnyChatSettingsBody): void {
  if (body.pause_by_members === true && host === 'telegram' && Number(id) > 0) {
    throw new AdminQueryError('invalid_body', 'Private chats cannot open /pause to members');
  }
}

export function updateChat(
  file: FileConfig,
  host: HostKind,
  id: ConfiguredChatId,
  body: AnyChatSettingsBody,
): ConfigEdit[] {
  const index = chatIndex(file, host, id);
  checkPauseByMembers(host, id, body);
  const { section, chats } = fileSection(file, host);
  const current: ManagedChatSettings | undefined = chats[index];
  const settings: ManagedChatSettings = 'topic_ids' in body ? managedSettings(body) : managedDiscordSettings(body);
  const edits: ConfigEdit[] = [];
  // Edit only the managed fields, preserving instructions, participation and other Chat settings.
  for (const key of MANAGED_KEYS[section]) {
    if (JSON.stringify(current?.[key]) !== JSON.stringify(settings[key])) {
      edits.push({ path: [section, 'chats', index, key], value: settings[key] });
    }
  }
  // An omitted `language` leaves the stored value alone; null removes it so the Chat
  // returns to the default language. Older clients that do not send it keep working.
  if (body.language !== undefined) {
    const next = body.language === null ? undefined : body.language;
    if (current?.language !== next) {
      edits.push({ path: [section, 'chats', index, 'language'], value: next });
    }
  }
  // Omitted leaves it alone as well. Off removes the key, so the file never keeps two spellings of the default.
  if (body.pause_by_members !== undefined && (current?.pause_by_members ?? false) !== body.pause_by_members) {
    edits.push({
      path: [section, 'chats', index, 'pause_by_members'],
      value: body.pause_by_members ? true : undefined,
    });
  }
  return edits;
}

export function deleteChat(file: FileConfig, host: HostKind, id: ConfiguredChatId): ConfigEdit[] {
  // Retained data must remain explicitly purgeable after a timed-out delete or
  // a file-only removal, without restoring the Chat's authorization.
  const { section, chats } = fileSection(file, host);
  const index = chats.findIndex((chat) => chat.id === id);
  if (index < 0) {
    return [];
  }
  // The allowlist may become empty: it just means no Chat is processed until one
  // is added again. The section itself stays, because a token may still be
  // configured and the panel never deletes the section.
  return [{ path: [section, 'chats', index], value: undefined }];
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
  const { section, chats: configured } = fileSection(file, host);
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
  const index = chatIndex(file, 'telegram', id);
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
