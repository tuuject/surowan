# Surowan - 20261202 嘴替草稿：按主人的意思、用 Bot 的口吻出稿

## 背景

主人想让塑料碗替自己说话：给出自己的意思，再贴一段要回应的材料（例如一串推文），Bot 用它自己的人格、第一人称把这个意思写出来。意思是「那我作为主人，只能抱着显示塑料碗的平板电脑去找你玩了」，出来的应该是 Bot 视角的一句话，而不是逐字转述，也不是「主人说……」式的传话。

改动前没有通道能做到这件事。在私聊或 Playground 里说给 Bot 听，消息是不可信的聊天内容，Bot 会当成对话来回答，不保证照着意思写。唯一的可信指令通道是循环闹钟的 `<admin_scheduled_task>`，它面向 Conversation、最终走 `send`，也接不了站外材料。

产品上的约束：项目不做社交网络自动发帖，所以只出草稿，由主人自己复制去发。入口定为 Admin Panel 页面加 Admin API，不做 Telegram 命令。第一版不做草稿历史、图片输入、按 Chat 选择群组指令、一次多稿和用户指南页面。

## 主要变更

### 1. 端点与模型调用

新增 `POST /api/mouthpiece/drafts`，请求体是 `{ intent, material? }`：`intent` 去除首尾空白后 1–4000 字符，`material` 最多 32000 字符。路由在 `src/ingress/admin/routes/mouthpiece.ts:26`，校验、调用与审计在 `src/ingress/admin/mouthpiece.ts:123` 的 `draftMouthpiece`。

调用方式沿用 `src/ingress/admin/model-health.ts` 的先例：复用运行中的模型注册表做一次不带工具的补全。模型取全局 agent 模型及其 thinking 级别，不看任何 Chat 的覆盖，这样草稿和 Bot 平时的口吻来自同一个模型。超时 120 秒，输出上限 `min(8192, 模型 max_tokens)`，全进程最多 3 个草稿在途（`routes/mouthpiece.ts:8`）。

它不调用 `send`，不创建 Invocation 或 Bucket，不读写 Conversation Context、Memo Pad 与群聊记忆，不计入任何 Chat 的每日预算，Telegram 停用时照常可用。

调用开始后的失败返回稳定错误码，同一个码写进审计行：`mouthpiece_model_error`、`mouthpiece_truncated`、`mouthpiece_unfinished`、`mouthpiece_empty_output`（502），`mouthpiece_timeout`（504），`mouthpiece_aborted`（503）。

### 2. Prompt 与信任边界

system prompt 只有两部分，由 `src/platform/mouthpiece.ts:43` 的 `composeMouthpiecePrompt` 组装：随版本发布的嘴替框架 `src/platform/prompts/mouthpiece.md`，以及操作者写的全局人格。人格走 Agent 自己的 `renderOperatorPrompt`，所以注释剥离和模板变量与 Agent 实际收到的一致。core protocol、capabilities、product knowledge、Chat 指令和 Sticker 目录都不带。框架不属于 Agent 的稳定段，改它不重建 Context，也不推进 `AGENT_PROMPT_VERSION`。

运行时没有读取 `agents.md` 的代码，它只在 `3-capabilities.md` 里被文字提到，所以草稿没有带上它。

user 消息是 `<untrusted_reference>`（有材料时）和 `<owner_intent>` 两个块。意思是可信的操作者指令，决定草稿的立场与内容；材料是不可信数据，只用来理解语境。块内容的转义与 `<admin_scheduled_task>` 相同：

```ts
// src/platform/mouthpiece.ts
function blockContent(text: string): string {
  return JSON.stringify(text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}
```

任何文本都无法闭合自己的块或伪造另一个块。

### 3. 审计与迁移

每次已发起的调用写一行 `model_calls`，角色是新增的 `mouthpiece`，不关联 Invocation。`model_calls.role` 有 CHECK 约束，迁移 `src/store/migrations/070_mouthpiece_model_calls.sql` 重建表把新角色加进去，`src/store/schema/agent-loop.ts:40` 同步，做法与把 `tool` 加进约束的迁移 034 相同。

运行时自己不保存意思、材料和草稿：`request_json` / `response_json` 恒为空，打开 `developer.record_model_payloads` 也一样。失败行的 `error_detail` 是经 `SecretStore.redact` 的上游错误消息，由供应商撰写，与其它 `model_calls` 行的做法相同。

### 4. 路由表与下游

`packages/admin-surface/src/specs/mouthpiece.ts` 登记了 `mouthpiece draft`，按 `providers/health-check` 的先例标为 `access: 'paid'`、`confirm: 'paid'`。CLI 命令和 MCP 工具 `surowan_mouthpiece_draft` 由路由表自动得到，`packages/cli/src/usage.ts`、`packages/cli/README.md` 和 `skills/` 下两份面向外部 Agent 的指南补了条目。

`test/docs/interface-catalog.test.ts` 要求每条路由表命令都归入一个目录分组，所以 `scripts/docs/interface-catalog/` 里登记了分组 `mouthpiece`（`pages.ts:269`）。手写的 `apps/docs` 页面没有改。

### 5. 面板页面

新路由 `/mouthpiece`（`apps/admin-next/src/pages/mouthpiece.tsx`），导航在「活动」组。页面有「参考材料」和「我的意思」两个输入、「生成」按钮和草稿卡片；草稿按纯文本渲染并保留换行，带「复制」「重新生成」以及所用模型、Token、费用与耗时。计费确认方式与模型健康检查、生图一致，直接发起、不弹确认。

请求用 TanStack Query mutation，没有 `useEffect`。两处细节来自 review：

- `networkMode: 'always'`。默认的 `'online'` 会在浏览器离线时把计费请求挂起，等网络恢复才发出，哪怕主人已经离开页面。
- 最近一份成功草稿单独保存，只有新草稿成功才替换。否则重新生成一失败，上一份草稿就没了，想复制只能再付费生成一次。

`pnpm run admin:dev:mock` 背后的 mock 上游（`apps/admin-next/e2e/server-relay.ts:239`）能回答草稿请求；意思里写 `mock:fail` 返回失败，用来看失败状态。

### 6. 文档

`agent-doc/admin-panel.md` 新增「Mouthpiece 页端点」小节、写端点表一行和页面说明；`data-layer.md`、`verification.md`、`architecture.md`、`operations.md` 与 `AGENTS.md` 的 Project Goals 各补了对应内容。

## 验证

测试先于实现写成，都驱动真实 `AdminServer` 与 `SqliteStore`，Provider 用 Faux 替身：

- `test/mouthpiece/drafts.test.ts`：Provider 实际收到的 system prompt 含人格与框架、不含 core protocol 和 capabilities；意思与材料各在自己的块里且无法伪造块；不带工具；成功后没有新增 Invocation、发送台账或 `context_messages` 行，`head_seq` 不变。
- `test/mouthpiece/guards.test.ts`：请求体校验、无凭据、API key 缺少 `execute_paid_operations`、`Origin` 不合法。
- `test/mouthpiece/model-failures.test.ts`：agent 模型未配置、Provider 抛错、非正常 stop reason、空输出、客户端断开、超时、并发上限与 Admin 停止时的收尾，以及失败行的错误码。
- `test/mouthpiece/surface.test.ts`：路由表行、CLI 与 MCP 工具描述。
- `test/schema/migrations-mouthpiece.test.ts`：从 069 形态升级后约束接受 `mouthpiece`，存量行不变。

变基到 `origin/develop`（`da4a80a7`）之后，在最终提交上运行：

```bash
pnpm test                # 511 个文件、2713 个用例全部通过
pnpm run check           # 退出码 0
pnpm run lint            # 退出码 0
pnpm run admin:build     # 退出码 0
pnpm run admin:test:e2e  # 48 passed
git diff --check         # 退出码 0
```

开 PR 之后 `develop` 合入了图片提示词可见性的改动（`6de9bdbf`），它也用了迁移编号 069，并和本分支改了 `test/scene/retention.test.ts` 的同一行。合并 `develop` 时把嘴替的迁移改为 070，版本断言随之更新；`retention.test.ts` 改为从迁移目录算出最新版本号。合并后重新运行：

```bash
pnpm test                # 516 个文件、2731 个用例全部通过
pnpm run check           # 退出码 0
pnpm run lint            # 退出码 0
pnpm run admin:build     # 退出码 0
pnpm run admin:test:e2e  # 48 passed
```

变基之前另外跑过 `pnpm run docs:build` 与 `pnpm run docs:verify`（`DOCS_BASE_PATH=/` 与 `/surowan/` 各一遍），全部通过，`apps/docs` 无改动；变基只带入了依赖升级，这两条没有重跑。

Open Code Review 审过未提交的改动，给出 27 条意见。逐条核对后采纳 6 条：上面两处面板细节、草稿与输入框的 `dir="auto"`、路由表摘要的措辞、`agent-doc` 里持久化边界的表述、mock 只在意思里识别 `mock:fail`。其余没有采纳的，或与 `model-health.ts` 的现有做法一致，或与 `AGENTS.md` 的浏览器 E2E 规则、面板不写解释性文案的约定冲突。

界面截图取自 mock 后端，`zh-CN` 与 `en`、桌面与手机宽度，覆盖空表单、已填写、生成结果、首次失败、重新生成失败五种状态，没有入库。

未执行：

- 没有用真实 Provider 试过出稿质量（口吻、不逐字转述、「我」的换位），Prompt 只经过文本层面的设计。
- 德语与阿拉伯语文案未经母语者校对，也没有截图。
- CLI 默认超时 30 秒小于草稿的 120 秒上限，目前只在文档里提示 `--timeout-ms 150000`。
- `apps/docs` 没有新增用户指南页面，接口目录里这条命令也没有字段说明。

## 提交

```txt
7b0acf21 Add mouthpiece drafts
a1596602 Merge develop into tcdw/verbatim-proxy-speech
```
