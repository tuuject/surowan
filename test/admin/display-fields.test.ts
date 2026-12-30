/**
 * What each declaration shows. Every declaration is checked against a value its
 * own route really returned, so a field name that silently stopped matching
 * reads `—` in a client instead of passing unnoticed.
 */
import { ADMIN_SURFACE_SPECS } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { declarationBlocks } from '../../src/ingress/admin/display/declarations/index.ts';
import { readJson, showPath } from './api-catalog-support.ts';
import { blocksOf, DISPLAY_HEADERS, displayRoutes, fieldOf, tableOf, textOf } from './display-support.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

test('every declaration shows a value its route really returned, not a placeholder', async () => {
  const { server, key, seeded } = await fixture();
  const routeOf = (command: string) =>
    displayRoutes(seeded.invocationA).find((route) => route.command === command)!.path;
  const show = async (command: string) => {
    const plain = await readJson(await server.handle(request(routeOf(command), { headers: auth(key) })));
    const blocks = blocksOf(
      await readJson(await server.handle(request(routeOf(command), { headers: { ...auth(key), ...DISPLAY_HEADERS } }))),
    );
    return { body: plain, blocks };
  };

  const credential = await show('key show');
  expect(fieldOf(credential.blocks, 'Credential', 'mode')).toBe(credential.body.mode);
  expect(fieldOf(credential.blocks, 'Credential', 'write')).toBe('no');

  const version = await show('version show');
  expect(fieldOf(version.blocks, 'Surowan', 'version')).toBe(version.body.version);

  const overview = await show('overview');
  expect(fieldOf(overview.blocks, 'Overview', 'messages')).toBe(String(overview.body.message_count));
  expect(tableOf(overview.blocks, 'Invocations')[0]?.[0]).toBe(overview.body.invocation_states[0].label);

  const usage = await show('usage');
  expect(tableOf(usage.blocks, 'Usage')[0]?.[0]).toBe(usage.body.series[0].date);

  const costs = await show('cost list');
  expect(costs.body.items.length).toBeGreaterThan(0);
  expect(fieldOf(costs.blocks, 'Spending ledger', 'total')).toBe(String(costs.body.total));
  expect(tableOf(costs.blocks, 'Entries')[0]?.[2]).toBe(costs.body.items[0].role);

  const summary = await show('cost summary');
  expect(fieldOf(summary.blocks, 'Spending summary', 'range')).toBe(summary.body.range);
  expect(fieldOf(summary.blocks, 'Spending summary', 'timezone')).toBe(summary.body.timezone);

  const chats = await show('chat list');
  expect(fieldOf(chats.blocks, 'Chats', 'host')).toBe(chats.body.host_kind);
  expect(tableOf(chats.blocks, 'Configured chats')[0]?.[0]).toBe(chats.body.items[0].id);
  // An empty list reads `—`, not an empty string that looks like a missing field.
  expect(fieldOf(chats.blocks, 'Chats', 'restart_required')).toBe('—');

  const providers = await show('provider list');
  expect(fieldOf(providers.blocks, 'Providers', 'revision')).toBe(providers.body.revision);
  expect(tableOf(providers.blocks, 'Configured providers')[0]?.[0]).toBe(providers.body.providers[0].alias);
  expect(fieldOf(providers.blocks, 'Providers', 'restart_required')).toBe('—');

  const models = await show('models list');
  expect(fieldOf(models.blocks, 'Models', 'source')).toBe(models.body.source);
  expect(tableOf(models.blocks, 'Text models')[0]?.[1]).toBe(models.body.models[0].model);

  const invocations = await show('invocation list');
  expect(invocations.body.items.length).toBeGreaterThan(0);
  expect(tableOf(invocations.blocks, 'Invocations')[0]?.[1]).toBe(invocations.body.items[0].state);
  // The query parameters carry the descriptions the JSON answer has.
  const invocationQuery = await (async () => {
    const blocks = blocksOf(
      await readJson(
        await server.handle(
          request(showPath('GET', '/api/invocations'), { headers: { ...auth(key), ...DISPLAY_HEADERS } }),
        ),
      ),
    );
    return tableOf(blocks, 'Query parameters');
  })();
  // A route without `paramDocs` gets the generic sentence the JSON answer has,
  // so the display never invents a description the catalog does not carry.
  expect(invocationQuery[0]?.[0]).toBe('chat');
  expect(invocationQuery[0]?.[1]).toBe('Query parameter chat');

  const detail = await show('invocation show');
  expect(fieldOf(detail.blocks, 'Invocation', 'id')).toBe(detail.body.id);
  expect(fieldOf(detail.blocks, 'Invocation', 'config_hash')).toBe(detail.body.config_hash);
  expect(tableOf(detail.blocks, 'Tool calls')[0]?.[0]).toBe(detail.body.tool_calls[0].tool_name);

  const warnings = await show('warning list');
  expect(fieldOf(warnings.blocks, 'Warnings', 'unread')).toBe(String(warnings.body.unread_count));
  expect(fieldOf(warnings.blocks, 'Warnings', 'events')).toBe(String(warnings.body.total));

  const memo = await show('memo list');
  expect(memo.body.items.length).toBeGreaterThan(0);
  expect(tableOf(memo.blocks, 'Memo Pad')[0]?.[0]).toBe(memo.body.items[0].id);

  const prompts = await show('prompt versions');
  expect(fieldOf(prompts.blocks, 'Prompt versions', 'retained')).toBe(String(prompts.body.retained));
  expect(fieldOf(prompts.blocks, 'Prompt versions', 'scope')).toBe(prompts.body.scope);

  const status = await show('config status');
  expect(fieldOf(status.blocks, 'Configuration', 'generation')).toBe(String(status.body.generation));
  expect(fieldOf(status.blocks, 'Configuration', 'active_hash')).toBe(status.body.active_hash);
  expect(fieldOf(status.blocks, 'Configuration', 'restart_required')).toBe('—');

  const browse = await show('catalog browse');
  expect(tableOf(browse.blocks, 'API catalog')[0]?.[0]).toBe(browse.body.groups[0].id);

  const group = await show('catalog group');
  expect(tableOf(group.blocks, 'Catalog group')[0]?.[0]).toBe(group.body.commands[0].command);

  const search = await show('catalog search');
  expect(tableOf(search.blocks, 'Catalog search')[0]?.[0]).toBe(search.body.commands[0].command);
  // The search pages its hits: the note keeps the total and how to continue.
  expect(search.blocks[0]).toMatchObject({ format: 'text', title: 'Page' });
  expect((search.blocks[0] as { text: string }).text).toBe(
    `Showing 1–${search.body.limit} of ${search.body.total}; continue with offset=${search.body.next_offset}, keeping the request's other parameters and replacing only offset`,
  );

  const index = await show('docs index');
  expect(tableOf(index.blocks, 'Documents')[0]?.[1]).toBe(index.body.documents[0].id);
  expect(fieldOf(index.blocks, 'Help Center', 'manuals_packed')).toBe('no');

  const hits = await show('docs search');
  const hitRows = tableOf(hits.blocks, `Help Center search: ${hits.body.query}`);
  expect(hitRows[0]?.[0]).toBe(hits.body.hits[0].id);
  // The snippet already brackets its match; truncating it again cut the match out.
  expect(hitRows[0]?.[4]).toBe(hits.body.hits[0].snippet);

  const document = await show('docs read');
  const markdown = document.blocks.find((block) => block.format === 'markdown');
  expect(markdown?.title).toBe(`${document.body.title} (${document.body.id})`);
  expect(markdown?.markdown).toBe(document.body.text);
});

/**
 * A search that matches nothing is a question the caller has to re-ask. An empty
 * table would read as "this route is broken", so the declaration says what to do
 * instead.
 */
test('a catalog search with no hits says so instead of showing an empty table', async () => {
  const { server, key } = await fixture();
  const path = '/api/catalog/search?query=zzzzqqq';
  const plain = await readJson(await server.handle(request(path, { headers: auth(key) })));
  expect(plain.commands).toEqual([]);
  expect(plain.total).toBe(0);
  const blocks = blocksOf(
    await readJson(await server.handle(request(path, { headers: { ...auth(key), ...DISPLAY_HEADERS } }))),
  );
  expect(blocks).toHaveLength(1);
  expect(blocks[0]).toMatchObject({ format: 'text' });
  expect((blocks[0] as { text: string }).text).toContain('zzzzqqq');
  expect((blocks[0] as { text: string }).text).toContain('shorter');
  expect(textOf({ blocks } as never)).not.toContain('—');
});

test('the catalog detail shows everything the JSON answer carries', async () => {
  const { server, key } = await fixture();
  const blocks = async (method: string, path: string) =>
    blocksOf(
      await readJson(
        await server.handle(request(showPath(method, path), { headers: { ...auth(key), ...DISPLAY_HEADERS } })),
      ),
    );

  // The prompt editor's revision is the prompt's own hash, and its body is one
  // whole text field; both were missing from the first version of this view.
  const prompt = await blocks('PUT', '/api/prompts/global');
  expect(fieldOf(prompt, 'prompt save', 'revision')).toBe('prompt');
  expect(fieldOf(prompt, 'prompt save', 'body text field')).toBe('prompt');
  expect(fieldOf(prompt, 'prompt save', 'revision value field')).toBe('content_hash');
  expect(fieldOf(prompt, 'prompt save', 'revision hint')).toContain('source=file');
  // A prompt revision is not automatic, so there is no executable read to show:
  // the hint carries the steps instead of a half-specified request.
  expect(tableOf(prompt, 'Revision reads')).toEqual([]);
  expect(tableOf(prompt, 'Path parameters')[0]?.slice(0, 3)).toEqual(['scope', 'enum', 'global, group']);
  expect(fieldOf(prompt, 'prompt save', 'summary')).toContain('global or one group prompt');
  // The group is what the caller needs to browse the commands beside this one.
  expect(fieldOf(prompt, 'prompt save', 'group')).toBe('prompts');
  // A `no` flag and an empty value print no row at all.
  expect(fieldOf(prompt, 'prompt save', 'programmatic only')).toBeUndefined();
  expect(fieldOf(prompt, 'prompt save', 'confirm')).toBeUndefined();
  expect(fieldOf(prompt, 'prompt save', 'body text field')).toBe('prompt');

  // Two commands of one route must be distinguishable: the clear one sends a
  // fixed body and is destructive.
  const telegram = await blocks('PUT', '/api/telegram');
  expect(fieldOf(telegram, 'telegram token', 'body fixed')).toBeUndefined();
  expect(fieldOf(telegram, 'telegram token', 'confirm')).toBeUndefined();
  expect(fieldOf(telegram, 'telegram token clear', 'body fixed')).toBe('{"token":null}');
  expect(fieldOf(telegram, 'telegram token clear', 'confirm')).toBe('destructive');
  expect(fieldOf(telegram, 'telegram token clear', 'revision')).toBe('config');
  expect(fieldOf(telegram, 'telegram token clear', 'revision value field')).toBe('revision');
  expect(tableOf(telegram, 'Revision reads')[0]?.slice(1)).toEqual(['GET /api/providers', '—', 'revision']);
  expect(fieldOf(telegram, 'telegram token clear', 'origin must match admin.public_url')).toBeUndefined();
  expect(fieldOf(telegram, 'telegram token clear', 'revision automatic')).toBe('yes');
  expect(tableOf(telegram, 'Revision reads')[0]?.slice(1)).toEqual(['GET /api/providers', '—', 'revision']);

  // `PATCH /api/telegram` is not destructive by itself, but a null token clears
  // one: the field is named with the command that carries the confirmation, so a
  // client can ask before sending it. The HTTP route accepts the null either way.
  const patch = await blocks('PATCH', '/api/telegram');
  expect(fieldOf(patch, 'telegram update', 'confirm')).toBeUndefined();
  expect(tableOf(patch, 'Body fields whose null is destructive')).toEqual([
    ['token', 'telegram token clear', 'PUT', '/api/telegram'],
  ]);

  // A listing keeps its summary and every query description.
  const invocations = await blocks('GET', '/api/invocations');
  expect(fieldOf(invocations, 'invocation list', 'summary')).toContain('List invocations');
  const query = tableOf(invocations, 'Query parameters');
  expect(query).toHaveLength(11);
  // A route with real `paramDocs` shows those descriptions verbatim.
  const assets = await blocks('GET', '/api/image/images');
  const assetSpec = ADMIN_SURFACE_SPECS.find((entry) => entry.command === 'image asset list')!;
  expect(tableOf(assets, 'Query parameters').find((row) => row[0] === 'q')?.[1]).toBe(assetSpec.paramDocs?.q);
  expect(tableOf(assets, 'Query parameters').find((row) => row[0] === 'source')?.[1]).toBe(assetSpec.paramDocs?.source);
  expect(tableOf(invocations, 'Documentation').map((row) => row[0])).toEqual([
    'reference',
    'reference',
    'reference',
    'route-table',
    'reference',
    'reference',
    'reference',
    'route-table',
  ]);
});

test('a route nothing matches explains itself instead of showing an empty document', async () => {
  const { server, key } = await fixture();
  const blocks = async (path: string) =>
    blocksOf(await readJson(await server.handle(request(path, { headers: { ...auth(key), ...DISPLAY_HEADERS } }))));
  for (const path of [
    showPath('GET', '/api/nope'),
    // A route that exists but no programmatic credential can reach reads the same.
    showPath('GET', '/api/api-keys'),
    showPath('POST', '/api/auth/login'),
  ]) {
    const document = await blocks(path);
    const rendered = textOf({ blocks: document });
    expect(rendered, path).toContain('No route reachable by this credential matches');
    expect(rendered, path).toContain('/api/catalog/search?query=');
    expect(document.some((block) => block.format === 'table')).toBe(false);
  }
});

test('a document read says which bytes it is showing', async () => {
  const { server, key } = await fixture();
  const blocks = blocksOf(
    await readJson(
      await server.handle(
        request('/api/docs/read?id=mcp/skill&limit=400', { headers: { ...auth(key), ...DISPLAY_HEADERS } }),
      ),
    ),
  );
  expect(blocks[0]).toMatchObject({ format: 'text', title: 'Page' });
  // `next_offset` is the first byte of the next page, so the last one shown is
  // the byte before it.
  expect((blocks[0] as { text: string }).text).toMatch(/^Showing bytes 0–399 of \d+; continue with offset=400$/);
});

test('a value the body did not report reads as unknown, not as zero', () => {
  const blocks = (body: unknown) => blocksOf({ blocks: declarationBlocks('cost summary', body) });
  // `cache_hit_rate` is null while nothing was sent, and `agent_cache_hit_rate`
  // is null when no agent row reported cache fields. Neither is 0%.
  const summary = blocks({
    range: '7d',
    timezone: 'UTC',
    from: '2026-12-23T00:00:00.000Z',
    to: '2026-12-30T00:00:00.000Z',
    total_cost: 0,
    entry_count: 0,
    free_entry_count: 0,
    tokens: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
    agent_cache_hit_rate: null,
    by_role: [{ role: 'agent', cost: 0, entries: 0, input_tokens: 0, output_tokens: 0, cache_hit_rate: null }],
    by_model: [],
  });
  expect(fieldOf(summary, 'Spending summary', 'agent_cache_hit_rate')).toBe('—');
  expect(tableOf(summary, 'By role')[0]?.[5]).toBe('—');
});

test('a charge too small to print keeps its magnitude instead of reading as free', () => {
  const blocks = blocksOf({
    blocks: declarationBlocks('cost list', {
      items: [
        {
          id: '1',
          occurred_at: '2026-12-29T10:00:00.000Z',
          role: 'agent',
          provider: 'openai',
          model: 'gpt-5',
          cost: 0.0000004,
          invocation: { id: '42', available: true },
        },
      ],
      total: 1,
      total_cost: 0.0000004,
      limit: 10,
      offset: 0,
      as_of: '99',
    }),
  });
  expect(tableOf(blocks, 'Entries')[0]?.[5]).toBe('4.00e-7');
  expect(fieldOf(blocks, 'Spending ledger', 'total_cost')).toBe('4.00e-7');
  // An invocation the charge belongs to, one that was purged, and a charge that
  // never had one are three different readings.
  const ledger = (invocation: unknown) =>
    tableOf(
      blocksOf({
        blocks: declarationBlocks('cost list', {
          items: [
            {
              id: '1',
              occurred_at: '2026-12-29T10:00:00.000Z',
              role: 'agent',
              provider: 'openai',
              model: 'gpt-5',
              cost: 0.5,
              invocation,
            },
          ],
          total: 1,
          total_cost: 0.5,
          limit: 10,
          offset: 0,
        }),
      }),
      'Entries',
    )[0]?.[6];
  expect(ledger({ id: '42', available: true })).toBe('42');
  expect(ledger({ id: '42', available: false })).toBe('42 (purged)');
  expect(ledger(null)).toBe('no invocation');
});

test('a page note names its range, its snapshot token and an empty page', () => {
  const note = (body: Record<string, unknown>) =>
    blocksOf({ blocks: declarationBlocks('memo list', { items: [], ...body }) }).find(
      (block) => block.title === 'Page',
    );
  // A snapshot-paged list repeats its token, verbatim and URL-encoded, so the
  // next request cannot repeat or skip rows.
  // The hint says to keep the request's filters: a token freezes the rows, not
  // the query, so replaying only the printed parameters would widen the list.
  expect(note({ offset: 0, limit: 10, total: 42, as_of: '18446744073709551616' })).toMatchObject({
    text: "Showing 1–10 of 42; continue with offset=10&as_of=18446744073709551616, keeping the request's other parameters and replacing only offset and as_of",
  });
  expect(note({ offset: 0, limit: 10, total: 42 })).toMatchObject({
    text: "Showing 1–10 of 42; continue with offset=10, keeping the request's other parameters and replacing only offset",
  });
  expect(note({ offset: 10, limit: 10, total: 15, as_of: '7' })).toMatchObject({
    text: 'Showing 11–15 of 15',
  });
  // An offset past the end must not print a reversed range.
  expect(note({ offset: 6, limit: 10, total: 5, as_of: '7' })).toMatchObject({
    text: 'This page has no results; the list ends before offset 6.',
  });
  // A body that is not a page has no note at all.
  expect(note({ total: 0 })).toBeUndefined();
});

test('the chat list says whether a chat is saved, running, or both', () => {
  const blocks = blocksOf({
    blocks: declarationBlocks('chat list', {
      host_kind: 'telegram',
      revision: 'abc',
      timezone: 'UTC',
      restart_required: [],
      items: [
        {
          host_kind: 'telegram',
          id: '1',
          runtime_chat_id: '1',
          title: 'saved only',
          type: 'private',
          saved: { effective: { provider: 'agent', model: 'm', thinking_level: null } },
          active: null,
        },
        {
          host_kind: 'telegram',
          id: '2',
          runtime_chat_id: '2',
          title: 'running only',
          type: 'group',
          saved: null,
          active: { effective: { provider: 'agent', model: 'm', thinking_level: null } },
        },
      ],
    }),
  });
  const rows = tableOf(blocks, 'Configured chats');
  expect(rows[0]?.slice(0, 5)).toEqual(['1', '1', 'saved only', 'private', 'yes']);
  expect(rows[0]?.[5]).toBe('no');
  expect(rows[1]?.slice(4, 6)).toEqual(['no', 'yes']);
});
