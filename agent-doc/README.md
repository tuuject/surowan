# Agent Documentation

本目录是 Surowan 项目的 agent 共享上下文，存放面向 AI agent 的项目知识。根目录 [`../AGENTS.md`](../AGENTS.md) 是统一入口；这里的文档按任务主题拆分，避免每次加载完整技术设计。

## 使用方式

1. 先读 [`../AGENTS.md`](../AGENTS.md) 的项目约束与「Where to Look」。
2. 根据任务只读取相关主题文档。
3. 以当前源码、迁移和配置 Schema 为最终事实；默认排除 `design/archived/`、`devlogs/`、`investigations/` 与 `research/`，读取条件见下节。
4. 行为或运维契约改变时，同步更新对应主题文档和本索引。

## 历史归档读取规则

`design/archived/` 收纳不活跃的设计文档，包括需求原文、设计记录、交付报告与未落地计划，仅供参考。默认不读取、不检索，也不作为当前行为、约束或待办的依据。

仅当用户明确指定参考其中某篇设计、按该设计实施，或要求追溯历史决策时，才按需读取。用户仅提出功能需求，不视为要求参考历史设计。文中的「请实现」「完成后」等执行指令不自动生效；实施前必须核对当前源码。该规则统一在父级入口维护，不在各篇历史文档重复声明。

`investigations/`（事故调查与离线评估）与 `research/`（技术调研）记录某次调查当时的证据、测量与建议，结论绑定当时的代码基线。它们同样默认不读取、不检索，也不作为当前行为、约束或待办的依据；仅在追溯对应事故、评估数据或调研结论，或用户明确指定时按需读取。文中的「建议」「待确认」不代表已实施或已决定。索引见[调查与研究报告索引](#调查与研究报告索引仅按明确请求读取)。

`design/` 顶层留给进行中的设计文档：参与对应实现任务时可以读取，但仍以当前源码为最终事实；落地或不活跃后移入 `archived/` 并更新下方索引。当前顶层：

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [20261106 MCP 精简入口实施计划](design/20261106%20MCP%20精简入口实施计划.md) | `/mcp` 精简为 4 个 dispatcher 工具、`/mcp/full` 保留逐路由工具（没有对应 PRD） | 未实施 |
| [20261121 SuroScript Code Mode 提示词与探针场景草稿](design/20261121%20SuroScript%20Code%20Mode%20提示词与探针场景草稿.md) | PRD `../doc/design/20261121-suroscript-code-mode.md` 待定项的提示词与探针草稿 | 讨论稿，未实施 |

## 设计文档的两个来源

| 目录 | 来源 | 用途 | 读写规则 |
| --- | --- | --- | --- |
| [`../doc/design/`](../doc/design/) | 用户逐条审核过的 PRD | 已确认的产品意图与决策 | 参与相关任务时读取；只在用户明确要求时修改 |
| `design/`（本目录下） | 未经用户审核的 AI 直出实施文档 | 向其他 agent 派发任务，事后作为 code review 参考 | 读取规则见上节；内容不代表用户已确认的决定 |

- 两者冲突时以 `doc/design/` 为准；实施文档中与 PRD 不一致的部分视为未经确认的推断。
- 两者都不描述当前行为：判断现状仍以源码、迁移和配置 Schema 为最终事实。
- 不要把实施文档当作用户已审核的内容引用；其中需要成为产品决策的部分，由用户审核后写入 `doc/design/` 的 PRD。

`devlogs/` 是逐次改动的开发日志（背景、变更、验证与提交 hash），内容冻结在写作时的提交，其中的路径、行号和行为描述不随源码更新。它同样默认不读取、不检索，也不作为当前行为依据；仅在追溯某次改动的动机、验证证据或对应提交时按需读取。不要为了跟上现状去改写旧日志。

## 快速入口

| 任务 | 文档 |
| --- | --- |
| 理解整体进程、模块和信任边界 | [architecture.md](architecture.md) |
| 修改 JSONC、Provider、Chat/Topic、Sticker Set 或 MCP | [configuration.md](configuration.md) |
| 修改 SQLite、迁移、保留、备份或审计 | [data-layer.md](data-layer.md) |
| 修改 Telegram 入库、调度、Context、Tool 或媒体 | [telegram-agent-flow.md](telegram-agent-flow.md) |
| 修改 Bot 命令、自助忽略与恢复 | [telegram-agent-flow.md](telegram-agent-flow.md#bot-commands)、[discord-host.md](discord-host.md#bot-命令)、[configuration.md](configuration.md#运行时配置热更新) |
| 修改 Discord 宿主：Gateway 连接与 token 热更新、入库与编号、`at_only`、slash 命令、发送与媒体 | [discord-host.md](discord-host.md)、[configuration.md](configuration.md#discord-段)、[data-layer.md](data-layer.md#discord-消息编号迁移-072) |
| 部署 Discord Bot（特权 intent、Interactions Endpoint URL、频道权限、双实例）与排障 | [operations.md](operations.md#discord-停用)、[verification.md](verification.md#真实-discord-验收) |
| 修改 Conversation Context、GC、热注入或引用 TTL | [telegram-agent-flow.md](telegram-agent-flow.md#context-生命周期) |
| 修改群聊记忆、sleeping 整理或按需回忆 | [telegram-agent-flow.md](telegram-agent-flow.md#群聊记忆sleeping)、[data-layer.md](data-layer.md#群聊记忆迁移-048054) |
| 实现/排查 Skills、`read`/`execute` 原语与内部能力注册表 | [telegram-agent-flow.md](telegram-agent-flow.md#skills-与受控能力调用) |
| 维护离线产品知识索引、烘焙 Skill 与事实约束 | [product-knowledge.md](product-knowledge.md) |
| 实现/排查 Alarm 与 Deferred Invocation | [telegram-agent-flow.md](telegram-agent-flow.md#alarm--deferred-invocation) |
| 修改辞典、群级术语、自动注入、导入导出与 Tool Model 融合 | [dictionary.md](dictionary.md) |
| 本地启动、安装媒体依赖、部署或排障 | [operations.md](operations.md) |
| 修改 Admin Panel 认证、审计 API 或前端 | [admin-panel.md](admin-panel.md) |
| 修改 MCP Server、API key 权限、MCP with Skills 或 `surowan-mcp` Skill | [admin-panel.md](admin-panel.md#mcp-server)、[admin-panel.md](admin-panel.md#程序化-api-密钥)、[MCP Skill](../skills/surowan-mcp/SKILL.md) |
| 修改 Providers 页模型健康检查、诊断审计或批量取消 | [admin-panel.md](admin-panel.md#models-页写端点)、[verification.md](verification.md#admin-panel-浏览器-e2e) |
| 修改 `surowan-utils` 面板命令、模型列表、临时模型重放或配套 Skill | [admin-panel.md](admin-panel.md#cli-与面板能力对齐)、[CLI 使用说明](../packages/cli/README.md)、[客户端 Skill](../skills/surowan-utils/SKILL.md) |
| 新增或修改 Coding Agent Skill、外部 Skill 清单与安装 | [operations.md](operations.md#coding-agent-skills) |
| 修改 pre-commit 文件 Token 上限、忽略清单或 git hook 安装 | [CONTRIBUTING.md](../CONTRIBUTING.md#提交检查pre-commit) |
| 决定该运行哪些验证 | [verification.md](verification.md) |
| 维护公开用户文档、首页、生成参考与静态构建 | [文档站维护](../apps/docs/README.md) |

## 历史资料索引（仅按明确请求读取）

以下索引仅供满足上述读取条件时定位资料；阶段状态不构成执行授权，也不能替代当前源码与主题文档。

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [20260815 设计方案](design/archived/20260815%20塑料碗%20Telegram%20Bot%20设计方案.md) | Phase 1 产品范围与验收 | 已实现 |
| [20260815 技术设计](design/archived/20260815%20塑料碗%20Telegram%20Bot%20技术设计.md) | 原始技术设计、安全边界与状态机 | 已实现，见 [architecture.md](architecture.md) |
| [20260819 记忆系统](design/archived/20260819%20记忆系统.md) | Conversation 级短期记忆与 TTL | 已被 20261030 Memo Pad Phase 1 取代；当前行为见 [data-layer.md](data-layer.md) 与 [telegram-agent-flow.md](telegram-agent-flow.md) |
| [20260823 睡眠系统](design/archived/20260823%20睡眠系统.md) | 预算耗尽后的 `zzz` 与全局睡眠 | 已实现，见 [telegram-agent-flow.md](telegram-agent-flow.md) |
| [20260828 闹钟系统](design/archived/20260828%20闹钟系统.md) | Alarm / Deferred Invocation | 已实现，见 [telegram-agent-flow.md](telegram-agent-flow.md) |
| [20260901 Bun 到 Node 迁移 Epic](design/archived/20260901%20Bun%20到%20Node%20迁移%20Epic.md) | 运行时迁移分阶段计划与决策记录 | 已完成（2026-09-18 全阶段收尾）；运行时与命令事实见 [operations.md](operations.md) |
| [20260903 Skills 机制设计计划](design/archived/20260903%20塑料碗%20Skills%20机制设计计划.md) | Skills 机制 | **Phase 1 已实现**（System Skills、`read`/`execute` 原语、内部能力迁入 execute），见 [telegram-agent-flow.md](telegram-agent-flow.md)；Phase 2（Admin Skills、容器脚本）未开始 |
| [20260911 定时活跃模式设计计划](design/archived/20260911%20定时活跃模式设计计划.md) | 活跃时段、触发关键词与注意力窗口 | 已实现，见 [configuration.md](configuration.md)、[telegram-agent-flow.md](telegram-agent-flow.md) |
| [20260913 连续 Context 与长活 Invocation 设计计划](design/archived/20260913%20连续%20Context%20与长活%20Invocation%20设计计划.md) | Conversation Context、checkpoint 丢弃式 GC、Invocation 内消息热注入 | 已实现，见 [telegram-agent-flow.md](telegram-agent-flow.md#context-生命周期)、[configuration.md](configuration.md)、[data-layer.md](data-layer.md) |
| [20260918 内置 Agent 插件化计划与结论](design/archived/20260918%20内置能力插件化计划与结论.md) | 区分 IM 接入与 Agent 两条插件渠道；仅计划 Agent 插件的 ESM / definePlugin、三个 Epic、存储与固定前端边界 | 部分已实现：Epic 1（`web_fetch`）与 Epic 3（alarm）已落地，之后 `image` 与 `dictionary` 也以内置插件落地并引入 `contextInjectors` 注入钩子，见 [telegram-agent-flow.md](telegram-agent-flow.md#skills-与受控能力调用)；Epic 2（memory）未开始；`setup(host)` 实例形态与功能开关未引入。IM 接入插件仅为远期方向，暂不做用户插件平台、独立 migration 或前端插件机制 |
| [20260918 运行时配置热更新调研与设计方案](design/archived/20260918%20运行时配置热更新调研与设计方案.md) | 热更新目标语义、invocation 快照边界、热更新白名单与 Phase 0/1 划分 | 已实现，见 [configuration.md](configuration.md#运行时配置热更新)；过程文档见 [Phase 0 交付报告](design/archived/20260919%20配置热更新%20Phase%200%20交付报告.md)、[Phase 0 交接说明](design/archived/20260919%20配置热更新%20Phase%200%20交接说明.md)、[Phase 1 交付报告](design/archived/20260919%20配置热更新%20Phase%201%20交付报告.md)、[Phase 1 交接说明](design/archived/20260919%20配置热更新%20Phase%201%20交接说明.md) |
| [20260920 Admin 模型管理器设计计划](design/archived/20260920%20Admin%20模型管理器设计计划.md) | Admin「模型服务」页：屏蔽 Pi 模型目录改由配置 `models[]` 启用、元数据来源、compat 高级设置、SecretRef 只写不读 | 已实现（见 [交付报告](design/archived/20260920%20Admin%20模型管理器交付报告.md)、[admin-panel.md](admin-panel.md)）；「改完要重启」部分由下一行取代 |
| [20260921 Models 页全量热切换设计计划](design/archived/20260921%20Models%20页全量热切换设计计划.md) | Models 页全部操作热切换：模型注册表进入配置快照、每个 Invocation 钉住模型与 Provider 连接 | 已实现（2026-09-21），见 [交付报告](design/archived/20260921%20Models%20页全量热切换交付报告.md)、[configuration.md](configuration.md#运行时配置热更新)、[admin-panel.md](admin-panel.md) |
| [20260927 动图分析设计](design/archived/20260927%20动图分析设计.md) | GIF / Telegram MP4 animation、每张最多 12 帧 storyboard、按时间补帧、观察缓存与现有媒体链路接入 | 初步认可方向，未实施；补帧总量、轮数、资源预算和时间/缓存策略待定 |
| [20260928 Core 与 Telegram Adapter 分离 Epic](design/archived/20260928%20Plaswan%20Core%20与%20Telegram%20Adapter%20分离%20Epic.md) | 保持 Telegram Bot 定位，分离 Harness 与 Host 的工具、输入、授权、调度、存储及 Admin 后端边界；前端保持 Telegram 一体化 | 已实现（主体经 20261014 宿主解耦与 [20261117 多 IM Host 铺路](design/archived/20261117%20多%20IM%20Host%20铺路实施计划.md) 陆续落地，见 [architecture.md](architecture.md)）；「不实施其他 IM Adapter」的结论已被 20261204 Discord Host Phase 1 取代 |
| [20261001 sos_pro 专家求助设计计划](design/archived/20261001%20sos_pro%20专家求助设计计划.md) | 便宜模型经直接暴露的 `sos_pro` 工具向强模型求助：插件形态与插件依赖、长程任务与回执、只管专家的每日金额预算、自动 @ 提问者 | Phase 1 范围与决定已确认，未实施；超时、Token 与金额上限等为暂定值，上线后调整；「仅在用户明确要求时」一态留待以后 |
| [20261002 生图核心迁移与系统插件 Phase 1 设计计划](design/archived/20261002%20生图核心迁移与系统插件%20Phase%201%20设计计划.md) | 提取独立生图核心为内置插件；Admin 工作台、生图审计、资产管理沿用原交互并适配宿主组件；供应商配置热加载与图片交付 | Phase 1 已实现：M1–M6（核心包、主库与装配、热加载、插件交付、Admin 三页、集成交付）均已落地，见 [configuration.md](configuration.md#image-生成)、[telegram-agent-flow.md](telegram-agent-flow.md)、[admin-panel.md](admin-panel.md) |
| [20261010 辞典系统](design/archived/20261010%20辞典系统.md) | 辞典产品需求原文（未经 `doc/design/` 审核流程）：全局/群组词条、精确匹配与自动注入、冲突检测与 AI 辅助融合、导入导出、Tool Model | 已实现，见 [dictionary.md](dictionary.md) |
| [20261014 宿主解耦与 Local Monolith Adapter 设计](design/archived/20261014%20宿主解耦与%20Local%20Monolith%20Adapter%20设计.md) | 先分离共享业务与部署宿主，落地保持现有单机行为的 Local Monolith Adapter；以进程内 WebAssembly 取代 FFmpeg/python-lottie/Sharp；记录后续 Workers/DO/Containers/Media Worker 分工、全局媒体状态归属与验收边界 | 部分已实现：M1/M2 宿主解耦与 Local Monolith Adapter 已落地，见 [architecture.md](architecture.md#runtime-与宿主边界)；媒体去原生化（须先完成 Lottie/VP9 wasm spike）、Cloudflare 原型与分布式恢复机制未实施 |
| [20261014 辞典插件化设计计划](design/archived/20261014%20辞典插件化设计计划.md) | 辞典迁入内置插件，新增通用按批 Context 注入钩子；对模型、Admin API、配置与数据库的外部可见行为不变 | 已实现，见 [dictionary.md](dictionary.md) |
| [20261016 Bot Playground Epic 与实施交接](design/archived/20261016%20Bot%20Playground%20Epic%20与实施交接.md)（配套 [架构方案](design/archived/20261016%20Bot%20Playground%20架构方案.md)、[调查报告](design/archived/20261016%20Bot%20Playground%20调查报告.md)） | 虚拟群聊 Playground 与最小 IM Host 抽象：现状调查、A/B/C 方案比较、Hold/Release 语义、T00–T12 任务拆分与验收矩阵 | P0（T00–T12）已实现，见 [admin-panel.md](admin-panel.md#playground-页端点)、[data-layer.md](data-layer.md#虚拟房间rooms--room_participants)；P1（E01–E05）与 P2（X01–X03）未开始；人工验收中的真实 Provider 隔离试跑与真实 Telegram 回归未执行 |
| [20261021 文件 Token 上限拆分交接](design/archived/20261021%20文件%20Token%20上限拆分交接.md) | pre-commit 5,000 token 上限落地后，把超限文件分批拆小的交接与 review 单元 | 已完成；规则见 [CONTRIBUTING.md](../CONTRIBUTING.md#提交检查pre-commit) |
| [20261024 Telegram 配置可选实施交接](design/archived/20261024%20Telegram%20配置可选实施交接.md)（交付报告 [U1](design/archived/20261024%20Telegram%20配置可选%20U1%20交付报告.md)、[U2](design/archived/20261024%20Telegram%20配置可选%20U2%20交付报告.md)、[U3](design/archived/20261024%20Telegram%20配置可选%20U3%20交付报告.md)、[U4](design/archived/20261024%20Telegram%20配置可选%20U4%20交付报告.md)、[U5](design/archived/20261024%20Telegram%20配置可选%20U5%20交付报告.md)、[U6](design/archived/20261024%20Telegram%20配置可选%20U6%20交付报告.md)、[U7](design/archived/20261024%20Telegram%20配置可选%20U7%20交付报告.md)、[U8](design/archived/20261024%20Telegram%20配置可选%20U8%20交付报告.md)） | `telegram` 段可选、`admin` 段必填、Telegram 连接管理器、运行时补拉、面板 Telegram 设置页、`admin-account` 命令与 Doctor 三态 | 已实现；PRD 为 `../doc/design/done/20261024-make-telegram-config-optional.md`；当前行为见 [operations.md](operations.md#telegram-停用)、[configuration.md](configuration.md) |
| [20261025 Model Nickname 实施计划](design/archived/20261025%20Model%20Nickname%20实施计划.md) | 模型条目的可选 `nickname`、`/status` `/model` `/effort` 展示收敛与 `{{agent.nickname}}` 模板变量 | 已实现，见 [configuration.md](configuration.md)、[telegram-agent-flow.md](telegram-agent-flow.md#bot-commands) |
| [20261030 记忆系统 Phase 1 实施计划](design/archived/20261030%20记忆系统%20Phase%201%20实施计划.md) | Memo Pad：按 Chat 隔离、Topic 共用，summary/detail、可选期限、短期注入、Blob 与 `pwblob://`、Admin CRUD | 已实现；PRD 为 `../doc/design/done/20261030-memory-system-phase-1.md`；当前行为见 [data-layer.md](data-layer.md#memo-pad迁移-046--047) |
| [20261106 Public Release 文档重组调研与规划](design/archived/20261106%20Public%20Release%20文档重组调研与规划.md)（实施契约见 [20261123 实施拆分](design/archived/20261123%20Public%20Release%20文档重组实施拆分.md)） | 公开文档「指南 / 配置文件参考 / 开发者参考」三类目录、中英双语、参考自动生成与 Playwright 双语截图 | 已实施；当前维护约定见 [文档站维护](../apps/docs/README.md) |
| [20261112 Decisions 入场闸门实施计划](design/archived/20261112%20Decisions%20入场闸门实施计划.md) | Bucket 到期、创建或 attach Invocation 前用决策模型筛选批次：`enforce`/`shadow`、豁免路径、决策审计与面板表单 | 已实现，见 [telegram-agent-flow.md](telegram-agent-flow.md#入场闸门decisions)、[configuration.md](configuration.md#入场闸门decision_gate)；离线评估见下方调查与研究报告索引 |
| [20261113 循环闹钟实施计划](design/archived/20261113%20循环闹钟实施计划.md) | 管理员在面板定义的 cron 闹钟物化为长程任务，提示词以可信 `<admin_scheduled_task>` 块注入 | 已实现；PRD 为 `../doc/design/done/20261113-recurring-alarm.md`；当前行为见 [telegram-agent-flow.md](telegram-agent-flow.md#循环闹钟)、[data-layer.md](data-layer.md#循环闹钟迁移-056) |
| [20261116 Keychain 实施计划](design/archived/20261116%20Keychain%20实施计划.md) | key jar 升级为 keychain：稳定条目名、多处共用、原地轮换、面板 keychain 管理 | 已实现；PRD 为 `../doc/design/done/20261116-keychain.md`；当前行为见 [configuration.md](configuration.md#secretref) |
| [20261117 多 IM Host 铺路实施计划](design/archived/20261117%20多%20IM%20Host%20铺路实施计划.md) | 以 `HostKind` 为轴铺路多 IM Host：严格身份解析与 bigint Topic、宿主中立存储（迁移 `064`）、Host 特征表、配置投影、入站契约（MessageCues / raw fragment reader / 中立 intake）与三条边界测试 | 已实现（IMH-01..06，当前行为见 [architecture.md](architecture.md#新增一个-host-的固定清单)、[data-layer.md](data-layer.md)）；计划中「推迟到 Discord 接入时」一节列出的第三 Host 适配项（`discord` 配置段、发送 Schema 与 Prompt 措辞模板化、Admin `message_thread_id` 字符串化、REST 补偿拉取等）随 [20261204 Discord Host Phase 1](design/archived/20261204%20Discord%20Host%20Phase%201%20实施计划.md) 落地；真实 Telegram 验收未执行，待用户进行 |
| [20261204 Discord Host Phase 1 实施计划](design/archived/20261204%20Discord%20Host%20Phase%201%20实施计划.md) | 新增第三个 `HostKind` Discord：每 Chat 连续消息序号、`at_only`、slash command、全部插件与群聊记忆（没有对应 PRD） | Phase 1 已实现（当前行为见 [discord-host.md](discord-host.md)）；真实 Discord 环境验收待做，见 [verification.md](verification.md#真实-discord-验收) |

## 调查与研究报告索引（仅按明确请求读取）

读取条件见[历史归档读取规则](#历史归档读取规则)。报告里的结论绑定各自正文标注的代码基线，判断现状仍以源码为准。

| 报告 | 内容 |
| --- | --- |
| [2026-11-04 send 缺少 text](investigations/2026-11-04-send-missing-text.md) | 生产环境 `send` / `send_reply` 缺少 `text` 参数的调查 |
| [2026-11-09 原生多模态输入](investigations/2026-11-09-native-multimodal-input.md) | 原生多模态文件输入调研；实施建议当时待产品确认 |
| [2026-11-11 Decisions API 入场闸门离线评估](investigations/2026-11-11-decisions-api-gate-eval.md) | 入场闸门决策模型的评估方法、生产数据与结论，供 20261112 实施计划引用 |
| [2026-11-12 群聊记忆积压](investigations/2026-11-12-group-memory-backlog.md) | 群聊记忆整理积压事故的调查与止血 |
| [2026-11-28 生图上限误报与跨日续作失败](investigations/2026-11-28-image-cap-and-cross-day-recall.md) | 生图在途上限误报与跨日续作失败的事故调查 |
| [2026-11-30 产品演进复盘](investigations/2026-11-30-product-evolution-retrospective.md)（证据在同名 `-evidence/` 目录） | 以真实使用场景为中心的产品演进复盘，不含重构建议 |
| [20261018 Admin 配置覆盖](research/20261018-admin-config-coverage.md) | Admin Panel 配置覆盖与补齐方案；文中「建议」当时未实现 |
| [20261102 Invocation #8064 generation loop](research/20261102-invocation-8064-generation-loop.md) | 生成循环调查与第一版防重复熔断方案 |
| [im-gif](research/im-gif/README.md) | IM 表情 GIF 的时长、帧数测量与抽帧建议（含测量脚本与数据），不是已实施的功能 |
| [mcp-images](research/mcp-images/README.md) | MCP 原生图片支持的实现边界与验证记录（含截图与扫描数据） |

## 文档边界

- `AGENTS.md`：稳定入口、仓库规则、命令和主题目录。
- `apps/docs/content/`：面向用户的公开任务指南，不复制本目录或历史设计；行为、配置和运维变化时，同步对应用户指南、示例和离线检查，维护约定见 [文档站维护](../apps/docs/README.md)。
- 本目录正文：保留源码难以表达的决策理由、跨模块契约、例外与故障处理；完整注册表、表结构和依赖版本链接到源码，不维护数量或本地运行状态的副本。
- 工具调用契约集中在 [telegram-agent-flow.md](telegram-agent-flow.md#skills-与受控能力调用)，架构页只解释分层与信任边界；逐文件清单只在 `AGENTS.md` 的 Project Structure 维护。
- Bucket 节拍、参与闸门与 `/ask`、主动回复抽样、入场闸门、自动 typing、system prompt 稳定段/注入段拆分等跨模块行为只在 [telegram-agent-flow.md](telegram-agent-flow.md) 维护；[configuration.md](configuration.md) 只写字段语义、覆盖关系与 `check-config` 校验，行为细节用小节链接指过去。
- Bot 命令目录、管理员档位与被忽略成员可用的命令以 `src/orchestration/bot-commands/catalog.ts` 的 `BOT_COMMAND_CATALOG` 为准；文档只举例，不手抄完整清单。
- Admin 写端点白名单只在 [admin-panel.md](admin-panel.md#api) 维护，`AGENTS.md` 的相关约束链接到该表而不复述清单。其余路由全集与权限以 `packages/admin-surface` 的 spec 和 `src/ingress/admin/index.ts` 的分发为准，admin-panel.md 只写契约与例外。界面版式、尺寸与配色不写进本目录，靠截图与人工走查确认。
- 主题页不记录一次性测量、探针结果或阶段计划：结果写进 devlog，未落地的计划写进设计文档。
- [operations.md](operations.md) 负责运行步骤、前置条件与排障；[verification.md](verification.md) 负责验证范围和通过标准。必要命令可以就地保留，其余重复内容用小节链接连接。Doctor 探针清单只在 [verification.md](verification.md#doctor) 维护；测试索引（按改动范围的命令与契约表）也归 verification.md：行键与命令用目录或前缀过滤，新增测试文件时更新对应行的契约。
- `../doc/design/`：用户审核过的 PRD，不属于本目录；与本目录 `design/` 的区别见[设计文档的两个来源](#设计文档的两个来源)。
- `design/`：顶层只放进行中的实施文档，并列在[历史归档读取规则](#历史归档读取规则)末尾的表里；落地或不活跃后移入 `archived/`，在[历史资料索引](#历史资料索引仅按明确请求读取)登记状态。主题页不直接链接历史设计，需要时指向该索引。
- `design/archived/`：不活跃设计资料，统一遵循上面的读取规则；不在各篇维护现状免责声明。
- `investigations/`、`research/`：时点调查与调研报告，读取规则同上，新增报告时在[调查与研究报告索引](#调查与研究报告索引仅按明确请求读取)登记。
- `devlogs/`：逐次改动的冻结记录，读取规则同上节；新日志按 write-devlog 流程追加，不回改旧日志。
- 测试：可执行行为契约；文档与测试冲突时，先核对源码和最近迁移，再修正文档或实现。
