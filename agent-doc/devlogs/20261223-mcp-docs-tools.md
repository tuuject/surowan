# Surowan - 20261223 用普通 MCP Tool 提供产品文档查询

## 背景

外部 Agent 通过 MCP 管理塑料碗时，使用说明原先主要在 `skill://surowan-mcp/SKILL.md` 和 MCP Resource 里。读不到自定义 Skill URI 或 Resource 的客户端只能看到工具列表和很短的 Server Instructions，建立不了完整的产品认知。

这次改动不把 Skill / Resource 当作唯一入口：两者继续可用，同时用普通 MCP Tool 提供目录、搜索和按需阅读。文档随当前运行版本打包，查询不调用模型，也不改运行时。本改动基于 `origin/develop` 的 `b0712747`。

## 主要变更

### 1. 只读文档目录

`src/ingress/admin/mcp/docs/index.ts` 加载两类公开文档：`skills/surowan-mcp` 的 Markdown，以及与 Bot 相同的打包手册目录。手册路径写成 `join(import.meta.dirname, '../../../../manual')`（`src/ingress/admin/mcp/docs/index.ts:7`），避免 `src/ingress` 引用 `src/adapters`。

目录 ID 稳定，例如 `mcp/skill`、`mcp/tools`、`manual/zh/developer/mcp-server.md`。

- `docsIndex`（`src/ingress/admin/mcp/docs/index.ts:71`）不带参数时只列分类，传 `parent` 时列该分类直属的文档与子分类。不含正文。
- `docsSearch`（`src/ingress/admin/mcp/docs/search.ts:21`）按标题、章节标题和正文做本地关键词打分，默认 8 条、最多 20 条。
- `docsRead`（`src/ingress/admin/mcp/docs/read.ts:30`）支持 `section` 和 UTF-8 字节分页，默认 32768 字节、最多 262144 字节。
- `normalizeDocId`（`src/ingress/admin/mcp/docs/read.ts:85`）拒绝路径穿越和格式不对的 ID；未登记的 ID 与未知章节返回错误。手册目录缺失时仍可读取 Skill。

### 2. 三个 MCP Tool

`src/ingress/admin/mcp/docs/tools.ts:6` 登记 `surowan_docs_index`、`surowan_docs_search`、`surowan_docs_read`，都标成只读。`TOOL_CATALOG` 把它们接到 `tools/list`（`src/ingress/admin/mcp/tools.ts:158`）；调用在进入 Admin 命令分发前返回（`src/ingress/admin/mcp/tools.ts:161`），不走 `/api`，也不调用模型。

Server Instructions 仍要求先 `surowan_key_show`，需要文档时再调这三个工具，不再要求客户端读取 `skill://`（`src/ingress/admin/mcp/index.ts:441`）。文档目录在首次调用文档工具时加载并缓存（`src/ingress/admin/mcp/index.ts:201`）。`mcpManualRoot` 可覆盖打包手册路径，供测试注入临时目录。

### 3. Skill、手册与接口目录

`skills/surowan-mcp/SKILL.md` 写明客户端读不到 Skill 时改用文档工具。`skills/surowan-mcp/references/tools.md` 补上这三个工具。中英文 `mcp-server.md` 和 `agent-assisted.md` 写了目录范围与渐进披露用法。生成的 MCP 工具页单独列出文档工具，并说明它们不是 Admin 面板命令（`scripts/docs/interface-catalog/render.ts:327`）。`skills-lock.json` 随 Skill 内容更新哈希。

### 4. 测试

`test/admin/mcp-docs.test.ts` 覆盖目录、搜索、读取、分页、非法 ID、路径穿越、手册缺失、打包完整性，以及 HTTP 上的 `tools/list` 与 `tools/call`。测试把用户手册打到临时目录，不依赖 gitignore 的 `src/manual`。

### 5. Review 后的修正

- 章节原先在下一个标题处截断，不管层级，手册里 46 个章节只能读到标题。现在读到下一个同级或更高级标题为止；搜索结果仍指向最内层的章节。
- 原先每次工具调用都先加载文档目录，手册读取失败会让业务工具一起报错，失败结果还会一直缓存。现在只有文档工具触发加载，失败后下次调用重试。
- 完整目录一次约 118 KB，改为按分类逐级浏览。
- 搜索改用 `src/platform/text-search.ts` 的 `searchTokens`，没有空格的中文短句也能命中；查询限制在 200 字符内，因为扫描是同步的。
- `limit` 至少 4 字节，保证每页都能前进；落在字符中间的 `offset` 报错。`complete` 表示后面没有内容，末页也为 `true`。
- `dry_run` 先校验参数再返回预览，并拒绝非布尔的 `dry_run` 与 `full`。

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

首次提交时，完整测试跑在功能提交之前的同一份代码上。`skills-lock.json` 更新后重跑了 `test/conventions/repo-wiring.test.ts`。

Review 修正（`102e6ec9`）之后重跑：`lint`、`check`、`docs:build`、`docs:verify`、`server:build` 通过，构建产物的默认路径能加载 162 篇文档。完整测试分两片与文档构建并行跑，677 个文件里只有 `test/docs/manual-pack-structure.test.ts` 的一条用例超过 5 秒超时；该文件单独连跑三次都通过，用例耗时约 2.3 秒。

未执行：真实 ChatGPT / Grok / Claude MCP 客户端联调；生产环境打包手册后的手工验收。

## 提交

```txt
7030718a Expose packed product docs through MCP tools
e77227c7 Update skills-lock.json for the MCP docs skill changes
102e6ec9 Fix MCP docs section reads, paging, search and load isolation
```
