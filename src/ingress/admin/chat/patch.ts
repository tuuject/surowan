/**
 * The combined `PATCH /api/chats/:id` body: every part of one Chat's options
 * in a single revision-checked write.
 *
 * Each part is parsed by the same function the single-part `PUT` route uses,
 * so the panel cannot grow a second, drifting copy of a schema. The route
 * turns the parsed parts into edits, validates them all, and only then writes
 * once — a part that is invalid, a revision conflict or a `model_in_use`
 * refusal leaves the file untouched.
 */
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { type DecisionGateChatBody, parseChatDecisionGateBody } from '../decision-gate/index.ts';
import {
  type AnyChatSettingsBody,
  type GroupMemoryBody,
  type ProactiveReplyBody,
  parseChatSettings,
  parseGroupMemory,
  parseProactiveReply,
} from './index.ts';
import { type ChatMcpBody, parseChatMcpBody } from './mcp.ts';
import { type AnyParticipationBody, parseParticipation } from './participation.ts';

/** Every key the combined body accepts. `abort_running` is top-level, never inside `settings`. */
const PATCH_KEYS = [
  'settings',
  'participation',
  'proactive_reply',
  'decision_gate',
  'group_memory',
  'mcp',
  'abort_running',
] as const;

export interface ChatPatchBody {
  readonly settings?: AnyChatSettingsBody;
  readonly participation?: AnyParticipationBody;
  readonly proactive_reply?: ProactiveReplyBody;
  readonly decision_gate?: DecisionGateChatBody;
  readonly group_memory?: GroupMemoryBody;
  readonly mcp?: ChatMcpBody;
  /** Confirms stopping the runs still on the model `settings` replaces; only meaningful with `settings`. */
  readonly abort_running?: boolean;
}

/**
 * Parses the whole body up front. Unknown keys and an empty body are refused,
 * and so is `abort_running` without `settings` (nothing to stop a model switch
 * for). Each part's own parser does the field-level validation.
 */
export function parseChatPatchBody(value: unknown, host: HostKind): ChatPatchBody {
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length === 0) {
    throw new AdminQueryError('invalid_body', `Expected at least one of ${PATCH_KEYS.join(', ')}`);
  }
  for (const key of keys) {
    if (!(PATCH_KEYS as readonly string[]).includes(key)) {
      throw new AdminQueryError('invalid_body', `Unknown Chat patch field ${key}; expected ${PATCH_KEYS.join(', ')}`);
    }
  }
  // Every part is a JSON object; a `null`, array or scalar is the caller's
  // mistake and must be a 400, not a crash inside a part's own parser.
  const part = (key: string): Record<string, unknown> => {
    const entry = body[key];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new AdminQueryError('invalid_body', `${key} must be a JSON object`);
    }
    return entry as Record<string, unknown>;
  };
  const settings = body.settings === undefined ? undefined : parseChatSettings(part('settings'), host);
  // The combined body carries the confirmation at the top level; a copy inside
  // `settings` would be accepted by the shared parser but never honoured.
  if (settings !== undefined && Object.hasOwn(settings, 'abort_running')) {
    throw new AdminQueryError(
      'invalid_body',
      'abort_running is a top-level field; settings takes the Chat fields only',
    );
  }
  const abortRunning = body.abort_running;
  if (abortRunning !== undefined && typeof abortRunning !== 'boolean') {
    throw new AdminQueryError('invalid_body', 'abort_running must be a boolean');
  }
  if (abortRunning !== undefined && settings === undefined) {
    throw new AdminQueryError('invalid_body', 'abort_running is only meaningful together with settings');
  }
  return {
    ...(settings === undefined ? {} : { settings }),
    ...(body.participation === undefined ? {} : { participation: parseParticipation(part('participation'), host) }),
    ...(body.proactive_reply === undefined ? {} : { proactive_reply: parseProactiveReply(part('proactive_reply')) }),
    ...(body.decision_gate === undefined ? {} : { decision_gate: parseChatDecisionGateBody(part('decision_gate')) }),
    ...(body.group_memory === undefined ? {} : { group_memory: parseGroupMemory(part('group_memory')) }),
    ...(body.mcp === undefined ? {} : { mcp: parseChatMcpBody(part('mcp')) }),
    ...(abortRunning === undefined ? {} : { abort_running: abortRunning }),
  };
}
