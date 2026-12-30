/**
 * The API catalog a thin client browses before it can call anything. The tests
 * bind three things: the catalog lists exactly the routes the credential gate
 * lets a programmatic credential reach, `allowed` follows the caller's grants,
 * and every documentation pointer names a manual page that really exists.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADMIN_SURFACE_SPECS,
  type EndpointSpec,
  findSurfaceSpec,
  findSurfaceSpecs,
  specIsMcpExposed,
} from '@surowan/admin-surface';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { type ApiKeyMode, createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { catalogAssignment, catalogDocumentation } from '../../src/ingress/admin/catalog/assignment.ts';
import {
  CATALOG_CONTRACT_VERSION,
  CATALOG_MAX_PAGE_SIZE,
  catalogSpecs,
  isProgrammaticReachable,
} from '../../src/ingress/admin/catalog/index.ts';
import { gateProgrammaticCredential, type ProgrammaticCredential } from '../../src/ingress/admin/credential-gate.ts';
import { loadDocsCatalog } from '../../src/ingress/admin/mcp/docs/index.ts';
import { loadSkillCatalog, SKILL_ROOT } from '../../src/ingress/admin/mcp/skills.ts';
import { TOOL_CATALOG } from '../../src/ingress/admin/mcp/tools.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

let manualRoot: Promise<string> | undefined;

/** The packed bilingual manual, built once, so pointer ids can be checked against it. */
function packedManual(): Promise<string> {
  manualRoot ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), 'surowan-catalog-manual-'));
    directories.push(root);
    await packManual({ outDir: root });
    return root;
  })();
  return manualRoot;
}

/** A concrete path segment per positional, so a spec can be resolved like a request. */
function concreteSegments(spec: EndpointSpec): string[] {
  const values = new Map(
    (spec.positional ?? []).map((arg) => [arg.name, arg.values?.[0] ?? (arg.kind === 'decimal' ? '7' : 'value')]),
  );
  return spec.path.split('/').map((part) => (part.startsWith(':') ? (values.get(part.slice(1)) ?? 'value') : part));
}

function credential(mode: ApiKeyMode = 'all'): ProgrammaticCredential {
  return {
    kind: 'api_key',
    id: 1n,
    name: 'catalog-test',
    mode,
    permissions: {
      read_all: true,
      write_all: mode === 'read_write' || mode === 'all',
      execute_paid_operations: mode === 'read_paid' || mode === 'all',
    },
    fingerprint: null,
    secret: null,
  };
}

function showPath(method: string, path: string): string {
  return `/api/catalog/command?method=${encodeURIComponent(method)}&path=${encodeURIComponent(path)}`;
}

/** `Response.json()` is `unknown` under Node's types; the tests index into bodies freely. */
async function readJson(response: Response): Promise<any> {
  return await response.json();
}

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
  expect(clear.revision_detail).toMatchObject({ kind: 'config', source: 'GET /api/providers' });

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
  const restore = await detail('POST', '/api/prompts/versions/1/restore');
  expect(restore.body).toEqual({ kind: 'optional', file_field: null, fixed: null });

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
  for (const route of routes) {
    const response = await server.handle(request(showPath(route.method, route.path), { headers: { cookie } }));
    const body = await readJson(response);
    expect(body.commands[0].allowed, `session: ${route.path}`).toBe(true);
  }
});

test('every documentation pointer names a manual page that the packed manual really has', async () => {
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: await packedManual(),
  });
  const assignment = catalogAssignment();
  let withBody = 0;
  for (const spec of catalogSpecs()) {
    const documentation = catalogDocumentation(spec.command);
    expect(documentation, spec.command).not.toBeNull();
    expect(assignment.get(spec.command)?.group, spec.command).toBe(documentation?.group);
    for (const page of documentation!.pages) {
      expect(catalog.documents.has(page.id), `${spec.command}: ${page.id}`).toBe(true);
      expect(page.section.length, `${spec.command}: section`).toBeGreaterThan(0);
    }
    if (spec.body === true || spec.body === 'optional' || spec.fixedBody !== undefined) {
      withBody += 1;
      expect(
        documentation!.pages.map((page) => page.id),
        spec.command,
      ).toEqual(expect.arrayContaining([expect.stringContaining('/developer/http/endpoints-')]));
    }
  }
  expect(withBody).toBeGreaterThan(50);
});
