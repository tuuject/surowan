/**
 * Request parsing for the prompt manager's endpoints: strict TypeBox bodies and
 * allowlisted query parameters, each failure mapped to an `AdminQueryError`.
 */
import Type, { type Static } from 'typebox';
import { Compile } from 'typebox/compile';
import { AdminQueryError } from '../../../store/admin-query/common.ts';

const CHAT_ID_PATTERN = '^-?[1-9][0-9]{0,18}$';
const MAX_NOTE_CHARS = 200;

const PromptSaveBodySchema = Type.Object(
  {
    prompt: Type.String({ maxLength: 65_536 }),
    note: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_NOTE_CHARS })),
  },
  { additionalProperties: false },
);
const PromptRestoreBodySchema = Type.Object(
  { note: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_NOTE_CHARS })) },
  { additionalProperties: false },
);
const PromptCancelBodySchema = Type.Object(
  {
    scope: Type.Union([Type.Literal('global'), Type.Literal('group')]),
    chat_id: Type.Optional(Type.String({ pattern: CHAT_ID_PATTERN })),
  },
  { additionalProperties: false },
);
const promptSaveValidator = Compile(PromptSaveBodySchema);
const promptRestoreValidator = Compile(PromptRestoreBodySchema);
const promptCancelValidator = Compile(PromptCancelBodySchema);

export type PromptSaveBody = Static<typeof PromptSaveBodySchema>;
export type PromptRestoreBody = Static<typeof PromptRestoreBodySchema>;
export type PromptCancelBody = Static<typeof PromptCancelBodySchema>;

export function parsePromptSaveBody(value: unknown): PromptSaveBody {
  if (!promptSaveValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      `Expected a prompt of at most 65536 characters and an optional note of at most ${MAX_NOTE_CHARS} characters`,
    );
  }
  return value;
}

export function parsePromptRestoreBody(value: unknown): PromptRestoreBody {
  if (!promptRestoreValidator.Check(value)) {
    throw new AdminQueryError('invalid_body', `Expected an optional note of at most ${MAX_NOTE_CHARS} characters`);
  }
  return value;
}

export function parsePromptCancelBody(value: unknown): PromptCancelBody {
  if (!promptCancelValidator.Check(value)) {
    throw new AdminQueryError('invalid_body', 'Expected scope and, for the group scope, a chat_id string');
  }
  return value;
}

/** One signed Telegram chat ID from a query parameter, validated like `inspectionQuery`. */
export function parsePromptChatParam(value: string | null): bigint {
  if (value === null || !/^-?[1-9][0-9]{0,18}$/.test(value)) {
    throw new AdminQueryError('invalid_chat', 'chat must be a signed 64-bit decimal ID');
  }
  const chatId = BigInt(value);
  if (chatId < -9_223_203_685_477_580_8n || chatId > 9_223_203_685_477_580_7n) {
    throw new AdminQueryError('invalid_chat', 'chat is out of signed 64-bit range');
  }
  return chatId;
}

export function parsePromptVersionsQuery(url: URL): { scope: 'global' } | { scope: 'group'; chatId: bigint } {
  for (const key of url.searchParams.keys()) {
    if (key !== 'scope' && key !== 'chat') {
      throw new AdminQueryError('invalid_query', 'Unexpected prompt version parameter');
    }
    if (url.searchParams.getAll(key).length !== 1) {
      throw new AdminQueryError('invalid_query', 'Repeated prompt version parameter');
    }
  }
  const scope = url.searchParams.get('scope');
  if (scope !== 'global' && scope !== 'group') {
    throw new AdminQueryError('invalid_scope', 'scope must be global or group');
  }
  if (scope === 'global') {
    if (url.searchParams.has('chat')) {
      throw new AdminQueryError('invalid_query', 'The global scope takes no chat parameter');
    }
    return { scope };
  }
  return { scope, chatId: parsePromptChatParam(url.searchParams.get('chat')) };
}

export function parsePromptDiffQuery(url: URL): { from: bigint; to: bigint } {
  const parse = (key: string): bigint => {
    const value = url.searchParams.get(key);
    if (value === null || !/^[1-9]\d{0,18}$/.test(value)) {
      throw new AdminQueryError(`invalid_${key}`, `${key} must be a positive 64-bit decimal version ID`);
    }
    return BigInt(value);
  };
  for (const key of url.searchParams.keys()) {
    if (key !== 'from' && key !== 'to') {
      throw new AdminQueryError('invalid_query', 'Prompt diff only accepts from and to parameters');
    }
    if (url.searchParams.getAll(key).length !== 1) {
      throw new AdminQueryError('invalid_query', 'Repeated prompt diff parameter');
    }
  }
  return { from: parse('from'), to: parse('to') };
}
