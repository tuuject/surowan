/**
 * Admin cost routes: the ledger listing with its filters and links, the
 * summary's query validation, and the read access a programmatic key has.
 */
import { expect, test } from 'vitest';
import { createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { T } from '../fixtures/admin-seed-data.ts';
import { fixture, PASSWORD, post, readJson, request, sessionCookie } from './fixtures.ts';

test('the cost listing pages the ledger newest first with filters, totals and link state', async () => {
  const { store, server } = await fixture();
  try {
    seedAdminFixture(store);
    await createAdminAccount(store.orm, { username: 'owner', password: PASSWORD });
    const cookie = sessionCookie(
      await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })),
    );
    const get = async (path: string): Promise<Response> => await server.handle(request(path, { headers: { cookie } }));

    const all = await readJson(await get('/api/costs'));
    expect(all).toMatchObject({ total: 5, new_count: 0, offset: 0 });
    expect(all.total_cost).toBeCloseTo(0.0032 + 0.0016 + 0.0071 + 0.0004 + 0.039, 10);
    expect(all.items.map((item: { source: string }) => item.source)).toEqual([
      'model_call',
      'model_call',
      'image_attempt',
      'decision',
      'model_call',
    ]);
    const live = all.items.find((item: { cost: number }) => item.cost === 0.0032);
    expect(live).toMatchObject({
      role: 'agent',
      provider: 'openai',
      input_tokens: 1_000,
      invocation: { id: T.invocationA.toString(), available: true },
      image_generation: null,
      chat: { host_kind: 'telegram', telegram_chat_id: '123456789', type: 'supergroup', title: 'Surowan Test Group' },
    });
    expect(all.items.find((item: { cost: number }) => item.cost === 0.0071).invocation).toEqual({
      id: '3990',
      available: false,
    });

    const page = await readJson(await get(`/api/costs?limit=2&offset=2&as_of=${all.as_of}`));
    expect(page.items.map((item: { id: string }) => item.id)).toEqual(
      all.items.slice(2, 4).map((item: { id: string }) => item.id),
    );
    expect(page.total_cost).toBe(all.total_cost);

    const decisions = await readJson(await get('/api/costs?role=decision'));
    expect(decisions).toMatchObject({ total: 1, total_cost: 0.0004 });
    const model = await readJson(await get('/api/costs?model=gpt-4.1-mini'));
    expect(model.total).toBe(3);
    const chat = await readJson(await get('/api/costs?chat=123456789'));
    expect(chat.total).toBe(4);
    const range = await readJson(
      await get(
        `/api/costs?from=${encodeURIComponent('2026-09-01T00:00:00Z')}&to=${encodeURIComponent('2026-09-30T00:00:00Z')}`,
      ),
    );
    expect(range.total).toBe(2);

    for (const [path, error] of [
      ['/api/costs?role=agents', 'invalid_role'],
      ['/api/costs?model=%20', 'invalid_model'],
      ['/api/costs?from=yesterday', 'invalid_from'],
      ['/api/costs?from=2026-09-02T00:00:00Z&to=2026-09-01T00:00:00Z', 'invalid_time_range'],
      ['/api/costs/summary?range=1y', 'invalid_range'],
      ['/api/costs/summary?timezone=Mars%2FOlympus', 'invalid_timezone'],
    ] as const) {
      const response = await get(path);
      expect(response.status, path).toBe(400);
      expect(await readJson(response), path).toMatchObject({ error });
    }

    const summary = await readJson(await get('/api/costs/summary?range=24h&timezone=Asia%2FShanghai'));
    expect(summary).toMatchObject({ range: '24h', bucket: 'hour', timezone: 'Asia/Shanghai' });
    expect(summary.series).toHaveLength(24);
    const fallback = await readJson(await get('/api/costs/summary'));
    expect(fallback).toMatchObject({ range: '7d', bucket: 'day' });
    expect(fallback.series).toHaveLength(7);
  } finally {
    store.close();
  }
});

test('the cost listing filters paid and free bookings and rejects another billing value', async () => {
  const { store, server } = await fixture();
  try {
    seedAdminFixture(store);
    store.db
      .prepare(
        `INSERT INTO cost_entries(
           source, source_ref, source_created_at, occurred_at, role, provider, model,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost
         )
         VALUES ('model_call', 'free-call', '2026-09-11T00:00:00.000Z', '2026-09-11T00:00:01.000Z',
                 'agent', 'openai', 'gpt-4.1-mini', 100, 20, 50, 0, 0)`,
      )
      .run();
    const { key } = createApiKey(store.orm, 'reader', 'read');
    const headers = { authorization: `Bearer ${key}` };
    const get = async (path: string): Promise<Response> => await server.handle(request(path, { headers }));

    const all = await readJson(await get('/api/costs'));
    expect(all.total).toBe(6);
    const paid = await readJson(await get('/api/costs?billing=paid'));
    expect(paid.total).toBe(5);
    expect(paid.total_cost).toBeCloseTo(all.total_cost, 10);
    expect(paid.items.every((item: { cost: number }) => item.cost > 0)).toBe(true);
    const free = await readJson(await get('/api/costs?billing=free'));
    expect(free.total).toBe(1);
    expect(free.total_cost).toBe(0);
    expect(free.items).toEqual([
      expect.objectContaining({
        source: 'model_call',
        role: 'agent',
        model: 'gpt-4.1-mini',
        input_tokens: 100,
        output_tokens: 20,
        cache_read_tokens: 50,
        cache_write_tokens: 0,
        cost: 0,
      }),
    ]);

    const invalid = await get('/api/costs?billing=later');
    expect(invalid.status).toBe(400);
    expect(await readJson(invalid)).toMatchObject({ error: 'invalid_billing' });
  } finally {
    store.close();
  }
});

test('a read-only API key may read the ledger and its summary', async () => {
  const { store, server } = await fixture();
  try {
    seedAdminFixture(store);
    const { key } = createApiKey(store.orm, 'reader', 'read');
    const headers = { authorization: `Bearer ${key}` };
    const list = await server.handle(request('/api/costs', { headers }));
    expect(list.status).toBe(200);
    expect((await readJson(list)).total).toBe(5);
    const summary = await server.handle(request('/api/costs/summary?range=30d', { headers }));
    expect(summary.status).toBe(200);
    expect((await readJson(summary)).series).toHaveLength(30);
  } finally {
    store.close();
  }
});
