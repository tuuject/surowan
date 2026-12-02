import { useRef } from 'react';
import { ApiError } from '@/lib/api/core.ts';
import type { PlaygroundTimeline, PlaygroundTimelineItem } from '@/lib/api/playground.ts';
import i18n from '@/lib/i18n.ts';

/**
 * One request key per payload. Sending the same payload again reuses its key,
 * so a lost response replays the original result; any other payload gets a
 * fresh key, so an edited retry is never refused as a conflict. Keys are
 * opaque: nothing a user typed becomes part of one.
 */
export function usePayloadKey(scope: string): { keyFor: (payload: unknown) => string; settle: () => void } {
  const current = useRef<{ readonly signature: string; readonly key: string } | null>(null);
  return {
    keyFor: (payload: unknown): string => {
      const signature = JSON.stringify(payload);
      if (current.current?.signature !== signature) {
        current.current = { signature, key: `${scope}-${crypto.randomUUID()}` };
      }
      return current.current.key;
    },
    settle: (): void => {
      current.current = null;
    },
  };
}

/**
 * Whether a failed write may still have happened. A 4xx answer is the server
 * refusing before it wrote; a network failure or a 5xx leaves it unknown.
 */
export function outcomeUnknown(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500;
}

/** The message a send carries; exactly what its request key is bound to. */
export interface MessagePayload {
  readonly sender_id: string;
  readonly text: string;
  readonly reply_to_seq: string | null;
  readonly asset_ids: readonly string[];
}

/** The formats the room accepts, shared by the picker and paste handling. */
export const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** Everything the timeline has loaded, oldest first, with overlapping pages collapsed by message id. */
export function mergeTimelinePages(pages: readonly PlaygroundTimeline[]): readonly PlaygroundTimelineItem[] {
  const byId = new Map<string, PlaygroundTimelineItem>();
  for (const page of pages) {
    for (const item of page.items) {
      byId.set(item.message_id, item);
    }
  }
  return [...byId.values()].sort((left, right) => {
    const a = BigInt(left.seq);
    const b = BigInt(right.seq);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** The local calendar day of a timestamp, used to group the log by date. */
export function dayKey(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
function dayFormat(language: string, withYear: boolean): Intl.DateTimeFormat {
  const key = `${language}:${String(withYear)}`;
  let format = dayFormats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(language, {
      month: 'long',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
    });
    dayFormats.set(key, format);
  }
  return format;
}

/** `11 月 5 日`, with the year only when the date is not in the current year. */
export function formatDay(value: string, language = i18n.language): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return dayFormat(language, date.getFullYear() !== new Date().getFullYear()).format(date);
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();
function clockFormat(language: string): Intl.DateTimeFormat {
  let format = clockFormats.get(language);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    clockFormats.set(language, format);
  }
  return format;
}

/** The wall-clock time of a message, `16:14`. */
export function formatClock(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : clockFormat(i18n.language).format(date);
}

/** The first ~40 graphemes of a message, for a reply quote; an emoji is never cut in half. */
export function messageExcerpt(item: PlaygroundTimelineItem): string {
  const text = (item.text ?? item.caption ?? '').trim().replace(/\s+/g, ' ');
  const graphemes = [...new Intl.Segmenter(i18n.language, { granularity: 'grapheme' }).segment(text)].map(
    (entry) => entry.segment,
  );
  return graphemes.length > 40 ? `${graphemes.slice(0, 40).join('')}…` : text;
}
