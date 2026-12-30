/**
 * The Help Center over HTTP. Each route runs the same lookup the matching MCP
 * tool runs, on the same cached catalog, so the two answers must be identical —
 * including their limits, their pagination and their errors.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { DocsService } from '../../src/ingress/admin/docs/service.ts';
import type { AdminServer } from '../../src/ingress/admin/index.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

function mcpCall(key: string, name: string, args: Record<string, unknown>): Request {
  return request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', ...auth(key) },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
    }),
  });
}

/** The `structuredContent` of one tool call, which is what the docs routes serve. */
async function tool(server: AdminServer, key: string, name: string, args: Record<string, unknown>) {
  const response = await server.handle(mcpCall(key, name, args));
  const body = await readJson(response);
  expect(body.error, JSON.stringify(body)).toBeUndefined();
  return body.result;
}

async function manualRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'surowan-docs-http-manual-'));
  directories.push(root);
  await packManual({ outDir: root });
  return root;
}

/** `Response.json()` is `unknown` under Node's types; the tests index into bodies freely. */
async function readJson(response: Response): Promise<any> {
  return await response.json();
}

test('the HTTP routes answer exactly what the MCP docs tools answer', async () => {
  const root = await manualRoot();
  // The manual root is the only difference from the shared fixture, so the
  // server is built here rather than by `fixture()`.
  const { server, key } = await fixture({ mcpManualRoot: root });
  const cases = [
    { tool: 'surowan_docs_index', route: '/api/docs', args: {} },
    { tool: 'surowan_docs_index', route: '/api/docs?parent=manual/zh/guides', args: { parent: 'manual/zh/guides' } },
    {
      tool: 'surowan_docs_search',
      route: '/api/docs/search?query=%E7%BE%A4%E8%81%8A%E8%AE%B0%E5%BF%86&locale=zh&limit=5',
      args: { query: '群聊记忆', locale: 'zh', limit: 5 },
    },
    {
      tool: 'surowan_docs_read',
      route: '/api/docs/read?id=manual/zh/developer/mcp-server.md&section=%E5%B7%A5%E5%85%B7',
      args: { id: 'manual/zh/developer/mcp-server.md', section: '工具' },
    },
    {
      tool: 'surowan_docs_read',
      route: '/api/docs/read?id=mcp/skill&limit=400&offset=0',
      args: { id: 'mcp/skill', limit: 400, offset: 0 },
    },
  ];
  for (const testCase of cases) {
    const result = await tool(server, key, testCase.tool, testCase.args);
    const response = await server.handle(request(testCase.route, { headers: auth(key) }));
    expect(response.status, testCase.route).toBe(200);
    expect(await readJson(response), testCase.route).toEqual(result.structuredContent);
  }
});

test('the HTTP routes keep the tools limits and errors', async () => {
  const root = await manualRoot();
  const { server, key } = await fixture({ mcpManualRoot: root });
  const open = async (route: string) => await server.handle(request(route, { headers: auth(key) }));

  expect((await open('/api/docs/read?id=../package.json')).status).toBe(404);
  expect((await open('/api/docs?parent=manual/zh/nope')).status).toBe(404);
  expect((await open('/api/docs/read?id=manual/zh/developer/mcp-server.md&section=not-a-section')).status).toBe(404);
  expect((await open('/api/docs/search?query=')).status).toBe(400);
  // `limit` is clamped to the tool maximum, not rejected, exactly as the tool does.
  const clamped = await readJson(await open('/api/docs/search?query=a&limit=21'));
  expect(clamped.hits.length).toBeLessThanOrEqual(20);
  expect((await open('/api/docs/search?query=x&limit=0')).status).toBe(400);
  expect((await open('/api/docs/search?query=x&limit=abc')).status).toBe(400);
  expect((await open('/api/docs/read?id=mcp/skill&limit=3')).status).toBe(400);
  expect((await open('/api/docs/read')).status).toBe(400);
  expect((await open('/api/docs?bogus=1')).status).toBe(400);
  expect((await open('/api/docs/search?query=x&locale=fr')).status).toBe(400);

  // Unknown routes are left to the dispatch, not answered as a document lookup.
  expect((await open('/api/docs/nope')).status).toBe(403);
});

test('the HTTP routes take no preview mode and refuse an ambiguous request', async () => {
  const root = await manualRoot();
  const { server, key } = await fixture({ mcpManualRoot: root });
  const open = async (route: string) => await server.handle(request(route, { headers: auth(key) }));
  // `dry_run` is the MCP tools' convention; a read-only GET has nothing to preview.
  expect((await open('/api/docs/search?query=x&dry_run=true')).status).toBe(400);
  expect((await open('/api/docs/read?id=mcp/skill&dry_run=maybe')).status).toBe(400);
  // A repeated scalar parameter is ambiguous rather than last-one-wins.
  expect((await open('/api/docs/read?id=mcp/skill&offset=invalid&offset=0')).status).toBe(400);
  expect((await open('/api/docs/search?query=x&limit=1&limit=2')).status).toBe(400);
  // So is a page parameter that only `Number()` would accept.
  for (const limit of ['0x10', '1e1', '%20', '1.5']) {
    expect((await open(`/api/docs/search?query=x&limit=${limit}`)).status, limit).toBe(400);
  }
  // `__proto__` reaches the shared validator as the unknown argument it is.
  expect((await open('/api/docs?__proto__=1')).status).toBe(400);
  // The same request still succeeds when the parameter is written once, plainly.
  expect((await open('/api/docs/search?query=x&limit=2')).status).toBe(200);
});

test('an unrelated GET falls through instead of being claimed by the docs handler', async () => {
  const root = await manualRoot();
  const { server, key, cookie } = await fixture({ mcpManualRoot: root });
  // `segments.join('/')` names an inherited property on a plain record, so the
  // docs lookup must be a Map; otherwise this answers 400 instead of falling
  // through to the ordinary dispatch, which refuses an unknown path with 403 for
  // a key and 404 for a session.
  for (const path of ['/api/toString', '/api/constructor', '/api/hasOwnProperty']) {
    for (const [headers, expected] of [
      [auth(key), 403],
      [{ cookie }, 404],
    ] as const) {
      const response = await server.handle(request(path, { headers }));
      expect(response.status, path).toBe(expected);
    }
  }
});

test('one skill snapshot serves both the guide and the document tree', async () => {
  const docs = new DocsService({ manualRoot: await manualRoot() });
  const [first, second] = await Promise.all([docs.skill(), docs.skill()]);
  // The MCP guide, its resources and the document tools all read this one
  // snapshot, so a file that changes on disk cannot make them disagree.
  expect(second).toBe(first);
  expect((await docs.catalog()).documents.has('mcp/skill')).toBe(true);
  expect(await docs.skill()).toBe(first);
});

test('a failed or empty skill snapshot is retried instead of pinned', async () => {
  const root = await manualRoot();
  const guide = (name: string) => `---\nname: ${name}\ndescription: a test guide\n---\n\n# Guide\n`;
  // A guide whose frontmatter cannot be read makes the load reject; repairing the
  // directory must be visible on the next read.
  const broken = join(root, 'broken-skill');
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, 'SKILL.md'), '# no frontmatter here\n');
  const failing = new DocsService({ manualRoot: root, skillRoot: broken });
  await expect(failing.skill()).rejects.toThrow();
  await writeFile(join(broken, 'SKILL.md'), guide('surowan-mcp'));
  expect((await failing.skill()).entries.length, 'the rejected load is not cached').toBeGreaterThan(0);

  // A skill directory that cannot be read resolves to an empty catalog rather
  // than an error; that must not be pinned either, or the endpoint would keep
  // serving an empty guide after the directory returns.
  const empty = join(root, 'empty-skill');
  await mkdir(empty, { recursive: true });
  const emptying = new DocsService({ manualRoot: root, skillRoot: empty });
  expect((await emptying.skill()).entries).toEqual([]);
  await writeFile(join(empty, 'SKILL.md'), guide('surowan-mcp'));
  expect((await emptying.skill()).entries.length, 'the empty snapshot is not cached').toBeGreaterThan(0);

  // A working snapshot is still cached: the guide and the document tree agree.
  const working = new DocsService({ manualRoot: root });
  const snapshot = await working.skill();
  expect(snapshot.entries.length).toBeGreaterThan(0);
  expect(await working.skill()).toBe(snapshot);
  expect((await working.catalog()).documents.has('mcp/skill')).toBe(true);
});
