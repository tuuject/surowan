# Surowan 架构

## 进程组成

Surowan 当前由 Local Monolith Adapter 运行成单进程 Node.js 服务。`src/adapters/local-monolith/runtime/index.ts` 是组合根，只编排启动与关闭各阶段；组件实际在 `runtime/serve.ts`、`serve-run.ts` 与 `serve-run-admin.ts` 中构造。下图只列主要组件，共享服务的完整清单以 `runtime/serve.ts` 的 `ServeServices` 为准（例如图中没有的 `SleepingService`、`RecurringAlarmService` 与 Playground 宿主的 `PlaygroundIngress`/`PlaygroundStore`）：

```text
Config + SecretStore
        │
        ├─ ServeLock + SqliteStore
        ├─ grammY Bot / Telegram API
        ├─ Discord REST + Gateway（@discordjs/rest、@discordjs/ws，连接管理器持有）
        ├─ Pi AI Model Registry（随配置快照发布）
        ├─ TelegramIngestion / DiscordIngestion
        ├─ MediaService ── FFmpeg / FFprobe / python-lottie / Sharp
        ├─ StickerService
        ├─ McpManager
        ├─ AgentRuntime
        ├─ BucketScheduler
        ├─ BotCommandService / AgentModelSwitcher / ConfigReloader
        ├─ AdminServer（仅 admin.enabled = true；内含 MCP Server `/mcp`）
        ├─ LongTaskService（long_tasks / task_receipts）
        ├─ WarningService（warnings 事件警告；常态警告由 active 配置与连接状态即时推导）
        ├─ 内置 Plugin（web-search 及其服务商插件、web-fetch、image、alarm、dictionary）
        └─ ImageService（packages/image-service 核心；单 Worker 图片生成，原文件存 <data_dir>/images）
```

启动顺序有语义：先加载并校验配置与权限，再取得单实例锁、迁移数据库、装配 Runtime 与宿主；Telegram 与 Discord 的连接各由自己的连接管理器在 Runtime 就绪后并行启动（只等各自第一次尝试落定），停用、网络异常或配置异常都只更新连接状态，不阻止进程继续启动；Telegram 连接成功时同步 Sticker Set、排空 pending updates 并按 Conversation 创建 startup catch-up Invocation，Discord 没有追赶路径（Gateway 不重放历史）。最后依次启动 MCP Client、Scheduler、群聊记忆的 sleeping worker 与 Admin Panel（同一 AdminServer 同时承载 `/api` 与 `/mcp`），然后等待关闭信号。启动时加载的配置是 active 配置的起点：运行期只有白名单字段可以被 `ConfigReloader` 应用到当前进程，其余字段仍要重启，见 [配置：运行时配置热更新](configuration.md#运行时配置热更新)。关闭顺序同样有语义（例如 Image worker 必须在数据库连接关闭之前落地中断标记），最后关闭数据库并释放锁；逐步顺序与等待预算见 [运行与运维：启动与停止](operations.md#启动与停止)。

## Runtime 与宿主边界

`src/orchestration/runtime.ts` 的 `createCoreRuntime` 接收已经准备好的业务 Store、运行时配置、模型与工具工厂、SecretStore、只读 SystemResources 与一份「本进程能承载的宿主」映射（`hosts`：每个已绑定宿主一个 `ImHost`），统一创建 ConversationRuntime、AgentRuntime、LongTaskService 与 BucketScheduler。装配本身不读取配置或资源目录，不启动 Scheduler，也不取得进程锁；初始化、启动、停止和释放依赖由宿主负责。调度和执行只有这一套实现，没有第二套 Bucket/Invocation 状态机。——映射里的键同时也是 Scheduler 的处理范围：它只 recover/due/launch/skip 这些宿主的 Invocation、Bucket 与回执，其它宿主的工作保持原样。`serve` 每个进程都同时绑定 telegram、playground 与 discord 三个宿主；某个连接型宿主（Telegram 或 Discord）停用、网络异常或配置异常时 Scheduler 只放行其余已就绪宿主的工作，它的 Invocation、Bucket 与回执不 launch、不 claim、不跳过（`runtime/serve.ts` 的 `isHostReady` 按宿主分派，Discord 看 `DiscordReadiness`）。唯一例外是 Scheduler 启动时的一次崩溃恢复：它按静态宿主范围收掉上个进程留下的 running/queued 工作（`process_restart`/`recovery_age`），否则死进程的 running 行会永远堵住该 Chat（见 [operations.md](operations.md#telegram-停用)）。`ImHost` 按 Conversation 的 `host_kind` 选择，缺项时投递明确失败而不是落到另一个平台上。

- `src/store/store.ts` 的 `BusinessStore` 只暴露 ORM 与 IMMEDIATE transaction；业务查询与审计 helper 留在共享层。SQLite 打开、PRAGMA、迁移、备份、checkpoint/close 与 ServeLock 位于 `adapters/local-monolith/database.ts`。
- `platform/config/index.ts` 保留配置类型，Schema、默认值解析与纯校验在 `platform/config/schema*.ts`、`platform/config/resolve.ts`、`platform/config/semantics.ts`、`platform/config/validate.ts`；`platform/runtime-config.ts` 管理源无关的快照发布。JSONC、权限、相对路径、Prompt 文件读取和配置写回/热重载归 `adapters/local-monolith/config/`。Bot 命令与 Admin Panel 只依赖 `platform/config/write.ts` 的契约（`BotCommandConfigWriter`、`ConfigController`、`ConfigEdit`/`secretEdit`），由 adapter 的 `ConfigReloader` 实现并在装配时注入；业务模块不导入 `adapters/local-monolith`，例外仅限宿主侧入口（`cli.ts`、`doctor/`、`tui/`、离线 `admin-account` 的 `ingress/admin/account.ts`、`pairing`/`clients` 服务端 CLI 的 `ingress/admin/clients/cli.ts`）。
- `platform/system-resources.ts` 定义只读资源契约和 URI 解析；目录扫描、Skill frontmatter 校验和文件读取由 `adapters/local-monolith/system-resources.ts` 的 FileSystemResources 承担。AgentRuntime 和 ReplayRunner 必须显式接收资源，不隐式扫描目录。
- `platform/recurring-schedule.ts` 定义循环闹钟的 cron 方言白名单、上限与 `RecurringScheduleEngine` 契约（纯函数，无 IO）；`adapters/local-monolith/recurring-schedule.ts` 用 croner 实现它，是全仓唯一引用 `croner` 的文件（`test/recurring-alarms/schedule.test.ts` 断言这一点），在 `runtime/serve.ts` 装配时注入 `RecurringAlarmService`。唤醒只依赖持久化的 `recurring_alarms.next_fire_at`，不依赖引擎：本地由 Scheduler 循环读它，换成别的宿主（例如 Cloudflare Durable Object alarm）时可以直接用同一列定时，只需另写一个引擎实现。方言在 platform 层固定，换引擎算出的时间不变。

IM Host 身份与能力按下面几层解耦，全部以 `HostKind` 为轴。`src/platform/im-host/identity.ts` 的 `HOST_KINDS` 元组是唯一事实源（当前 `['telegram', 'playground', 'discord']`，`HostKind` union 由它派生）；`parseHostKind` 严格拒绝未知的存储值——存储比二进制活得久，未知 `host_kind` 必须报错而不是被折叠成别的宿主；批量过滤改用不抛错的 `isHostKind`，一行坏数据不堵住整批。`ImConversationRef.topicId` 是 `bigint | null`，`conversationKey` 原样保留精度；Telegram 线协议转换只发生在 `src/adapters/local-monolith/telegram/grammy-transport.ts`，超出安全整数的 topic ID 以 `UnsafeTopicIdError` 拒绝（`telegram_topic_id_unsafe`）。

- **特征表**：`src/platform/host-profile.ts` 的 `PROFILES` 是 `Record<HostKind, HostExecutionProfile>`，每个 Host 一条：能力开关（`mediaRead`/`stickers`/`mcp`/`sleep`/`budgetScope`/`budgetBypass`/`hiddenSkills`），形态 trait（`chatSource` 文件配置 Chat 还是运行时房间、`intake` Bucket 收集还是房间放行、`deliveryRecord` 线上 ID 还是房间序号、`mediaSource` 下载还是本地资产、`connection` 有无进程连接注册）与 `snapshotFormat`/`wording`（模型可见的 Host 措辞）。core 只读 trait（`hostExecutionProfile(kind)`）或用 `hostsWhere(predicate)` 按特征取 Host 集合；需要按 Host 分支时写穷举 `switch`，default 走 `unreachableHostKind`，不写 `'telegram'` 字面量比较。`policyScopeChatId` 按 `chatSource` 把策略作用域的 Chat ID 解析成宿主原生 ID 或内部 ID：config Host 缺原生 ID 视为存储 bug 直接抛错，绝不拿内部 ID 顶替。Telegram 拿满调色板（config chat、bucket、wire、download、registry、sleep/MCP 全开）；Playground 刻意收窄（room、release、sequence、local_asset、无连接、无 sleep/MCP、隐藏 alarms/dictionary/sticker-search、自己的快照格式与措辞）；Discord 与 Telegram 同属 config/bucket/download/registry 形态，逐项取值而不继承：`deliveryRecord: 'sequence'`（发送结果报告边缘分配的频道序号）、独立的 `budgetScope: 'discord'`、无贴纸并隐藏 `sticker-search`、`botSenderMarker`（Discord 自己说谁是 Bot）、`sendSurface: 'plain'`、`replay: false`、取 int64 上限的 `parseMemberToken`、自己的快照格式 `plasticwan.invocation-snapshot.discord.v1` 与措辞，细节见 [discord-host.md](discord-host.md)。
- **配置投影**：`config.jsonc` 的 `telegram` 与 `discord` 段是两个独立的段，core 都不直接读；一切读取经 `src/platform/config/projection.ts` 的访问器：`configuredChats`/`allConfiguredChats`/`mapConfiguredChats` 枚举与改写文件 Chat 条目，`hostIntakeSettings` 给出该 Host 的 intake 设置（`chatSource: 'room'` 的 Host 拿到中立缺省，不继承别的 Host 的值），`resolveChatConfig` 以 `ChatConfigRef`（`{ hostKind, hostChatId }`）解析文件条目（Telegram 分支保留 `chat_migrations` 别名），`storedChatsForConfig` 反查条目覆盖的已入库行。上下文分开携带 `internalChatId`（`chats.id`）与 `hostChatId`（宿主原生 ID），房间没有后者。
- **入库契约**：`src/ingress/telegram-ingestion/` 是 Telegram 自己的边缘——Update 去重、allowlist/Topic、`chat_migrations`、命令解析、ignored user、cues 抽取与归一化——把每条消息变成 `src/ingress/intake/` 的 `InboundMessage` 交给 `InboundIntake`；中立路径负责 sender/conversation/message/revision/media 写入、eligibleHuman 判定、参与闸门与 Bucket 追加，一个 Update 在一条同步事务内完成（intake 嵌进边缘事务做 savepoint）。参与闸门与快照回放不碰 transport 类型：cues 走 `platform/im-host/cues.ts` 的 `MessageCues`（mentionsBot/repliesToBot/asksBot/texts），已存 revision 的 raw fragment 走 `platform/raw-fragments.ts` 按 `host_kind` 分派的 `RAW_FRAGMENT_READERS`（实时路径保留原始 isAsk 语义，存储路径额外要求 revision 1 无 `edit_date`，见 [telegram-agent-flow.md](telegram-agent-flow.md)）。启动与运行中追赶在 `telegram-ingestion/catch-up/`，属于 Telegram 自己的 getUpdates 补偿；`grammy` 类型同样只出现在 Telegram adapter、这个边缘与 doctor 里。Discord 的边缘是 `src/ingress/discord-ingestion/`（频道 allowlist 与类型过滤、每 Chat 连续序号、归一化、命令边缘），产出同一个 `InboundMessage`；它的 raw fragment reader 是 `RAW_FRAGMENT_READERS.discord`，Discord SDK（`@discordjs/*`、`discord-api-types`）同样只出现在它自己的 adapter 与这个边缘。
- **投递策略**：`resolveConversationPolicy`（`platform/im-host/policy.ts`）按 Host 返回 delivery/activity/sendRate/senderRef 的固定策略；`platform/warning-catalog.ts` 按 `connection` trait 给 `registry` Host 生成连接警告码。

四条边界测试把「IM 只有 Telegram」这个假设钉在边界外；allowlist 以测试文件本身为准（每条带理由，且断言条目必须指向真实路径），本页不抄清单：

- `test/im/host-literals.test.ts`：core 不得出现 `'telegram'`/`'playground'`/`'discord'` 字面量分支或 `host_kind = '…'` SQL 字面量；豁免只有 `hosts: [...]` 插件挂载声明与 allowlist 内的边界文件（Host 自己的 adapter/ingestion、特征表、投影层、Admin 产品面等）。
- `test/config/host-projection-boundary.test.ts`：core 不得直接读 `config.telegram` 或 `config.discord`（点访问、方括号、`RawConfig['…']` 索引类型都算）；`services.telegram`/`services.discord`/`assembly.*` 是宿主服务注册表字段，不是配置读。
- `test/im/transport-imports.test.ts`：`grammy` 只能被 `adapters/local-monolith/telegram/`、`ingress/telegram-ingestion/` 与 `doctor/index.ts` import。
- `test/im/discord-sdk-imports.test.ts`：`@discordjs/*`、`discord-api-types` 与 `discord.js` 只能被 `adapters/local-monolith/discord/` 与 `ingress/discord-ingestion/` import（doctor 经 `discord/probe.ts` 间接使用，不直接 import）。

### 新增一个 Host 的固定清单

`HostKind` 当前有 `telegram`、`playground` 与 `discord` 三个值；Discord 是按这份清单接入的第一个新 Host，它的落地细节与每一项的实际选择见 [discord-host.md](discord-host.md)。接入下一个新的 Host 时按下面的固定清单走。只有一部分由类型系统（`Record<HostKind, …>`、`never` 分派或不留 default 的穷举 `switch`）强制，漏了 `pnpm run check` 就失败：第 1 项 `HOST_KINDS` 是源头，第 2、4–7 项，第 3 项 `projection.ts` 与 `resolveBucketTiming` 的分支，第 8 项按 trait 的分派，第 9 项 `runtime/serve.ts` 里 `isHostReady` 的 switch。其余靠人工核对：第 3 项的配置 Schema 段；第 8 项的 `downloaders` 与第 9 项的 `hosts` map 都是 `Partial<Record<HostKind, …>>`，`runtime/serve.ts` 的 `servedHosts` 是手写数组，漏注册只会在运行期报错（`hostFor` 的 `no "<kind>" host is bound to this process`，或 `createCoreRuntime` 发现 `LongTaskService` 与 `hosts` 的宿主集合不一致）；第 10–13 项没有自动检查，现有边界测试只匹配 `telegram`/`playground`/`discord` 字面量，加入下一个 Host 时要把它的字面量与 SDK 一并加进这些测试，否则它们发现不了新 Host 的遗漏。

1. `src/platform/im-host/identity.ts`：`HOST_KINDS` 加元组成员；`wireChatId` 的分派加一条 case（决定投递时往线上写宿主原生 ID 还是内部 chat id）。
2. `src/platform/host-profile.ts`：`PROFILES` 加一条 `HostExecutionProfile`（chatSource、intake、deliveryRecord、mediaSource、connection、mediaRead、stickers、mcp、sleep、budgetScope、budgetBypass、hiddenSkills、snapshotFormat、wording 逐项给出，不继承别的 Host 的值）。
3. `src/platform/config/`：Schema 与 RawConfig 增加该 Host 的配置段；`projection.ts` 的 `configuredChats`/`allConfiguredChats`/`mapConfiguredChats`、`hostIntakeSettings`、`resolveChatConfig`、`storedChatsForConfig` 与 `resolve.ts` 的 `resolveBucketTiming` 各加一条 Host 分支（`chatSource: 'room'` 的 Host 照 room 分支返回，不需要文件段）。
4. `src/platform/im-host/policy.ts`：`resolveConversationPolicy` 加一条 case，给出该 Host 的 delivery/activity/sendRate/senderRef 策略。
5. `src/platform/raw-fragments.ts`：`RAW_FRAGMENT_READERS` 加一条 reader（从已存 revision 的 raw fragment 读 cues 与正文）。
6. `src/platform/warning-catalog.ts`：`connectionWarnings` 记录填一行——`connection: 'registry'` 的 Host 需要自己的 network/config 警告码，`none` 填 `null`。
7. `src/context/builder/render.ts` 与 `src/context/builder/schema.ts`：history 行渲染与快照校验的穷举 switch 各加一条 case；新 Host 用自己的 `snapshotFormat` 与 wording，不改既有 Host 的冻结快照键与文案。
8. `src/capabilities/media/`：`mediaSource: 'download'` 的 Host 由组合根在 `downloaders` map 注册该 Host 的 `MediaDownloader`；`image-input.ts`/`original-file.ts` 按 trait 穷举分派，trait 取新值时才加 case。
9. `src/adapters/local-monolith/`：新建 `<host>/` adapter（transport、连接生命周期、`ImHost`/`ImMemberProfiles` 实现），在 `runtime/serve.ts` 的 per-host switch 与 AgentRuntime 的 `hosts` map 注册；连接型 Host 同时接入连接注册表的就绪汇报。
10. `src/ingress/<host>-ingestion/`：该 Host 自己的入库边缘（allowlist、迁移、命令等 Host 专属工作），产出 `InboundMessage` 交给 `src/ingress/intake/`；`intake` 不是 `bucket` 时的补偿语义按该 Host 的拉取能力另定。
11. `src/plugins/`：逐插件评估 `hosts: [...]` 挂载声明是否加入新 Host（不加即对它隐藏），并核对 `hiddenSkills`。
12. 边界测试：`test/im/host-literals.test.ts` 与 `test/config/host-projection-boundary.test.ts` 的 allowlist 只收新 Host 自己的 adapter/ingress/config 边界目录，其余照拦；新 Host 引入自己的 SDK 时，仿 `test/im/transport-imports.test.ts` 立一条 import 边界；identity/policy/intake/快照各补宿主契约测试。
13. 冻结面不动：Admin HTTP 字段名（`telegram_chat_id`、`telegram_message_id`、`room_seq`、详情里的 `telegram_sends[]`）、既有 `snapshotFormat` 字符串与模型可见 wording 是各 Host 自己的契约，新 Host 写新的，不复用、不改名。

宿主解耦只做到本地单体所需的边界：Admin/CLI 是本地文件型入口，ORM 使用同步 SQLite，媒体、SecretStore、MCP 与图片执行没有全面换成远端端口；不提供多实例协调、远端 gateway 或租户隔离。

## 主数据流

```text
Telegram Update
  │
  ▼
TelegramIngestion（Telegram 边缘，src/ingress/telegram-ingestion/）
  ├─ Update 去重、allowlist / Topic / bot-message 校验
  ├─ Chat 迁移归一化、命令与 ignored user 处理、cues 抽取
  └─ 归一化成 InboundMessage
        │
        ▼
InboundIntake（宿主中立入库，src/ingress/intake/，同一事务）
  ├─ Sender / Conversation / Message + Revision + Media 持久化
  ├─ eligibleHuman 判定、参与闸门
  └─ 收集进配置长度的 Bucket
        │
        ▼
BucketScheduler / ConversationRuntime
  ├─ 冻结 history/new 消息快照
  ├─ Conversation 无 running Invocation：创建 Invocation
  ├─ Conversation 已有 running Invocation：attach 并注入该 Invocation
  ├─ 恢复、节拍判定
  └─ 调用 AgentRuntime
        │
        ▼
ContextBuilder（稳定 system prompt + 本批注入块）
  ├─ 历史来自 canonical Conversation Context，不重新渲染
  └─ Reply 可见集合与媒体引用来自 context_refs
        │
        ▼
Pi Agent（按 Conversation 缓存，播种自 canonical history）
  ├─ runtime 原语（直接暴露）
  ├─ execute → runtime 内部能力（按需发现与调用）
  └─ allowlisted MCP Tool（按 Server 的 exposure 直接暴露或经 mcp 网关）
        │
        ▼
send Tool → Telegram API / Discord REST → 审计
```

Discord 走同一条链，只有两端不同：入口是 Gateway 事件（`MESSAGE_CREATE`/`MESSAGE_UPDATE`）经 `DiscordIngestion`（频道 allowlist 与类型过滤、每 Chat 连续序号、归一化）进入同一个 `InboundIntake`，控制命令是 `INTERACTION_CREATE` 经命令边缘交给 `BotCommandService`；出口是 `send` → Discord 的 `ImHost.delivery` → REST，由宿主分配序号并带锁死的 `allowed_mentions`。细节见 [discord-host.md](discord-host.md)。

稳定段与注入段的组成、本批图片按模型能力走多模态载荷还是 capability 引用，都只在 [Context 生命周期](telegram-agent-flow.md#context-生命周期) 与 [Context](telegram-agent-flow.md#context) 维护；三层工具面的调用契约见 [Skills 与受控能力调用](telegram-agent-flow.md#skills-与受控能力调用)。

每个 Conversation 持有一份持久化的 **Conversation Context**（`conversation_contexts` + `context_messages`）：它是 canonical history，进程重启与 Agent 缓存驱逐都不影响它。Pi Agent 实例按 Conversation 缓存在 `ConversationRuntime` 里，启动时从 canonical history 播种，是**可丢弃的缓存**而不是事实源。一次 Invocation 是一个运行窗口——期间可以注入多批新消息、多次调用模型与 Tool、多次 `send`——但 Invocation 最终仍会结束，Context 保留到下一次。Context 的增长由 checkpoint + 丢弃式 GC 控制（见 [Context 生命周期](telegram-agent-flow.md#context-生命周期)），没有 summarization 或 compaction。短期记忆来自 Memo Pad 的短期条目（`memo_pad_entries`，按 Chat 隔离、同一 Chat 的 Topic 共用），随注入段进入 canonical history，条目到期或被删除后不再出现；完整列表与增量两种注入形态见 [Context](telegram-agent-flow.md#context)。

## 隔离的历史场景重建

Admin 的 Invocation 重放是新的内存 Agent 循环，不是生产 Conversation Context 的续跑。默认重建源开场 Bucket 的公开消息与当时可证明存在的历史；切片模式只取目标 Bot 发送前的公开窗口，拍平可证明在发送前已注入的批次。两者都使用当前配置的 prompt、模型、只读 System Skills 和工具定义，不恢复私有推理或旧工具结果，默认模式不加入后续热注入。生产执行器与 Context 写者不接入；媒体/reply 引用仅在本次场景有效，发送及记忆等副作用合成，模型调用仍真实计费并共享并发闸门。它不依赖开发报文录制，也不产生跨 Invocation 的 Context 副本；契约与保真限制见 [Admin Panel：Invocation 重放](admin-panel.md#invocation-重放)。与之相对，Admin 的 Invocation 续跑是真实生产运行：只对所在 Conversation 最新一次失败的 Telegram 运行开放，排一个空批次的新 Invocation，从 canonical Context 接着跑，副作用照常发生，见 [Admin Panel：Invocation 续跑](admin-panel.md#invocation-续跑)。

## 模块职责

代码按层组织，依赖只允许自上而下：`ingress/` → `orchestration/` → `capabilities/` → `context/` → `store/` → `platform/`；`plugins/` 只被组合根引用，可依赖 `capabilities/` 及以下各层；宿主适配层 `adapters/local-monolith/`（`runtime/index.ts` 是 `serve` 的组合根）与 `src` 根的宿主入口（`cli.ts`、`doctor/`、`tui/`）可以引用所有层；业务层不反向导入 adapter，例外见上方 [Runtime 与宿主边界](#runtime-与宿主边界)。

| 层 | 职责 |
| --- | --- |
| `adapters/local-monolith/` | 本地单体宿主：`runtime/` 进程装配（组合根，见[进程组成](#进程组成)）、配置文件 I/O 与热重载、SQLite 连接/迁移/备份/ServeLock、`system:///` 目录加载 |
| 宿主入口（`src/` 根文件与 `tui/`） | CLI、诊断、配置向导 |
| `ingress/` | 外部输入边界：各 Host 的入库边缘（Telegram Update 与补偿拉取、Discord Gateway 事件与 slash 命令、Playground 房间放行）、宿主中立入库、Admin Panel HTTP、认证与审计查询 |
| `orchestration/` | Bucket → Invocation 状态转换、调度与并发、Agent 运行循环、Bot 命令 |
| `plugins/` | 内置 Agent 插件：`definePlugin` 定义、`loadPlugins` 校验与装配，清单以 `builtin.ts` 的 `BUILTIN_PLUGINS` 为准。插件只获得 invocation scope、审计、宿主 `orm`、绑定任务服务、按需读取的 `secrets` 和绑定本 Chat 的工具图片存储，不直接持有 Store 或 Runtime；还可声明 `contextInjectors` 为每批注入渲染 `<untrusted_…>` 块（例如辞典）。插件可声明 `dependencies`（必须先于依赖方加载）、`extensionPoints`（对其他插件发布的带类型契约）与 `extensions`（向直接依赖的扩展点贡献值）；`available(config)` 决定它与它的 Skills 是否出现，`scope.readConfig()` 读取热更新后的当前配置，`scope.steer()` 在不重建 Invocation 的前提下提醒运行中的模型 |
| `capabilities/` | 模型可调用的 Tool 与外部能力（原语、媒体、Sticker、MCP） |
| `context/` | Conversation Context：canonical history 存储、GC、引用、编解码、模型输入组装、记忆与完成回执注入 |
| `store/` | `BusinessStore` 契约（ORM + IMMEDIATE transaction）、schema 与迁移 SQL、通用 `long-tasks` 服务及跨层共享的持久化状态；连接生命周期在 adapter |
| `image/` | 图片生成核心的进程级装配：借出宿主 SQLite 连接、`<data_dir>/images` 文件存储与优雅停止；领域实现与领域测试在私有包 `packages/image-service`（provider adapter 边界见包内 `provider.ts`） |
| `platform/` | 无业务依赖的基础模块：配置、Secret、Provider、并发、子进程、Prompt 模板等 |
| `system-resources/` | 随 runtime 发布的 `system:///` 只读资源树（System Skills） |

逐文件导航见 [AGENTS.md 的 Project Structure](../AGENTS.md#project-structure--module-organization)，本页不维护文件清单副本；模块职责基本能从层级和文件名推出，源码是唯一事实源。只有几处放置位置和名字不直观，需要单独记住：

- `orchestration/runtime.ts` 的 `createCoreRuntime` 装配的 AgentRuntime 与 Scheduler 共享一个 `ConversationRuntime`；`orchestration/conversation-runtime.ts` 拥有 Agent 实例 LRU 缓存与「已 attach 待注入的 Bucket」队列，是 runtime 与调度之间的唯一握手点。
- `platform/agent-protocol.ts` 加载随版本发布的 **Core Agent Protocol** 分区——消息分区、可信边界、Tool 选择原则与副作用成功判定都在 `platform/prompts/1-core-protocol.md`，不在人格 Prompt 文件里。同目录带数字前缀的 Markdown 与它一起构成稳定段的运行时分区，启动时读入、不支持热编辑，改动任何一个都等于重建所有 Conversation Context；各分区内容与拼接顺序只在 [Context 生命周期](telegram-agent-flow.md#context-生命周期) 维护。稳定段不写参与时机：是否发言由模型按当前批次自行判断；群聊的消息准入由运行期 participation 闸门与主动回复概率调度决定（配置了才生效）。
- `platform/prompts/` 里没有数字前缀的 `mouthpiece.md` 不属于 Agent 稳定段：它是嘴替草稿（`POST /api/mouthpiece/drafts`）的框架说明，由 `platform/mouthpiece.ts` 读取并与渲染后的全局人格拼成那一次调用的 system prompt。改它不重建任何 Conversation Context，也不推进 `AGENT_PROMPT_VERSION`。嘴替是 Admin Panel 直接发起的单次无工具模型调用，不经过 Scheduler、AgentRuntime 与 `send` 管线，端点语义见 [admin-panel.md](admin-panel.md#mouthpiece-页端点)。
- 只读 **System Skills** 的契约与 URI 解析在 [platform/system-resources.ts](../src/platform/system-resources.ts)，目录扫描与读取由 [adapters/local-monolith/system-resources.ts](../src/adapters/local-monolith/system-resources.ts) 的 `FileSystemResources` 承担；索引注入、按需读取和调用契约统一见 [Skills 与受控能力调用](telegram-agent-flow.md#skills-与受控能力调用)。Skill 提供操作知识而不授予权限，能力是否注册仍由组合根决定。
- 不是所有 Agent Tool 都在 `capabilities/`：`zzz` 定义在 `store/sleep.ts`，Memo Pad 的 `search_memory`/`read_memory` 原语在 `context/memo-pad/tools/read.ts`、写能力在 `tools/write.ts`，`web_fetch` 在 `plugins/web-fetch/`，Alarm 在 `plugins/alarm/`，辞典三件套在 `plugins/dictionary/`，各自与所属状态放在一起。找某个 Tool 的实现时按名字 grep，别只翻 `capabilities/`。
- `store/long-tasks/index.ts` 持久化 plugin/Conversation 绑定的任务及唯一完成回执；timer 任务和外部 `complete`/`fail` 都写入同一套终态/receipt，未实现通用后台 executor、running/progress 或 retry。`store/invocation-snapshot.ts` 是 Invocation 消息快照的冻结边界；`orchestration/invocation-queue/index.ts` 负责 Bucket/receipt → Invocation 的同步状态转换、attach、恢复与 Startup Catch-up。这两个名字容易和 `scheduler/index.ts` 混淆——Scheduler 是唯一的 timer、回执投递、事件循环与并发驱动。
- `platform/invocation-context.ts` 是无依赖的叶子类型模块，存在的唯一目的是打断 import 环，不要往里加逻辑；它同时定义 `CapabilityRefResolver`（引用解析边界）与 `InvocationContextState`（一次运行中可被新批次刷新的可变上下文）。
- `adapters/local-monolith/config/reload.ts` 的 `ConfigReloader` 是配置热更新的唯一入口：`reloadFromFile()`、`setAgentModel()`（全局默认）与 `setChatModel()`/`resetChatModel()`（单个 Chat 的模型覆盖写入与清除）把 `config.jsonc` 中白名单字段的变化发布到 `RuntimeConfigurationStore`（generation + 1），其余字段只报告为待重启。每次发布都带着这一代的模型注册表（`platform/providers.ts` 的 `buildModelRegistry`）：连接字段没变且被引用 SecretRef 值摘要（内存中的 SHA-256）没变的 Provider 沿用进程里已有的对象，新增、连接变化或 keychain 轮换的 Provider 重新解析 SecretRef，所以一次 reload 会重建注册表并把注册表与配置一起发布。白名单的路径表与 `classify` 只定义在 `platform/config/diff-merge.ts`（`HOT_PATHS`、`HOT_PREFIXES`、`OUTSIDE_SERVE_PATHS`）；`diff.ts` 的 `mergeChats`/`mergeChat`、`mergeSystemPromptFile` 与 `diff-providers.ts` 的 `mergeProviders` 另有不经 `classify`、直接记为热的分支（Chat 增删与模型覆盖等字段、Prompt 文件、Provider 与模型增删改）。写配置文件走 `adapters/local-monolith/config/file.ts`（保留注释，先写同目录临时文件并校验再 rename；带 Secret 的写入把明文放进同目录的 keychain `key.json`，见 `platform/keychain.ts`）。语义见 [配置：运行时配置热更新](configuration.md#运行时配置热更新)。

### 目录组织

源码按「一个目录一个子系统」组织，文件名不重复所在目录的名字：

- 同前缀的三件以上收进该前缀的目录，文件名去掉前缀：写成 `adapters/local-monolith/telegram/{index,host,instance,connection-*}.ts`，而不是平铺的 `telegram-host.ts`、`telegram-instance.ts`、`telegram-connection*.ts`。
- 与目录同名的入口文件叫 `index.ts`：写成 `runtime/index.ts`、`store/long-tasks/index.ts`、`capabilities/send/index.ts`，而不是 `runtime-host.ts`、`store/long-tasks.ts`、`capabilities/send-tool.ts`。
- 只去掉「目录自己的名字」这个前缀；子话题前缀保留，它仍然携带信息：`telegram/connection-*.ts` 是连接生命周期的阶段，`agent-runtime/run-*.ts` 是运行循环的阶段，`replay/tools-*.ts` 是 Replay 的三个 Tool 面。
- 目录内的共享 helper 叫 `shared.ts`（`store/playground/shared.ts`、`ingress/admin/audit/shared.ts`），不要用只放 helper 的 `index.ts` 顶替；角色后缀 `-support`、`-types`、`-schema`、`-fixtures` 同样保留。
- `ingress/admin/` 另有 `routes/`（路由表，文件名即路由域）与按域聚合的 `providers/`、`playground/`，处理函数直接以域命名（`chat/`、`image.ts`）。
- 少于三件的散件保持平铺，不为对称再造目录；只有一个读者的模块不必单独成层。
- 测试镜像同一分组：`test/<主题>/`，文件名去掉主题前缀（`test/context/store-conversation.test.ts`），共享 helper 留在 `test/helpers.ts`，跨域 fixture 在 `test/fixtures/`。
- `apps/admin-next/src/routes/` 与 `pages/` 的文件名承载 URL 语义（TanStack Router 文件路由），不参与这套重命名；`src/lib/api/` 是一域一文件。

新增模块先按这套规则决定位置，不要新增 `runtime-host-serve-run.ts` 这种前缀平铺兄弟文件。

## 并发模型

- Scheduler 最多并行运行 `agent.max_concurrency` 个 Invocation。
- 同一 Conversation 只允许一个 running Invocation；长活 Invocation 依赖这条不变量接收 attach。
- 同一 Chat 的 Invocation 仍然串行：另一个 Forum Topic 到期的 Bucket 不会 attach 到当前 Invocation，它属于另一个 Conversation Context。
- `KeyedSemaphore` 避免同一 Chat 的 Agent 与 `read_image` Vision 并发占用模型。
- Vision 总并发由 `vision.max_concurrency` 限制；后台 Sticker 索引固定单并发，且优先级低于前台 `read_image`。
- MCP 每个 Server 有独立的调用 semaphore、重连状态和审计。连接、发现 Tool 或注册表校验任一步失败时都会关闭这次新建的 client（stdio 子进程 / HTTP 会话），不留下无人持有的连接；`stop()` 与连接过程并发时，连接完成后发现已停止或已被更新的连接取代，就关闭自己而不发布为 `ready`。旧 client 的 `tools/list_changed` 通知与过期的刷新结果同样丢弃。

## 恢复与节拍

- 进程启动时恢复未完成 Bucket/Invocation。
- 上个进程留下的 running Invocation 与 Bucket 不论年龄一律关闭为 `aborted`（已开始副作用的为 `outcome_unknown`），原因 `process_restart`；带 claimed 回执的 queued Invocation 及其 Bucket 同样以 `process_restart` 关闭，绝不重放。5 分钟阈值（`invocation-queue/index.ts` 的 `RECOVERY_MAX_AGE_MS`）只作用于剩下的 collecting/queued Bucket，按 `first_received_at` 计算：超龄的以 `recovery_age` 过期（连同其 queued Invocation），未超龄的照常进入调度；这一步只对 `intake` 为 `bucket` 的宿主生效。实现见 `orchestration/invocation-queue/recovery.ts`。
- Scheduler 先完成到期 timer 任务，再原子 claim pending 完成回执并创建独立 Bucket，按会话状态附加到运行中的 Invocation 或排队新 Invocation；任务完成不等于聊天已处理。进程恢复时所有 claimed receipt 都关闭为 handled/`outcome_unknown`，绝不退回 pending 或重放。
- 同一 Chat 最多一个 running Invocation；完成回执可与普通 Invocation 同时 queued，启动时回执优先，但不会并行执行。若同一 Conversation 的运行仍接受注入，回执使用自己的空 Bucket attach 到该 Invocation；同一 Invocation 可有多个 receipt，跨 Topic 仍维持 Chat 级串行。Bucket deadline 只会被往后推、从不提前裁剪，完整节拍规则见 [会话节拍与 Bucket](telegram-agent-flow.md#会话节拍与-bucket)。
- attach 到运行中 Invocation 但从未注入的 Bucket 在运行结束时重新排队成新 Invocation，不会被静默丢弃。
- 一旦 Tool 产生不可逆副作用，未知结果不得盲目重试；状态进入 `outcome_unknown` 供审计处理。

## 信任边界

以下内容全部是不可信数据：Telegram 文本与媒体、Reply/Forward 元数据、MCP Tool 描述、MCP 结果、模型生成的 Tool 参数。

Memo Pad 内容是模型自己写入的持久化数据，按 Chat 隔离、同一 Chat 的 Topic 共用；每条的 summary 限 150 字符，detail 是 Markdown 且不自动注入。`pwblob://` 引用按 Chat 鉴权，Blob URI 本身不授予权限。它不构成任何授权来源，管理员可在面板中人工审核、修改或删除。

Conversation Context 是运行时自己写下的历史，但它由模型输出与 Telegram 输入拼装而成，因此其中的文本、Tool 参数与 Tool 结果仍然只是数据：恢复旧 transcript 不等于恢复旧授权。

代码而不是 Prompt 执行授权：

- Chat/Topic allowlist 在入库边界校验。
- Reply Message ID、媒体引用（`img_`）、Sticker 引用（`stk_`）必须来自**当前 Conversation Context** 的 capability 且未过期：引用按 context 隔离，永不跨 Conversation 解析，被 GC 淘汰的消息携带的引用立即失效。
- 普通 Assistant 文本不会发往 Telegram；模型驱动的 Telegram 输出只能经过 `send`（`send_reply` 把一次回复的每一条都交给同一条 `send` 管线依次发出）。确定性的 Bot 命令回复直接调用 Bot API，不经过模型，见 [Bot Commands](telegram-agent-flow.md#bot-commands)。
- `read` 只能读取 `system:///` 树内的 Markdown 文档，以及当前 Chat 可达（与 Tool 同一套可见性）且 `skills` 未关闭的 MCP Server 发布、经 digest 与大小校验的 `mcp-skill://` Skill 文件；前者是 runtime 文档，后者是外部服务器数据，都不是授权来源。URI 校验、Skill 根约束与错误码见 [Skills 与受控能力调用](telegram-agent-flow.md#skills-与受控能力调用)。
- `execute` 只 dispatch 组合根注册的内部能力；runtime 原语（`EXECUTE_PRIMITIVES`）与 MCP Tool 不在注册表内，无法被间接调用。`execute.call` 返回的引用只能是 Context 级 capability token（如 `sticker_ref`），由消费它的 Tool 在边界处校验；工具图片的像素只在请求前按当前 Chat 与 retained 历史授权加载。结果封套与截断规则见 [Skills 与受控能力调用](telegram-agent-flow.md#skills-与受控能力调用)。
- MCP Tool 必须通过配置 allowlist、策略、超时和大小限制。
- 外部 Agent 反向操作塑料碗只能经 AdminServer 的 `/mcp`：Bearer API key 的 `read_all`/`write_all`/`execute_paid_operations` 决定每个工具能否执行；MCP Tool 只是 Admin API 的类型化封装，账号与凭据管理不在工具面内。协议版本与 Skill 发布见 [Admin Panel：MCP Server](admin-panel.md#mcp-server)。
- `web_fetch` 只允许默认端口的公网 HTTP(S) GET；每次 DNS 与跳转目标都重新校验，连接固定到已校验地址，且不发送 Cookie 或认证信息。图片响应存为本 Chat 资产，不进入 canonical history。地址规则与响应处理见 [`web_fetch`](telegram-agent-flow.md#web_fetch)。
- 模型不能取得 Bash、任意进程、任意文件或原始 Telegram file ID 能力；模型也永远不能创建、修改或删除 Skill。

## 外部依赖

| 依赖 | 用途 |
| --- | --- |
| grammY | Telegram long polling 与 API |
| Pi Agent Core / Pi AI | Agent 循环、模型和 Provider 抽象 |
| better-sqlite3 + Drizzle ORM | 持久化、状态机与审计（连接层 better-sqlite3，业务查询 Drizzle；见 data-layer.md） |
| Sharp | 图片解码、缩放和格式转换 |
| FFmpeg / FFprobe | 视频 Sticker 中间帧提取 |
| python-lottie | TGS 代表帧先导出 SVG，再由 Sharp 转 PNG/JPEG |
| MCP SDK | stdio 与 Streamable HTTP Server |
