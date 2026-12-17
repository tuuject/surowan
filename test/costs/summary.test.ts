/**
 * `GET /api/costs/summary` buckets: hourly for 24h, daily otherwise, cut on
 * the requested zone's wall clock (half-hour offsets and DST included), every
 * bucket present, the last one still running.
 */
import { afterAll, expect, test } from 'vitest';
import { costSummary } from '../../src/ingress/admin/audit/costs.ts';
import { cleanupSchemaDirectories, openStore } from '../schema/fixtures.ts';

afterAll(cleanupSchemaDirectories);

type Store = Awaited<ReturnType<typeof openStore>>['store'];

interface TokenUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

function charge(
  store: Store,
  ref: string,
  at: string,
  cost: number,
  role = 'agent',
  model = 'gpt-4.1-mini',
  tokens: TokenUsage = {},
): void {
  store.db
    .prepare(
      `INSERT INTO cost_entries(
         source, source_ref, source_created_at, occurred_at, role, provider, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost
       )
       VALUES ('model_call', ?, ?, ?, ?, 'openai', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ref,
      at,
      at,
      role,
      model,
      tokens.input ?? null,
      tokens.output ?? null,
      tokens.cacheRead ?? null,
      tokens.cacheWrite ?? null,
      cost,
    );
}

const ZERO_TOKENS = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
};

test('daily buckets follow the local calendar day of the requested zone', async () => {
  const { store } = await openStore();
  try {
    // 18:00 in Shanghai on 2026-12-15.
    const now = new Date('2026-12-15T10:00:00.000Z');
    charge(store, '1', '2026-12-08T15:59:59.000Z', 9); // 2026-12-08 23:59:59 local: before the range
    charge(store, '2', '2026-12-08T16:00:00.000Z', 1); // first instant of the first day
    charge(store, '3', '2026-12-14T15:59:59.999Z', 2, 'tool', 'small');
    charge(store, '4', '2026-12-14T16:00:00.000Z', 4, 'decision', 'typesafe/jev-1.14');
    charge(store, '5', '2026-12-15T09:59:00.000Z', 0.5);
    const summary = costSummary(store.orm, { range: '7d', timezone: 'Asia/Shanghai' }, now);
    expect(summary).toMatchObject({
      range: '7d',
      bucket: 'day',
      timezone: 'Asia/Shanghai',
      from: '2026-12-08T16:00:00.000Z',
      to: '2026-12-15T10:00:00.000Z',
      total_cost: 7.5,
      entry_count: 4,
      agent_cache_hit_rate: null,
    });
    expect(summary.series.map((point) => point.start)).toEqual([
      '2026-12-08T16:00:00.000Z',
      '2026-12-09T16:00:00.000Z',
      '2026-12-10T16:00:00.000Z',
      '2026-12-11T16:00:00.000Z',
      '2026-12-12T16:00:00.000Z',
      '2026-12-13T16:00:00.000Z',
      '2026-12-14T16:00:00.000Z',
    ]);
    expect(summary.series.map((point) => point.cost)).toEqual([1, 0, 0, 0, 0, 2, 4.5]);
    expect(summary.series.map((point) => point.entries)).toEqual([1, 0, 0, 0, 0, 1, 2]);
    expect(summary.series[6]?.roles).toEqual({ decision: 4, agent: 0.5 });
    expect(summary.by_role).toEqual([
      { role: 'decision', cost: 4, entries: 1, ...ZERO_TOKENS, cache_hit_rate: null },
      { role: 'tool', cost: 2, entries: 1, ...ZERO_TOKENS, cache_hit_rate: null },
      { role: 'agent', cost: 1.5, entries: 2, ...ZERO_TOKENS, cache_hit_rate: null },
    ]);
    expect(summary.by_model.map((row) => [row.model, row.cost])).toEqual([
      ['typesafe/jev-1.14', 4],
      ['small', 2],
      ['gpt-4.1-mini', 1.5],
    ]);
  } finally {
    store.close();
  }
});

test('hourly buckets start on the zone hour, including half-hour offsets', async () => {
  const { store } = await openStore();
  try {
    const now = new Date('2026-12-15T10:47:00.000Z'); // 16:17 in Kolkata
    charge(store, '1', '2026-12-15T10:30:00.000Z', 3); // 16:00 local: the running hour
    charge(store, '2', '2026-12-15T10:29:59.000Z', 1); // 15:59 local: the hour before
    const summary = costSummary(store.orm, { range: '24h', timezone: 'Asia/Kolkata' }, now);
    expect(summary.bucket).toBe('hour');
    expect(summary.series).toHaveLength(24);
    expect(summary.from).toBe('2026-12-14T11:30:00.000Z');
    expect(summary.series.at(-1)).toMatchObject({ start: '2026-12-15T10:30:00.000Z', cost: 3, entries: 1 });
    expect(summary.series.at(-2)).toMatchObject({ start: '2026-12-15T09:30:00.000Z', cost: 1, entries: 1 });
  } finally {
    store.close();
  }
});

test('a daylight-saving change gives the day its real length', async () => {
  const { store } = await openStore();
  try {
    // New York leaves daylight time on 2026-11-01; that day lasts 25 hours.
    const summary = costSummary(
      store.orm,
      { range: '7d', timezone: 'America/New_York' },
      new Date('2026-11-03T15:00:00.000Z'),
    );
    expect(summary.series.map((point) => point.start)).toEqual([
      '2026-10-28T04:00:00.000Z',
      '2026-10-29T04:00:00.000Z',
      '2026-10-30T04:00:00.000Z',
      '2026-10-31T04:00:00.000Z',
      '2026-11-01T04:00:00.000Z',
      '2026-11-02T05:00:00.000Z',
      '2026-11-03T05:00:00.000Z',
    ]);
    expect(summary.total_cost).toBe(0);
    // Santiago skips midnight on 2026-09-06 (00:00 becomes 01:00); that day starts at 01:00.
    const skipped = costSummary(
      store.orm,
      { range: '7d', timezone: 'America/Santiago' },
      new Date('2026-09-08T15:00:00.000Z'),
    );
    expect(skipped.series.slice(3, 6).map((point) => point.start)).toEqual([
      '2026-09-05T04:00:00.000Z',
      '2026-09-06T04:00:00.000Z',
      '2026-09-07T03:00:00.000Z',
    ]);
    expect(summary.series.every((point) => point.cost === 0 && point.entries === 0)).toBe(true);
    expect(costSummary(store.orm, { range: '30d', timezone: 'UTC' }, new Date()).series).toHaveLength(30);
  } finally {
    store.close();
  }
});

test('a charge stamped after now stays out of every bucket and total', async () => {
  const { store } = await openStore();
  try {
    const now = new Date('2026-12-15T10:30:00.000Z');
    charge(store, '1', '2026-12-15T10:29:59.999Z', 1);
    charge(store, '2', '2026-12-15T10:30:00.000Z', 5, 'tool', 'ahead'); // a clock that ran ahead
    charge(store, '3', '2026-12-15T23:00:00.000Z', 7, 'tool', 'ahead');
    for (const range of ['24h', '7d'] as const) {
      const summary = costSummary(store.orm, { range, timezone: 'UTC' }, now);
      expect(summary).toMatchObject({ to: '2026-12-15T10:30:00.000Z', total_cost: 1, entry_count: 1 });
      expect(summary.series.at(-1)).toMatchObject({ cost: 1, entries: 1 });
      expect(summary.by_role).toEqual([{ role: 'agent', cost: 1, entries: 1, ...ZERO_TOKENS, cache_hit_rate: null }]);
      expect(summary.by_model.map((row) => row.model)).toEqual(['gpt-4.1-mini']);
    }
  } finally {
    store.close();
  }
});

test('summary totals tokens and cache hit rates, keeping model rates to agent rows', async () => {
  const { store } = await openStore();
  try {
    const now = new Date('2026-12-15T10:30:00.000Z');
    charge(store, '1', '2026-12-15T10:00:00.000Z', 1, 'agent', 'm1', {
      input: 100,
      output: 20,
      cacheRead: 300,
      cacheWrite: 0,
    });
    // Same model but a role that does not enable prompt caching: it must not dilute m1's agent rate.
    charge(store, '2', '2026-12-15T10:01:00.000Z', 2, 'tool', 'm1', {
      input: 1_000,
      output: 100,
      cacheRead: 0,
      cacheWrite: 0,
    });
    // A free agent call whose denominator is zero has no hit rate, but still counts as a free entry.
    charge(store, '3', '2026-12-15T10:02:00.000Z', 0, 'agent', 'm2', {
      input: 0,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
    });
    // A paid charge with no reported tokens has no denominator.
    charge(store, '4', '2026-12-15T10:03:00.000Z', 0.5, 'image_generation', 'm3');
    // A free decision with input tokens is booked too.
    charge(store, '5', '2026-12-15T10:04:00.000Z', 0, 'decision', 'd1', { input: 50 });

    const summary = costSummary(store.orm, { range: '24h', timezone: 'UTC' }, now);
    expect(summary).toMatchObject({
      total_cost: 3.5,
      entry_count: 5,
      free_entry_count: 2,
      tokens: {
        input_tokens: 1_150,
        output_tokens: 122,
        cache_read_tokens: 300,
        cache_write_tokens: 0,
      },
      agent_cache_hit_rate: 0.75,
    });
    expect(summary.by_role).toEqual([
      {
        role: 'tool',
        cost: 2,
        entries: 1,
        input_tokens: 1_000,
        output_tokens: 100,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cache_hit_rate: 0,
      },
      {
        role: 'agent',
        cost: 1,
        entries: 2,
        input_tokens: 100,
        output_tokens: 22,
        cache_read_tokens: 300,
        cache_write_tokens: 0,
        cache_hit_rate: 0.75,
      },
      {
        role: 'image_generation',
        cost: 0.5,
        entries: 1,
        ...ZERO_TOKENS,
        cache_hit_rate: null,
      },
      {
        role: 'decision',
        cost: 0,
        entries: 1,
        input_tokens: 50,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cache_hit_rate: null,
      },
    ]);
    const model = (name: string) => summary.by_model.find((row) => row.model === name);
    expect(model('m1')).toEqual({
      provider: 'openai',
      model: 'm1',
      cost: 3,
      entries: 2,
      input_tokens: 1_100,
      output_tokens: 120,
      cache_read_tokens: 300,
      cache_write_tokens: 0,
      // Only m1's agent row counts: 300 / (100 + 300), not the tool row's 1,000 input.
      agent_input_tokens: 100,
      agent_cache_read_tokens: 300,
      agent_cache_write_tokens: 0,
      agent_cache_reported: true,
      agent_cache_hit_rate: 0.75,
    });
    expect(model('m2')).toMatchObject({
      cost: 0,
      entries: 1,
      input_tokens: 0,
      output_tokens: 2,
      agent_input_tokens: 0,
      agent_cache_read_tokens: 0,
      agent_cache_write_tokens: 0,
      agent_cache_reported: true,
      agent_cache_hit_rate: null,
    });
    expect(model('m3')).toMatchObject({
      cost: 0.5,
      entries: 1,
      agent_input_tokens: 0,
      agent_cache_read_tokens: 0,
      agent_cache_write_tokens: 0,
      agent_cache_reported: false,
      agent_cache_hit_rate: null,
    });
    expect(model('d1')).toMatchObject({
      cost: 0,
      entries: 1,
      input_tokens: 50,
      agent_input_tokens: 0,
      agent_cache_read_tokens: 0,
      agent_cache_write_tokens: 0,
      agent_cache_reported: false,
      agent_cache_hit_rate: null,
    });
  } finally {
    store.close();
  }
});

test('a role or model with no reported cache fields has no cache hit rate', async () => {
  const { store } = await openStore();
  try {
    const now = new Date('2026-12-15T10:30:00.000Z');
    charge(store, '1', '2026-12-15T10:00:00.000Z', 1, 'agent', 'no-cache', { input: 100, output: 10 });
    const none = costSummary(store.orm, { range: '24h', timezone: 'UTC' }, now);
    expect(none.agent_cache_hit_rate).toBeNull();
    expect(none.by_role).toEqual([
      {
        role: 'agent',
        cost: 1,
        entries: 1,
        input_tokens: 100,
        output_tokens: 10,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cache_hit_rate: null,
      },
    ]);
    expect(none.by_model).toEqual([
      {
        provider: 'openai',
        model: 'no-cache',
        cost: 1,
        entries: 1,
        input_tokens: 100,
        output_tokens: 10,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_input_tokens: 100,
        agent_cache_read_tokens: 0,
        agent_cache_write_tokens: 0,
        agent_cache_reported: false,
        agent_cache_hit_rate: null,
      },
    ]);

    // Explicit zero cache fields are a reported miss (0%), not "no cache reporting".
    charge(store, '2', '2026-12-15T10:01:00.000Z', 1, 'agent', 'zero-cache', {
      input: 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
    });
    const report = costSummary(store.orm, { range: '24h', timezone: 'UTC' }, now);
    expect(report.by_model.find((row) => row.model === 'zero-cache')).toMatchObject({
      agent_cache_reported: true,
      agent_cache_hit_rate: 0,
    });
    expect(report.by_model.find((row) => row.model === 'no-cache')?.agent_cache_hit_rate).toBeNull();
    // The role as a whole now has cache reporting from the second row, so the rate is 0%.
    expect(report.agent_cache_hit_rate).toBe(0);
  } finally {
    store.close();
  }
});

/** Each bucket start as Lord Howe's wall clock shows it, `MM-DD HH:mm`. */
function lordHoweWall(starts: readonly string[]): string[] {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Lord_Howe',
    hourCycle: 'h23',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  return starts.map((start) => format.format(new Date(start)).replace(',', ''));
}

test('hourly buckets stay on the wall clock across half-hour daylight-saving shifts', async () => {
  const { store } = await openStore();
  try {
    const hourly = (now: string) => {
      const summary = costSummary(store.orm, { range: '24h', timezone: 'Australia/Lord_Howe' }, new Date(now));
      const starts = summary.series.map((point) => point.start);
      expect(starts).toHaveLength(24);
      expect(
        starts.every((start, index) => index === 0 || Date.parse(start) > Date.parse(starts[index - 1] ?? '')),
      ).toBe(true);
      expect(Date.parse(starts.at(-1) ?? '')).toBeLessThanOrEqual(Date.parse(now));
      return starts;
    };

    // 2026-10-04 02:00 (+10:30) jumps to 02:30 (+11): hour 02 lasts half an hour, from the jump.
    const spring = hourly('2026-10-03T20:10:00.000Z'); // 07:10 local
    expect(spring.slice(-8)).toEqual([
      '2026-10-03T13:30:00.000Z',
      '2026-10-03T14:30:00.000Z',
      '2026-10-03T15:30:00.000Z',
      '2026-10-03T16:00:00.000Z',
      '2026-10-03T17:00:00.000Z',
      '2026-10-03T18:00:00.000Z',
      '2026-10-03T19:00:00.000Z',
      '2026-10-03T20:00:00.000Z',
    ]);
    expect(lordHoweWall(spring.slice(-8))).toEqual([
      '10-04 00:00',
      '10-04 01:00',
      '10-04 02:30',
      '10-04 03:00',
      '10-04 04:00',
      '10-04 05:00',
      '10-04 06:00',
      '10-04 07:00',
    ]);
    expect(lordHoweWall(spring).filter((wall) => !wall.endsWith(':00'))).toEqual(['10-04 02:30']);
    expect(hourly('2026-10-03T15:40:00.000Z').at(-1)).toBe('2026-10-03T15:30:00.000Z'); // 02:40, just past the jump

    // 2026-04-05 02:00 (+11) falls back to 01:30 (+10:30): hour 01 lasts ninety minutes.
    const fall = hourly('2026-04-04T18:45:00.000Z'); // 05:15 local
    expect(fall.slice(-7)).toEqual([
      '2026-04-04T12:00:00.000Z',
      '2026-04-04T13:00:00.000Z',
      '2026-04-04T14:00:00.000Z',
      '2026-04-04T15:30:00.000Z',
      '2026-04-04T16:30:00.000Z',
      '2026-04-04T17:30:00.000Z',
      '2026-04-04T18:30:00.000Z',
    ]);
    expect(lordHoweWall(fall.slice(-7))).toEqual([
      '04-04 23:00',
      '04-05 00:00',
      '04-05 01:00',
      '04-05 02:00',
      '04-05 03:00',
      '04-05 04:00',
      '04-05 05:00',
    ]);
    expect(lordHoweWall(fall).every((wall) => wall.endsWith(':00'))).toBe(true);
    // A moment inside the long hour, after the clock went back, still lands in the bucket that began at 01:00.
    expect(hourly('2026-04-04T15:10:00.000Z').at(-1)).toBe('2026-04-04T14:00:00.000Z');
    charge(store, '1', '2026-04-04T15:10:00.000Z', 2); // 01:40 on the second pass
    const summary = costSummary(
      store.orm,
      { range: '24h', timezone: 'Australia/Lord_Howe' },
      new Date('2026-04-04T18:45:00.000Z'),
    );
    expect(summary.series.find((point) => point.cost > 0)?.start).toBe('2026-04-04T14:00:00.000Z');
  } finally {
    store.close();
  }
});
