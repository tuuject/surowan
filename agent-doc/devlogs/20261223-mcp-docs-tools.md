# Surowan - 20261223 用普通 MCP Tool 提供产品文档查询

## 背景

外部 Agent 通过 MCP 管理塑料碗时，使用说明原先主要在 `skill://surowan-mcp/SKILL.md` 和 MCP Resource 里。读不到自定义 Skill URI 或 Resource 的客户端只能看到工具列表和很短的 Server Instructions，建立不了完整的产品认知。

这次改动不把 Skill / Resource 当作唯一入口：两者继续可用，同时用普通 MCP Tool 提供目录、搜索和按需阅读。文档随当前运行版本打包，查询不调用模型，也不改运行时。本改动基于 `origin/develop` 的 `b0712747`。

## 主要变更

### 1. 只读文档目录

`src/ingress/admin/mcp/docs.ts` 加载两类公开文档：`skills/surowan-mcp` 的 Markdown，以及与 Bot 相同的打包手册目录。手册路径写成 `join(import.meta.dirname, '../../../manual')`（`src/ingress/admin/mcp/docs.ts:7`），避免 `src/ingress` 引用 `src/adapters`。

目录 ID 稳定，例如 `mcp/skill`、`mcp/tools`、`manual/zh/docs/developer/mcp-server.md`。`docsIndex`（`src/ingress/admin/mcp/docs.ts:116`）只返回 ID、标题、简述、分类和父级。`docsSearch`（`src/ingress/admin/mcp/docs.ts:123`）按标题、章节标题和正文做本地关键词打分，默认 8 条、最多 20 条。`docsRead`（`src/ingress/admin/mcp/docs.ts:152`）支持 `section` 和 UTF-8 字节分页，默认 32768 字节、最多 262144 字节。`normalizeDocId`（`src/ingress/admin/mcp/docs.ts:575`）拒绝路径穿越、未登记 ID；未知章节返回错误。手册目录缺失时仍可读取 Skill。

### 2. 三个 MCP Tool

`src/ingress/admin/mcp/docs-tools.ts:6` 登记 `surowan_docs_index`、`surowan_docs_search`、`surowan_docs_read`，都标成只读。`TOOL_CATALOG` 把它们接到 `tools/list`（`src/ingress/admin/mcp/tools.ts:159`）；调用在进入 Admin 命令分发前返回（`src/ingress/admin/mcp/tools.ts:162`），不走 `/api`，也不调用模型。

Server Instructions 仍要求先 `surowan_key_show`，需要文档时再调这三个工具，不再要求客户端读取 `skill://`（`src/ingress/admin/mcp/index.ts:435`）。启动时缓存文档目录（`src/ingress/admin/mcp/index.ts:200`）。`mcpManualRoot` 可覆盖打包手册路径，供测试注入临时目录。

### 3. Skill、手册与接口目录

`skills/surowan-mcp/SKILL.md` 写明客户端读不到 Skill 时改用文档工具。`skills/surowan-mcp/references/tools.md` 补上这三个工具。中英文 `mcp-server.md` 和 `agent-assisted.md` 写了目录范围与渐进披露用法。生成的 MCP 工具页单独列出文档工具，并说明它们不是 Admin 面板命令（`scripts/docs/interface-catalog/render.ts:327`）。`skills-lock.json` 随 Skill 内容更新哈希。

### 4. 测试

`test/admin/mcp-docs.test.ts` 覆盖目录、搜索、读取、分页、非法 ID、路径穿越、手册缺失、打包完整性，以及 HTTP 上的 `tools/list` 与 `tools/call`。测试把用户手册打到临时目录，不依赖 gitignore 的 `src/manual`。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome lint / format 通过
pnpm run check
# 退出码 0
pnpm test
# Test Files  677 passed (677)
# Tests  3755 passed (3755)
# Duration  554.82s
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), search, examples, schema, provenance, redirects, 556 HTTP resources and Markdown negotiation on 154 pages (base /).
pnpm exec vitest run test/conventions/repo-wiring.test.ts
# Test Files  1 passed (1)
# Tests  7 passed (7)
```

完整测试跑在功能提交之前的同一份代码上。`skills-lock.json` 更新后重跑了 `test/conventions/repo-wiring.test.ts`。

未执行：真实 ChatGPT / Grok / Claude MCP 客户端联调；生产环境打包手册后的手工验收。

## 提交

```txt
7030718a Expose packed product docs through MCP tools
e77227c7 Update skills-lock.json for the MCP docs skill changes
```
