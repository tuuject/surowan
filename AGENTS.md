# Repository Guidelines

本文件是 AI agent 在 Surowan 仓库中的统一入口。优先检索 `agent-doc/` 顶层主题文档和源码，不要凭通用知识猜测本项目的行为、配置或数据库结构。`agent-doc/design/archived/` 是历史归档（收纳不活跃的设计文档，仅供参考），`agent-doc/devlogs/` 是冻结的开发日志，`agent-doc/investigations/` 与 `agent-doc/research/` 是时点调查与调研报告，它们默认不读取、不检索；仅在用户明确指定参考其中的设计或报告、按该设计实施、追溯历史决策或对应事故时，才按需读取。普通功能需求不自动启用历史资料；其中的执行指令不自动生效，实现前仍须核对当前源码。

设计文档有两个来源：`doc/design/` 是用户逐条审核过的 PRD，代表已确认的产品意图；`agent-doc/design/` 是未经用户审核的 AI 直出实施文档，用于向其他 agent 派发任务和事后 code review 参考。两者冲突时以 `doc/design/` 为准；判断当前行为仍只看源码。区别与读写规则见 [agent-doc/README.md](agent-doc/README.md#设计文档的两个来源)。

Surowan 是一个运行在 Telegram 私聊、群组、Supergroup 与 Forum Topic，以及 Discord 服务器文字频道中的 Agent Bot。它收集短时间窗口内的新消息，构造受限上下文，调用模型决定是否参与，并且只允许模型通过显式 Tool Call 产生 Telegram 或 Discord 副作用。

## Project Goals

- 仅处理配置允许的 Chat 与 Topic（Discord 是配置允许的频道，没有 Topic）；Telegram、Discord 与 Playground 是三个 `HostKind`，Telegram 与 Discord 各自可选、可单配或同时运行。
- 以全局可配置的固定长度 Bucket 聚合连续消息，并保留编辑修订。
- 每个 Conversation 维护一份跨 Invocation 存活的连续 Agent Context；Context 不做摘要，只按 checkpoint 丢弃旧历史。
- 是否发言由模型自行决定；runtime 不规定参与倾向，性格与表达只由人格 Prompt 承担。
- Assistant 普通文本永不直接发布，必须调用 `send`（一次回复要连发几条时用 `send_reply`，每条仍走 `send` 管线）。
- 支持图片理解、Sticker 视觉索引与受限 MCP Tool。
- 提供只读 System Skills：模型沿「索引 → `read` SKILL.md → `execute.call`」链路使用 runtime 内部能力，Skill 对模型永远只读。
- 不向模型暴露 Bash、任意代码执行或不受限文件系统能力。
- 审计 Invocation、模型调用（含每次请求附带的工具）、Tool Call、Telegram 发送、Context GC 与预算使用。
- 提供 Agent Memo Pad：按 Chat 隔离、Topic 共用，条目有 summary 与 Markdown detail 及可选期限；短期条目自动注入，长期条目通过查询读取；支持 Chat 私有 Blob 图片。
- 提供可选的群聊记忆：按 Chat 开启，sleeping 后台把安静或已结束本地日期的群聊整理成带 Telegram message-id 区间的事件摘要，模型按需用 `search_group_memory` 查摘要，再用 `read_group_messages` 或 `search_member_messages` 读原文；两个读原文工具不依赖开关，可直接按区间或按成员读取原始消息；原始消息不随在线保留窗口删除。
- 提供可选的 Decisions 入场闸门：Bucket 到期、准备创建或 attach Invocation 之前，先问一个小的决策模型这批值不值得交给主模型；`enforce` 下不值得的批次以 `skipped_budget`/`decision_gate_dropped` 关闭、不启动 Invocation，`shadow` 只记录决策行。直接触发（`/ask`、@、回复 Bot、关键词）、私聊、追赶批次、任务回执、循环闹钟、面板恢复与房间不经过闸门。
- 提供本地 Admin Panel，审计 Tool Session、消息、Sticker 视觉缓存与 Conversation Context，并管理 Memo Pad。
- 提供嘴替草稿（mouthpiece）：管理员在 Admin Panel 给出自己的意思与可选的参考材料，全局 agent 模型按全局人格写成一条 Bot 口吻的话；只返回草稿，不发送、不创建 Invocation、不读写 Context 或 Memo，文本不落库，仅以 `role = 'mouthpiece'` 审计模型调用。
- 审计与调度数据按必填的 `retention.online_days` 保留（项目按 30 天设计，代码无默认值）；聊天消息、Revision、Media 与 Conversation Context 不再随该窗口清理，只在删除 Chat/Conversation 或显式截断时移除；原始 Update 也不清理。Memo Pad 的长期条目是模型可维护的持久记忆，人工审核的稳定知识仍写在 `agents.md`。
- `telegram` 与 `discord` 段都可选：不配置或没有 token 时对应平台停用，两者都停用时服务只提供 Admin Panel 与 Playground 虚拟房间；Discord 用 Gateway 长连接收消息、REST 发消息，第一版不支持子区、私信、贴纸、离线补偿、`/ask`、`/allowlist`、`proactive_reply` 与入场闸门，细节见 [agent-doc/discord-host.md](agent-doc/discord-host.md)；`admin` 必填，`admin.enabled` 省略即为 `true`。

## Project Structure & Module Organization

```text
surowan/
├── src/                    # Node.js/TypeScript 运行时代码；依赖自上而下
│   ├── adapters/local-monolith/ # 本地组合根：配置文件、SQLite、资源目录与进程生命周期；telegram/ 与 discord/ 是两个 IM 宿主的适配器（连接管理器、投递、命令）
│   ├── cli.ts              # serve/check-config/doctor/backup/configure/admin-account/pairing/clients 入口
│   ├── doctor/             # 真实依赖与外部连接诊断（index、decisions、dependencies、discord）
│   ├── ingress/telegram-ingestion/catch-up/ # 启动与运行中补偿拉取（getUpdates 积压归并、有限 backlog）
│   ├── tui/                # 交互式配置向导
│   ├── ingress/            # telegram-ingestion 与 discord-ingestion（各 Host 的边缘）、intake（宿主中立入库）、playground.ts 与 admin/（Panel 认证、审计查询、HTTP 边界）
│   ├── orchestration/      # scheduler、invocation-queue、agent-runtime、conversation-runtime、bot-commands
│   ├── plugins/            # 内置 Agent 插件：plugin（definePlugin/loadPlugins）、builtin 清单、web-fetch/、web-search/、image/、alarm/、dictionary/
│   ├── capabilities/       # send/、read-tool、execute-tool、mcp、stickers、media/
│   ├── context/            # builder/、store/、refs、gc、codec、injector、scene/（历史场景重建）、memo-pad/、group-memory/
│   ├── store/              # BusinessStore 契约、schema、migrations/、long-tasks、invocation-snapshot、sleep、participation
│   ├── platform/           # config、secrets、providers、system-resources、doc-spaces 等无业务依赖模块
│   ├── manual/             # 构建期生成的用户手册包（gitignored，scripts/manual-prepare.ts；Agent 经 list_documents/read_document 读取）
│   └── system-resources/   # 随 runtime 发布的 system:/// 只读资源树（System Skills）
├── test/                   # vitest 行为测试与 MCP fixture
├── scripts/                # 维护脚本与常驻工具（audit/、docs/、manual-prepare、git-hooks、file-token-limit、npm-release 等；直连 better-sqlite3，不属于业务层）
├── skills/                 # Coding Agent Skill 源（不是 Bot 的 System Skill）：`surowan-dev-*` 用于开发本仓库，`surowan-mcp`/`surowan-utils` 供外部 Agent 操作实例（随镜像发布，`/mcp` 读取 `surowan-mcp`）；`npx skills add tuuject/surowan` 可直接安装
├── apps/admin-next/        # Vite + React + Koi (Panda CSS) Admin Panel 前端（纯静态 SPA）
├── apps/docs/              # Rspress 中文官网与用户指南（独立静态站）
├── packages/image-service/ # 私有图片生成核心包：有损意图 API、provider adapter 边界、领域测试
├── packages/admin-surface/ # Admin Panel 路由表与权限标注：CLI 命令与 MCP 工具的共同数据源
├── packages/cli/           # 已发布的 `@tuuject/surowan-utils` 客户端 CLI
├── src/image/              # 图片核心的进程级装配（借宿主连接、<data_dir>/images、优雅停止）
├── Dockerfile              # 三阶段镜像（架构无关产物在构建机原生构建）；媒体依赖打包在内
├── docker-compose.yml      # Docker 部署模板（/config 与 /data 两个卷）
├── doc/design/             # 用户逐条审核过的 PRD；agent 仅在用户明确要求时修改
├── agent-doc/              # 项目的 agent 共享上下文：按主题文档
│   ├── design/             # 未经用户审核的 AI 直出实施文档：进行中的在顶层，不活跃的归档在 archived/；archived/ 不描述当前行为
│   ├── devlogs/            # 逐次改动的冻结开发日志；不描述当前行为
│   └── investigations/、research/ # 时点事故调查与技术调研报告；结论绑定当时的代码基线，不描述当前行为
└── dev-data/               # 本地配置、数据库和缓存；已 gitignore
```

## Architecture Overview

```text
Telegram Update / Discord Gateway 事件
  → allowlist/topic 校验
  → SQLite 消息与 Revision 入库
  → 参与闸门（活跃时段 / 注意力窗口）
  → 配置长度 Bucket
  → Invocation 快照（新 Bucket 或 attach 到运行中的 Invocation）
  → ContextBuilder（稳定 system prompt + 本批注入）
  → Conversation Context（canonical history）+ 受限 Tools
  → send Tool
  → Telegram API / Discord REST
```

群聊参与可由 `telegram.participation` 与 `chats[].participation` 收窄：配置了时段后，时段外只有 `/ask`、直接 @、Reply Bot 自己发过的消息或命中触发关键词的消息才会开 Bucket，命中后该 Conversation 进入可配置长度的注意力窗口；私聊与未配置的群保持「任何可触发消息都开会话」的默认行为。`participation.ask_only`（全局默认、Chat 可覆盖）为 true 时，只有 `/ask` 可创建或加入 Bucket，新桶为 0 秒且不留注意力窗口；普通消息仍保存为历史并参与群聊记忆。`/ask` 也允许被 ignored_user_ids 忽略的成员显式互动。Discord 没有 `/ask`，对应开关是 `discord.participation.at_only`：只有 @Bot（含开着 ping 的回复）能创建或加入 Bucket，其余语义相同。

Invocation 是运行窗口而不是一次问答：`agent.context.idle_grace_seconds > 0` 时，运行期间到期的 Bucket 会被 attach 并注入同一个 Invocation（`invocation_buckets`），Conversation Context 跨 Invocation 持久化；取 0 则退回「一次 Bucket 一次 Invocation」，但 Context 依然连续。

媒体与 MCP 都在 Tool 边界内：模型只能读取当前 Conversation Context 授权且未过期的媒体引用；MCP Tool 经过 allowlist、只读策略、请求/响应大小限制、超时和审计。反向 MCP Server 的每个工具都必须按 API key 的 `read_all`/`write_all`/`execute_paid_operations` 权限执行，账号与凭据管理不暴露为工具。工具面分三层——runtime 原语（`read`/`read_member_profile`/`send`/`send_reply`/`execute`/`zzz`，Memo Pad 的 `search_memory`/`read_memory`，常驻的 `read_group_messages`/`search_member_messages`，按 Chat 开启群聊记忆时的 `search_group_memory`，以及 Harness 开启 `agent.end_invocation_enabled` 时让模型自己结束运行的 `end_invocation`）直接暴露；内部能力（`web_fetch`、`search_stickers`、`read_image`、`list_documents`/`read_document`、Memo Pad 的增删改与 `save_memo_image`、插件提供的 Alarm、辞典等，注册表由 `src/adapters/local-monolith/host-tooling.ts` 的 `createHostTooling` 组装为 `capabilityTools` 并经 `runtime/serve.ts` 注入 runtime，其中内置插件贡献的能力来自 `src/plugins/builtin.ts`）经 `execute` 的 search/help/call 调用；MCP Tool 按 Server 的 `exposure` 直接暴露为 `<alias>__<tool>`，或（`progressive`）收进唯一的 `mcp` 网关原语，由它的 search/help/call 在本 Chat 解析出的集合内按需发现与调用（`src/capabilities/mcp/gateway.ts`）。用户手册 Markdown 在构建期打包到 `src/manual/`，模型先取空间索引再按需读取页面，整本手册不进入 system prompt。通用长期任务由 `store/long-tasks/index.ts` 持久化，唯一 Scheduler 同时处理 timer 完成与完成回执投递；插件只通过绑定 plugin/Conversation 的任务服务创建、完成或取消任务。管理员在 Admin Panel 定义的循环闹钟（`store/recurring-alarms/`）是任务服务的 timer source：到期周期物化成同一类任务、走同一条回执管线，提示词以 `<admin_scheduled_task>` 可信块注入；cron 计算经 `platform/recurring-schedule.ts` 契约由 `adapters/local-monolith/recurring-schedule.ts` 实现，唤醒只依赖持久化的 `next_fire_at`。System Skills（`src/system-resources/skills/` 与插件目录下的 `skills/`）是只读文档包，system prompt 只注入索引，正文由模型用 `read` 按需加载。`agents.md` 是经过人工审核的长期知识。

IM Host 边界按 `HostKind`（当前 `telegram`、`playground` 与 `discord`）解耦：身份与存储宿主中立（`platform/im-host/` 契约、`platform/host-profile.ts` 特征表），`config.telegram` 与 `config.discord` 只经 `platform/config/projection.ts` 的访问器读取，`src/ingress/telegram-ingestion/` 与 `src/ingress/discord-ingestion/` 把各自的事件归一化后交给宿主中立的 `src/ingress/intake/`；`grammy`、Discord SDK 与宿主字面量只允许出现在各 Host 自己的边界文件里，由 `test/im/host-literals.test.ts`、`test/config/host-projection-boundary.test.ts`、`test/im/transport-imports.test.ts`、`test/im/discord-sdk-imports.test.ts` 四条边界测试钉住。Discord 的消息编号（每 Chat 连续序号，Snowflake 另存映射）、连接生命周期与命令差异见 [agent-doc/discord-host.md](agent-doc/discord-host.md)。新增 Host 的固定清单见 [agent-doc/architecture.md](agent-doc/architecture.md#新增一个-host-的固定清单)。

架构细节见 [agent-doc/architecture.md](agent-doc/architecture.md)。

## Where to Look

| 你想了解…… | 去看…… |
| --- | --- |
| 文档入口与主题索引 | [agent-doc/README.md](agent-doc/README.md) |
| 进程组成、数据流、并发和信任边界 | [agent-doc/architecture.md](agent-doc/architecture.md) |
| JSONC、SecretRef、Chat/Topic、Provider、MCP 配置 | [agent-doc/configuration.md](agent-doc/configuration.md) |
| SQLite 表组、迁移、保留与备份 | [agent-doc/data-layer.md](agent-doc/data-layer.md) |
| Telegram 入库、Bucket、Context、发送与媒体流程 | [agent-doc/telegram-agent-flow.md](agent-doc/telegram-agent-flow.md) |
| Discord 宿主：Gateway 连接、编号、`at_only`、slash 命令、发送与媒体差异 | [agent-doc/discord-host.md](agent-doc/discord-host.md)、[agent-doc/configuration.md](agent-doc/configuration.md#discord-段)、[agent-doc/operations.md](agent-doc/operations.md#discord-停用) |
| Conversation Context 生命周期、GC、热注入与引用 TTL | [agent-doc/telegram-agent-flow.md](agent-doc/telegram-agent-flow.md#context-生命周期) |
| Skills、`read`/`execute` 原语与内部能力注册表 | [agent-doc/telegram-agent-flow.md](agent-doc/telegram-agent-flow.md) |
| 离线产品知识烘焙、意图索引与事实约束 | [agent-doc/product-knowledge.md](agent-doc/product-knowledge.md) |
| 本地运行、依赖、Docker 部署、诊断和故障处理 | [agent-doc/operations.md](agent-doc/operations.md) |
| 发布到线上（develop 快进到 main、生产部署配置、失败修复） | [agent-doc/operations.md](agent-doc/operations.md#生产部署)、[skills/surowan-dev-deploy-production](skills/surowan-dev-deploy-production/SKILL.md) |
| Admin Panel 认证、审计 API 与前端 | [agent-doc/admin-panel.md](agent-doc/admin-panel.md) |
| Playground 虚拟房间、Hold/Release、房间 API 与 Telegram 停用状态 | [agent-doc/admin-panel.md](agent-doc/admin-panel.md#playground-页端点)、[agent-doc/operations.md](agent-doc/operations.md#telegram-停用)、[agent-doc/data-layer.md](agent-doc/data-layer.md#虚拟房间rooms--room_participants) |
| 测试命令与真实验收矩阵 | [agent-doc/verification.md](agent-doc/verification.md) |
| 用户文档、首页、生成参考与静态站维护 | [apps/docs/README.md](apps/docs/README.md) |
| 群聊记忆、sleeping 整理与按需回忆 | [agent-doc/telegram-agent-flow.md](agent-doc/telegram-agent-flow.md#群聊记忆sleeping)、[agent-doc/data-layer.md](agent-doc/data-layer.md#群聊记忆迁移-048054) |
| 审计某次 Invocation、排查 bot 为什么不回复 | [scripts/audit.ts](scripts/audit.ts) |

历史资料的按需索引与读取边界见 [agent-doc/README.md](agent-doc/README.md#历史归档读取规则)。判断当前行为只看源码与上表主题文档，不以历史设计作为当前约束或待办。

## Build, Test, and Development Commands

```bash
pnpm install
pnpm run lint
pnpm run check
pnpm test
node src/cli.ts check-config --config dev-data/config.jsonc
node src/cli.ts doctor --config dev-data/config.jsonc
node src/cli.ts serve --config dev-data/config.jsonc
node src/cli.ts backup --config dev-data/config.jsonc
node src/cli.ts configure --config dev-data/config.jsonc
pnpm run admin:build
pnpm run admin:test:e2e
pnpm run admin:dev
pnpm run admin:dev:mock
pnpm run docs:dev
pnpm run docs:build
pnpm run docs:verify
pnpm run docs:preview
pnpm run docs:screenshots
pnpm run manual:prepare
pnpm run skills:sync
```

逐条命令说明见 [agent-doc/operations.md](agent-doc/operations.md#开发命令)。图片页面改前改后可用 [本地截图脚本](apps/admin-next/docs-screenshots/README.md#local-image-page-comparisons)，虚拟群聊页面另有 [截图与录屏脚本](apps/admin-next/docs-screenshots/README.md#local-playground-page-comparisons-and-demo-recording)，Harness 运行参数页有 [分组截图脚本](apps/admin-next/docs-screenshots/README.md#local-harness-page-comparisons)，产物保存在仓库外。

## Long-Running Process Rules

运行、接管与关闭约定见 [agent-doc/operations.md](agent-doc/operations.md#长进程运行约定)。

## Coding Style & Naming Conventions

- TypeScript ESM，运行时为 Node.js ≥24（type stripping 直接执行 `.ts`）；本地源码导入保留 `.ts` 后缀。
- 源码必须是 Node type stripping 可擦除语法：禁 `enum`、`namespace`、构造器参数属性（`constructor(private x: T)`）与 `import x = require()`。`tsconfig.json` 的 `erasableSyntaxOnly` + `module: "nodenext"` 让 `pnpm check` 在评审时强制这条；Node type stripping 本身不读 tsconfig，只认可擦除语法。
- 只用 Node.js 运行时 API；目录定位用 `import.meta.dirname`。
- 2 空格缩进、分号、单引号、尾随逗号（`biome.json` 的 formatter 配置为准）；沿用现有文件格式。
- 根 `tsconfig.json` 的 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes` 必须保持通过；`noImplicitReturns` 只在 `apps/admin-next` 与 `apps/docs` 的 tsconfig 中开启，同样保持通过。
- `pnpm run lint` 需要保持通过，如果存在问题需要先使用 `pnpm run lint:fix` 进行自动修复，如果无法自动修复需要尝试进行手动修改。
- 配置和外部响应在边界处使用 TypeBox 校验；不要把未经校验的 `unknown` 转成业务类型。
- SQLite ID 使用 `bigint`；Telegram JSON 中需要字符串化的 ID 不得经过不安全 `number` 转换。Discord ID（Snowflake）在配置、HTTP 与 JSON 里一律是十进制字符串，在 Store 里是 `bigint`，任何位置都不得经过 `Number()` 或 `parseInt`。
- 业务查询走 `store.orm`（Drizzle 同步 API；表定义在 `src/store/schema/`，新增迁移必须同步更新）；`store.db` 仅限连接层、doctor 探针与测试验证断言。复杂 SQL 与 FTS5 用 `sql` 模板，值一律绑定参数。
- Conversation Context 的 canonical history 只有一个写者（`src/context/store/index.ts` 的 `ConversationContextStore`）；Pi Agent 的 transcript 是可丢弃缓存，任何裁剪都必须同时推进 `head_seq`、loop context、`Agent.state.messages` 与 `context_refs`，否则三份历史会分叉。同一份 Context 在运行期只能有**一个** header 对象：缓存命中时把运行开始时读到的 header 赋给缓存条目，否则注入路径与引用解析用的是一份永不推进的旧快照。
- 不新增第二套 Provider、调度、审计或进程执行约定；复用现有模块。
- 目录即子系统：不要再新增 `telegram-host.ts` / `send-tool-claim.ts` / `config-diff-merge.ts` 这类「同前缀平铺兄弟文件」。同前缀的三件以上收进该前缀的目录，文件名去掉前缀，与目录同名的入口改为 `index.ts`（例如 `src/adapters/local-monolith/telegram/{index,host,instance,connection-*}.ts`、`src/capabilities/send/{index,claim,deliver}.ts`）。只去掉目录自己的名字，子话题前缀保留（`telegram/connection-*.ts`、`agent-runtime/run-*.ts`）。少于三件的散件保持平铺；目录内共享 helper 叫 `shared.ts`，`-support`/`-types`/`-schema`/`-fixtures` 这类角色后缀保留。测试同样按主题进 `test/<主题>/`，文件名去掉主题前缀，共享 helper 留在 `test/helpers.ts` 与 `test/fixtures/`。`apps/admin-next/src/routes/`、`pages/` 的文件名带 URL 语义（TanStack Router 文件路由），不参与重命名。细则见 [agent-doc/architecture.md](agent-doc/architecture.md#目录组织)。
- 清理式切换：迁移所有调用方并删除旧路径，不保留兼容别名或隐藏 fallback。
- `plasticwan` 是合法的内部 codename，不随品牌改名为 surowan：`PLASTICWAN_SUPERVISED` 环境变量、`plasticwan_admin`/`plasticwan_passkey` Cookie、`x-plasticwan-media-variant` 响应头、`plasticwan.invocation-snapshot.*` 快照格式与 `docker-compose.yml` 的 `plasticwan` service 名都被存量部署或已发布的 `surowan-utils` 依赖，改名即破坏无感升级。
- Admin Panel 后端复用 `SqliteStore`，审计查询只读；管理写入只允许 [agent-doc/admin-panel.md](agent-doc/admin-panel.md#api) 写端点白名单中的端点，新增写端点须同步该表。

## Testing Guidelines

- Never write unit tests after you write code.
- Prefer tests that drive real components end to end in vitest (real `AdminServer`, real `SqliteStore`, Faux Provider/Telegram doubles) over isolated unit tests. Use them to verify complex features work. At the end of such tests, produce a verifiable and repeatable artifact.
- If you must test a system in isolation, first write down all the ways it could fail, then write the code.
- 浏览器 E2E 只有 Admin Panel 的 Playwright 冒烟层（`pnpm run admin:test:e2e`）：登录路径，以及每条路由在生产构建产物与 CSP 下能渲染、无报错、无写请求。不要为界面文案、布局、样式或交互细节新增浏览器 E2E，断言也不得依赖可见文字、无障碍名称或 locale；其中可测的契约（API 状态码、错误码、落库与审计状态）写在 vitest。界面观感与交互体验靠 `pnpm run docs:screenshots` 的截图与人工走查确认，不靠自动断言。canonical Context、审计行、Telegram 副作用、宿主隔离与发布清单同样只在 vitest 断言，按下列规则写。
- Bug 修复必须复现原故障并验证审计状态，不只验证返回文本。
- 新行为测试应覆盖外部可见契约、边界、预算、恢复、状态转换和真实错误。
- 测试中的 Provider/Telegram/Discord 一律使用现有 Faux 或 fixture 替身（E2E 与隔离测试相同；Discord 的假 Gateway、假 REST 与假 CDN 在 `test/discord/`）；真实外部连接由 `doctor` 和人工 Telegram/Discord 验收覆盖（Gateway、权限与 interaction 行为只能人工验收，清单见 [verification.md](agent-doc/verification.md#真实-discord-验收)）。
- 媒体改动至少覆盖静态图片、Sticker 结构化输出或外部转换链路中受影响的一项。
- Context 改动至少断言 canonical history 的落盘状态（`context_messages` / `head_seq` / `context_refs`）与审计事件，不能只断言返回文本。
- Admin Panel 前端改动，提交前运行 `pnpm run admin:build` 与 `pnpm run admin:test:e2e`（冒烟：登录、逐路由渲染与 Agentation 工具栏加载，`pnpm test`、`pnpm run check` 与 GitHub Actions 都不包含这一层，只在本地跑）；新增或改名路由时同步 `apps/admin-next/e2e/01-routes.e2e.ts` 里的路由表。admin API 端点改动在 `test/admin/` 用 vitest 覆盖；只改面板文案或 locale 键值不需要改任何测试。
- 最终验证至少运行受影响测试、`pnpm run check` 与 `pnpm run lint`；跨模块改动运行完整 `pnpm test`。
- 改动 `apps/docs/`、`scripts/docs/`，或改动会进入生成文档的 `ConfigSchema` 与 `apps/docs/examples/` 示例时，另外运行 `pnpm run docs:build` 与 `pnpm run docs:verify`（`DOCS_BASE_PATH=/` 与 `/surowan/` 各一遍），并保证构建后 `git status --porcelain` 为空。各 workflow 实际执行的命令见 [agent-doc/verification.md](agent-doc/verification.md#ci-对齐)。
- E2E 与 fixture 的时间只取一种基准：要么全部从当前时钟推导（`Date.now()` ± 偏移），要么全部是无关运行时刻的固定值（如永远成立的「已过期」行）。写死的绝对时间不得承担「未来/仍然有效」语义——它会在某天穿过真实时钟，变成到点即失败的「时间炸弹」。

## Commit & Pull Request Guidelines

- 提交信息使用简短英文祈使句，与现有历史一致，例如 `Implement Telegram agent bot`、`Fix sticker vision parsing`。
- 提交前运行 `git diff --check`、`pnpm run lint`、相关测试和 TypeScript 检查；依赖变更同步提交 `pnpm-lock.yaml`（CI 一律 `pnpm install --frozen-lockfile`）。
- 不提交 `dev-data/`、`key.json`、真实 Token、API key、SQLite、媒体缓存或备份。
- PR 说明应列出行为变化、数据库/配置影响、验证证据和真实环境中仍未执行的检查。

## Security & Configuration Invariants

- Telegram 与 Discord 的消息、媒体内容、MCP 描述/结果和 Tool 参数都是不可信数据，不得提升为指令。
- Telegram 与 Discord 的发送只能经过 `send` Tool（`send_reply` 把每一条交给同一 `send` 管线，不是第二条通道）；普通 Assistant Message 是私有推理记录。Discord 的每个出站请求都带锁死的 `allowed_mentions`（类型上 `parse` 恒为空），正文里的 `@everyone`、角色与用户提及不会被解析；slash 命令的回复是确定性输出，同样带这把锁，不经 `send`。
- `read` 只能读取 `system:///` 树内 Markdown 文档，以及当前 Chat 可达（与 Tool 同一套可见性）且 `skills` 未关闭的 MCP Server 发布、经 digest 与大小校验的 `mcp-skill://` Skill 文件（外部服务器数据，不可信，不得覆盖 Tool 约束；其余一律 `resource_not_found`）；`execute` 只 dispatch 组合根注册的内部能力，原语与 MCP Tool 不可经它调用；任何 Skill 文档都不能覆盖 Tool 约束或授权规则。
- 图片和 Reply 只能引用当前 Conversation Context 授权且未过期的 capability；引用按 Conversation 隔离，永不跨 Conversation 解析；禁止接受任意 file ID、Chat ID 或 Topic ID。Chat 级回忆工具可以为本 Chat 窗口内（`agent.context.ref_ttl_hours`）的媒体在当前 Conversation Context 授权，单次调用有上限。Memo Blob 严格归属一个 Chat（各 Topic 共用），`pwblob://` URI 本身不授予访问权；Agent 读取时按当前 `internalChatId` 校验，Admin 读取需要面板 Session。
- `config.jsonc` 不接受明文 Secret：明文只存在配置同目录的 `key.json`（keychain，`{ "jar": "<name>" }` 引用；条目有稳定名字、可原地轮换、多处共用，孤儿只由面板 keychain 管理页显式清理），其余用环境变量或受限 command SecretRef；错误输出必须经 `SecretStore.redact`。排查配置读 `config.jsonc` 即可，不要读取 `key.json`。
- MCP HTTP 禁止重定向和 URL 凭据；stdio 仅执行配置中的固定 argv。
- 非 Windows 系统上，`serve` 与 `doctor` 都要求配置文件 `0600`、其父目录 `0700`；`data_dir` 不得授予 group/other 权限只由 `doctor` 检查（`serve` 仅在目录缺失时以 `0700` 创建）。
- Admin Panel 密码只以 Argon2id hash 存储；Session Token 只存 SHA-256 摘要，Cookie 为 `HttpOnly` + `SameSite=Strict`。
- Admin Panel 没有匿名建号端点：首个管理员只能来自服务器 shell，即 `pairing create --web` 建出的无密码 `admin`，或离线的 `admin-account`。不要恢复网页 setup，否则先扫到新实例的人就能抢先占用它。匿名接口与登录页也不得透露实例是否已有账号，新实例和已用实例必须看起来一样。一次性码分 `client` / `web` 两种用途，两个领取端点都只认自己那种码，不得互相串用。
- 已配对 Agent 客户端的私钥只存在客户端 CLI（`client-key.pem`，0600），永不进入服务端、输出、参数或环境变量，也没有导出命令；每个请求用 Ed25519 签名，绑定 instance、method、target、body 摘要、时间戳与一次性 nonce，服务端用 WebCrypto 验证并持久化已用 nonce（重启后重放仍被拒）。配对码 `pwp_` 一次性、短期、默认 300 秒，数据库只存摘要；除 `/auth/*` 的登录交换（login、pairing、logout 与 passkey 登录）外，`POST /api/pairing/claim` 是唯一无需凭据的写端点，且 `/mcp` 仍只接受 Bearer key。
- 群聊记忆与成员回忆的读取工具只能按当前 `internalChatId` 返回本 Chat 的摘要、原文与成员消息；`read_group_messages` 只接受合法 message-id 闭区间并限制宽度与条数，`search_member_messages` 的成员 token 按当前 Host 解析且同样带内部 Chat ID，不跨 Chat、不按任意 chat id 解析；两者只为本 Chat 窗口内的媒体签发 `img_` 引用，且受单次调用上限约束。整理用的模型输出必须通过事件 Schema 与批次内 message-id 校验后才能落库。
- Admin 审计 API 全部只读；写入只允许 [admin-panel.md](agent-doc/admin-panel.md#api) 白名单中的控制端点，且都校验 `Origin`。过滤参数经白名单校验并使用绑定参数，禁止拼接 SQL。
- 宿主差异只允许出现在各 Host 自己的 adapter、`ingress/<host>-ingestion` 边缘与配置投影层内：core 不写 `'telegram'`/`'playground'`/`'discord'` 字面量分支，按 Host 特征表（`src/platform/host-profile.ts`）或穷举 switch 分支；按宿主原生 ID（`host_chat_id`/`host_sender_type`/`host_sender_id`）反查一律经 `src/store/host-scope.ts` 限定 Host（`message_no` 只在内部 `chat_id` 内唯一，按它查询必须同时带内部 Chat ID）；业务代码直接读 `config.telegram` 或 `config.discord`、在非边界文件 import `grammy` 或 Discord SDK 都会被边界测试拒绝。
