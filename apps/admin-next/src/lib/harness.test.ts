import { describe, expect, test } from 'vitest';
import type { HarnessValues } from './api/config.ts';
import { type DraftValue, draftDiffers, draftOf, parseDraft } from './harness.ts';

/**
 * The form-side bounds. Rate limits, the reference TTL, the agent cache and the
 * hard pity keep only their lower bound; the remaining caps stay because the
 * runtime depends on them.
 */
const saved: HarnessValues = {
  'rate_limits.sends_per_window': 100,
  'rate_limits.window_seconds': 300,
  'rate_limits.turns_per_injection': 24,
  'context.ref_ttl_hours': 72,
  'context.agent_cache_size': 32,
  'context.max_wall_clock_seconds': 1_800,
  'proactive_reply.hard_pity': 8,
};

function parse(edits: Record<string, string>) {
  const draft: Record<string, DraftValue> = { ...draftOf(saved), ...edits };
  return parseDraft(draft, saved);
}

describe('harness draft bounds', () => {
  test('relaxed fields accept values above their former caps', () => {
    const { changes, errors } = parse({
      'rate_limits.sends_per_window': '1000',
      'rate_limits.window_seconds': '172800',
      'rate_limits.turns_per_injection': '500',
      'context.ref_ttl_hours': '8760',
      'context.agent_cache_size': '4096',
      'proactive_reply.hard_pity': '1000',
    });
    // Fields absent from `saved` (the booleans) show up as changes too; only
    // the relaxed numbers matter here.
    expect(changes).toMatchObject({
      'rate_limits.sends_per_window': 1_000,
      'rate_limits.window_seconds': 172_800,
      'rate_limits.turns_per_injection': 500,
      'context.ref_ttl_hours': 8_760,
      'context.agent_cache_size': 4_096,
      'proactive_reply.hard_pity': 1_000,
    });
    for (const key of Object.keys(changes)) {
      expect(errors[key], key).toBeUndefined();
    }
  });

  test.each([
    'rate_limits.sends_per_window',
    'rate_limits.window_seconds',
    'rate_limits.turns_per_injection',
    'context.ref_ttl_hours',
    'context.agent_cache_size',
    'proactive_reply.hard_pity',
  ])('%s still rejects a value below 1', (key) => {
    expect(parse({ [key]: '0' }).errors[key]).toEqual({ key: 'min', limit: 1 });
  });

  test('a cap the runtime depends on is still enforced', () => {
    expect(parse({ 'context.max_wall_clock_seconds': '86401' }).errors['context.max_wall_clock_seconds']).toEqual({
      key: 'max',
      limit: 86_400,
    });
  });
});

describe('harness draft discard', () => {
  test('an untouched draft has nothing to discard', () => {
    expect(draftDiffers(draftOf(saved), saved)).toBe(false);
  });

  test('a value that does not parse is still an edit to discard', () => {
    const draft: Record<string, DraftValue> = { ...draftOf(saved), 'rate_limits.window_seconds': 'abc' };
    const { changes, errors } = parseDraft(draft, saved);
    expect(errors['rate_limits.window_seconds']).toBeDefined();
    expect(changes).not.toHaveProperty(['rate_limits.window_seconds']);
    expect(draftDiffers(draft, saved)).toBe(true);
  });
});
