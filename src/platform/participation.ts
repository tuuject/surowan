import type { HostParticipationConfig, ParticipationWindowConfig } from './config/index.ts';
import type { MessageCues } from './im-host/cues.ts';

/** Default length of the post-trigger attention window, in seconds. */
export const DEFAULT_ATTENTION_WINDOW_SECONDS = 300;

export type TriggerKind = 'ask' | 'mention' | 'reply_to_bot' | 'keyword';

/**
 * The one trigger kind a chat that is "explicit only" reacts to: Telegram's
 * `ask_only` accepts `/ask` (`'ask'`), Discord's `at_only` accepts an @mention
 * of the bot (`'mention'`). A chat with no such restriction has `null`.
 */
export type ExplicitTrigger = Extract<TriggerKind, 'ask' | 'mention'>;

interface CompiledWindow {
  readonly startMinutes: number;
  /** Exclusive; `1440` is the end of the day. */
  readonly endMinutes: number;
  /** ISO weekdays 1-7; `null` means every day. */
  readonly days: readonly number[] | null;
}

/**
 * A chat's participation schedule with all per-message work already done:
 * clock times are minute offsets, keywords are lower-cased, and the timezone
 * only costs one cached formatter construction.
 */
export interface ParticipationRule {
  /**
   * When set, only a message whose trigger kind is exactly this one may open a
   * bucket; schedules, windows and keywords do not apply.
   */
  readonly explicitTrigger: ExplicitTrigger | null;
  /**
   * Whether this rule gates bucket creation by schedule or attention window.
   * Keywords alone do not gate: a keywords-only rule is still compiled so the
   * direct-trigger checks (proactive sampling and the entry gate) can see its
   * keywords, while the chat remains unrestricted for ordinary messages.
   */
  readonly gated: boolean;
  readonly windows: readonly CompiledWindow[];
  readonly keywords: readonly string[];
  readonly windowSeconds: number;
  readonly timezone: string;
}

/**
 * Merges the global participation defaults with one chat's overrides. `windows`
 * are replaced wholesale (an empty array means the chat has no scheduled
 * activity), keywords are appended and do not enable the schedule gate, and
 * the window length is overridden. Returns `undefined` when neither level
 * configures a switch, gate or keyword, which keeps the chat on the
 * unrestricted default behavior.
 */
export function compileParticipation(options: {
  readonly global: HostParticipationConfig | undefined;
  readonly chat: HostParticipationConfig | undefined;
  readonly timezone: string;
}): ParticipationRule | undefined {
  const { global, chat, timezone } = options;
  if (global === undefined && chat === undefined) {
    return undefined;
  }
  // Each host's schema carries only its own switch, so at most one is ever set.
  const explicitTrigger: ExplicitTrigger | null =
    (chat?.ask_only ?? global?.ask_only ?? false)
      ? 'ask'
      : (chat?.at_only ?? global?.at_only ?? false)
        ? 'mention'
        : null;
  // `trigger_keywords` is deliberately absent here: keywords are direct
  // triggers in every non-explicit mode, independent of the schedule gate.
  const gated = [global, chat].some(
    (value) =>
      value !== undefined &&
      (Object.keys(value).length === 0 ||
        value.active_windows !== undefined ||
        value.attention_window_seconds !== undefined),
  );
  const windows = chat?.active_windows ?? global?.active_windows ?? [];
  // Explicit-only chats ignore keywords entirely: publishing them as direct
  // triggers would let a batch already collecting bypass sampling and the gate
  // when `ask_only` / `at_only` is hot-enabled.
  const keywords =
    explicitTrigger === null
      ? uniqueLowerCased([...(global?.trigger_keywords ?? []), ...(chat?.trigger_keywords ?? [])])
      : [];
  if (explicitTrigger === null && !gated && keywords.length === 0) {
    return undefined;
  }
  return {
    explicitTrigger,
    gated,
    windows: windows.map(compileWindow),
    keywords,
    windowSeconds:
      chat?.attention_window_seconds ?? global?.attention_window_seconds ?? DEFAULT_ATTENTION_WINDOW_SECONDS,
    timezone,
  };
}

/** Half-open `[start, end)` wall-clock match; a window crossing midnight belongs to its start day. */
export function isWithinActiveWindows(rule: ParticipationRule, now: Date): boolean {
  if (rule.windows.length === 0) {
    return false;
  }
  const local = localTime(rule.timezone, now);
  const previousWeekday = local.weekday === 1 ? 7 : local.weekday - 1;
  for (const window of rule.windows) {
    if (window.endMinutes > window.startMinutes) {
      if (
        local.minutes >= window.startMinutes &&
        local.minutes < window.endMinutes &&
        matchesDay(window, local.weekday)
      ) {
        return true;
      }
      continue;
    }
    if (local.minutes >= window.startMinutes && matchesDay(window, local.weekday)) {
      return true;
    }
    if (local.minutes < window.endMinutes && matchesDay(window, previousWeekday)) {
      return true;
    }
  }
  return false;
}

/** An explicit ask wins over mention, reply and keyword cues. */
export function matchTriggerKind(
  cues: MessageCues,
  keywords: readonly string[],
  includeAsk = true,
): TriggerKind | null {
  if (includeAsk && cues.asksBot) {
    return 'ask';
  }
  if (cues.mentionsBot) {
    return 'mention';
  }
  if (cues.repliesToBot) {
    return 'reply_to_bot';
  }
  if (keywords.length === 0) {
    return null;
  }
  for (const content of cues.texts) {
    const haystack = content.toLowerCase();
    for (const keyword of keywords) {
      if (haystack.includes(keyword)) {
        return 'keyword';
      }
    }
  }
  return null;
}

function compileWindow(window: ParticipationWindowConfig): CompiledWindow {
  return {
    startMinutes: parseClock(window.start),
    endMinutes: window.end === '24:00' ? 1440 : parseClock(window.end),
    days: window.days ?? null,
  };
}

function parseClock(value: string): number {
  const [hours, minutes] = value.split(':');
  return Number.parseInt(hours ?? '', 10) * 60 + Number.parseInt(minutes ?? '', 10);
}

function matchesDay(window: CompiledWindow, weekday: number): boolean {
  return window.days === null || window.days.includes(weekday);
}

function uniqueLowerCased(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((value) => value.toLowerCase()))];
}

interface LocalTime {
  /** ISO weekday, 1 = Monday. */
  readonly weekday: number;
  /** Minutes since local midnight. */
  readonly minutes: number;
}

// Constructing an Intl.DateTimeFormat is the expensive part of timezone
// resolution, so one formatter per timezone is cached for the process lifetime.
// Timezones come from validated config, so the map stays tiny.
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function localTime(timezone: string, now: Date): LocalTime {
  let formatter = FORMATTERS.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    FORMATTERS.set(timezone, formatter);
  }
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(now)) {
    parts[part.type] = part.value;
  }
  const year = Number.parseInt(parts.year ?? '', 10);
  const month = Number.parseInt(parts.month ?? '', 10);
  const day = Number.parseInt(parts.day ?? '', 10);
  // Deriving the weekday from the local calendar date keeps this locale
  // independent; 1970-01-01 was a Thursday, so day 0 is ISO weekday 4.
  const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  return {
    weekday: ((dayNumber + 3) % 7) + 1,
    minutes: Number.parseInt(parts.hour ?? '', 10) * 60 + Number.parseInt(parts.minute ?? '', 10),
  };
}
