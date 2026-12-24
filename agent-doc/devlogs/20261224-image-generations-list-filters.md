# Surowan - 20261224 生图记录列表：摘要视图、结构化筛选与搜索

## 背景

[#212](https://github.com/tuuject/surowan/issues/212)：Agent 通过 MCP 找一张旧图时，只能把 171 条记录的完整快照分两页拉下来（约 1 MB）再本地过滤。

实现时发现 `q` 并非语义不清，而是完全没有生效：`GET /api/image/generations` 校验了 `q`，`generations.list` 却没有用它，传什么都返回全部记录。

## 主要变更

### 1. 摘要视图

`view=summary` 只返回 `id`、`status`、`source`、`createdAt`、`modelId`、`authoredPrompt` 前 200 个字符与 `authoredPromptTruncated`、输入素材的 ID 与名称、输出素材 ID。默认仍是 `full`：Admin 面板的列表页和现有 API 调用方都在读 `snapshot`，改默认值会让它们出错。

### 2. 筛选

新增 `status`、`source`、`model_id`、`input_asset_id`、`from`、`to`，可组合，`total` 是筛选后的条数。`input_asset_id` 查的是快照里的 `imageAssets`，所以内联 `{{image:…}}` 与显式输入图都算。

`from`/`to` 的格式、时区和错误码与支出列表相同，解析从 `audit/costs.ts` 移到 `audit/shared.ts` 的 `parseTimeRange`，两处共用。参数不合法时，`invalid_query` 的消息现在会指出是哪个参数。

### 3. `q` 的规则

按空白分词，词之间是 AND。每个词是字面子串，可命中最终提示词、引用的提示词素材名，或输入图与输出图的名称、描述、分类、关键词（`packages/image-service/src/generations.ts` 的 `matchesTerm`）。

- 素材信息读当前值，事后补的关键词也能搜到旧记录。输入图提交时的名称另算一处，改名后旧名仍有效。
- 不搜 `authoredPrompt`：里面的引用标记带 UUID，短词会误中。它的文字都在最终提示词里。
- 模型名不是搜索字段。但输出图默认名为「模型名 输出 N」，搜模型名仍可能命中，精确筛选用 `model_id`。

### 4. 参数说明与 CLI

`EndpointSpec` 新增 `paramDocs`，MCP 工具用它替换 `Query parameter q` 这类占位描述，精简版的 `surowan_help` 读同一份 Schema。目前只有生图记录列表填写了说明。

CLI 新增 `--view`、`--status`、`--model-id`、`--input-asset-id`。新 flag 除 `OPTIONS` 外还要登记到 `StringFlags` 和 `parseCli`，漏掉时会被静默丢弃，现有的 `OPTIONS` 覆盖测试查不出来，因此另加了一条检查实际请求路径的测试。

`test/admin/mcp.test.ts` 加测试后超过了 pre-commit 的单文件上限，工具描述相关的两条测试拆到 `test/admin/mcp-tool-descriptions.test.ts`。

## 验证

```bash
pnpm run lint
pnpm exec tsc --noEmit && pnpm run cli:check && pnpm --filter surowan-admin-next run check && pnpm run docs:check
# 通过（pnpm run check 的四个部分，分开并行执行）
pnpm test
# 684 个文件，3791 passed，2 skipped
pnpm run docs:build && pnpm run docs:verify
# 通过，双语 154 页
```

内存 SQLite 里 5000 条合成记录（每条提示词 800 字）：`q` 查询最慢 235 ms，`input_asset_id` 74 ms。同一批数据每 100 条，完整视图 884 KB，摘要 93 KB。

未执行：连接真实 MCP 客户端，用生产数据验证。

## 提交

```txt
90f94209 Add summaries, filters and working search to image generation list
```
