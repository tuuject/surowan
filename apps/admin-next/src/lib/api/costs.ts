import { call, type ListFilters, listPath, type Page } from './core.ts';
import type { InvocationChatSummary } from './invocations.ts';

/** What a ledger row billed: a model call, an entry-gate decision, an invocation replay or an image attempt. */
export type CostSource = 'model_call' | 'decision' | 'replay' | 'image_attempt';

/** Every purpose a charge can be filed under; the list's purpose filter accepts exactly these. */
export const COST_ROLES = [
  'agent',
  'vision_chat',
  'vision_sticker',
  'tool',
  'mouthpiece',
  'doctor',
  'decision',
  'replay',
  'image_generation',
] as const;

export type CostRole = (typeof COST_ROLES)[number];

/**
 * A record the charge came from. The ledger keeps the id after retention purges
 * the record itself; `available` says whether it can still be opened.
 */
export interface CostRecordLink {
  readonly id: string;
  readonly available: boolean;
}

/** One permanent ledger row. Costs are USD. */
export interface CostEntry {
  readonly id: string;
  readonly occurred_at: string;
  readonly source: CostSource;
  readonly role: string;
  /** `null` for entry-gate charges. */
  readonly provider: string | null;
  readonly model: string;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cache_read_tokens: number | null;
  readonly cache_write_tokens: number | null;
  readonly cost: number;
  /** At most one of `invocation` and `image_generation` is set. */
  readonly invocation: CostRecordLink | null;
  readonly image_generation: CostRecordLink | null;
  /** The Chat as it was when the charge settled; `null` when the charge belongs to none. */
  readonly chat: InvocationChatSummary | null;
}

/** A ledger page; `total_cost` sums every row the filters match, not just this page. */
export interface CostPage extends Page<CostEntry> {
  readonly total_cost: number;
}

export const COST_BILLING = ['paid', 'free'] as const;

export type CostBilling = (typeof COST_BILLING)[number];

export const COST_RANGES = ['24h', '7d', '14d', '30d'] as const;

export type CostRange = (typeof COST_RANGES)[number];

export interface CostBucket {
  /** Bucket start, UTC. */
  readonly start: string;
  readonly cost: number;
  readonly entries: number;
  /** Cost per purpose inside the bucket; purposes without spend are absent. */
  readonly roles: Readonly<Record<string, number>>;
}

export interface CostTokens {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
}

export interface CostRoleTotal extends CostTokens {
  readonly role: string;
  readonly cost: number;
  readonly entries: number;
  /** cache_read / (input + cache_read + cache_write), or null when nothing was sent. */
  readonly cache_hit_rate: number | null;
}

export interface CostModelTotal extends CostTokens {
  readonly provider: string | null;
  readonly model: string;
  readonly cost: number;
  readonly entries: number;
  /** Agent-only sums behind `agent_cache_hit_rate`, so folded rows can be combined accurately. */
  readonly agent_input_tokens: number;
  readonly agent_cache_read_tokens: number;
  readonly agent_cache_write_tokens: number;
  /** Whether any of this model's agent rows reported cache fields at all. */
  readonly agent_cache_reported: boolean;
  /** The same rate over this model's `agent` rows only; null without an agent denominator. */
  readonly agent_cache_hit_rate: number | null;
}

/**
 * Spend over one recent range: hourly buckets for 24h, daily ones otherwise,
 * aligned to `timezone`, oldest first, zero-filled. The last bucket is the one
 * still running.
 */
export interface CostSummary {
  readonly range: CostRange;
  readonly timezone: string;
  readonly bucket: 'hour' | 'day';
  readonly from: string;
  readonly to: string;
  readonly total_cost: number;
  readonly entry_count: number;
  readonly free_entry_count: number;
  readonly tokens: CostTokens;
  /** The rate over every `agent` row in the range; null when there is no denominator. */
  readonly agent_cache_hit_rate: number | null;
  readonly series: readonly CostBucket[];
  readonly by_role: readonly CostRoleTotal[];
  readonly by_model: readonly CostModelTotal[];
}

export function listCosts(filters: ListFilters): Promise<CostPage> {
  return call<CostPage>(listPath('/costs', filters));
}

export function getCostSummary(range: CostRange, timezone: string): Promise<CostSummary> {
  const params = new URLSearchParams({ range, timezone });
  return call<CostSummary>(`/costs/summary?${params.toString()}`);
}
