/**
 * The API catalog a thin client browses before it can call anything. These tests
 * bind the catalog to the credential gate, its `allowed` flag to the caller's
 * grants, and the contract version to a response header.
 */
import { ADMIN_SURFACE_SPECS, findSurfaceSpec, findSurfaceSpecs, specIsMcpExposed } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { type ApiKeyMode, createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { catalogAssignment } from '../../src/ingress/admin/catalog/assignment.ts';
import {
  CATALOG_CONTRACT_HEADER,
  CATALOG_CONTRACT_VERSION,
  CATALOG_MAX_PAGE_SIZE,
  catalogSpecs,
  isProgrammaticReachable,
} from '../../src/ingress/admin/catalog/index.ts';
import { gateProgrammaticCredential } from '../../src/ingress/admin/credential-gate.ts';
import { DISPLAY_MEDIA_TYPE } from '../../src/ingress/admin/display/index.ts';
import { TOOL_CATALOG } from '../../src/ingress/admin/mcp/tools.ts';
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
  expect(body.contract_version).toBe(CATALOG_CONTRACT_VERSION);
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
  expect(body.contract_version).toBe(CATALOG_CONTRACT_VERSION);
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
  expect(list.contract_version).toBe(CATALOG_CONTRACT_VERSION);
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

test('detail accepts a template path and a filled path and reports every command of a route', async () => {
  const { server, key } = await fixture();
  const open = async (method: string, path: string) =>
    await server.handle(request(showPath(method, path), { headers: auth(key) }));

  const template = await readJson(await open('GET', '/api/invocations/:id'));
  expect(template.contract_version).toBe(CATALOG_CONTRACT_VERSION);
  expect(template.commands).toHaveLength(1);
  expect(template.commands[0]).toMatchObject({
    command: 'invocation show',
    method: 'GET',
    path: '/api/invocations/:id',
    access: 'read',
    allowed: true,
    positional: [{ name: 'id', kind: 'decimal', values: null, optional: false }],
  });

  for (const path of ['/api/invocations/42', 'invocations/42', '/api/invocations/42?limit=1']) {
    const filled = await readJson(await open('GET', path));
    expect(
      filled.commands.map((entry: { command: string }) => entry.command),
      path,
    ).toEqual(['invocation show']);
  }

  // Two commands share one method and path: both are reported, in table order.
  const telegram = await readJson(await open('PUT', '/api/telegram'));
  expect(telegram.commands.map((entry: { command: string }) => entry.command)).toEqual([
    'telegram token',
    'telegram token clear',
  ]);
  const token = telegram.commands[0];
  expect(token.body).toEqual({ kind: 'required', file_field: null, fixed: null });
  expect(token.confirm).toBeNull();
  const clear = telegram.commands[1];
  expect(clear.body).toEqual({ kind: 'required', file_field: null, fixed: { token: null } });
  expect(clear.confirm).toBe('destructive');
  expect(clear.revision).toBe('config');
  // A raw HTTP write never reads the revision for its caller: the detail says so,
  // and names the read that produces the value.
  expect(clear.revision_detail).toMatchObject({
    kind: 'config',
    header: 'If-Match',
    value_field: 'revision',
    reads: [{ method: 'GET', path: '/api/providers', query: [], fields: ['revision'] }],
  });
  expect(clear.revision_detail?.hint).toContain('400 revision_required');

  // The catalog agrees with the surface matcher the gate uses.
  expect(findSurfaceSpecs('GET', ['invocations', '42']).map((match) => match.spec.command)).toEqual([
    'invocation show',
  ]);
  expect(findSurfaceSpec('PUT', ['telegram'])?.spec.command).toBe('telegram token');
});

test('detail describes query parameters, whole-text bodies and enums', async () => {
  const { server, key } = await fixture();
  const detail = async (method: string, path: string) =>
    (await readJson(await server.handle(request(showPath(method, path), { headers: auth(key) })))).commands[0];

  const invocation = await detail('GET', '/api/invocations');
  expect(invocation.query.map((entry: { key: string }) => entry.key)).toEqual([
    'chat',
    'state',
    'host',
    'model',
    'search',
    'at',
    'from',
    'to',
    'limit',
    'offset',
    'as_of',
  ]);
  expect(invocation.query.every((entry: { description: string }) => entry.description.length > 0)).toBe(true);
  expect(invocation.body).toEqual({ kind: 'none', file_field: null, fixed: null });

  // The prompt editor takes one whole text field, and its revision is the prompt's own hash.
  const prompt = await detail('PUT', '/api/prompts/global');
  expect(prompt).toMatchObject({
    command: 'prompt save',
    body: { kind: 'required', file_field: 'prompt', fixed: null },
    revision: 'prompt',
    revision_detail: { kind: 'prompt' },
  });
  expect(prompt.positional.find((entry: { kind: string }) => entry.kind === 'enum')).toMatchObject({
    name: 'scope',
    values: ['global', 'group'],
    optional: false,
  });
  // `body: 'optional'` is the CLI's rule (it sends `{}`); the HTTP handler parses
  // a body unconditionally, so the catalog reports what an HTTP caller needs.
  const restore = await detail('POST', '/api/prompts/versions/1/restore');
  expect(restore.body).toEqual({ kind: 'required', file_field: null, fixed: null });
  expect(restore.revision_detail?.reads.map((read: { path: string }) => read.path)).toEqual([
    '/api/prompts/versions/:id',
    '/api/prompts/:scope',
  ]);
  expect(restore.revision_detail?.value_field).toBe('content_hash');
  // The prompt read must use `source=file`: the write compares against the file.
  expect(restore.revision_detail?.reads[1]?.query).toEqual([
    { key: 'source', value: 'file' },
    { key: 'chat', value: '<the version chat_id>' },
  ]);

  const save = await detail('PUT', '/api/prompts/global');
  expect(save.revision_detail?.reads).toEqual([
    { method: 'GET', path: '/api/prompts/:scope', query: [{ key: 'source', value: 'file' }], fields: ['content_hash'] },
  ]);

  // Every enum positional in the surface carries its values into the catalog.
  for (const spec of ADMIN_SURFACE_SPECS) {
    for (const arg of spec.positional ?? []) {
      if (arg.kind !== 'enum') {
        continue;
      }
      const view = (await detail(spec.method, `/api/${spec.path}`)).positional.find(
        (entry: { name: string }) => entry.name === arg.name,
      );
      expect(view?.values, `${spec.command}: ${arg.name}`).toEqual([...arg.values!]);
    }
  }

  // The fixture's key is read-only, so a write+paid route is listed but refused.
  const resume = await detail('POST', '/api/invocations/1/resume');
  expect(resume).toMatchObject({ access: 'write+paid', confirm: 'paid', allowed: false });
  expect(resume.revision_detail).toBeNull();

  // The body fields another route clears behind a confirmation are named, so a
  // thin client can reproduce that gate instead of guessing.
  const update = await detail('PATCH', '/api/telegram');
  expect(update.null_cleared_by).toEqual([
    { field: 'token', command: 'telegram token clear', method: 'PUT', path: '/api/telegram' },
  ]);
});

test('detail refuses a bad request and reports an unmatched path as an empty list', async () => {
  const { server, key } = await fixture();
  const open = async (query: string) =>
    await server.handle(request(`/api/catalog/command?${query}`, { headers: auth(key) }));
  expect((await open('method=FETCH&path=/api/overview')).status).toBe(400);
  expect((await open('path=/api/overview')).status).toBe(400);
  expect((await open('method=GET')).status).toBe(400);
  const none = await readJson(await open('method=GET&path=/api/does-not-exist'));
  expect(none).toMatchObject({ contract_version: CATALOG_CONTRACT_VERSION, commands: [] });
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

test('a filled path resolves the winning pattern and validates its positionals', async () => {
  const { server, key } = await fixture();
  const show = async (method: string, path: string) =>
    (await readJson(await server.handle(request(showPath(method, path), { headers: auth(key) })))).commands;
  // The literal route wins over the `:id` row that also matches these segments.
  expect(
    (await show('GET', '/api/recurring-alarms/targets')).map((entry: { command: string }) => entry.command),
  ).toEqual(['recurring-alarm targets']);
  expect((await show('GET', '/api/recurring-alarms/7')).map((entry: { command: string }) => entry.command)).toEqual([
    'recurring-alarm get',
  ]);
  // An enum value the handler refuses matches nothing.
  expect(await show('PUT', '/api/prompts/typo')).toEqual([]);
  expect((await show('PUT', '/api/prompts/group')).map((entry: { command: string }) => entry.command)).toEqual([
    'prompt save',
  ]);
  // So does an id that is not a decimal, which the handler would reject.
  expect(await show('GET', '/api/invocations/not-a-number')).toEqual([]);
  expect((await show('GET', '/api/invocations/42')).map((entry: { command: string }) => entry.command)).toEqual([
    'invocation show',
  ]);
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

test('every catalog answer carries the contract version in its header, in both modes', async () => {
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
      expect(response.headers.get(CATALOG_CONTRACT_HEADER), testCase.path).toBe(String(CATALOG_CONTRACT_VERSION));
      if (testCase.status === 200 && !('accept' in headers)) {
        const body = await readJson(response);
        expect(body.contract_version, testCase.path).toBe(CATALOG_CONTRACT_VERSION);
      }
    }
  }
  // A route that is not part of the catalog does not carry the header.
  const other = await server.handle(request('/api/overview', { headers: auth(key) }));
  expect(other.headers.get(CATALOG_CONTRACT_HEADER)).toBeNull();
});
