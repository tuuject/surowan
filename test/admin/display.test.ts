/**
 * The display contract: one request header turns a route's JSON into blocks.
 *
 * These tests pin the wrapper: a caller that does not send the header cannot
 * tell it exists, an error is never rewritten, and a route without a
 * declaration still answers JSON. The field-by-field assertions live in
 * `display-fields.test.ts`.
 */
import { ADMIN_SURFACE_SPECS, findSurfaceSpec, specIsMcpExposed } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { time } from '../../src/ingress/admin/display/blocks.ts';
import { displayCommands } from '../../src/ingress/admin/display/declarations/index.ts';
import { applyDisplay, DISPLAY_MEDIA_TYPE } from '../../src/ingress/admin/display/index.ts';
import { PROTOCOL_VERSION_HEADER, SERVER_PROTOCOL_VERSION } from '../../src/ingress/admin/protocol.ts';
import { readJson } from './api-catalog-support.ts';
import { assertBlocks, DISPLAY_HEADERS, displayRoutes, textOf } from './display-support.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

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
    // The protocol version travels in a header, in both modes, and never as a
    // block: an agent reading `help` should not have to parse a sentence for it.
    expect(plain.headers.get(PROTOCOL_VERSION_HEADER), route.path).toBe(String(SERVER_PROTOCOL_VERSION));
    expect(display.headers.get(PROTOCOL_VERSION_HEADER), route.path).toBe(String(SERVER_PROTOCOL_VERSION));
    expect(rendered, route.path).not.toContain('protocol version');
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

test('only the exact media type selects blocks, and a zero q refuses it', async () => {
  const { server, key } = await fixture();
  const contentType = async (accept: string) =>
    (await server.handle(request('/api/overview', { headers: { ...auth(key), accept } }))).headers.get('content-type');
  // `q=0` is an explicit refusal, not a selection.
  expect(await contentType(`${DISPLAY_MEDIA_TYPE};q=0`)).toContain('application/json');
  expect(await contentType(`${DISPLAY_MEDIA_TYPE};q=0.0`)).toContain('application/json');
  // `0.` and `0.000` are the other spellings of a zero quality.
  expect(await contentType(`${DISPLAY_MEDIA_TYPE};q=0.`)).toContain('application/json');
  expect(await contentType(`${DISPLAY_MEDIA_TYPE};q=0.000`)).toContain('application/json');
  expect(await contentType(`${DISPLAY_MEDIA_TYPE};q=0.5`)).toContain(DISPLAY_MEDIA_TYPE);
  expect(await contentType(`text/plain;q=0.9, ${DISPLAY_MEDIA_TYPE}`)).toContain(DISPLAY_MEDIA_TYPE);
  // A media type that merely contains this one is not a selection.
  expect(await contentType(`${DISPLAY_MEDIA_TYPE}.extra`)).toContain('application/json');
  expect(await contentType('*/*')).toContain('application/json');
  expect(await contentType('application/json')).toContain('application/json');
});

test('an instant is shortened only when it really is UTC', () => {
  expect(time('2026-12-29T10:11:12.345Z')).toBe('2026-12-29 10:11:12Z');
  expect(time('2026-12-29T10:11:12Z')).toBe('2026-12-29 10:11:12Z');
  // An offset-carrying instant passes through: rewriting it without the offset
  // would claim a different moment.
  expect(time('2026-12-29T10:11:12+08:00')).toBe('2026-12-29T10:11:12+08:00');
  expect(time(null)).toBe('—');
  expect(time('not a time')).toBe('not a time');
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
