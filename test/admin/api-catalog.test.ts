/**
 * The API catalog a thin client browses before it can call anything. These tests
 * bind the catalog to the credential gate, its `allowed` flag to the caller's
 * grants, and the server protocol version to a response header.
 */
import { ADMIN_SURFACE_SPECS, specIsMcpExposed } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { type ApiKeyMode, createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { catalogAssignment } from '../../src/ingress/admin/catalog/assignment.ts';
import { CATALOG_MAX_PAGE_SIZE, catalogSpecs, isProgrammaticReachable } from '../../src/ingress/admin/catalog/index.ts';
import { gateProgrammaticCredential } from '../../src/ingress/admin/credential-gate.ts';
import { DISPLAY_MEDIA_TYPE } from '../../src/ingress/admin/display/index.ts';
import { TOOL_CATALOG } from '../../src/ingress/admin/mcp/tools.ts';
import {
  PROTOCOL_VERSION_HEADER,
  SERVER_PROTOCOL_VERSION,
  withProtocolVersion,
} from '../../src/ingress/admin/protocol.ts';
import { concreteSegments, credential, readJson, showPath } from './api-catalog-support.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

test('the catalog lists exactly the routes the credential gate lets through', () => {
  const listed = new Set(catalogSpecs().map((spec) => spec.command));
  expect(listed.size).toBe(catalogSpecs().length);
  for (const spec of ADMIN_SURFACE_SPECS) {
    const segments = concreteSegments(spec);
    const gate = gateProgrammaticCredential(
      new Request(`http://surowan.test/api/${segments.join('/')}`, { method: spec.method }),
      segments,
      credential(),
    );
    if (isProgrammaticReachable(spec)) {
      expect(listed.has(spec.command), spec.command).toBe(true);
      // `GET /api/key` answers with the caller's own identity document instead of
      // `'allowed'`; both mean the gate did not refuse the route.
      expect(gate === 'allowed' || (gate instanceof Response && gate.status === 200), spec.command).toBe(true);
    } else {
      expect(listed.has(spec.command), spec.command).toBe(false);
      expect(gate instanceof Response && gate.status === 403, spec.command).toBe(true);
    }
  }
  for (const spec of catalogSpecs()) {
    expect(spec.path.startsWith('auth/') || spec.path.startsWith('api-keys'), spec.path).toBe(false);
  }
});

test('the catalog routes are not MCP tools, and every command belongs to one manual page', () => {
  const assignment = catalogAssignment();
  for (const spec of ADMIN_SURFACE_SPECS) {
    expect(assignment.has(spec.command), spec.command).toBe(true);
    if (spec.path.startsWith('catalog') || spec.path.startsWith('docs')) {
      expect(specIsMcpExposed(spec), spec.command).toBe(false);
    }
  }
  expect(TOOL_CATALOG.tools.some((tool) => tool.name.startsWith('surowan_catalog_'))).toBe(false);
});

test('browse stays small and counts every reachable route exactly once', async () => {
  const { server, key } = await fixture();
  const response = await server.handle(request('/api/catalog', { headers: auth(key) }));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.protocol_version).toBe(SERVER_PROTOCOL_VERSION);
  expect(body.groups.length).toBeGreaterThan(10);
  const total = body.groups.reduce((sum: number, group: { count: number }) => sum + group.count, 0);
  expect(total).toBe(catalogSpecs().length);
  for (const group of body.groups) {
    expect(group.count, group.id).toBeGreaterThan(0);
    expect(group.title.length, group.id).toBeGreaterThan(0);
    expect(group.description.length, group.id).toBeGreaterThan(0);
  }
  // One small answer, not the hundred-odd routes: the client drills down by group.
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(8 * 1024);
  expect(JSON.stringify(body)).not.toContain('"invocation list"');
});

test('a group lists its commands and refuses an unknown one', async () => {
  const { server, key } = await fixture();
  const open = async (path: string) => await server.handle(request(path, { headers: auth(key) }));
  const response = await open('/api/catalog/groups?group=invocations');
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.protocol_version).toBe(SERVER_PROTOCOL_VERSION);
  expect(body.total).toBe(body.commands.length);
  expect(body.commands.map((entry: { command: string }) => entry.command)).toContain('invocation list');
  expect(body.commands.find((entry: { command: string }) => entry.command === 'invocation replay')).toMatchObject({
    method: 'POST',
    path: '/api/invocations/:id/replay',
    access: 'paid',
    confirm: 'paid',
    has_display: false,
  });
  expect((await open('/api/catalog/groups?group=nope')).status).toBe(404);
  expect((await open('/api/catalog/groups')).status).toBe(400);
});

test('search ranks the command name first and pages with next_offset', async () => {
  const { server, key } = await fixture();
  const open = async (query: string) =>
    await server.handle(request(`/api/catalog/search?${query}`, { headers: auth(key) }));
  // The whole query in the command name outranks a summary that only mentions it.
  const list = await readJson(await open('query=invocation%20list'));
  expect(list.protocol_version).toBe(SERVER_PROTOCOL_VERSION);
  expect(list.commands[0].command).toBe('invocation list');
  // Two commands can tie, so the catalog keeps the surface order instead of inventing one.
  const replay = await readJson(await open('query=replay'));
  expect(replay.commands.map((entry: { command: string }) => entry.command)).toEqual(
    expect.arrayContaining(['invocation replay', 'invocation replay-preflight']),
  );

  const first = await readJson(await open('query=replay&limit=1&offset=0'));
  expect(first.total).toBeGreaterThan(1);
  expect(first.limit).toBe(1);
  expect(first.next_offset).toBe(1);
  const second = await readJson(await open('query=replay&limit=1&offset=1'));
  expect(second.commands[0].command).not.toBe(first.commands[0].command);
  expect((await readJson(await open('query=replay&offset=999'))).next_offset).toBeNull();

  const everything = await readJson(await open(''));
  expect(everything.total).toBe(catalogSpecs().length);
  expect(everything.limit).toBe(10);

  expect((await open(`query=${'x'.repeat(201)}`)).status).toBe(400);
  expect((await open('limit=0')).status).toBe(400);
  expect((await open(`limit=${CATALOG_MAX_PAGE_SIZE + 1}`)).status).toBe(400);
  expect((await open('offset=-1')).status).toBe(400);
});

test('allowed follows the caller grants, and a panel session holds all of them', async () => {
  const { store, server, cookie } = await fixture();
  const routes = [
    { method: 'GET', path: '/api/overview', access: 'read' },
    { method: 'POST', path: '/api/chats', access: 'write' },
    { method: 'POST', path: '/api/invocations/1/replay', access: 'paid' },
    { method: 'POST', path: '/api/invocations/1/resume', access: 'write+paid' },
  ] as const;
  const expectations: Readonly<Record<ApiKeyMode, readonly boolean[]>> = {
    read: [true, false, false, false],
    read_write: [true, true, false, false],
    read_paid: [true, false, true, false],
    all: [true, true, true, true],
  };
  for (const mode of Object.keys(expectations) as ApiKeyMode[]) {
    const created = createApiKey(store.orm, `catalog-${mode}`, mode);
    for (const [index, route] of routes.entries()) {
      const response = await server.handle(request(showPath(route.method, route.path), { headers: auth(created.key) }));
      const body = await readJson(response);
      expect(body.commands[0].access, `${mode}: ${route.path}`).toBe(route.access);
      expect(body.commands[0].allowed, `${mode}: ${route.path}`).toBe(expectations[mode][index]);
    }
  }
  // The replay route is programmatic-only, so the session loop covers the three
  // grants; the next test covers the two programmatic-only commands.
  for (const route of routes.filter((entry) => entry.path !== '/api/invocations/1/replay')) {
    const response = await server.handle(request(showPath(route.method, route.path), { headers: { cookie } }));
    const body = await readJson(response);
    expect(body.commands[0].allowed, `session: ${route.path}`).toBe(true);
    expect(body.commands[0].programmatic_only, `session: ${route.path}`).toBe(false);
  }
});

test('a session is told which routes only a programmatic credential can call', async () => {
  const { server, cookie } = await fixture();
  // `GET /api/key` is answered by the credential gate itself and the replay route
  // is dispatched inside `#authorizedRequest`, so a cookie request gets 404/405
  // for both. The catalog says so instead of reporting a grant the session has.
  for (const [method, path] of [
    ['GET', '/api/key'],
    ['POST', '/api/invocations/1/replay'],
  ] as const) {
    const body = await readJson(await server.handle(request(showPath(method, path), { headers: { cookie } })));
    expect(body.commands[0], path).toMatchObject({ allowed: false, programmatic_only: true });
  }
  // A session still sees every other route as allowed.
  const overview = await readJson(
    await server.handle(request(showPath('GET', '/api/overview'), { headers: { cookie } })),
  );
  expect(overview.commands[0]).toMatchObject({ allowed: true, programmatic_only: false });
});

test('a group with no reachable route reads as unknown, and page parameters stay decimal', async () => {
  const { server, key } = await fixture();
  const open = async (query: string) =>
    await server.handle(request(`/api/catalog/groups?${query}`, { headers: auth(key) }));
  for (const group of ['keychain', 'api-keys', 'auth', 'oauth', 'live', 'nope']) {
    expect((await open(`group=${group}`)).status, group).toBe(404);
  }
  const search = async (query: string) =>
    await server.handle(request(`/api/catalog/search?${query}`, { headers: auth(key) }));
  // Only a plain decimal is a page parameter: no hex, exponent, padding or sign.
  for (const limit of ['0x10', '1e1', '%20', '-1', '010', '1.0']) {
    expect((await search(`limit=${limit}`)).status, limit).toBe(400);
  }
  expect((await search('offset=0&offset=1')).status).toBe(400);
  expect((await search('limit=10&limit=10')).status).toBe(400);
  expect((await search('offset=0&limit=1')).status).toBe(200);
});

test('every catalog answer carries the protocol version in its header, in both modes', async () => {
  const { server, key } = await fixture();
  const cases = [
    { path: '/api/catalog', status: 200 },
    { path: '/api/catalog/groups?group=invocations', status: 200 },
    { path: '/api/catalog/search?query=replay', status: 200 },
    { path: showPath('GET', '/api/overview'), status: 200 },
    { path: '/api/catalog/groups?group=nope', status: 404 },
    { path: '/api/catalog/command?method=FETCH&path=/api/overview', status: 400 },
  ];
  for (const testCase of cases) {
    for (const headers of [auth(key), { ...auth(key), accept: DISPLAY_MEDIA_TYPE }]) {
      const response = await server.handle(request(testCase.path, { headers }));
      expect(response.status, testCase.path).toBe(testCase.status);
      expect(response.headers.get(PROTOCOL_VERSION_HEADER), testCase.path).toBe(String(SERVER_PROTOCOL_VERSION));
      if (testCase.status === 200 && !('accept' in headers)) {
        const body = await readJson(response);
        expect(body.protocol_version, testCase.path).toBe(SERVER_PROTOCOL_VERSION);
      }
    }
  }
});

test('the protocol version header is on every /api answer, including the refusals', async () => {
  const { server, key } = await fixture();
  const cases: { readonly path: string; readonly init: RequestInit; readonly status: number }[] = [
    // A route outside the catalog still answers with the version: the client
    // reads it from any request, so a version mismatch is never hidden behind
    // an unrelated 404.
    { path: '/api/overview', init: { headers: auth(key) }, status: 200 },
    // An absent, invalid and expired credential all fail before the dispatch.
    { path: '/api/overview', init: {}, status: 401 },
    { path: '/api/overview', init: { headers: { authorization: 'Bearer pwk_invalid' } }, status: 401 },
    // A path the credential's namespace excludes is refused by the same gate.
    { path: '/api/api-keys', init: { headers: auth(key) }, status: 403 },
    // A method the dispatch refuses before any route runs.
    { path: '/api/overview', init: { headers: auth(key), method: 'HEAD' }, status: 405 },
    // A write with a malformed Origin is refused before any route runs.
    {
      path: '/api/overview',
      init: { headers: { ...auth(key), origin: 'https://elsewhere.test' }, method: 'POST' },
      status: 403,
    },
    // The one unauthenticated write: a body that is not JSON fails inside the
    // route, after the gates, and still carries the version.
    {
      path: '/api/pairing/claim',
      init: { headers: { 'content-type': 'application/json' }, method: 'POST', body: 'not json' },
      status: 400,
    },
  ];
  for (const testCase of cases) {
    const response = await server.handle(request(testCase.path, testCase.init));
    expect(response.status, testCase.path).toBe(testCase.status);
    expect(response.headers.get(PROTOCOL_VERSION_HEADER), testCase.path).toBe(String(SERVER_PROTOCOL_VERSION));
  }
  // The header belongs to the API alone; an MCP endpoint does not claim one.
  const mcp = await server.handle(request('/mcp', { method: 'POST' }));
  expect(mcp.headers.get(PROTOCOL_VERSION_HEADER)).toBeNull();
});

/**
 * A response built by `Response.redirect` or returned by `fetch` has immutable
 * headers: stamping one would throw, which would turn the version into a 500.
 *
 * The immutable case is built here rather than taken from `Response.redirect`,
 * because whether that constructor leaves its headers writable is the runtime's
 * business, and the copy path has to be covered whatever it does.
 */
test('stamping the protocol version never fails on a response with immutable headers', async () => {
  const body = '{"ok":true}';
  const response = new Response(body, { headers: { 'content-type': 'application/json', location: '/elsewhere' } });
  const inner = response.headers;
  const immutable = new Proxy(inner, {
    get(target, key) {
      if (key === 'set') {
        return () => {
          throw new TypeError('immutable');
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  Object.defineProperty(response, 'headers', { value: immutable });

  const stamped = withProtocolVersion(response);
  expect(stamped.status).toBe(200);
  expect(stamped.headers.get(PROTOCOL_VERSION_HEADER)).toBe(String(SERVER_PROTOCOL_VERSION));
  // The original is left alone, and the headers it carried survive the copy.
  expect(immutable.get(PROTOCOL_VERSION_HEADER)).toBeNull();
  expect(stamped.headers.get('location')).toBe('/elsewhere');
  expect(await stamped.text()).toBe(body);

  // A response whose headers are writable is stamped in place, with its body.
  const ordinary = new Response(body, { headers: { 'content-type': 'application/json' } });
  expect(withProtocolVersion(ordinary)).toBe(ordinary);
  expect(ordinary.headers.get(PROTOCOL_VERSION_HEADER)).toBe(String(SERVER_PROTOCOL_VERSION));
  expect(await ordinary.text()).toBe(body);
});
