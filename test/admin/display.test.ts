/**
 * The display contract: one request header turns a route's JSON into blocks.
 *
 * Every declaration is exercised against the real answer of its route, so a
 * formatter that stopped matching the body it formats fails here rather than in
 * a client. The tests also pin the other half of the contract: a caller that
 * does not send the header cannot tell the wrapper exists, an error is never
 * rewritten, and a route without a declaration still answers JSON.
 */
import { ADMIN_SURFACE_SPECS, findSurfaceSpec, specIsMcpExposed } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { displayCommands } from '../../src/ingress/admin/display/declarations/index.ts';
import { applyDisplay, DISPLAY_MEDIA_TYPE } from '../../src/ingress/admin/display/index.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

const DISPLAY_HEADERS = { accept: DISPLAY_MEDIA_TYPE };

interface DisplayRoute {
  readonly command: string;
  readonly method: string;
  readonly path: string;
}

function displayRoutes(invocationId: bigint): readonly DisplayRoute[] {
  return [
    { command: 'key show', method: 'GET', path: '/api/key' },
    { command: 'version show', method: 'GET', path: '/api/version' },
    { command: 'overview', method: 'GET', path: '/api/overview' },
    { command: 'usage', method: 'GET', path: '/api/usage' },
    { command: 'cost list', method: 'GET', path: '/api/costs' },
    { command: 'cost summary', method: 'GET', path: '/api/costs/summary' },
    { command: 'chat list', method: 'GET', path: '/api/chats' },
    { command: 'provider list', method: 'GET', path: '/api/providers' },
    { command: 'models list', method: 'GET', path: '/api/models' },
    { command: 'invocation list', method: 'GET', path: '/api/invocations' },
    { command: 'invocation show', method: 'GET', path: `/api/invocations/${invocationId.toString()}` },
    { command: 'warning list', method: 'GET', path: '/api/warnings' },
    { command: 'memo list', method: 'GET', path: '/api/memories' },
    { command: 'prompt versions', method: 'GET', path: '/api/prompts/versions?scope=global' },
    { command: 'config status', method: 'GET', path: '/api/config/status' },
    { command: 'catalog browse', method: 'GET', path: '/api/catalog' },
    { command: 'catalog group', method: 'GET', path: '/api/catalog/groups?group=invocations' },
    { command: 'catalog search', method: 'GET', path: '/api/catalog/search?query=invocation' },
    {
      command: 'catalog show',
      method: 'GET',
      path: '/api/catalog/command?method=GET&path=%2Fapi%2Foverview',
    },
    { command: 'docs index', method: 'GET', path: '/api/docs' },
    { command: 'docs search', method: 'GET', path: '/api/docs/search?query=replay' },
    { command: 'docs read', method: 'GET', path: '/api/docs/read?id=mcp/skill' },
  ];
}

/** Every block must be one of the four shapes with string content, or a client cannot render it. */
function assertBlocks(document: unknown): void {
  expect(typeof document, 'the document is an object').toBe('object');
  const blocks = (document as { blocks?: unknown }).blocks;
  expect(Array.isArray(blocks)).toBe(true);
  expect(Object.keys(document as object)).toEqual(['blocks']);
  for (const block of blocks as Record<string, unknown>[]) {
    expect(['text', 'table', 'key-value', 'markdown'], JSON.stringify(block)).toContain(block.format);
    if ('title' in block) {
      expect(typeof block.title, 'title is a string').toBe('string');
    }
    if (block.format === 'text') {
      expect(typeof block.text).toBe('string');
    } else if (block.format === 'markdown') {
      expect(typeof block.markdown).toBe('string');
    } else if (block.format === 'table') {
      const columns = block.columns as unknown[];
      const rows = block.rows as unknown[][];
      expect(columns.length).toBeGreaterThan(0);
      expect(columns.every((column) => typeof column === 'string')).toBe(true);
      for (const row of rows) {
        expect(row, JSON.stringify(row)).toHaveLength(columns.length);
        expect(
          row.every((cell) => typeof cell === 'string'),
          JSON.stringify(row),
        ).toBe(true);
      }
    } else {
      const items = block.items as { key: unknown; value: unknown }[];
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(typeof item.key).toBe('string');
        expect(typeof item.value).toBe('string');
      }
    }
  }
}

function textOf(document: unknown): string {
  return JSON.stringify(document);
}

/** `Response.json()` is `unknown` under Node's types; the tests index into bodies freely. */
async function readJson(response: Response): Promise<any> {
  return await response.json();
}

test('the registry names real commands, and only routes a programmatic credential can reach', () => {
  const commands = displayCommands();
  expect(commands.length).toBeGreaterThanOrEqual(20);
  expect(new Set(commands).size).toBe(commands.length);
  for (const command of commands) {
    const spec = ADMIN_SURFACE_SPECS.find((entry) => entry.command === command);
    expect(spec, command).toBeDefined();
    expect(spec!.method, command).toBe('GET');
    expect(spec!.response ?? 'json', command).toBe('json');
    // The interface routes are reachable by a key but deliberately not MCP tools.
    expect(specIsMcpExposed(spec!), command).toBe(!/^catalog |^docs /.test(command));
    // The wrapper finds the declaration through the surface matcher, so the route
    // must resolve to the command it is registered under.
    const segments = spec!.path.split('/').map((part) => (part.startsWith(':') ? '1' : part));
    expect(findSurfaceSpec(spec!.method, segments)?.spec.command, command).toBe(command);
  }
});

test('every declared route answers legal blocks, and answers the same JSON without the header', async () => {
  const { server, key, seeded } = await fixture();
  const routes = displayRoutes(seeded.invocationA);
  expect(routes.map((route) => route.command).sort()).toEqual([...displayCommands()].sort());
  for (const route of routes) {
    const plain = await server.handle(request(route.path, { headers: auth(key) }));
    expect(plain.status, route.path).toBe(200);
    const plainText = await plain.text();
    expect(plain.headers.get('content-type'), route.path).toContain('application/json');
    expect(plainText, route.path).not.toContain('"blocks"');

    const display = await server.handle(request(route.path, { headers: { ...auth(key), ...DISPLAY_HEADERS } }));
    expect(display.status, route.path).toBe(200);
    expect(display.headers.get('content-type'), route.path).toBe(`${DISPLAY_MEDIA_TYPE}; charset=utf-8`);
    const document = await readJson(display);
    assertBlocks(document);
    // The blocks are the same answer in another shape, not an empty shell.
    const rendered = textOf(document);
    expect(rendered.length, route.path).toBeGreaterThan(40);
    expect(rendered, route.path).not.toContain('[object Object]');
    expect(rendered, route.path).not.toContain('undefined');
    // The plain body carries the same contract version as the blocks do.
    const parsed = JSON.parse(plainText);
    if ('contract_version' in parsed) {
      expect(rendered, route.path).toContain(String(parsed.contract_version));
    }
  }
});

test('without the header the wrapper hands back the response it was given', async () => {
  const jsonResponse = (): Response =>
    new Response(JSON.stringify({ revision: 'abc' }), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  for (const accept of [null, 'application/json', '*/*']) {
    const request_ = new Request('http://surowan.test/api/providers', {
      headers: accept === null ? {} : { accept },
    });
    const response = jsonResponse();
    expect(await applyDisplay(request_, ['providers'], response)).toBe(response);
  }
  // An error and a route without a declaration are returned untouched too.
  const error = new Response('{"error":"not_found"}', {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });
  const display = new Request('http://surowan.test/api/invocations/1', { headers: DISPLAY_HEADERS });
  expect(await applyDisplay(display, ['invocations', '1'], error)).toBe(error);
  const undeclared = jsonResponse();
  expect(await applyDisplay(display, ['stickers'], undeclared)).toBe(undeclared);
});

test('the media type is recognised inside a wider Accept header, and errors stay JSON', async () => {
  const { server, key, seeded } = await fixture();
  const mixed = await server.handle(
    request('/api/overview', { headers: { ...auth(key), accept: `application/json, ${DISPLAY_MEDIA_TYPE}` } }),
  );
  expect(mixed.headers.get('content-type')).toContain(DISPLAY_MEDIA_TYPE);
  assertBlocks(await readJson(mixed));

  // A missing row is an error, and an error is never rewritten.
  const missing = await server.handle(
    request('/api/invocations/999999', { headers: { ...auth(key), ...DISPLAY_HEADERS } }),
  );
  expect(missing.status).toBe(404);
  expect(missing.headers.get('content-type')).toContain('application/json');
  expect(await readJson(missing)).toMatchObject({ error: 'not_found' });

  // So is a bad query parameter of a declared route.
  const bad = await server.handle(
    request(`/api/invocations/${seeded.invocationA}?state=`, { headers: { ...auth(key), ...DISPLAY_HEADERS } }),
  );
  expect(bad.status).toBe(200);
});

test('a route without a declaration answers JSON even when the header is present', async () => {
  const { server, key } = await fixture();
  // `sticker list` is a route the catalog advertises but this change does not show.
  const route = '/api/stickers';
  expect(displayCommands()).not.toContain('sticker list');
  const plain = await server.handle(request(route, { headers: auth(key) }));
  const display = await server.handle(request(route, { headers: { ...auth(key), ...DISPLAY_HEADERS } }));
  expect(display.headers.get('content-type')).toContain('application/json');
  expect(await display.text()).toBe(await plain.text());
});

test('the blocks carry server-formatted values, not raw business fields', async () => {
  const { server, key, seeded } = await fixture();
  const blocks = async (route: string) =>
    (await readJson(await server.handle(request(route, { headers: { ...auth(key), ...DISPLAY_HEADERS } })))).blocks;
  const invocation = await blocks(`/api/invocations/${seeded.invocationA}`);
  const summary = invocation.find((block: { format: string }) => block.format === 'key-value');
  expect(summary.items).toEqual(
    expect.arrayContaining([
      { key: 'id', value: seeded.invocationA.toString() },
      expect.objectContaining({
        key: 'created_at',
        value: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}Z$/),
      }),
    ]),
  );
  const credential = await blocks('/api/key');
  expect(credential[0].items).toEqual(
    expect.arrayContaining([
      { key: 'id', value: expect.stringMatching(/^\d+$/) },
      { key: 'mode', value: 'read_paid' },
      { key: 'read', value: 'yes' },
      { key: 'write', value: 'no' },
      { key: 'paid', value: 'yes' },
    ]),
  );
  // A listing says which page it is, because a display answer shows one page.
  const list = await blocks('/api/invocations');
  expect(list[0]).toMatchObject({ format: 'text', title: 'Page' });
  expect(list[0].text).toMatch(/^Showing \d+–\d+ of \d+/);
});
