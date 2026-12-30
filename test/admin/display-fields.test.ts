/**
 * What each declaration shows. Every declaration is checked against a value its
 * own route really returned, so a field name that silently stopped matching
 * reads `—` in a client instead of passing unnoticed.
 */
import { ADMIN_SURFACE_SPECS } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import {
  blocksOf,
  DISPLAY_HEADERS,
  displayRoutes,
  fieldOf,
  readJson,
  showPath,
  tableOf,
  textOf,
} from './display-support.ts';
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

  const index = await show('docs index');
  expect(tableOf(index.blocks, 'Documents')[0]?.[1]).toBe(index.body.documents[0].id);
  expect(fieldOf(index.blocks, 'Help Center', 'manuals_packed')).toBe('no');

  const hits = await show('docs search');
  expect(tableOf(hits.blocks, `Help Center search: ${hits.body.query}`)[0]?.[0]).toBe(hits.body.hits[0].id);

  const document = await show('docs read');
  const markdown = document.blocks.find((block) => block.format === 'markdown');
  expect(markdown?.title).toBe(`${document.body.title} (${document.body.id})`);
  expect(markdown?.markdown).toBe(document.body.text);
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
  expect(fieldOf(prompt, 'prompt save', 'revision source')).toBe('GET /api/prompts/global, GET /api/prompts/group');
  expect(tableOf(prompt, 'Path parameters')[0]?.slice(0, 3)).toEqual(['scope', 'enum', 'global, group']);
  expect(fieldOf(prompt, 'prompt save', 'summary')).toContain('global or one group prompt');

  // Two commands of one route must be distinguishable: the clear one sends a
  // fixed body and is destructive.
  const telegram = await blocks('PUT', '/api/telegram');
  expect(fieldOf(telegram, 'telegram token', 'body fixed')).toBe('—');
  expect(fieldOf(telegram, 'telegram token', 'confirm')).toBe('—');
  expect(fieldOf(telegram, 'telegram token clear', 'body fixed')).toBe('{"token":null}');
  expect(fieldOf(telegram, 'telegram token clear', 'confirm')).toBe('destructive');
  expect(fieldOf(telegram, 'telegram token clear', 'revision')).toBe('config');
  expect(fieldOf(telegram, 'telegram token clear', 'revision source')).toBe('GET /api/providers');
  expect(fieldOf(telegram, 'telegram token clear', 'origin must match admin.public_url')).toBe('no');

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
  expect((blocks[0] as { text: string }).text).toMatch(/^Showing bytes 0–400 of \d+; continue with offset=400$/);
});
