# Surowan - 20261203 agent-doc 防腐第一步：按源码修正事实与作用范围

## 背景

对 `AGENTS.md`、`agent-doc/README.md` 和 10 篇主题文档做了一轮只读防腐审计，按主题分 8 片对照源码、迁移、workflow 与测试逐条核对。结论是很多陈述已经和代码对不上。权限面最多：程序化凭据能调的端点被写成 Session-only，已配对客户端被漏掉。其次是热更新路径、Bucket deadline 规则、保留清理与外键语义、CI 与 Docker 步骤、改名或移走的文件与符号，以及仍按拆分前单文件归属契约的测试索引。

审计里有 5 处文档与代码分歧，需要用户裁决改文档还是改代码：

- Bucket 结束后的 deadline 推迟
- `active_invocation_id` 外键
- 两个图片内容响应缺安全头
- `docs.yml` 漏跑 `navigation.test.ts`
- 匿名身份的命令识别

用户裁决：一律以代码当前实现为准修改文档，在独立 worktree 里做。

本次只做防腐流程的第一步，修正事实与作用范围。历史资料隔离（`design/` 顶层归档、`investigations/` 与 `research/` 的读取规则）和去重收敛（重复的 `/ask` 小节、手抄清单、`admin-panel.md` 的长段与路径基准）不在本次范围。

## 主要变更

每条修改前都在源码里重新核实过。核实不成立或仓库里没有证据的不改。修改只做三类：修正错误陈述；补上漏掉的条件、例外或作用域；把已漂移的手抄清单改成「以某符号为准」。没有新增、移动或删除小节。

### 1. 权限与凭据（admin-panel、verification、dictionary、AGENTS.md）

- 登记了 `@surowan/admin-surface` spec 的 `GET` 对带 `read` 的程序化凭据开放。工具图片端点与 `/prompts/versions*`、`/prompts/diff` 不再写成 Bearer 403（`test/admin/tool-images.test.ts`、`test/prompts/admin-global.test.ts` 断言 200）。
- 以下各处改为「面板 Session 或对应权限的程序化凭据（API key 或已配对客户端）」：
  - `POST /providers/health-check`（`access: 'paid'`）
  - 群聊记忆写端点
  - 图片模型目录
  - replay
  - `GET /api/key`

  原文还有十余处只写了 API key、漏了已配对客户端，一并补上。
- `POST /api-keys` 的 `mode` 可省略，缺省为 `read_paid`（`src/ingress/admin/api-keys.ts:285`）。
- 「修改 `base_url` 必须重交凭据」只约束程序化凭据（`src/ingress/admin/providers/write.ts:213`）。
- 以下几处补上例外：
  - Passkey 组与 `DELETE /auth/password` 的 Origin 规则。
  - 「唯一无需凭据的写端点」限定在 `/auth/*` 登录交换之外，`AGENTS.md` 的同一句一并改。
  - 删掉已不存在的 setup 残留。
- `verification.md` 的 Bearer 范围改为「read key 覆盖全部只读面，write 与 paid 各自独立授权」。
- 辞典里只有融合预览是计费端点，导入预览只要 `read`。

### 2. 配置与热更新（configuration、architecture）

- 白名单定义处是 `src/platform/config/diff-merge.ts`（`HOT_PATHS`、`HOT_PREFIXES`、`OUTSIDE_SERVE_PATHS`、`classify`），不是 `diff.ts`。Chat 与 Provider 另有直接记为热的分支，补在旁边。
- `telegram.token` 是热字段，白名单表补了一行，写明连接管理器怎样跟随新 token。已有 Chat 只有 `topic_ids` 与 `timezone` 需要重启。
- `agent.context` 与 `agent.rate_limits` 可省略，按 `AGENT_DEFAULTS` 填充。
- reload 失败码补上 `config_permissions`。image 快照 `prepare` 失败同样让整次应用失败。
- `secret_unresolved` 的作用域写清楚：Telegram token 解析失败只改变连接状态，`decision_gate.api_key` 在每次决策时才解析。
- 时段外触发是四类，`/ask` 优先；participation 字段补上 `ask_only`。
- 被忽略成员的 `/ask` 在实时与启动追赶中都放行，`/help`、`/ignoreme`、`/unignoreme` 只在实时放行。
- 管理员命令与触发 reload 的命令改为以 `BOT_COMMAND_CATALOG` 为准，原清单漏了 `/effort`。
- API 允许把 allowlist 删空，只是面板会禁用最后一个已保存 Chat 的删除菜单项（`apps/admin-next/src/components/chats/row-parts.tsx:399`）。

### 3. 调度、Context 与工具（telegram-agent-flow、architecture）

- Invocation 结束时，同一 Chat（不限 Conversation 或 Topic）所有 collecting Bucket 的 deadline 只往后推，推到 `max(finished_at, started_at + 行内 window_seconds)`（`src/orchestration/scheduler/execution.ts:114`）。唯一会提前的是入场闸门 enforce 结算时把 deadline 设为 now。`deferBucket` 有 250 ms 下限。
- 入场闸门豁免补上私聊。「enforce 时停用抽样」只对 realtime 批次成立。
- 群聊记忆每批最多一个本地日、120 条、40,000 字符；启动收尾写的是 `state = 'error'`、`error_code = 'interrupted'`。
- 能力注册导航改指 `src/adapters/local-monolith/host-tooling.ts` 的 `createHostTooling` 与 `src/orchestration/agent-runtime/support.ts` 的 `buildTools`，删掉已不存在的 `runtime-host.ts`。内置插件改为以 `BUILTIN_PLUGINS` 为准。
- `execute` input 上限默认 32 KiB，能力可用 `inputMaxBytes` 覆盖。
- `read` 的边界句原来被截断成「…」，从提交 `7f0f4ca6` 找回原文，逐项对照 `src/platform/system-resources.ts` 与 `src/adapters/local-monolith/system-resources.ts:108` 后恢复。
- `zzz` 的可见条件按宿主画像与 `budgetScope` 写清楚，`/status` 与 `read_image` 的预算口径同样按 scope 写。
- `read_image` 接受本 Chat 的 `pwblob://`，并补上错误码。
- `send` 输入的拒绝情形按 `narrowSendInput` 列全。
- 匿名身份按代码拆成两种：`from.is_bot` 为 true 的消息不被 `parseBotCommand` 识别为命令；带 `sender_chat` 而 `from` 不是 Bot 的命令映射为无身份后被拒。
- `AGENT_PROMPT_VERSION` 删掉过时的 `9n`。转义说明改为 `<`/`>`。
- 恢复流程：running 工作一律以 `process_restart` 关闭，5 分钟阈值只作用于未 claim 的 collecting/queued Bucket。
- `architecture.md` 的 `memories` 表改为 Memo Pad 短期条目。

### 4. 数据层与辞典（data-layer、dictionary）

- 原始 `telegram_updates` 既不按在线窗口清理，也不随 Chat 删除，目前没有删除路径。被拒绝的行仍保存 `chat_id`。
- `conversation_contexts.active_invocation_id` 在迁移 `017` 里没有 ON DELETE 动作，Drizzle 映射的 `set null` 不改变库中约束，删除 Invocation 前必须先清指针。
- 保留清理清单以 `purgeExpiredData` 为准，补上 `group_memory_runs`、`recurring_alarm_firings`、held 房间输入置 `expired`，以及所有无 `invocation_id` 的非 pending 模型调用。删掉「保留期删消息」的残留说法。
- `backup` 轮换对目录里所有 `.sqlite` 统一计数，含 `pre-migration-*`。
- 图片「已交付」判据：Telegram 行看 `message_no`，房间行看 `response_json.message_id`。
- 辞典只在 Telegram 宿主生效。Agent 不能删除词条。匹配语义与实现位置改指 `src/plugins/dictionary/match.ts`。冲突检查包含已停用词条。
- 不再把 `design/archived/` 下的需求文档称作 PRD。

### 5. 运维、CI 与 Docker（operations、verification、product-knowledge）

- compose service 名是 `plasticwan`，不是 `surowan`。
- Serve lock 的存活只看 `serve.lock.sqlite` 上的 EXCLUSIVE 事务，残留的 PID 文件不被信任。
- 镜像整份复制 `skills/` 与 `packages/admin-surface`，`/mcp` 运行时读取 `skills/surowan-mcp`。
- 关闭顺序以 `runtime/index.ts` 为准：Sticker worker 与 typing 随 Telegram 连接停止，Scheduler 之后停群聊记忆 worker。
- 删掉没有依据的 Electron 说法。`clients revoke` 补上 `--config`。
- `better-sqlite3` 的构建脚本在仓库级被禁用。
- CI 对齐表按 workflow 写准：
  - `docs.yml`：只跑逐条列出的 11 个 docs 测试，`navigation.test.ts` 由 `docker.yml` 的全量测试覆盖。
  - `docker.yml`：verify job 还跑 lint 与 check。
  - `npm.yml`：tag 模式与 `npm stage publish`。
  - 新增 `docs-screenshots.yml` 一行。
- Doctor 清单补上条件探针与会导致失败的权限、SecretRef、注册表容量检查。
- 冒烟标准补上「Telegram 已启用并连上时」的前提。
- 测试索引与目标命令里拆分前的单文件名，改为前缀或改指实际文件。新增 `playground`、`pairing`、`keychain`、`optional`、`docs/navigation` 的条目。
- 手册路径 `configure/telegram.md` 改为索引给出的 `developer/telegram-commands.md`。删掉已不存在的「烘焙索引字节上限」测试说法。

### 6. AGENTS.md 与入口

- `src/context/` 目录树改为实际的 `builder/`、`store/`、`refs`、`gc`、`codec`、`injector`、`scene/` 等。
- `skills/` 写明 `surowan-dev-*` 用于开发本仓库，`surowan-mcp` 与 `surowan-utils` 供外部 Agent 操作实例。
- `noImplicitReturns` 只在 `apps/admin-next` 与 `apps/docs` 的 tsconfig 中开启，根 `tsconfig.json` 没有。用一个 scratch 文件验证过：只开 `strict` 时 `tsc` 不报 TS7030。
- 修复 `AGENTS.md:108` 与 `agent-doc/README.md:43` 指向 `data-layer.md` 群聊记忆小节的断锚。

## 验证

以下命令在变基到 `origin/develop`（`6f063645`）之后运行：

```bash
git diff --check origin/develop HEAD
# 无输出，通过

pnpm run check
# 退出码 0（tsc、cli:check、admin-next check、docs:check）

pnpm run lint
# 退出码 0
```

Biome 配置了 `ignoreUnknown`，不处理 Markdown，所以 lint 覆盖不到本次改动的文件。变基前 lint 在 `apps/admin-next/src/components/playground/room-rail.tsx` 报过 1 个格式错误；该文件来自 develop 的 `8e8c08b4`，已由 `6f063645 Fix misc errors` 修正，与本次改动无关。

链接与锚点用会话里的一次性脚本检查（不在仓库中）：13 篇文档、378 个本地链接、202 个 Markdown 小节锚点，断锚 0。

测试索引按名字、通配或前缀能定位到的 `test/**/*.test.ts` 从 296 个增加到 414 个（共 496 个），其余 82 个仍没有索引条目。

文档改动没有运行行为测试。`docs:build`、`docs:verify` 未运行，因为本次没有改 `apps/docs/`、`scripts/docs/` 或会进入生成文档的 Schema。

审计时顺带发现、本次没有改的代码层问题：

- 进程崩溃后 `active_invocation_id` 不会被启动恢复清掉。如果该 Conversation 之后不再运行，这次 Invocation 超出在线窗口时，`purgeExpiredData` 删除它会被没有 ON DELETE 动作的外键拦下，整批清理回滚。只读过代码，没有写测试复现。
- 几处源码注释与实现不符，包括：
  - `src/adapters/local-monolith/config/index.ts:117`：BOM 与哈希
  - `src/orchestration/agent-runtime/run-agent.ts:172`：`#persistMessage`
  - `src/adapters/local-monolith/runtime/serve.ts:129`：接管前校验
  - `Dockerfile:10`：C 工具链
  - `src/store/schema/playground.ts`：「Nulled by retention」
  - `packages/admin-surface/src/specs/prompts.ts`：session-only
  - `src/ingress/admin/tool-images.ts:33`：Session-only

## 提交

```txt
01d06a57 Correct stale facts in agent docs
```
