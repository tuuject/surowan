import type { HarnessValue, HarnessValues } from './api/config.ts';

/**
 * Field metadata for the Harness page. The bounds mirror the configuration
 * schema so the form can flag a typo before the round trip; the server still
 * validates every value, and cross-field rules (such as the retained-sends
 * pair) only there, against the whole file.
 */
export interface HarnessField {
  /** Dotted path below the `agent` section, the API key. */
  readonly key: string;
  /** `lines` edits a string list one entry per line; `select` edits one enum string. */
  readonly kind: 'integer' | 'ratio' | 'boolean' | 'lines' | 'select';
  /** Choices for a `select`; each has a label below the field's locale key. */
  readonly options?: readonly string[];
  readonly min?: number;
  /** Ratios exclude their lower bound. */
  readonly exclusiveMin?: number;
  readonly max?: number;
  /** An empty input removes the field (`null`), meaning "no limit". */
  readonly nullable?: boolean;
}

export interface HarnessGroup {
  readonly id: 'budget' | 'send' | 'rateLimits' | 'context' | 'proactiveReply';
  readonly fields: readonly HarnessField[];
}

export const HARNESS_GROUPS: readonly HarnessGroup[] = [
  {
    id: 'budget',
    fields: [
      { key: 'daily_budget.max_tokens', kind: 'integer', min: 1 },
      { key: 'max_concurrency', kind: 'integer', min: 1 },
      { key: 'history_messages', kind: 'integer', min: 1 },
      { key: 'context_stop_ratio', kind: 'ratio', exclusiveMin: 0, max: 0.8 },
    ],
  },
  {
    id: 'send',
    fields: [
      { key: 'send_max_text_length', kind: 'integer', min: 1, max: 4096, nullable: true },
      { key: 'send_disallow_blank_lines', kind: 'boolean' },
      { key: 'send_nudge_enabled', kind: 'boolean' },
      { key: 'send_barrier_enabled', kind: 'boolean' },
      { key: 'end_invocation_enabled', kind: 'boolean' },
      { key: 'allow_reply_message_multiple_times', kind: 'boolean' },
      { key: 'send_duplicate_guard_enabled', kind: 'boolean' },
      { key: 'send_empty_text_strategy', kind: 'select', options: ['reject', 'silent_success', 'random_text'] },
      { key: 'send_empty_text_fallback_texts', kind: 'lines' },
    ],
  },
  {
    id: 'rateLimits',
    fields: [
      { key: 'rate_limits.sends_per_window', kind: 'integer', min: 1 },
      { key: 'rate_limits.window_seconds', kind: 'integer', min: 1 },
      { key: 'rate_limits.turns_per_injection', kind: 'integer', min: 1 },
    ],
  },
  {
    id: 'context',
    fields: [
      { key: 'context.retained_sends_target', kind: 'integer', min: 1 },
      { key: 'context.retained_sends_max', kind: 'integer', min: 2 },
      { key: 'context.hard_token_ratio', kind: 'ratio', exclusiveMin: 0, max: 0.8 },
      { key: 'context.ref_ttl_hours', kind: 'integer', min: 1 },
      { key: 'context.idle_grace_seconds', kind: 'integer', min: 0, max: 3_600 },
      { key: 'context.max_wall_clock_seconds', kind: 'integer', min: 1, max: 86_400 },
      { key: 'context.agent_cache_size', kind: 'integer', min: 1 },
    ],
  },
  {
    id: 'proactiveReply',
    fields: [
      { key: 'proactive_reply.enabled', kind: 'boolean' },
      { key: 'proactive_reply.base_probability', kind: 'ratio', min: 0, max: 1 },
      { key: 'proactive_reply.increment', kind: 'ratio', min: 0, max: 1 },
      { key: 'proactive_reply.hard_pity', kind: 'integer', min: 1 },
    ],
  },
];

const FIELDS = HARNESS_GROUPS.flatMap((group) => group.fields);

/** Numbers are edited as text so a half-typed value is not coerced away. */
export type DraftValue = string | boolean;

export interface DraftError {
  /** Key below `harness.errors`. */
  readonly key: 'integer' | 'number' | 'min' | 'max' | 'greaterThan' | 'lines' | 'option';
  readonly limit?: number;
}

export function draftOf(saved: HarnessValues): Record<string, DraftValue> {
  const draft: Record<string, DraftValue> = {};
  for (const field of FIELDS) {
    const value = saved[field.key];
    draft[field.key] =
      field.kind === 'boolean'
        ? value === true
        : Array.isArray(value)
          ? value.join('\n')
          : value === null || value === undefined
            ? ''
            : String(value);
  }
  return draft;
}

/** Lists compare by content: the saved value and a parsed draft are never the same array. */
export function sameHarnessValue(left: HarnessValue | undefined, right: HarnessValue | undefined): boolean {
  return Array.isArray(left) && Array.isArray(right)
    ? left.length === right.length && left.every((item, index) => item === right[index])
    : left === right;
}

/**
 * Whether the raw draft differs from the saved file, including a value that does not parse. The discard action
 * uses this: an illegal edit is still an edit the user must be able to throw away.
 */
export function draftDiffers(draft: Readonly<Record<string, DraftValue>>, saved: HarnessValues): boolean {
  const baseline = draftOf(saved);
  return FIELDS.some((field) => draft[field.key] !== baseline[field.key]);
}

/** One entry per non-blank line, trimmed; the list may not end up empty. */
function parseLines(text: string): readonly string[] | DraftError {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length === 0 ? { key: 'lines' } : lines;
}

function parseNumber(field: HarnessField, text: string): number | null | DraftError {
  const trimmed = text.trim();
  if (trimmed === '') {
    return field.nullable === true ? null : { key: 'number' };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { key: 'number' };
  }
  if (field.kind === 'integer' && !Number.isInteger(value)) {
    return { key: 'integer' };
  }
  if (field.min !== undefined && value < field.min) {
    return { key: 'min', limit: field.min };
  }
  if (field.exclusiveMin !== undefined && value <= field.exclusiveMin) {
    return { key: 'greaterThan', limit: field.exclusiveMin };
  }
  if (field.max !== undefined && value > field.max) {
    return { key: 'max', limit: field.max };
  }
  return value;
}

/** Splits a draft into the values that differ from the saved file and the fields that do not parse. */
export function parseDraft(
  draft: Readonly<Record<string, DraftValue>>,
  saved: HarnessValues,
): { readonly changes: Record<string, HarnessValue>; readonly errors: Record<string, DraftError> } {
  const changes: Record<string, HarnessValue> = {};
  const errors: Record<string, DraftError> = {};
  for (const field of FIELDS) {
    const raw = draft[field.key];
    if (raw === undefined) {
      continue;
    }
    const value =
      typeof raw === 'boolean'
        ? raw
        : field.kind === 'lines'
          ? parseLines(raw)
          : field.kind === 'select'
            ? field.options?.includes(raw) === true
              ? raw
              : { key: 'option' }
            : parseNumber(field, raw);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      errors[field.key] = value as DraftError;
      continue;
    }
    if (!sameHarnessValue(value, saved[field.key] ?? null)) {
      changes[field.key] = value;
    }
  }
  return { changes, errors };
}
