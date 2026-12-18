import type { CostModelTotal } from '../../lib/api/costs.ts';

/** `cache_read / (input + cache_read + cache_write)`, or null when nothing was sent. */
export function cacheHitRate(input: number, cacheRead: number, cacheWrite: number): number | null {
  const denominator = input + cacheRead + cacheWrite;
  return denominator > 0 ? cacheRead / denominator : null;
}

export interface FoldedModelTotals {
  readonly cost: number;
  readonly entries: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly hitRate: number | null;
}

/** Combines the folded model rows with a weighted agent rate, never an average of rates. */
export function foldModelTotals(rest: readonly CostModelTotal[]): FoldedModelTotals {
  const agentInput = rest.reduce((sum, total) => sum + total.agent_input_tokens, 0);
  const agentCacheRead = rest.reduce((sum, total) => sum + total.agent_cache_read_tokens, 0);
  const agentCacheWrite = rest.reduce((sum, total) => sum + total.agent_cache_write_tokens, 0);
  const agentReported = rest.some((total) => total.agent_cache_reported);
  return {
    cost: rest.reduce((sum, total) => sum + total.cost, 0),
    entries: rest.reduce((sum, total) => sum + total.entries, 0),
    inputTokens: rest.reduce((sum, total) => sum + total.input_tokens, 0),
    outputTokens: rest.reduce((sum, total) => sum + total.output_tokens, 0),
    cacheReadTokens: rest.reduce((sum, total) => sum + total.cache_read_tokens, 0),
    cacheWriteTokens: rest.reduce((sum, total) => sum + total.cache_write_tokens, 0),
    hitRate: agentReported ? cacheHitRate(agentInput, agentCacheRead, agentCacheWrite) : null,
  };
}
