import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';
import type { FileConfig } from '../../../platform/config/index.ts';
import type { ConfigEdit } from '../../../platform/config/write.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { AdminQueryError } from '../audit/shared.ts';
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
// Telegram's switch is `ask_only` (only `/ask` opens a bucket); Discord has no
// `/ask`, its switch is `at_only` (only an @mention of the bot does).
const ParticipationBodySchema = Type.Object(
  { ...ActiveWindowsField, ask_only: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])) },
  { additionalProperties: false, minProperties: 1 },
);
const DiscordParticipationBodySchema = Type.Object(
  { ...ActiveWindowsField, at_only: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])) },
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
        'Expected active_windows (array or null) and/or at_only (boolean or null)',
      );
    }
    return value;
  }
  if (!participationValidator.Check(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'Expected active_windows (array or null) and/or ask_only (boolean or null)',
    );
  }
  return value;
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
  const next: Record<string, unknown> = { ...chat.participation };
  if (body.active_windows === null) {
    delete next.active_windows;
  } else if (body.active_windows !== undefined) {
    next.active_windows = body.active_windows;
  }
  if (requested === null) {
    delete next[switchField];
  } else if (requested !== undefined) {
    next[switchField] = requested;
  }
  const current: Record<string, unknown> | undefined = chat.participation;
  const value = Object.keys(next).length === 0 ? undefined : next;
  if (JSON.stringify(value) === JSON.stringify(current)) {
    return [];
  }
  const path = [section, 'chats', index, 'participation'];
  if (value === undefined) {
    return [{ path, value: undefined }];
  }
  return (['active_windows', switchField] as const).flatMap((field) =>
    JSON.stringify(current?.[field]) === JSON.stringify(next[field])
      ? []
      : [{ path: [...path, field], value: next[field] }],
  );
}
