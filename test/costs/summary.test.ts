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

function charge(store: Store, ref: string, at: string, cost: number, role = 'agent', model = 'gpt-4.1-mini'): void {
  store.db
    .prepare(
      `INSERT INTO cost_entries(source, source_ref, source_created_at, occurred_at, role, provider, model, cost)
       VALUES ('model_call', ?, ?, ?, ?, 'openai', ?, ?)`,
    )
    .run(ref, at, at, role, model, cost);
}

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
      { role: 'decision', cost: 4, entries: 1 },
      { role: 'tool', cost: 2, entries: 1 },
      { role: 'agent', cost: 1.5, entries: 2 },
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
