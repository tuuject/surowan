import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { loadDocsCatalog, docsIndex, docsRead, docsSearch } from '../../src/ingress/admin/mcp/docs.ts';
import { loadSkillCatalog, SKILL_ROOT } from '../../src/ingress/admin/mcp/skills.ts';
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
  const ids = index.documents.map((entry) => entry.id);
  for (const id of REQUIRED_IDS) {
    expect(ids, id).toContain(id);
  }
  expect(index.documents.find((entry) => entry.id === 'mcp/skill')).toMatchObject({
    kind: 'document',
    parent: 'mcp',
    category: 'mcp',
  });
  expect(index.documents.find((entry) => entry.id === 'manual/zh/guides')).toMatchObject({
    kind: 'category',
    parent: 'manual/zh',
  });
  expect(JSON.stringify(index)).not.toContain('每次任务先读权限');
  for (const entry of index.documents) {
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
  expect(docsIndex(catalog).documents.some((entry) => entry.id.startsWith('manual/'))).toBe(false);
});

test('MCP docs tools are read-only, need no Admin API, and work over tools/call', async () => {
  const manualRoot = await packedManualRoot();
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot,
  });
  let adminCalls = 0;
  const context: ToolContext = {
    permissions: { read_all: true, write_all: false, execute_paid_operations: false },
    mode: 'read',
    token: 'unused',
    signal: new AbortController().signal,
    docs: catalog,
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
  const denied = await TOOL_CATALOG.call('surowan_docs_read', { id: '../secret.md' }, context);
  expect(denied.isError).toBe(true);
  expect(adminCalls).toBe(0);

  const { store, server } = await docsServer(manualRoot);
  try {
    const cookie = await setupAdmin(store, server);
    const auth = bearer((await createModeKey(server, cookie, 'read')).key);
    const listed = await readJson(await server.handle(modern('tools/list', {}, 1, auth)));
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(
      expect.arrayContaining(['surowan_docs_index', 'surowan_docs_search', 'surowan_docs_read']),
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
