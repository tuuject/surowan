import type { CostSummary } from '@/lib/api/costs.ts';
import i18n from '@/lib/i18n';
import { formatUsdIn } from './usd';

/** A sum of USD charges in the panel language (see `formatUsdIn`); every amount on the Costs page uses it. */
export function formatUsd(value: number): string {
  return formatUsdIn(value, i18n.language);
}

/** `cache_read / (input + cache_read + cache_write)`, or null when nothing was sent. */
export function cacheHitRate(input: number, cacheRead: number, cacheWrite: number): number | null {
  const denominator = input + cacheRead + cacheWrite;
  return denominator > 0 ? cacheRead / denominator : null;
}

/** A 0..1 ratio in the panel language, or an em dash when there is no denominator. */
export function formatPercent(value: number | null): string {
  if (value === null) {
    return '—';
  }
  return new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 1 }).format(value);
}

/** Models by name: the summary totals each provider and model pair, but one model through two providers is one model. */
export function distinctModels(totals: CostSummary['by_model']): number {
  return new Set(totals.map((total) => total.model)).size;
}

/** Axis ticks in one precision for the whole axis, so `$0.05` never sits beside `$0.1`. */
export function formatUsdTick(value: number, digits: number): string {
  return `$${value.toLocaleString(i18n.language, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export interface UsdAxis {
  readonly ticks: readonly number[];
  readonly top: number;
  /** Decimals every tick is printed with. */
  readonly digits: number;
}

/**
 * Clean ticks from zero: a 1/2/5 step that reaches `max` in at most four
 * steps, and the decimals that step needs. An empty range still gets an axis.
 */
export function usdAxis(max: number): UsdAxis {
  if (!(max > 0)) {
    return { ticks: [0, 1], top: 1, digits: 0 };
  }
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((multiple) => multiple * power).find((candidate) => candidate >= raw) ?? power * 10;
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const count = Math.ceil(max / step - 1e-9);
  const ticks = Array.from({ length: count + 1 }, (_, index) => Number((index * step).toFixed(digits)));
  return { ticks, top: ticks.at(-1) ?? step, digits };
}

function zoned(options: Intl.DateTimeFormatOptions, timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(i18n.language, { ...options, timeZone });
  } catch {
    // A zone this browser does not know still gets labels, in its own time.
    return new Intl.DateTimeFormat(i18n.language, options);
  }
}

/** Formatters for one summary's buckets, in the zone the server aligned them to. */
export function bucketLabels(summary: Pick<CostSummary, 'bucket' | 'timezone'>): {
  /** Short axis label: `14:00` or `Dec 15`. */
  readonly tick: (start: string) => string;
  /** Tooltip heading: `Dec 15, 14:00` or `Tue, Dec 15`. */
  readonly full: (start: string) => string;
} {
  const hourly = summary.bucket === 'hour';
  const tick = hourly
    ? zoned({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, summary.timezone)
    : zoned({ month: 'short', day: 'numeric' }, summary.timezone);
  const full = hourly
    ? zoned({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, summary.timezone)
    : zoned({ weekday: 'short', month: 'short', day: 'numeric' }, summary.timezone);
  return {
    tick: (start) => tick.format(new Date(start)),
    full: (start) => full.format(new Date(start)),
  };
}

/** The panel's own zone, sent with the summary so its days end at the reader's midnight. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The span a summary covers, as one localized range: `Dec 9 – 15`, or the first hour to now for 24h. */
export function summarySpan(summary: Pick<CostSummary, 'bucket' | 'timezone' | 'from' | 'to' | 'series'>): string {
  const hourly = summary.bucket === 'hour';
  const format = hourly
    ? zoned({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, summary.timezone)
    : zoned({ month: 'short', day: 'numeric' }, summary.timezone);
  const end = hourly ? summary.to : (summary.series.at(-1)?.start ?? summary.to);
  return format.formatRange(new Date(summary.from), new Date(end));
}
