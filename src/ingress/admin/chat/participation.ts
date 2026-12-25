import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import type { FileConfig } from '../../../platform/config/index.ts';
import type { ConfigEdit } from '../../../platform/config/write.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { parseTriggerKeywords } from '../participation-keywords.ts';
import { type ConfiguredChatId, fileSection } from './index.ts';

// Mirrors the config file's ParticipationWindowSchema so the panel cannot write
// windows the configuration would reject. `end` additionally accepts `24:00`.
const ParticipationWindowSchema = Type.Object(
  {
    start: Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
    end: Type.String({ pattern: '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' }),
    days: Type.Optional(Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, uniqueItems: true })),
  },
  { additionalProperties: false },
);
const ActiveWindowsField = {
  // `null` removes the Chat's active windows (inheriting the global schedule
  // or, without one, staying unrestricted); an array - including an empty one,
  // which keeps the chat trigger-only - replaces them wholesale.
  active_windows: Type.Optional(Type.Union([Type.Array(ParticipationWindowSchema), Type.Null()])),
};
const TriggerKeywordsField = {
  // `null` or `[]` removes the Chat's own keywords (inheriting the global
  // list); a non-empty array replaces them wholesale after trimming and
  // case-insensitive de-duplication.
  trigger_keywords: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()])),
};
// Telegram's switch is `ask_only` (only `/ask` opens a bucket); Discord has no
// `/ask`, its switch is `at_only` (only an @mention of the bot does).
const ParticipationBodySchema = Type.Object(
  {
    ...ActiveWindowsField,
    ...TriggerKeywordsField,
    ask_only: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
  },
  { additionalProperties: false, minProperties: 1 },
);
const DiscordParticipationBodySchema = Type.Object(
  {
    ...ActiveWindowsField,
    ...TriggerKeywordsField,
    at_only: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
  },
  { additionalProperties: false, minProperties: 1 },
);
const participationValidator = Compile(ParticipationBodySchema);
const discordParticipationValidator = Compile(DiscordParticipationBodySchema);
export type ParticipationBody = Static<typeof ParticipationBodySchema>;
export type DiscordParticipationBody = Static<typeof DiscordParticipationBodySchema>;
export type AnyParticipationBody = ParticipationBody | DiscordParticipationBody;

export function parseParticipation(value: unknown, host: HostKind = 'telegram'): AnyParticipationBody {
  if (host === 'discord') {
    if (!discordParticipationValidator.Check(value)) {
      throw new AdminQueryError(
        'invalid_body',
        'Expected active_windows (array or null), trigger_keywords (array or null) and/or at_only (boolean or null)',
      );
    }
  } else if (!participationValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected active_windows (array or null), trigger_keywords (array or null) and/or ask_only (boolean or null)',
    );
  }
  // Keywords are normalized once in the edit helper, which direct callers also use.
  return value as AnyParticipationBody;
}

/** Patch managed overrides while preserving keywords and attention settings. */
export function updateChatParticipation(
  file: FileConfig,
  host: HostKind,
  id: ConfiguredChatId,
  body: AnyParticipationBody,
): ConfigEdit[] {
  const { section, chats } = fileSection(file, host);
  const index = chats.findIndex((chat) => chat.id === id);
  const chat = chats[index];
  if (chat === undefined) {
    throw new AdminQueryError('chat_not_found', `Chat ${id} is not configured in the file`, 404);
  }
  // A Telegram private chat is a positive id; Discord has only channels.
  if (typeof chat.id === 'number' && chat.id > 0) {
    throw new AdminQueryError('invalid_body', 'Private chats cannot configure participation');
  }
  for (const window of body.active_windows ?? []) {
    if (window.start === window.end) {
      throw new AdminQueryError('invalid_body', 'An active window cannot be empty');
    }
  }
  const switchField = section === 'discord' ? 'at_only' : 'ask_only';
  const requested = (body as Record<string, unknown>)[switchField] as boolean | null | undefined;
  const current: Record<string, unknown> | undefined = chat.participation;
  const next: Record<string, unknown> = { ...chat.participation };
  let removed = false;
  if (body.active_windows === null) {
    // An explicit "unrestricted" write also removes the implicit gate of an
    // empty participation object, so the block can disappear cleanly.
    if (Object.hasOwn(next, 'active_windows') || (current !== undefined && Object.keys(current).length === 0)) {
      removed = true;
    }
    delete next.active_windows;
  } else if (body.active_windows !== undefined) {
    next.active_windows = body.active_windows;
  }
  if (requested === null) {
    if (Object.hasOwn(next, switchField)) {
      removed = true;
    }
    delete next[switchField];
  } else if (requested !== undefined) {
    next[switchField] = requested;
  }
  if (body.trigger_keywords !== undefined) {
    const keywords = parseTriggerKeywords(body.trigger_keywords);
    if (keywords.length === 0) {
      if (Object.hasOwn(next, 'trigger_keywords')) {
        removed = true;
      }
      delete next.trigger_keywords;
    } else {
      next.trigger_keywords = keywords;
    }
  }
  // An empty object gates the Chat. Materialize the gate only when the global
  // level does not gate on its own: the effective schedule was then empty, so
  // `active_windows: []` is equivalent and the panel's "unrestricted" write
  // (`active_windows: null`) can remove it again. Explicit-only mode ignores
  // gating, so switching it on does not need the field.
  const global = file[section]?.participation;
  const globalGates =
    global !== undefined &&
    (Object.keys(global).length === 0 ||
      global.active_windows !== undefined ||
      global.attention_window_seconds !== undefined);
  const materializeGate =
    current !== undefined &&
    Object.keys(current).length === 0 &&
    !globalGates &&
    body.active_windows !== null &&
    requested !== true &&
    Object.keys(next).length > 0 &&
    next.active_windows === undefined &&
    next.attention_window_seconds === undefined;
  if (materializeGate) {
    next.active_windows = [];
  }
  const value = Object.keys(next).length === 0 ? (removed ? undefined : current) : next;
  if (JSON.stringify(value) === JSON.stringify(current)) {
    return [];
  }
  const path = [section, 'chats', index, 'participation'];
  if (value === undefined) {
    return [{ path, value: undefined }];
  }
  return (['active_windows', switchField, 'trigger_keywords'] as const).flatMap((field) =>
    JSON.stringify(current?.[field]) === JSON.stringify(next[field])
      ? []
      : [{ path: [...path, field], value: next[field] }],
  );
}
