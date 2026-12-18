import { describe, expect, test } from 'vitest';
import type { CostModelTotal } from '../../lib/api/costs.ts';
import { foldModelTotals } from './fold.ts';

function model(overrides: Partial<CostModelTotal> & Pick<CostModelTotal, 'model'>): CostModelTotal {
  return {
    provider: 'openai',
    cost: 0,
    entries: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    agent_input_tokens: 0,
    agent_cache_read_tokens: 0,
    agent_cache_write_tokens: 0,
    agent_cache_reported: true,
    agent_cache_hit_rate: null,
    ...overrides,
  };
}

describe('foldModelTotals', () => {
  test('weights two folded agent rows by their own token sums, not by averaging rates or using all-role tokens', () => {
    const rest = [
      model({
        model: 'rest-heavy-cache',
        cost: 2,
        entries: 2,
        // All-role totals include much larger tool traffic that would skew a naive calculation.
        input_tokens: 10_000,
        output_tokens: 100,
        cache_read_tokens: 5_000,
        cache_write_tokens: 700,
        agent_input_tokens: 100,
        agent_cache_read_tokens: 900,
        agent_cache_write_tokens: 0,
        agent_cache_hit_rate: 0.9,
      }),
      model({
        model: 'rest-small-cache',
        cost: 3,
        entries: 4,
        input_tokens: 6_000,
        output_tokens: 50,
        cache_read_tokens: 1_000,
        cache_write_tokens: 300,
        agent_input_tokens: 2_700,
        agent_cache_read_tokens: 300,
        agent_cache_write_tokens: 0,
        agent_cache_hit_rate: 0.1,
      }),
    ];
    const folded = foldModelTotals(rest);
    // (900 + 300) / (100 + 900 + 2700 + 300) = 0.3; the average of 0.9 and 0.1 would be 0.5.
    expect(folded.hitRate).toBeCloseTo(0.3, 12);
    expect(folded).toMatchObject({
      cost: 5,
      entries: 6,
      inputTokens: 16_000,
      outputTokens: 150,
      cacheReadTokens: 6_000,
      cacheWriteTokens: 1_000,
    });
  });

  test('has no hit rate when none of the folded agent rows reported cache fields', () => {
    const folded = foldModelTotals([
      model({
        model: 'no-cache',
        input_tokens: 100,
        agent_input_tokens: 100,
        agent_cache_reported: false,
      }),
      model({
        model: 'also-no-cache',
        input_tokens: 200,
        agent_input_tokens: 200,
        agent_cache_reported: false,
      }),
    ]);
    expect(folded.hitRate).toBeNull();
  });

  test('keeps a reported zero as 0% and handles an empty fold', () => {
    expect(
      foldModelTotals([
        model({
          model: 'zero-cache',
          agent_input_tokens: 100,
          agent_cache_read_tokens: 0,
          agent_cache_write_tokens: 0,
          agent_cache_reported: true,
        }),
      ]).hitRate,
    ).toBe(0);
    expect(foldModelTotals([])).toMatchObject({ cost: 0, entries: 0, hitRate: null });
  });
});
