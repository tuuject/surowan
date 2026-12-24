import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { docsIndex, loadDocsCatalog } from '../../src/ingress/admin/mcp/docs/index.ts';
import { docsRead } from '../../src/ingress/admin/mcp/docs/read.ts';
import { docsSearch } from '../../src/ingress/admin/mcp/docs/search.ts';
import { EMPTY_SKILL_CATALOG, loadSkillCatalog, SKILL_ROOT } from '../../src/ingress/admin/mcp/skills.ts';
import { TOOL_CATALOG, type ToolContext } from '../../src/ingress/admin/mcp/tools.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig } from '../helpers.ts';
import { bearer, installAdminApiKeyHooks, post, readJson, setupAdmin } from './api-keys-fixtures.ts';

installAdminApiKeyHooks();

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function packedManualRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'surowan-mcp-docs-manual-'));
  directories.push(root);
  await packManual({ outDir: root });
  return root;
}

async function catalogWithManuals() {
  return await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: await packedManualRoot(),
  });
}

function modern(
  method: string,
  params: Record<string, unknown>,
  id = 1,
  headers: Record<string, string> = {},
): Request {
  return post(
    '/mcp',
    {
      jsonrpc: '2.0',
      id,
      method,
      params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
    },
    { 'mcp-protocol-version': '2026-07-28', ...headers },
  );
}

async function createModeKey(server: AdminServer, cookie: string, mode: string) {
  const response = await server.handle(post('/api/api-keys', { name: `key-${mode}`, mode }, { cookie }));
  expect(response.status).toBe(200);
  return await readJson(response);
}

async function docsServer(manualRoot: string): Promise<{ store: SqliteStore; server: AdminServer }> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-mcp-docs-admin-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  const server = new AdminServer({
    store,
    configStore: await testConfigStore(loaded),
    secrets: new SecretStore(),
    mcpManualRoot: manualRoot,
  });
  return { store, server };
}

const REQUIRED_IDS = [
  'mcp/skill',
  'mcp/tools',
  'manual/zh/guides/index.md',
  'manual/zh/developer/mcp-server.md',
  'manual/zh/configuration/agent.md',
  'manual/zh/guides/tuning.md',
  'manual/zh/guides/chats.md',
  'manual/zh/guides/models.md',
  'manual/zh/configuration/providers.md',
  'manual/zh/guides/knowledge.md',
  'manual/zh/guides/admin.md',
  'manual/zh/developer/http/audit.md',
  'manual/zh/developer/extensions.md',
  'manual/zh/configuration/lifecycle.md',
  'manual/en/developer/mcp-server.md',
] as const;

test('docs index lists skill and packed manuals without bodies', async () => {
  const catalog = await catalogWithManuals();
  const index = docsIndex(catalog);
  expect(index.manuals_packed).toBe(true);
  expect(index.documents.every((entry) => entry.kind === 'category')).toBe(true);
  // Opening every listed category reaches every document, one small result at a time.
  const levels = index.documents.map((entry) => docsIndex(catalog, entry.id));
  const ids = levels.flatMap((level) => level.documents.map((entry) => entry.id));
  for (const id of [...REQUIRED_IDS, ...catalog.documents.keys()]) {
    expect(ids, id).toContain(id);
  }
  for (const level of [index, ...levels]) {
    expect(Buffer.byteLength(JSON.stringify(level)), String(level.parent)).toBeLessThan(32_768);
  }
  expect(() => docsIndex(catalog, 'manual/zh/nope')).toThrow(/Unknown category id/);
  expect(docsIndex(catalog, 'mcp').documents.find((entry) => entry.id === 'mcp/skill')).toMatchObject({
    kind: 'document',
    parent: 'mcp',
    category: 'mcp',
  });
  expect(index.documents.find((entry) => entry.id === 'manual/zh/guides')).toMatchObject({
    kind: 'category',
    parent: 'manual/zh',
  });
  expect(JSON.stringify([index, ...levels])).not.toContain('每次任务先读权限');
  for (const entry of catalog.entries) {
    expect(entry.title.length).toBeGreaterThan(0);
    expect(entry.description.length).toBeGreaterThan(0);
  }
});

test('docs search ranks title matches and returns sections with snippets', async () => {
  const catalog = await catalogWithManuals();
  const result = docsSearch(catalog, 'surowan_key_show', { locale: 'all', limit: 8 });
  expect(result.hits.length).toBeGreaterThan(0);
  expect(result.hits.length).toBeLessThanOrEqual(8);
  expect(result.hits[0]?.id).toBe('mcp/skill');
  expect(result.hits[0]?.snippet.length).toBeGreaterThan(0);
  const memory = docsSearch(catalog, '群聊记忆', { locale: 'zh', limit: 5 });
  expect(memory.hits.some((hit) => hit.id === 'manual/zh/guides/knowledge.md')).toBe(true);
  expect(memory.hits.every((hit) => hit.locale === 'zh' || hit.locale === null)).toBe(true);
});

test('docs search splits unspaced Chinese queries and bounds the query', async () => {
  const catalog = await catalogWithManuals();
  const ids = (query: string) => docsSearch(catalog, query, { locale: 'zh' }).hits.map((hit) => hit.id);
  expect(ids('如何配置群聊记忆')).toContain('manual/zh/guides/knowledge.md');
  expect(ids('怎么限制模型花费').length).toBeGreaterThan(0);
  expect(() => docsSearch(catalog, 'x'.repeat(201))).toThrow(/at most 200 characters/);
});

test('docs read keeps the subsections of a section', async () => {
  const catalog = await catalogWithManuals();
  const id = 'manual/zh/developer/mcp-server.md';
  const section = docsRead(catalog, { id, section: '工具' });
  expect(section.complete).toBe(true);
  expect(section.text).toContain('### 参数约定');
  expect(section.text).toContain('### 不覆盖的部分');
  expect(section.text).not.toContain('## 资源与 Skills');
  // Search still names the innermost section around a match.
  const hit = docsSearch(catalog, 'if_match_source', { locale: 'zh' }).hits.find((item) => item.id === id);
  expect(hit?.section).toBe('参数约定');
});

test('docs pagination rebuilds the text exactly and always advances', async () => {
  const catalog = await catalogWithManuals();
  const id = 'manual/zh/developer/mcp-server.md';
  const whole = docsRead(catalog, { id, full: true });
  for (const limit of [4, 401]) {
    let text = '';
    let offset: number | null = 0;
    while (offset !== null) {
      const page = docsRead(catalog, { id, offset, limit });
      expect(page.next_offset === null || page.next_offset > offset).toBe(true);
      expect(page.complete).toBe(page.next_offset === null);
      text += page.text;
      offset = page.next_offset;
    }
    expect(text === whole.text, `limit ${limit}`).toBe(true);
  }
  expect(() => docsRead(catalog, { id, limit: 3 })).toThrow(/limit must be an integer between 4/);
  const firstWide = Buffer.from(whole.text).findIndex((byte) => byte >= 0x80);
  expect(() => docsRead(catalog, { id, offset: firstWide + 1 })).toThrow(/inside a character/);
});

test('docs read returns markdown, sections and pagination, and rejects unknown ids', async () => {
  const catalog = await catalogWithManuals();
  const skill = docsRead(catalog, { id: 'mcp/skill', full: true });
  expect(skill.title).toBe('Surowan MCP');
  expect(skill.text).toContain('surowan_docs_index');
  expect(skill.text).toContain('```');
  expect(skill.complete).toBe(true);

  const section = docsRead(catalog, { id: 'mcp/skill', section: '每次任务先读权限' });
  expect(section.section).toBeTruthy();
  expect(section.text).toContain('surowan_key_show');
  expect(section.text).not.toContain('## 独立安装 fallback');

  const page = docsRead(catalog, { id: 'manual/zh/developer/mcp-server.md', limit: 400 });
  expect(page.complete).toBe(false);
  expect(page.next_offset).toBeGreaterThan(0);
  const rest = docsRead(catalog, {
    id: 'manual/zh/developer/mcp-server.md',
    offset: page.next_offset ?? 0,
    full: true,
  });
  expect(page.text + rest.text).toContain('# MCP Server');

  expect(() => docsRead(catalog, { id: 'manual/zh/does-not-exist.md' })).toThrow(/Unknown document id/);
  expect(() => docsRead(catalog, { id: 'mcp/skill', section: 'not-a-section' })).toThrow(/Unknown section/);
});

test('docs tools refuse path traversal and unregistered files', async () => {
  const catalog = await catalogWithManuals();
  for (const id of [
    '../package.json',
    'manual/zh/../../../package.json',
    '/etc/passwd',
    'mcp/skill/../../SKILL.md',
    'config.jsonc',
    'manual/zh/guides/models.md/../../../../package.json',
  ]) {
    expect(() => docsRead(catalog, { id }), id).toThrow(/Unknown document id/);
  }
});

test('packed manuals stay complete in the docs catalog', async () => {
  const manualRoot = await packedManualRoot();
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot,
  });
  for (const locale of ['zh', 'en'] as const) {
    for (const id of REQUIRED_IDS.filter((item) => item.startsWith(`manual/${locale}/`) || item.startsWith('mcp/'))) {
      expect(catalog.documents.has(id), id).toBe(true);
    }
  }
  expect([...catalog.documents.keys()].filter((id) => id.startsWith('manual/zh/')).length).toBeGreaterThan(70);
  expect([...catalog.documents.keys()].filter((id) => id.startsWith('manual/en/')).length).toBeGreaterThan(70);
});

test('missing manuals still expose the MCP skill documents', async () => {
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: join(tmpdir(), 'surowan-missing-manual-root'),
  });
  expect(catalog.manualsPacked).toBe(false);
  expect(docsRead(catalog, { id: 'mcp/skill' }).text).toContain('surowan_key_show');
  expect(catalog.entries.some((entry) => entry.id.startsWith('manual/'))).toBe(false);
});

test('MCP docs tools are read-only, need no Admin API, and work over tools/call', async () => {
  const manualRoot = await packedManualRoot();
  const skillCatalog = await loadSkillCatalog(SKILL_ROOT);
  const catalog = await loadDocsCatalog({ skillCatalog, manualRoot });
  let adminCalls = 0;
  const context: ToolContext = {
    permissions: { read_all: true, write_all: false, execute_paid_operations: false },
    mode: 'read',
    token: 'unused',
    signal: new AbortController().signal,
    docs: async () => catalog,
    skill: async () => skillCatalog,
    callAdmin: async () => {
      adminCalls += 1;
      throw new Error('docs tools must not call the Admin API');
    },
  };
  const index = await TOOL_CATALOG.call('surowan_docs_index', {}, context);
  expect(index.isError).toBeUndefined();
  expect(index.structuredContent).toMatchObject({ manuals_packed: true });
  const search = await TOOL_CATALOG.call('surowan_docs_search', { query: '支出账本' }, context);
  expect(search.structuredContent).toMatchObject({
    hits: expect.arrayContaining([expect.objectContaining({ id: expect.stringContaining('manual/zh/') })]),
  });
  const read = await TOOL_CATALOG.call('surowan_docs_read', { id: 'mcp/tools' }, context);
  expect(String(read.structuredContent?.text ?? '')).toContain('surowan_docs_read');
  const skill = await TOOL_CATALOG.call('surowan_skill_read', {}, context);
  expect(skill.isError).toBeUndefined();
  expect(skill.content).toEqual([{ type: 'text', text: catalog.documents.get('mcp/skill')?.text }]);
  const unavailable = await TOOL_CATALOG.call(
    'surowan_skill_read',
    {},
    { ...context, skill: async () => EMPTY_SKILL_CATALOG },
  );
  expect(unavailable).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('unavailable') }] });
  const denied = await TOOL_CATALOG.call('surowan_docs_read', { id: '../secret.md' }, context);
  expect(denied.isError).toBe(true);
  const preview = await TOOL_CATALOG.call('surowan_docs_search', { query: 'x', dry_run: true }, context);
  expect(preview.structuredContent).toMatchObject({ tool: 'surowan_docs_search', dry_run: true });
  for (const args of [{ dry_run: true }, { query: 'x', bogus: 1, dry_run: true }, { query: 'x', dry_run: 'yes' }]) {
    expect((await TOOL_CATALOG.call('surowan_docs_search', args, context)).isError, JSON.stringify(args)).toBe(true);
  }
  expect(adminCalls).toBe(0);

  const { store, server } = await docsServer(manualRoot);
  try {
    const cookie = await setupAdmin(store, server);
    const auth = bearer((await createModeKey(server, cookie, 'read')).key);
    const listed = await readJson(await server.handle(modern('tools/list', {}, 1, auth)));
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(
      expect.arrayContaining(['surowan_skill_read', 'surowan_docs_index', 'surowan_docs_search', 'surowan_docs_read']),
    );
    const discovered = await readJson(await server.handle(modern('server/discover', {}, 2, auth)));
    expect(discovered.result.instructions).toContain('surowan_docs_search');
    const viaHttp = await readJson(
      await server.handle(modern('tools/call', { name: 'surowan_docs_read', arguments: { id: 'mcp/skill' } }, 3, auth)),
    );
    expect(viaHttp.result.structuredContent.text).toContain('surowan_key_show');
    const missing = await readJson(
      await server.handle(modern('tools/call', { name: 'surowan_docs_read', arguments: { id: 'nope' } }, 4, auth)),
    );
    expect(missing.result.isError).toBe(true);
    expect(missing.result.content[0].text).toContain('Unknown document id');
  } finally {
    store.close();
  }
});

test('a read-only client gets the exact guide through tools alone, even with a broken manual', async () => {
  const root = await mkdtemp(join(tmpdir(), 'surowan-guide-'));
  directories.push(root);
  const manualRoot = join(root, 'manual');
  await writeFile(manualRoot, 'not a directory');
  const { store, server } = await docsServer(manualRoot);
  try {
    const name = 'surowan_skill_read';
    const cookie = await setupAdmin(store, server);
    const auth = bearer((await createModeKey(server, cookie, 'read')).key);
    expect((await server.handle(modern('tools/call', { name }))).status).toBe(401);
    const discovery = await readJson(await server.handle(modern('server/discover', {}, 1, auth)));
    expect(discovery.result.instructions).toMatch(/call surowan_skill_read.*\nThen call surowan_key_show/);
    expect(discovery.result.instructions).toContain(
      "Do not use your client's built-in Skill reader or local filesystem tools",
    );
    const listed = await readJson(await server.handle(modern('tools/list', {}, 2, auth)));
    expect(listed.result.tools.filter((tool: { name: string }) => tool.name === name)).toEqual([
      expect.objectContaining({
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      }),
    ]);
    const expected = await readFile(join(SKILL_ROOT, 'SKILL.md'), 'utf8');
    const guide = await readJson(await server.handle(modern('tools/call', { name, arguments: {} }, 3, auth)));
    expect(guide.result.isError).toBeUndefined();
    expect(guide.result.content).toEqual([{ type: 'text', text: expected }]);
    for (const args of [{ path: '../config.jsonc' }, { uri: 'file:///tmp/other.md' }, { id: 'mcp/tools' }]) {
      const invalid = await readJson(await server.handle(modern('tools/call', { name, arguments: args }, 4, auth)));
      expect(invalid.result.isError).toBe(true);
    }
    // The optional Resource publishes the same file; the tool did not need a resource lookup first.
    const resource = await readJson(
      await server.handle(modern('resources/read', { uri: 'skill://surowan-mcp/SKILL.md' }, 5, auth)),
    );
    expect(resource.result.contents[0].text).toBe(expected);
  } finally {
    store.close();
  }
});

test('an unreadable manual fails only the docs tools, and only until it is repaired', async () => {
  const manualRoot = join(await mkdtemp(join(tmpdir(), 'surowan-mcp-docs-broken-')), 'manual');
  directories.push(join(manualRoot, '..'));
  await writeFile(manualRoot, 'not a directory');
  const { store, server } = await docsServer(manualRoot);
  try {
    const cookie = await setupAdmin(store, server);
    const auth = bearer((await createModeKey(server, cookie, 'read')).key);
    const call = async (name: string, args: Record<string, unknown>) =>
      await readJson(await server.handle(modern('tools/call', { name, arguments: args }, 1, auth)));
    expect((await call('surowan_docs_read', { id: 'mcp/skill' })).error).toBeDefined();
    expect((await call('surowan_key_show', {})).result.structuredContent.mode).toBe('read');
    await rm(manualRoot);
    await mkdir(manualRoot);
    expect((await call('surowan_docs_read', { id: 'mcp/skill' })).result.structuredContent.id).toBe('mcp/skill');
  } finally {
    store.close();
  }
});
