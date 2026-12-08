# 配置

Surowan 使用严格 JSONC 配置。Schema 位于 `src/platform/config/` 的 `schema.ts`、`schema-model.ts` 与 `schema-sections.ts`（类型仍从 `src/platform/config/index.ts` 导出），未知字段会被拒绝；除类型校验外，还会验证时区、ID 唯一性、模型引用、URL 和预算关系。

本页只记录 Schema 表达不出来的语义。每个字段的类型、取值范围和必填性以 `src/platform/config/schema*.ts` 的 TypeBox Schema 为准——越界值由 `check-config` 直接报出，不要靠文档抄写的数字判断。

## 加载语义

文件加载入口为 `src/adapters/local-monolith/config/index.ts` 的 `loadConfig`；JSONC 写回与重载协调器也属于该 adapter。`platform/config/index.ts` 的纯校验与 `platform/runtime-config.ts` 的快照管理不读取本地文件，其他宿主可以直接提供已准备好的配置与 Prompt 文本。

- CLI 必须显式传入 `--config <path>`。
- 配置在 `serve` 启动时读取一次；只有[运行时配置热更新](#运行时配置热更新)列出的白名单字段可以在运行中应用，其余字段修改后必须重启。
- 配置哈希是原始 JSONC 文本与所有 Prompt 文件内容的 SHA-256，写入 Invocation 并打印在 `serve_started` 日志中。
- MCP（`mcp.servers` 与每个 Chat 的 `mcp` 绑定）、Sticker Set 与Prompt、Provider（含连接字段与模型列表）、agent 模型与 vision 模型、`agent` 段的全部字段、已有 Chat 的 `provider`/`model`/`thinking_level` 覆盖、**新增或删除 Chat** 等白名单字段可用 Admin「Apply config file」或 `/model` 热应用（删除会停掉该 Chat 的运行，但保留数据）；修改 Topic 范围仍需重启，`data_dir`/`paths` 与 `admin.*` 同样如此。
- 相对 `data_dir`/`paths` 按服务当前工作目录解释；Docker 镜像的工作目录是 `/app`。
- Prompt 文件路径（`system_prompt_file`、`instructions_file`）相对于配置文件所在目录解释；修改文件内容同样会改变 `config_hash`。
- Prompt 文件去掉开头的 UTF-8 BOM 后按原文（含 HTML 注释）参与哈希，`RawConfig` 的 `agent.system_prompt` 与 Chat `instructions` 也保留 HTML 注释原文；剔除注释只发生在 `composeAgentPrompt` 组装 Agent system prompt 时，纯注释改动会改变 `config_hash`，但不改变组装出的 system prompt。
- 非 Windows 系统上 `serve`、`doctor`、`admin-account`、`pairing`、`clients` 与所有配置写入都要求配置文件 `0600`、父目录 `0700`；`check-config` 只做 Schema、语义与引用校验，不检查权限。

验证命令：

```bash
node src/cli.ts check-config --config dev-data/config.jsonc
```

## 配置投影

`config.jsonc` 的宿主段按 Host 分节（当前有 `telegram` 与 `discord` 两段，Playground 没有文件段），文件形状不变；但 core 与业务层不直接读 `config.telegram` 或 `config.discord`，一切访问经 `src/platform/config/projection.ts` 的访问器：

- `configuredChats` / `allConfiguredChats` / `mapConfiguredChats`：枚举或改写某个 Host 的文件 Chat 条目；`chatSource: 'room'` 的 Host（Playground）没有文件段，返回空表。
- `hostIntakeSettings`：该 Host 的 intake 设置；room Host 拿到中立缺省，不继承别的 Host 的值。
- `resolveChatConfig(config, orm, { hostKind, hostChatId })`：按宿主原生 ID 解析文件条目；Telegram 分支保留 `chat_migrations` 别名解析，Discord 没有迁移，直接按 `BigInt(entry.id) === hostChatId` 匹配。旧的 `(config, orm, telegramChatId)` 签名已不存在。
- `storedChatsForConfig`：反查一个文件条目覆盖的已入库 `chats` 行。

投影之外，`src/platform/im-host/identity.ts` 的 `identityConversation` 在构造会话引用时按同一规则选线上 ID：config Host 用 `hostChatId`（缺失即报错，不拿内部 ID 顶替），room Host 用内部 Chat ID。

业务代码直接读 `config.telegram` / `config.discord`（点访问、方括号或 `RawConfig['…']` 索引类型）会被 `test/config/host-projection-boundary.test.ts` 拒绝，allowlist 与理由以该测试为准。上下文分开携带 `internalChatId`（`chats.id` 主键）与 `hostChatId`（宿主原生 ID），房间没有后者；判断「是否同一个 Chat」一律用 `internalChatId`。

## 运行时配置热更新

`serve` 启动时读取一次配置，但白名单字段可以在运行中应用：Admin Panel 的「Apply config file」按钮（`POST /api/config/apply`）、Models / Chats / Harness tuning / Telegram / Discord 页保存，以及 Bot 命令 `/model`、`/effort`、`/ignoreme`、`/unignoreme`（Telegram 另有 `/allowlist`；Discord 上是同名 slash 命令）都会重新读取 `config.jsonc` 并把白名单字段的变化发布到当前进程。没有文件系统 watcher——手改文件后必须显式应用才生效。

热更新白名单（`src/platform/config/diff-merge.ts` 是唯一定义处：`HOT_PATHS`、`HOT_PREFIXES`、按 Chat 的正则与 `OUTSIDE_SERVE_PATHS` 经 `classify` 分类；不经 `classify`、直接记为热的分支在 `diff.ts`（Chat 的新增与删除在 `mergeChats`，已有 Chat 的 `instructions_file`、`provider`/`model`/`thinking_level`、`ignored_user_ids`、`dictionary_injection_mode` 在 `mergeChat`，`agent.system_prompt_file` 在 `mergeSystemPromptFile`）与 `diff-providers.ts`（Provider）。未列出的字段一律按 restart 处理；新增字段默认 restart）：

| 路径 | 说明 |
| --- | --- |
| `agent.provider`、`agent.model` | 永远热更新：目标 Provider 可以是同一次修改里新增的，reload 会重建模型注册表并随配置一起发布。手改文件后应用时，运行中的 Invocation 用完自己的快照；Admin Panel 切换（全局与按 Chat，经确认）与 Telegram `/model`（直接）立即中止仍在旧模型上的 Invocation，见 [admin-panel.md](admin-panel.md#模型切换立即生效) |
| `agent.system_prompt_file` | 路径或文件内容变化都算；内容变化会重建每个 Conversation 的 Context；可在面板编辑并保留版本历史 |
| `models_dev`、`models_dev.api_url` | 面板添加模型时查询元数据的目录地址；每次查询都读当前发布的配置，缓存按地址分开，改动后下一次查询即生效 |
| `developer`、`developer.record_model_payloads`、`developer.record_agent_thinking`、`developer.agentation` | 可选节/字段的增删都热应用，缺省为 `false`；每次模型调用读取当前开关，关闭时后续快照回调停止写入。`record_model_payloads` 同时控制模型调用与图片生成尝试的报文快照，开启时会在看板与警告页持续产生常态警告；`agentation` 由每次 `GET /api/auth/session` 读取运行值 |
| 其余全部 agent 字段（逐项列在 `diff-merge.ts` 的 `HOT_PATHS`，`agent.context.*` 与 `agent.rate_limits.*` 按前缀）：`thinking_level`、`context_stop_ratio`、`send_max_text_length`、`send_disallow_blank_lines`、`send_nudge_enabled`、`send_barrier_enabled`、`end_invocation_enabled`、`allow_reply_message_multiple_times`、`send_duplicate_guard_enabled`、`send_empty_text_strategy`、`send_empty_text_fallback_texts`、`daily_budget.max_tokens`、`max_concurrency`、`history_messages`、`context.*`、`rate_limits.*`。除模型选择与 Prompt 外都可在 Admin「Harness tuning」页编辑 | 下一次 Invocation 使用新值；运行中的 Invocation 继续用它启动时的快照。例外都在运行期读取当前发布的配置：`daily_budget.max_tokens`（调低后下一次模型调用立即被拦截）；`context.ref_ttl_hours`（发布之后签发或续期的引用使用新 TTL，已签发引用保留原到期时间）；`context.agent_cache_size`（下一次缓存 agent 时按新上限逐出，调小不丢历史） |
| `telegram.chats`（**新增或删除** Chat，整项 `{ id, … }`） | 立即生效：ingestion 白名单、参与策略注册表与 `resolveChatConfig` 都读发布后的配置并按代数重建/直读，无需重启。删除还会在发布时停止该 Chat 的 running Invocation 与长任务（`chat_removed`）并强制其 Memo 列表刷新，但**不删除**已存数据（面板的 Admin 删除才删）。已有 Chat 只有 `topic_ids`（Topic 范围）与 `timezone` 的修改仍是 restart，其余字段见下面各行 |
| `telegram.chats[<id>].instructions_file` | 仅限两边都存在的 Chat；路径或内容变化都算；可在面板编辑并保留版本历史（Chat 尚无该字段时由面板创建） |
| `telegram.chats[<id>].provider` / `.model` / `.thinking_level` | 仅限两边都存在的 Chat 的按群模型覆盖（语义与校验见「Telegram Chat 与 Topic」）；删除 Chat 见 `telegram.chats` 一行（热移除并停跑） |
| `telegram.chats[<id>].ignored_user_ids` | 增删字段、替换或清空列表都热应用；下一条实时/启动追赶 Update 使用新名单，不追溯删除已有 Message 或 Context。成员可用 `/ignoreme`、`/unignoreme` 写入或移除自己的 ID |
| `telegram.chats[<id>].dictionary_injection_mode` | 该 Chat 的辞典注入模式覆盖；增删字段都热应用，下一次 Invocation 生效。缺省继承全局 `dictionary.injection_mode` |
| `telegram.participation` 与 `telegram.chats[<id>].participation`（含全部子字段） | 参与策略时段；`ParticipationRegistry` 按发布代数即时重编译，下一次消息判定就用新时段（时段按该 Chat 的 `timezone` 解析，时区本身是 restart 字段）。可经 Admin Chats 页编辑 |
| `telegram.proactive_reply` 与 `telegram.chats[<id>].proactive_reply`（含全部子字段） | 群聊主动回复概率；每次 Bucket 到期时读取当前发布值，下一次抽样即生效；`base_probability` / `increment` / `hard_pity` 任一变化会在下一次抽样时把该群的连续未命中计数清零（仅开关 `enabled` 或重启不清零）。全局值可经 Admin Harness tuning 页编辑，Chat 覆盖经 Chats 页编辑 |
| `telegram.decision_gate` 与 `telegram.chats[<id>].decision_gate`（含全部子字段，包括 `api_key`、`base_url` 与 `model`） | 入场闸门的连接与行为设置；每次决策都从当前发布的配置重新解析生效值，包括每次重新解析 `api_key` 的 SecretRef，所以改阈值、换模型、换地址或在面板里轮换被引用的 keychain 条目都在下一次决策生效，不需要重启。全局段可经 Admin 面板的「入场闸门」页、`PUT /api/decision-gate`（`surowan-utils decision-gate update`、MCP `surowan_decision_gate_update`）或直接编辑文件写入，Chat 覆盖走 `PUT /api/chats/:id/decision-gate` 并按逐字段继承，见「入场闸门（decision_gate）」 |
| `telegram.chats[<id>].group_memory`（含 `enabled`、`idle_minutes`、`thirty_hour_clock`） | 该 Chat 的群聊记忆开关、空闲阈值与按日期搜索的 30 小时制；增删字段或改值都热应用，下一次 sleeping 扫描使用新值，`thirty_hour_clock` 在下一次 `search_group_memory` 调用即生效。开关状态变化时先 fence 该 Chat 的全部 Conversation（期间排队的 Invocation 不启动），中止 running Invocation，等它们真正落定后才驱逐 Agent 缓存并重建全部 Conversation Context；关闭只停止后续整理并让新 Invocation 不再拿到 `search_group_memory`（`read_group_messages` 与 `search_member_messages` 仍常驻），已写入的记忆与原文保留 |
| `telegram.sticker_sets`（整个列表，含 `alias`、`note`） | 发布时先把 Set 对账进 `sticker_sets` 表（按 Telegram 名称大小写不敏感地识别，`alias`/`note` 只是复制，改名保留同一行与索引），再由运行中的 Sticker worker 在后台拉取未同步的 Set；没有 Telegram 连接时只对账存储。Set 的增删（按名称）立即中止所有运行中的 Telegram Invocation（原因 `sticker_sets_changed`，Playground 房间不受影响），只改昵称或备注不中止，下一次注入的贴纸目录即用新值。Admin「Bot sticker sets」页编辑，见 [admin-panel.md](admin-panel.md#sticker-sets-页端点) |
| `telegram.bucket_window_seconds`、`telegram.bucket_max_seconds`、`telegram.bucket_bump_seconds` | Bucket 节拍。ingestion 开新 Bucket 时读一次当前发布值，写进该 Bucket 行的 `window_seconds` / `max_seconds` / `bump_seconds`（迁移 `057`）；之后的消息延长与三处推迟（轮结束、Scheduler 轮中途、运行结束）都只读这一行。因此修改只作用于之后新开的 Bucket，正在收集的 Bucket 按开桶时的节拍走完，运行中 Invocation 的配置快照也不会替它决定窗口。与 `agent.context.idle_grace_seconds` 同为热字段，两者在 candidate 里一起校验。Admin「Telegram」页编辑，见 [admin-panel.md](admin-panel.md#api) |
| `telegram.process_bot_messages`、`discord.process_bot_messages` | 两个宿主的入站（`ingress/intake/messages.ts`，Discord 另在编号前的 `ingress/discord-ingestion/index.ts`）每条消息都读当前发布值，下一条他 Bot 消息即按新值入库或丢弃，不追溯已存或已丢弃的消息。值变化时发布钩子（`src/adapters/local-monolith/runtime/bot-messages.ts` 的 `publishBotMessagePolicy`）中止**该宿主**全部 running Invocation（原因 `process_bot_messages_changed`，日志事件 `bot_message_policy_changed`），它们正在回答的批次不再回复，下一条消息开新的 Invocation；另一个宿主与 Playground 房间不受影响，值不变（含重跑的发布）不中止任何运行。Admin「Telegram」与「Discord」页的「其他机器人」开关编辑，见 [admin-panel.md](admin-panel.md#api) |
| `mcp`、`mcp.servers`（整段；增删 alias、任意字段变化） | MCP 客户端按 alias 对账发布后的配置：新增 alias 连接它，删除 alias 关闭它，字段变化替换该实例，未变化的 alias 不重连（运行中的调用不受影响）。只改 `exposure`/`description`/`skills`（与已废弃的 `required`）不算字段变化：不重连、不切替，下一次 Invocation 生效。被 MCP Server 使用的 keychain 条目轮换时，这些 alias 被视作字段变化并重连（新密钥在重连时解析）；受影响 Chat 的 Conversation 会经历一次切替（fence → abort → 等落定 → 重建 Context → 换实例 → 续跑），规则见 [telegram-agent-flow.md](telegram-agent-flow.md#mcp-tool-与按-chat-绑定)。连不上或校验失败的新实例发布为 `degraded` 并按退避重试，不阻断本次应用 |
| `telegram.chats[<id>].mcp`（整个绑定列表及其子字段） | 该 Chat 的 MCP 绑定；增删字段都热应用。绑定收窄（少了一个 Tool、被绑定的服务器消失或变化）会停掉该 Chat 的 running Invocation、重建其 Conversation Context 并续跑；纯增宽（新增服务器、新增绑定、更长的 `tools` 列表、只给新暴露的 Tool 加策略）不打断运行，下一次 Invocation 直接拿到更大的集合。绑定写出的 Tool 名必须存在于对应 Server：显式列表在配置校验时检查，`"*"` Server 在发现阶段检查；只改绑定的热应用会拿已连接且未变化的 Server 的发现结果再查一次，写错名字直接拒绝本次应用 |
| `telegram.admins` | Bot 管理员白名单（管理员命令的唯一事实源；哪些命令只限管理员以 `src/orchestration/bot-commands/catalog.ts` 的 `BOT_COMMAND_CATALOG` 中 `tier: 'admin'` 的条目为准，如 `/pause`、`/model`）；运行期判定直接读运行中的配置，下一次命令执行就用新列表 |
| `dictionary`（整段，含 `injection_mode`） | 全局辞典注入模式；下一次 Invocation 生效 |
| `tool_model` | 系统级辅助模型（辞典融合等）。下一次辅助调用使用新选择；运行中的调用继续用它开始时从快照取出的模型。删除该段表示继承全局 Agent 设置 |
| `providers.<alias>`（新增、删除、改 kind）与 `providers.<alias>.*`（连接字段、模型列表） | Provider 的每个字段都热更新：reload 按新定义重建注册表。模型列表变化只替换该 Provider 的模型；连接字段变化会重新解析它的 SecretRef |
| `vision.provider`、`vision.model`、`vision.thinking_level`、`vision.max_output_tokens` | 下一次 vision 分析使用新模型与级别；`max_output_tokens` 在构建注册表时与新模型的上限一起校验，并和模型一起在分析开始时从同一份快照取出，等待中发布的新值只影响之后的分析 |
| `image`（整段：存在性、`credentials`、`models` 及所有子字段） | 图片功能启停与配置都热应用：reload 重新解析 image SecretRef 并原子发布新的图片快照，下一次提交生效；进行中的生成继续用它开始时的凭据快照。段被剥离（结构不合法）或删除都等于禁用，Agent 与 Admin 同步失去图片工具与页面能力，不需要重启 |
| `web_search`（整段：`enabled`、`engines`、`url_filters`） | 搜索能力与 Skill 的可见性、每次请求读取的配置都在下一次 Invocation / 下一次搜索调用生效。关闭整个功能或禁用所有引擎会立刻 abort 所有运行中的 Invocation（原因 `web_search_disabled`），接下来的消息用重建的 Context 开启新 Invocation；只禁用部分引擎不打断运行，运行中的 Invocation 请求已禁用引擎时由 Tool 通过 steer 提醒模型重新读取引擎列表。每次请求开始即冻结本次引擎、地址、密钥、条数与超时，进行中的请求不受后续修改影响 |
| `telegram.token` | 整个 SecretRef 作为一个值比较（`diff.ts` 的 `mergeTelegram` 不逐个合并 `jar`/`env`/`command`）。token 的增删改、被引用 keychain 条目的轮换都热应用：每次应用都重新解析 token（`reload-apply.ts`），解析结果变化时交给 Telegram 连接管理器（`src/adapters/local-monolith/telegram/index.ts`）。换成新 token 时，管理器先停掉旧实例（收集中与排队的 Telegram Bucket 过期、排队的 Invocation 中止、运行中的 Invocation 被中断，原因 `telegram_stopped`），再用新 token 连接；`getMe` 遇到网络错误按指数退避重试（上限 60 秒），应用本身不等待连接结果。删除 token 或解析为空串即停用 Telegram，取不到值记为连接状态 `config_error`（`token_unreadable`）；两者都会停掉现有实例，但都不让本次应用失败 |
| `discord.*` 的 `token`、`admins`、三个 Bucket 字段、`participation`、`chats` 的新增删除与按 Chat 字段 | 与 `telegram.*` 的同名字段共用同一张分类表，生命周期一致；逐字段矩阵见「Discord 段」 |
| `retention.online_days` | `serve` 的周期保留清理在每次运行时读取当前发布的窗口；改动随下一次清理生效（启动时与每 24 小时各一次），`backup` 也读它 |

`outside_serve` 字段（不算已应用也不算待重启）：`paths.backups` 与 `retention.backup_copies`，只由 `backup` 命令和迁移前备份轮换读取。`retention.warning_read_days` 由 `serve` 的警告清理读取，因此和 `retention` 的其它字段不同：它按普通 restart 字段处理，改动后需要重启才生效。

其它所有路径都是 restart：改动会写进文件，但要重启才生效，包括 `data_dir`、`paths.database`、`admin.*`、已有 Chat 的 `topic_ids` 与 `timezone`（已有 Chat 只有这两项需要重启；新增与删除 Chat 以及已有 Chat 的其余字段都是热变更），以及 `vision` 的 `max_concurrency`、`prompt_version`、`daily_budget`。

**已废弃字段**：`agent.memory_ttl_warning_days`、`agent.send_empty_text_fallback_enabled`、`vision.background_sticker_concurrency` 仅为升级兼容保留——schema 仍接受（标注 `deprecated`），运行时完全不读取：`resolveAgentSection`/`resolveVisionSection` 不把它们带进运行时类型，`send_empty_text_fallback_enabled: true` 也不再推导 `random_text`（缺省策略仍是 `reject`）。唯一定义在 `src/platform/config/deprecated.ts`：`validateFileConfig` 据此输出加载警告（`check-config` 的 `warnings` 与 `serve` 的 `config_warnings` 事件），`assembleRawConfig` 把出现的字段路径写进 `RawConfig.deprecated_fields`，`standingWarnings` 据此发出 `config_fields_deprecated` 常态警告（Admin 警告页列出字段与替代写法）。增删改这些字段按热应用处理——不需要重启，唯一变化是警告随之出现或消失。新废弃字段按同一模式加进 `DEPRECATED_CONFIG_FIELDS` 即可。

应用流程与语义：

- 每次应用做两遍校验：先 `loadConfig` 校验文件本身（保证下次启动可用），再把文件的热字段与当前进程仍然生效的 restart 字段组合成 candidate，用 `validateSemantics` 校验 candidate（保证当前进程可用）。两遍都通过才发布。
- candidate 的 restart 字段保留当前进程的值，热字段与 outside_serve 字段取文件的值。因此组合可能不合法：文件本身合法但与待重启字段冲突时返回 `candidate_invalid`，错误信息会列出待重启路径；文件仍然留在磁盘上，重启后与那些字段一起生效。
- 待重启字段记录在 `ConfigReloader.status().restartRequired`；之后只改热字段再应用也不会清空它。
- 模型定义的修改或删除按热更新处理，但文件与 candidate 都必须保留有效引用（全局 agent、Chat 覆盖、vision）。例如删除待重启移除的 Chat 所引用的模型时，即使文件本身合法，candidate 仍会拒绝；先清除/切换该 Chat 覆盖或重启后再删除。运行中的 Invocation 继续用启动时的快照。
- 修改模型的 `context_window` 或 `max_tokens` 后，下一次 Invocation 使用新值；如果已有连续 Context 的保留 transcript 超过新预算，会在该次运行开始时按 `context_window` 重建（聊天记录与 `/cut_topic` 切点保留，日志 `context_rebuilt.reason = context_window`）。不需要先执行 `/cut_topic`；也可用 `/rebuild_context` 手动立即丢弃连续 Context。
- Provider 的重建规则：连接字段（custom 的 `base_url`/`api`/`api_key`/`headers`，builtin 的 `provider`/`api_key`）没变的 Provider 沿用进程里已有的对象，只替换模型列表，不重新解析 SecretRef；新增或连接字段变化的 Provider 按启动时的路径完整构建，重新解析它的 SecretRef。`command` 引用因此会在 reload 时执行一次进程——与重启同效；reload 由显式应用或配置写入触发，包含成员的自助忽略命令。builtin 仍然用 Pi 的 provider id 发请求，只有注册键是 alias。
- 发布是原子的：新注册表在发布前没有任何人能看到，注册表与配置在同一个同步块里发布。已经开始的 Invocation 与运行中 attach 的 Bucket 继续用运行开始时冻结的快照（快照同时带着模型与 Provider 连接），下一次 Invocation 才用新配置；`invocations.config_hash` 在 `queued → running` 时写入该快照的 active hash。
- vision 分析钉住它开始时的快照：`read_image` 的聊天分析与后台 Sticker 索引在开始时取一次当前配置，用那一份的模型与缓存版本（`<provider>/<model>/prompt-<prompt_version>`）完成这次分析并写入 `media_analyses`。换 vision 模型后聊天图片按新版本重新分析；已经索引的 Sticker 不会重跑，见 [telegram-agent-flow.md](telegram-agent-flow.md)。
- Prompt 变化（`agent.system_prompt_file` 或 `instructions_file`）改变稳定系统提示的哈希，该 Conversation 的 Context 在下一次运行时重建，见「Conversation Context」。
- 两层 Prompt（`agent.system_prompt_file` 与 `instructions_file`）可在 Admin Panel 的 Prompts 端点编辑：保存写 Prompt 文件（原文，HTML 注释保留）、记录一个版本，再走上述同一套热应用，**下一次**开始的 Invocation 使用新内容；运行中的 Invocation 继续用启动时的快照，要立刻停掉仍按旧 Prompt 运行的那些需在面板显式取消（见 [admin-panel.md](admin-panel.md#prompts-页端点)）。手改 Prompt 文件不会立即产生版本：启动加载与每一次成功应用会把文件当时的内容记成 `external` 版本（与上一条版本逐字相同则不记录，纯注释改动也会记录），因此改完必须显式应用才进历史。Prompt 写端点的 `If-Match` 是 Prompt 文件内容（含注释）的 SHA-256（即 Prompt 视图的 `content_hash`），不是 `config.jsonc` revision——config revision 按设计不含 Prompt 文件。
- 每次成功应用输出 `config_reloaded` 日志事件，带 `generation`、`active_hash`、`file_hash`、`applied`、`restart_required`、`outside_serve`；失败输出 `config_reload_failed`（`code` 与脱敏后的 `error`）。失败时 active 配置与注册表都不变，错误记录在 `ConfigReloader.status().lastError`；`code` 为 `config_permissions`（配置文件或父目录权限检查失败）、`config_invalid`、`candidate_invalid`、`model_unusable`（注册模型缺失或不可用，含 vision 输出上限越界、MCP/Tool 注册表容量不足）或 `secret_unresolved`（新增或连接字段变化的 Provider 无法解析 SecretRef）。每次应用还会准备图片快照，其 `prepare` 失败同样让整次应用失败（SecretRef 解析失败报 `secret_unresolved`，其余报 `config_invalid`）。写入文件之前的拒绝（如 `config_conflict`、`config_symlink`）不发生 reload、不改变 `lastError`（见下文 `/model` 一条），完整错误码以 `src/platform/config/write.ts` 的 `ConfigErrorCode` 为准。全局默认与每个 Chat 的生效组合都须通过校验；删除仍被引用的模型会在文件或 candidate 校验阶段被拒绝，任一失败都不会部分发布。
- 例外是 `publish_incomplete`：配置与注册表已经发布，但组合根的发布钩子（例如群聊记忆开关的 Context 切替）失败。此时新配置已 active，错误同样记在 `lastError`；`ConfigReloader` 记下「发布未完成」，下一次应用即使文件未变也会重跑钩子，钩子必须可对同一配置重复执行。群聊记忆切替为此单独维护自己的基线配置，只在切替成功后推进。
- `/model` 在写入文件之前就被拒绝时（模型不存在、不可用，或文件无法写入），没有发生 reload：只输出 `model_switch_failed` 日志并把错误返回给调用方，不改变 `lastError`。写入之后应用失败才按上一条处理。
- 没有任何待重启字段时 `active_hash` 等于文件哈希，可以直接与 `check-config` 的输出比对。只改注释或格式、或者把待重启字段改回原值后应用，都会发布一次内容相同的配置，让 `active_hash` 跟上新的文件哈希。有待重启字段时，`active_hash` 是 candidate RawConfig 的 JSON 序列化的 SHA-256；若本次应用没有任何热字段变化（只改注释、只有 restart 字段变化），它保持不变，不会跟上文件哈希。
- 写入配置文件（如 `/model`、`/ignoreme`、`/unignoreme`）由 `src/adapters/local-monolith/config/file.ts` 的 `writeConfigEdits` 完成：只替换 JSONC 的值，保留注释与格式；先写同目录临时文件并完整校验，再 rename 覆盖，因此读者只会看到旧文件或完整合法的新文件。配置文件是符号链接时拒绝写入（`config_symlink`）。带 Secret 的写入（`src/platform/config/write.ts` 的 `secretEdit`）把明文写进 keychain，文件里只留条目名，见 [SecretRef](#secretref)。
- Admin「Chats」管理 Chat/Topic 白名单与按 Chat 的模型覆盖：列表分别显示磁盘 Saved settings 与进程 Running settings。新增与删除 Chat 保存后立即热应用（删除会停止该 Chat 的运行，面板删除还会立即清除其 Memo Pad/Blob/会话数据）；Topic 范围修改保存后等待重启，已有 active Chat 的模型/thinking 覆盖热应用；API 允许删除最后一个 Chat（`telegram.chats` 变为 `[]`，即不处理任何 Chat），只是面板在只剩一个已保存 Chat 时禁用其删除菜单项。编辑只更新这四项管理字段，不覆盖 `instructions_file`、参与策略等其它设置。
- 端点、状态码与响应体见 [admin-panel.md](admin-panel.md#api)。

## SecretRef

Telegram Token、Discord Token、Provider API key、MCP Header/环境变量都使用同一 SecretRef：

```jsonc
[
  // keychain：值在配置文件同目录的 key.json 里，这里只写条目名
  { "jar": "3f9a2c1d8e7b6a50" },
  // 环境变量
  { "env": "GOOGLE_API_KEY" },
  // 固定 argv 的外部命令
  { "command": ["secret-tool", "lookup", "service", "surowan"] },
]
```

`config.jsonc` 不接受明文字符串形式的 SecretRef：这样配置文件可以被阅读、比对、贴给别人或交给 agent 检查，而不会带出任何 Secret。`loadConfig` 遇到明文时直接报错，并列出还是明文的字段路径（`telegram.token`、`discord.token`、`telegram.decision_gate.api_key`、`providers.<alias>.api_key` / `headers.*`、`mcp.servers[].env.*` / `headers.*`、`web_search.engines[].api_key`；以 `src/platform/config/validate.ts` 的 `plaintextSecrets` 为准）。仓库的 `.claude/settings.json` 用 `Read(**/key.json)` 拒绝 Claude Code 读取 keychain 文件；它只是 Claude Code 这一侧的护栏，管不到其他 agent 和进程，所以 AGENTS.md 里「不要读取 `key.json`」的约定仍然有效。

keychain（`src/platform/keychain.ts`）：

- 固定为配置文件同目录下的 `key.json`，带版本号的结构：`{ "version": 1, "entries": { "<name>": { "value": "<secret>", "created_at": "<ISO 时间>" } } }`。条目名匹配 `^[A-Za-z0-9_-]{1,64}$`，名字就是条目的身份。一个目录里的 `key.json` 只属于这个目录里的 `config.jsonc`。
- 旧版扁平格式（值全为非空字符串的对象）由 `serve`、`configure` 与 `doctor` 启动时一次性原地迁移（原子临时文件加 rename、`0600`、拒绝符号链接），条目名保留；其它读路径只认新格式，遇到旧格式报出可操作的错误。迁移是单向的：旧版本程序读不了迁移后的文件，也没有备份副本——原子 rename 保证读者只看到旧文件或完整的新文件。
- 非 Windows 系统上文件必须是 `0600`，否则解析失败（与配置文件同一要求；Docker entrypoint 会顺手 `chmod`）。文件缺失、条目缺失、JSON 无效或权限不对都是 `SecretResolutionError`。reload 时报 `secret_unresolved` 并让整次应用失败的，只有应用期间解析的引用：需要重建的 Provider 与 image 凭据。Telegram token 解析失败只把连接状态记为 `config_error`（`token_unreadable`），应用照样成功；`decision_gate.api_key` 在每次决策时才解析，失败只记一条 `secret_unresolved` 决策行。错误信息只含路径和条目名，从不引用文件内容（JSON 解析错误本身会回显出错位置附近的文本）。
- 每次 `resolve` 都重新读文件，所以面板刚写进去的条目下一次 reload 就能解析到。
- 条目名稳定，轮换是在原条目上替换值（`replace`，保留 `created_at`），同一把密钥可以被多处共用。热应用除了比较 SecretRef，还比较被引用条目的值摘要（内存里的 SHA-256，不落盘、不进日志、不出现在任何 API 响应）：值变了，使用它的 Provider 连接就重建，被 MCP Server 使用的条目按热 MCP 路径重连对应 Server（与其字段变化同一套切换规则），下一次 Invocation 用新值；运行中的 Invocation 继续它启动时的快照。这套摘要只看 `jar` 引用，`env` / `command` 引用不参与值检测，检测本身不会执行外部命令。另有三处不靠摘要：Telegram 与 Discord 的 token 和 image 凭据在每次应用时都完整解析（`command` 引用因此每次应用都会执行一次），解析结果变了就换对应的连接（见热更新白名单的 `telegram.token` 一行与「Discord 段」）或发布新的图片快照；`decision_gate.api_key` 每次决策都重新解析，轮换在下一次决策生效。
- 面板与 `configure` 录入时二选一：填新密钥（自动建条目，名字按使用处推导——Provider 别名、`<Provider 别名>-<header 名>`、`telegram`、`decision-gate`、`search-<engine id>`、`mcp-<alias>-<header 名>`、`<image 凭据名>`；重名依次加 `-2`、`-3`；指定的名字重名直接报冲突）或选用已有条目。在面板里填新密钥时，若该输入处当前指向的条目只被这一处使用，就在原条目上替换值（配置文件不变，走 keychain `replace` 加一次应用）；若还被别处使用，则新建条目并把这一处改指过去。`configure` 向导没有原地替换，填新密钥总是新建条目。
- 没有任何自动回收：写入配置不再删除不再被引用的条目，`configure` 退出时也不清理。孤儿（磁盘配置文件与运行中配置都不引用的条目）只由面板 keychain 管理页的显式清理移除；孤儿判断看配置文件原始内容（被忽略的 `image` 段里的引用也算数）加运行中的 active 配置，配置文件无法解析时拒绝清理。`configure` 保存与面板走同一个 `writeConfigEdits`：先写同目录临时文件、`loadConfig` 校验通过后再原子 rename，校验失败时原文件保持不变。随编辑携带的新条目在校验通过之后、rename 之前才加入 keychain，只有 rename 失败时才回滚；`configure` 向导录入的密钥在输入时就已写进 keychain、不随编辑携带，保存失败也不回滚，留作孤儿等面板显式清理。面板的密钥写入（`src/adapters/local-monolith/config/reload-keychain.ts`）在配置写入被拒绝且文件未落盘时，回滚本次替换与新建的条目。`configure` 保存还带上会话开始时读到的 revision，期间文件被别人改过就拒绝保存。因此保存同样要求配置文件 `0600`、目录 `0700` 且不是符号链接。
- 写入顺序由 `writeConfigEdits` 保证：新条目在配置文件 rename 之前加入，新文件因此从不引用不存在的条目。

command SecretRef：

- 不经过 shell，只执行配置中的 argv。
- 最长 5 秒。
- stdout 最大 4096 bytes，只移除一个末尾换行。
- 子进程只继承最小环境变量集合。
- 已解析 Secret 会在向用户报告错误前脱敏。短于 6 个字符的值不参与脱敏：这种长度的字符串会命中普通词句和数字，把输出整体打码却保护不了任何东西。所有已知值先在原文上找出全部命中位置，重叠或相邻的区间合并后一次性替换，所以一个 Secret 是另一个的前缀或两者部分重叠时，也不会留下半截明文。

`.env` / `.env.local` 加载：

- 所有 CLI 子命令（`serve`/`check-config`/`doctor`/`backup`/`configure`/`admin-account`/`pairing`/`clients`）启动时用 Node 内置的 `.env` 解析加载当前工作目录下的 `.env.local` 与 `.env`；文件缺失时静默跳过。
- 只按 CWD 解析，不向上递归查找目录。
- 只有 `KEY=value` 形式的行算赋值（支持 `export` 前缀、引号、引号内多行与行尾 `#` 注释；文件开头的 BOM 与 CR 行尾会先被归一化）。`KEY: value` 这种冒号写法不是赋值，这样的行会被忽略。
- 优先级：真实环境变量 > `.env.local` > `.env`；compose `environment:`/`env_file:` 等方式注入的值不会被覆盖。
- 两份文件均已被 `.gitignore` 排除，用于本地开发便利；生产部署仍应使用环境注入。

不要把真实 Token/API key 写进文档、测试、日志或提交。

## 顶层结构

| Section | 用途 |
| --- | --- |
| `version` | 当前只接受 `1` |
| `data_dir` | Serve lock 与运行数据根目录 |
| `timezone` | 默认 IANA 时区 |
| `telegram` | 可选段：Token、Bucket 窗口、Chat/Topic allowlist、Sticker Set。整段省略或没有 token 时 Telegram 停用，只运行 Admin Panel 与 Playground 虚拟房间；段内 `chats` 可为空数组 |
| `discord` | 可选段：Token、Bucket 窗口、频道 allowlist、管理员。与 `telegram` 独立，可以只配其一或两者同时运行；整段省略或没有 token 时 Discord 停用。所有 ID 是字符串，见 [Discord 段](#discord-段) |
| `providers` | 内置或自定义 Provider 别名 |
| `agent` | 可选段：对话模型、Prompt、并发与限流、上下文保留策略、全局 Token 预算；整段可省略 |
| `vision` | 可选段：Sticker 视觉模型、thinking 级别、并发、Prompt 版本和预算 |
| `dictionary` | 可选的辞典自动注入模式（`injection_mode`） |
| `tool_model` | 可选的系统级辅助模型（辞典融合等）；缺省继承全局 Agent 设置 |
| `mcp` | 可选的 stdio/Streamable HTTP Server |
| `admin` | 必填的 Admin Panel（审计只读 + 受控管理写端点）；`enabled` 可省略，缺省为 `true` |
| `developer` | 可选的开发者配置；`record_model_payloads`、`record_agent_thinking` 与 `agentation`（面板 Agentation 工具栏）均缺省为 `false` |
| `models_dev` | 可选；`api_url` 是面板添加模型时读取模型元数据（上下文、输出上限、多模态、价格）的目录地址，缺省 `https://models.dev/api.json`，必须是不带凭据与 fragment 的 HTTP(S) 地址，镜像须返回相同格式；可在 Admin「Developer」页修改 |
| `image` | 可选的图片生成，见 [Image 生成](#image-生成) |
| `web_fetch` | 可选的 `web_fetch` 设置，见 [web_fetch](#web_fetch) |
| `retention` | 审计/调度数据的在线保留天数、备份份数与已读警告保留天数（可选 `warning_read_days`，缺省 30 天；改动后需重启生效）。聊天消息、Revision、Media、Conversation Context 与原始 Update 不参与该清理 |
| `paths` | SQLite、媒体缓存和备份目录 |

## Telegram Chat 与 Topic

```jsonc
{
  "telegram": {
    "token": { "env": "TELEGRAM_BOT_TOKEN" },
    "process_bot_messages": false,
    "sticker_trigger_enabled": false,
    "bucket_window_seconds": 15,
    "bucket_max_seconds": 15,
    "bucket_bump_seconds": 0,
    "chats": [
      {
        "id": -1001234567890,
        "instructions_file": "prompts/chat-1001234567890.md",
        "timezone": "Asia/Shanghai",
        "topic_ids": [100, 200],
        "ignored_user_ids": [123456789, 987654321],
        "provider": "google",
        "model": "gemini-3.7-flash",
        "thinking_level": "high",
        "group_memory": { "enabled": true, "idle_minutes": 30 },
      },
    ],
  },
}
```

规则：

- 整段 `telegram` 可以省略；段存在时 `token` 也可省略。没有 token 即「Telegram 停用」：服务照常启动，Panel 与虚拟房间可用，但没有 grammy 实例、不处理任何 Telegram Chat。SecretRef 解析为空串（如环境变量设为空）同样是停用（`EmptySecretError`）。token 的 SecretRef 取不到（环境变量未设、jar 无此项、命令失败）是配置异常，不是停用。`chats` 可以是空数组；Chat 通常等 Bot 进群后由 `/allowlist` 或面板补上。
- `bucket_window_seconds` 是全局 Agent 会话节拍，单位秒，示例值为 15，也是一个 Bucket 的**最短**收集时间。`0` 表示有新消息时不额外延迟，但不会创建空会话。deadline 锚点、按 Chat 串行、轮中途不交出批次与 attach 到运行中 Invocation 的规则统一见 [Telegram 与 Agent 流程：会话节拍与 Bucket](telegram-agent-flow.md#会话节拍与-bucket)；运行结束后是否继续等待下一个 Bucket 由 `agent.context.idle_grace_seconds` 决定，见「Conversation Context」。
- `bucket_bump_seconds`（可选，缺省 `0`）与 `bucket_max_seconds`（可选，缺省等于 `bucket_window_seconds`）把固定窗口变成自适应窗口：bump 是每条能开 Bucket 的消息把 deadline 往后推的秒数，max 是从首条消息起算的收集上限，延长公式见 [自适应延长](telegram-agent-flow.md#自适应延长)。三者都是 0–300 的整数秒，`check-config` 要求 `bucket_max_seconds >= bucket_window_seconds`。两项都省略时就是固定窗口；`max` 缺省跟随 window 而不是常量 15，所以只写了 `bucket_window_seconds: 30` 的配置是固定 30 秒。三项都属热更新白名单，修改只作用于之后新开的 Bucket（见「运行时配置热更新」与 [节拍快照与热更新](telegram-agent-flow.md#节拍快照与热更新)），可在 Admin「Telegram」页编辑。开桶时的解析入口是 `resolveBucketTiming`（`src/platform/config/resolve.ts`）。
- `process_bot_messages` 控制是否处理其他 Bot 的消息。`false` 时其他 Bot 的新消息与编辑只保留 Update 审计，完全不入库。`true` 时它们会入库，但永远不能创建 Bucket、命中 participation 触发或刷新注意力窗口：已有 collecting Bucket 时直接加入；否则暂存，等下一条真人消息创建 Bucket 时，按 Telegram 时间顺序排在该真人消息之前一并收入（仅收未进过任何 Bucket、晚于该 Conversation 上一个 Bucket 起点、且在 `/cut_topic` 截断之后的最新 `agent.history_messages` 条）。这样两个 Bot 无法互相唤醒形成死循环。自己发送的 Update 始终忽略。属热更新白名单，改动中止 Telegram 的 running Invocation，见「运行时配置热更新」。带 `sender_chat` 的消息（匿名管理员、以频道身份发言、关联频道自动转发）不算 Bot 消息：Telegram 为兼容会在 `from` 里放一个占位 Bot（如 GroupAnonymousBot），实际作者是 `sender_chat`，按真人消息处理。
- `sticker_trigger_enabled` 可选，默认 `false`。关闭时，单独收到的人类 Sticker 仍会持久化，但不会创建 Bucket 或触发 Invocation；已有 collecting Bucket 时仍会加入。设为 `true` 后，单独的 Sticker 可以创建 Bucket。
- `mention_typing_enabled`（可选，boolean，默认 `true`）控制真人在群里 @ Bot 时 runtime 是否自动显示“正在输入”；设为 `false` 后只剩模型自己调用的 `typing`。触发条件与停止时机见 [长活 Invocation 与热注入](telegram-agent-flow.md#长活-invocation-与热注入)。不在热更新白名单中，修改后需要重启。
- Chat ID 必须是非零安全整数且不可重复。
- 未配置 `topic_ids`：允许该 Chat 的普通消息与所有 Topic。
- 配置 `topic_ids`：只允许列出的正整数 Topic ID；未列出的 Topic 被审计为拒绝。
- Forum Topic 按 `(chat_id, message_thread_id)` 隔离 Conversation。
- `group_memory`（可选）开启群聊记忆：Chat 安静 `idle_minutes`（缺省 30）后，后台 sleeping worker 把未整理的本地日期消息交给系统工具模型，生成带 Telegram message-id 区间的日期事件摘要；已完成日期的消息不必等空闲。模型通过 `search_group_memory` 按日期/关键词回忆摘要，再用 `read_group_messages` 回放原始消息；`read_group_messages` 与 `search_member_messages` 直接读原文，不依赖该开关。该功能只用系统级 `tool_model`（缺省继承全局 agent 模型），不影响 Memo Pad，也不自动注入摘要；详见 [telegram-agent-flow.md](telegram-agent-flow.md#群聊记忆sleeping)。正数 Chat ID（私聊）也可以开启，但功能面向群聊设计。`thirty_hour_clock`（可选，`off` | `non_overlapping` | `overlapping`，缺省 `off`）借用日本放送业的 30 小时制，只改变带日期搜索覆盖的 Chat 本地时段：`off` 为当日 0–24 时，`non_overlapping` 为当日 6 时至次日 6 时，`overlapping` 为当日 0 时至次日 6 时；整理与归档仍按自然日。
- `participation`（可选）配置此 Chat 的定时活跃时段、触发关键词与注意力窗口，见「定时活跃（participation）」。
- `proactive_reply`（可选）配置此 Chat 的主动回复概率与保底，见「主动回复概率（proactive_reply）」；正数 Chat ID（私聊）上显式配置会被 `check-config` 拒绝。
- `decision_gate`（可选）配置此 Chat 的入场闸门覆盖，可写 `enabled`、`mode`、`threshold`、`history_messages`、`pending_messages`、`instructions` 六项，逐项继承全局段，见「入场闸门（decision_gate）」；`model`、`base_url`、`api_key`、`timeout_ms` 是全局字段，写在 Chat 上会被 schema 拒绝，正数 Chat ID（私聊）上显式配置整个对象会被 `check-config` 拒绝。
- `ignored_user_ids`（可选）是此 Chat 内要忽略的 Telegram User ID 数组；必须是唯一的正安全整数。匹配 `message.from.id` 的新消息和编辑只保留 Update 审计，不写入 Message、Revision、Media 或 Bucket，也不会进入实时或启动追赶 Invocation 的 Context。命令同样被丢弃，只有 `BOT_COMMAND_CATALOG` 中 `ignoredPassthrough` 为 true 的命令（如 `/help`、`/unignoreme`）在实时新消息中放行；`/ask` 是特例，实时与启动追赶的新消息都放行。成员可用 `/ignoreme`、`/unignoreme` 自助增删自己的 ID；放行命令的行为见 [Bot Commands](telegram-agent-flow.md#bot-commands) 与 [/ask 与 ask-only 参与模式](telegram-agent-flow.md#ask-与-ask-only-参与模式)。其他成员消息中若 Reply 快照指向被忽略用户，该引用同样不保存。该字段不匹配 `sender_chat` 身份，支持热应用；已入库的旧消息不会追溯删除。
- `instructions_file`（可选）指向该 Chat 的附加系统提示 Markdown 文件，缺省时为空；提示内容不提供额外授权。
- `provider` / `model` / `thinking_level`（可选）是此 Chat 的按群模型覆盖：全局 `agent.provider` / `agent.model` / `agent.thinking_level` 作为默认值，缺省逐项继承（`resolveAgentSettings`）。`provider` 与 `model` 必须成对出现，只写其一会被 `check-config` 直接拒绝；`thinking_level` 可独立覆盖，不必随模型一起写。生效模型按「Chat 覆盖 → 全局默认」逐项解析，该组合必须合法：覆盖模型必须在该 Provider 下存在、支持 text，`thinking_level` 必须被解析后的生效模型接受，否则严格报错。每次 Invocation 从运行快照按此解析模型与思考档；运行中的 Invocation（含 attach 的批次）沿用启动时冻结的快照，下一次 Invocation 才用新值。Topic 共用所在 Chat 的设置，私聊同理；群迁移按已有 `resolveChatConfig` 规则解析到迁移前 Chat 的配置。
- 修改 Topic 或其它非热字段后必须重启，并比较 `check-config` 与 `serve_started` 的 `config_hash`；已有 Chat 只有 `topic_ids` 与 `timezone` 需要重启，新增或删除 Chat 以及已有 Chat 的其余字段（如 `instructions_file`、`mcp`）都属于热更新白名单（删除 Chat 会停跑但保留数据），见「运行时配置热更新」。
- Chat 没有每日 Invocation 次数上限，也不设 Token 硬上限；Token 只按 Chat 归属统计，唯一硬上限是全局 `agent.daily_budget.max_tokens`。
- `admins`（可选）是 Telegram User ID 数组，Bot 管理员白名单的唯一事实源；只有管理员能执行管理员命令，哪些命令只限管理员以 `src/orchestration/bot-commands/catalog.ts` 的 `BOT_COMMAND_CATALOG` 中 `tier: 'admin'` 的条目为准（如 `/pause`、`/model`、`/allowlist`）。属热更新白名单，见「运行时配置热更新」。

## 定时活跃（participation）

默认情况下，任何可触发消息都会开 Bucket 并启动 Agent 会话。`participation` 让管理员把群聊改成「按时间表活跃」：时段内行为与默认完全一致，时段外只有命中触发的消息才能唤醒会话。放行判定、四类触发、注意力窗口与 `ask_only` 的运行期行为见 [Telegram 与 Agent 流程：定时活跃与注意力窗口](telegram-agent-flow.md#定时活跃与注意力窗口)；本节只列字段、覆盖关系与校验。

```jsonc
{
  "telegram": {
    "participation": {
      "active_windows": [
        { "start": "09:00", "end": "12:00" },
        { "start": "20:00", "end": "01:00", "days": [5, 6, 7] },
      ],
      "trigger_keywords": ["塑料碗", "wan"],
      "attention_window_seconds": 300,
    },
    "chats": [
      {
        "id": -1001234567890,
        "participation": {
          "active_windows": [{ "start": "00:00", "end": "24:00" }],
          "trigger_keywords": ["运维"],
        },
      },
    ],
  },
}
```

- `participation` 可挂在 `telegram`（全局默认）与 `chats[]`（每 Chat）两处；两处都不配置时该 Chat 保持默认行为。
- `ask_only`（可选，默认 `false`）：全局与 Chat 均可设，Chat 上显式 `false` 覆盖全局 `true`。为 true 时覆盖本节的时段、关键词与注意力窗口规则，只有 `/ask` 能创建或加入 Bucket，见 [/ask 与 ask-only 参与模式](telegram-agent-flow.md#ask-与-ask-only-参与模式)。面板写入规则（省略保留、`null` 删除覆盖、`false` 退出全局 `true`）见 [admin-panel.md](admin-panel.md#chats-页端点)。
- `active_windows`（可选）：每天重复的活跃时段。`start` 与 `end` 是 `HH:MM` 本地时间，`end` 额外允许 `24:00`（表示到当日结束）；`end` 小于 `start` 表示跨午夜并归属开始日（`23:00-01:00` 配 `days: [5]` 覆盖周五 23:00 到周六 01:00）；`days`（可选）为 ISO 星期 `1`–`7`，1 是周一，省略表示每天。判定是半开区间 `[start, end)`。
- 时段按 Chat 时区解释：`chats[].timezone`，缺省用顶层 `timezone`。
- **每群覆盖全局**：`chats[].participation.active_windows` 存在即整体替换全局值；`[]` 表示该 Chat 没有时段，只能靠触发唤醒。
- `trigger_keywords`（可选）：**每群追加**到全局列表；匹配消息的 `text` 与 `caption`，大小写不敏感。`[]` 表示没有关键词触发。
- `attention_window_seconds`（可选，默认 300）：命中后窗口的长度；同样每群覆盖全局。
- 私聊不受 `participation` 影响（即使配置了全局时段）；在正数 Chat ID（私聊）上显式写 `participation` 会被 `check-config` 拒绝。
- `active_windows` 与 `trigger_keywords` **不设条数上限**。启动期会预编译时段、将关键词小写化，并复用时区 Formatter，减少重复解析；逐消息匹配仍遍历时段与关键词，成本随列表长度和消息文本长度增长。`attention_window_seconds` 有上界，表达「永久活跃」应写 `00:00-24:00`。
- 修改后热应用（`ParticipationRegistry` 按发布代数重编译）。

## 主动回复概率（proactive_reply）

默认关闭。开启后，**普通群聊批次**在创建或 attach Invocation 之前先经过一次按群计数的概率抽样，直接唤起不受影响。判定顺序、保底计数、未命中批次的去向与日志见 [Telegram 与 Agent 流程：主动回复概率调度](telegram-agent-flow.md#主动回复概率调度)；本节只列字段、覆盖关系与校验。

```jsonc
{
  "telegram": {
    "proactive_reply": {
      "enabled": false,
      "base_probability": 0.2,
      "increment": 0.1,
      "hard_pity": 8,
    },
    "chats": [
      {
        "id": -1001234567890,
        "proactive_reply": {
          "enabled": true,
          "base_probability": 0.1,
          "hard_pity": 12,
        },
      },
    ],
  },
}
```

- 字段可挂在 `telegram`（全局默认）与 `chats[]`（每 Chat）两处，按字段逐项继承；两处都缺省时 `enabled = false`、`base_probability = 0.2`、`increment = 0.1`、`hard_pity = 8`。
- `base_probability`、`increment` 与 `hard_pity` 共同决定每次抽样的命中概率，`hard_pity` 是硬保底：到达该次连续抽样必定命中。概率公式、哪些消息算直接唤起、以及修改这三个参数后保底计数何时清零，见 [主动回复概率调度](telegram-agent-flow.md#主动回复概率调度)。
- 私聊不受影响：私聊消息始终按直接对话处理；正数 Chat ID 上显式写 `proactive_reply` 会被 `check-config` 拒绝。
- 某个 Chat 的入场闸门处于 `enforce` 时，该 Chat 的 `realtime` 批次不做抽样，见 [主动回复概率调度](telegram-agent-flow.md#主动回复概率调度)。
- Admin Chats 页的会话策略摘要显示本群实际生效的主动回复（继承全局的标「（继承）」，继承来的关闭不显示），More actions →「编辑主动回复概率」可编辑本群模式：跟随全局、关闭、或自定义三个参数；保存后热应用。

## 入场闸门（decision_gate）

默认关闭。开启后，到期的群聊 `realtime` 批次在新开或 attach Invocation 之前，先问一次小的决策模型「这批值不值得交给主模型」。接线位置、适用范围、`shadow`/`enforce` 的运行期效果、失败处理、并发上限与决策行见 [Telegram 与 Agent 流程：入场闸门（Decisions）](telegram-agent-flow.md#入场闸门decisions)；本节只列字段、覆盖关系与校验。

```jsonc
{
  "telegram": {
    "decision_gate": {
      "enabled": true,
      "mode": "shadow",
      "threshold": 0.57,
      "history_messages": 10,
      "pending_messages": 10,
      "timeout_ms": 3000,
      "model": "typesafe/jev-1.14",
      "base_url": "https://openrouter.ai/api/alpha",
      "api_key": { "jar": "decision-gate" },
    },
    "chats": [
      {
        "id": -1001234567890,
        "decision_gate": { "mode": "enforce", "threshold": 0.7, "instructions": "Would {{ bot.name }} reply here?" },
      },
    ],
  },
}
```

规则：

- 全局段 `telegram.decision_gate` 有十个字段，Chat 覆盖 `telegram.chats[<id>].decision_gate` 只能写前六项，逐字段继承（Chat → 全局 → 默认）；全局段缺席即全部取默认值。`resolveDecisionGate`（`src/platform/decision-gate.ts`）是唯一解析入口。面板端点是逐字段补丁：省略的字段保留，`null` 删除该字段；面板、CLI 与 MCP 的写法与密钥规则见 [admin-panel.md](admin-panel.md#api)。
- 字段与默认值：

  | 字段 | 默认 | 层级 | 说明 |
  | --- | --- | --- | --- |
  | `enabled` | `false` | 全局、Chat | 关闭时零影响 |
  | `mode` | `shadow` | 全局、Chat | `shadow` 只记录判断结果、不改变调度；`enforce` 让被拒绝的批次不进入主模型 |
  | `threshold` | `0.57` | 全局、Chat | 回答的 P(yes) 大于等于它即送入；与 `model`、`instructions` 绑定 |
  | `history_messages` | `10` | 全局、Chat | 送出的历史条数，0–50，0 表示不带历史 |
  | `pending_messages` | `10` | 全局、Chat | 送出的批内条数，1–50 |
  | `instructions` | 见下 | 全局、Chat | 提问文本，支持两个占位符 |
  | `model` | `typesafe/jev-1.14` | 仅全局 | 请求里的决策模型 id |
  | `base_url` | `https://openrouter.ai/api/alpha` | 仅全局 | 客户端在末尾接 `/decisions` |
  | `api_key` | 无 | 仅全局 | SecretRef，不接受明文 |
  | `timeout_ms` | `3000` | 仅全局 | 500–10000，密钥解析与 HTTP 请求共用的总预算 |

- `instructions` 整段替换默认提问。默认文本是：`A group chat has an AI member named {{ bot.name }} (@{{ bot.username }}), described in \`bot\` and shown as \`{{ bot.name }} [bot]\`. \`pending\` holds the new messages since the bot last looked; \`history\` holds earlier messages. Would the bot, behaving like a friendly regular member, send a reply after reading \`pending\`?`。两个占位符分别替换为 Bot 的显示名与用户名（取自连接身份，不调用 Telegram API）；未知占位符原样保留，不会让请求失败。自定义文本必须仍是一个是非题，且「是」表示应当送入，因为判定固定为「P(yes) ≥ `threshold`」；换了提问以后 0.57 这个默认阈值不再有依据，应先用 `mode: "shadow"` 重新观察再切 `enforce`。消息正文只放在请求的 `state` 里，永不拼进 `instructions`。
- `api_key` 是 SecretRef：`{ "jar": "<条目名>" }` 走 keychain（面板里叫「密钥」），也可以用 `env` 或 `command`。已经配了 OpenRouter Provider 的部署可以直接引用同一个条目，不必再存一份。`api_key` 只在全局段：全局 `enabled: true`，或任意一个群在 Chat 覆盖里把 `enabled` 设为 `true`，都要求全局段写了 `api_key`，否则 `check-config` 拒绝；它只查字段在不在，不解析引用。每次决策都会重新 `resolve`，所以面板里轮换条目、手工改文件、改引用指向都在下一次决策生效，不需要重启；引用悬空（条目或环境变量不存在、`command` 失败或超过 `timeout_ms`）不会在加载时报错，只会在运行时暴露——闸门按「异常一律送入」处理并记一条 `secret_unresolved` 的决策行，因此 `doctor` 的探测是必做项。
- `base_url` 必须是 HTTPS、不带凭证，也不能带 query 或 fragment（客户端只会在末尾接 `/decisions`）。请求带 `Authorization: Bearer <key>`，禁止重定向。
- 全部字段热更新（`telegram.decision_gate.*` 与 `telegram.chats[<id>].decision_gate.*`），包括 `api_key`、`base_url` 与 `model`，见「运行时配置热更新」。请求期间配置变化时，决策结果按当时已发布的配置复核，见 [入场闸门（Decisions）](telegram-agent-flow.md#入场闸门decisions)。

## Sticker Set

```jsonc
{
  "telegram": {
    "sticker_sets": [{ "alias": "cats", "name": "TelegramStickerSetName", "note": "调侃朋友时使用" }],
  },
}
```

- `name` 是 Telegram Sticker Set 名称，也是 Set 的身份：按大小写不敏感比较且必须唯一，同步后存储里换成 Telegram 返回的规范写法。面板添加后不能改指向，要换 Set 只能删除后重新添加。
- `alias` 是昵称，仅在已配置的 Set 之间唯一；模型在贴纸目录里看到它，并可作为 `search_stickers` 的 `set` 过滤。改名保留同一存储行、贴纸与索引。
- `note`（可选，1–500 字符）是运营者写的使用说明，随贴纸目录给模型看，说明这个 Set 什么时候合适。
- 只允许发送配置中的 Set。整个列表热更新（见「运行时配置热更新」）；Set 在启动与新增时同步，后台以单并发建立视觉索引。删除的 Set 保留存储行与分析结果，重新添加同名 Set 时复用。

## Discord 段

`discord` 段与 `telegram` 段独立、结构平行，同样可选：整段省略，或段内没有 `token` 都是「Discord 停用」（服务照常启动，Panel 与虚拟房间可用，没有 Gateway 连接，见 [operations.md](operations.md#discord-停用)）；可以只配 Discord、只配 Telegram 或两者同时运行。`RawConfig.discord` 与 `RawConfig.telegram` 一样始终存在：缺段时 `resolveDiscordSection` 补 `DISCORD_DEFAULTS`（`process_bot_messages: false`、`bucket_window_seconds: 15`、`chats: []`）。面向用户的写法与创建 Bot 应用的步骤在[用户手册的 Discord 配置页](../apps/docs/content/zh/docs/configuration/discord.md)，运行时接入见 [discord-host.md](discord-host.md)。

```jsonc
{
  "discord": {
    "token": { "jar": "discord" },
    "process_bot_messages": false,
    "bucket_window_seconds": 15,
    "admins": ["123456789012345678"],
    "participation": { "at_only": true },
    "chats": [
      {
        "id": "1122334455667788990",
        "timezone": "Asia/Shanghai",
        "group_memory": { "enabled": true },
      },
    ],
  },
}
```

- **字段范围**：`token`（SecretRef，可省略）、`process_bot_messages`（必填）、`mention_typing_enabled`、`bucket_window_seconds`（必填）/`bucket_max_seconds`/`bucket_bump_seconds`、`participation`、`chats`（必填）、`admins`。**没有** `sticker_trigger_enabled`、`sticker_sets`、`proactive_reply`、`decision_gate`；Chat 条目没有 `topic_ids`、`proactive_reply`、`decision_gate`，其余字段（`timezone`、`instructions_file`、`ignored_user_ids`、`group_memory`、`participation`、`dictionary_injection_mode`、`mcp`、`provider`、`model`、`thinking_level`）与 Telegram 的 `ChatSchema` 同名同义。所有对象都是严格对象，写了不存在的字段会被 Schema 拒绝。
- **ID 一律字符串**：`chats[].id`、`admins[]`、`ignored_user_ids[]` 用 `DiscordIdSchema`（`^[1-9][0-9]{16,19}$`）。原因是 Snowflake 超过 `Number.MAX_SAFE_INTEGER`，而配置由 `jsonc-parser` 解析成 JS number，数字字面量在解析那一步就丢了精度，所以数字 ID 在 Discord 段直接被 Schema 拒绝；Telegram 段保持整数。`validateDiscordSection`（`src/platform/config/discord-semantics.ts`）另查「不超过 SQLite 行 ID 上限（`MAX_SQLITE_ROW_ID`，对十进制字符串做 `BigInt` 比较）」与频道 ID 不重复。跨宿主共用的类型把 Chat ID 放宽成 `number | string`，一律经 `BigInt(entry.id)` 比较，不允许对 ID 调用 `Number()`；按宿主写配置的接口（`BotCommandConfigWriter`、`ConfigReloader`）都带 `ConfiguredChatTarget`（宿主 + 条目 ID），Discord 的写入落在 `discord.chats[…]` 且 ID 以字符串原样写回。
- **参与策略**：`discord.participation` 与 `chats[].participation` 用 `DiscordParticipationSchema`——`active_windows`、`trigger_keywords`、`attention_window_seconds` 与 Telegram 相同，`ask_only` 换成 `at_only`；两个段各自只接受自己的开关，Telegram 段拒绝 `at_only`，Discord 段拒绝 `ask_only`。Discord 频道恒为群（没有私聊），Telegram 用 `id > 0` 判私聊的规则只留在 Telegram 分支。`at_only` 的运行期行为见 [discord-host.md](discord-host.md#参与闸门与-at_only)。
- **Bucket 节拍**：`resolveBucketTiming(config, 'discord')` 读 `discord.*`，缺省规则与 Telegram 相同（`bucket_max_seconds` 缺省等于窗口，`bucket_bump_seconds` 缺省 0）；`semantics.ts` 的 `bucket_max_seconds >= bucket_window_seconds` 与 `idle_grace_seconds` 约束按 `HOST_KINDS` 循环，自动覆盖 Discord。两个宿主的节拍互不影响，开桶时的值写进各自 Bucket 行。
- **投影与校验**：`projection.ts` 的 `configuredChats`、`allConfiguredChats`、`mapConfiguredChats`、`hostIntakeSettings`（Discord 的 `sticker_trigger_enabled`、`proactive_reply`、`decision_gate` 为 `undefined`）、`resolveChatConfig`、`storedChatsForConfig` 各有 Discord 分支；`plaintextSecrets` 认 `discord.token`。
- **启动守卫**：`runtime/index.ts` 只在「面板显式关闭，且 Telegram 与 Discord 都没有 token」时拒绝启动；只配 Discord 能正常启动。
- **字数上限**：`agent.send_max_text_length` 的上限仍是 4096，Discord 实际生效的是它与 2000 中较小的一个（`resolveConversationPolicy` 的 `delivery.maxTextLength`）；配置了 Discord 且该字段显式设置并大于 2000 时出现常态警告 `discord_send_max_text_length`（载荷带设置值与 2000），未显式设置不警告，见 [admin-panel.md](admin-panel.md#api)。

### 字段生命周期矩阵

热更新的分类只在 `diff-merge.ts` 定义，`discord.*` 与 `telegram.*` 的同名字段共用同一张表（`HOT_PATHS` 列了 `discord.admins`、`discord.token` 与三个 Bucket 字段，按 Chat 的正则带上 Discord 的纯数字 ID），`diff.ts` 的 `mergeChats`/`mergeChat` 对两个段用同一份合并代码。`test/discord/config-lifecycle.test.ts` 用真实 `diffConfig` 逐字段钉住这张矩阵，`test/docs/lifecycle.test.ts` 钉住用户手册里的同一批结论。没列出的字段默认 restart。

| 字段 | 生命周期 | 生效方式 |
| --- | --- | --- |
| `discord.token` | 热 | 整个 SecretRef 当一个值比较（不逐个合并 `jar`/`env`/`command`）；每次应用都重新解析，按**解析后的值**判等，交给 Discord 连接管理器：值不变不重连，被引用 keychain 条目轮换会重连；坏的 SecretRef 发布 `config_error`（`token_unreadable`）并停掉现有实例，本次应用照常成功 |
| `discord.chats` 的新增与删除 | 热 | 白名单、参与规则与 `resolveChatConfig` 都读发布后的配置；删除在发布时停止该频道的运行中 Invocation 与长任务（`chat_removed`，日志事件 `discord_chat_removed`），之后 Memo Pad 对该频道的写入以 `chat_removed` 拒绝；**不删除**已存数据（面板删除才删） |
| `discord.chats[<id>]` 的 `instructions_file`、`provider`、`model`、`thinking_level`、`ignored_user_ids`、`dictionary_injection_mode` | 热 | 仅限发布前后都存在的 Chat；`instructions_file` 内容变化会重建该 Conversation 的 Context |
| `discord.participation`、`discord.chats[<id>].participation`（含 `at_only`） | 热 | `ParticipationRegistry` 按发布代数重编译，下一条消息的判定用新值 |
| `discord.chats[<id>].group_memory` | 热 | 开关变化时走 fence、中止、等落定、重建 Context 的切替；与 Telegram 同一套 |
| `discord.chats[<id>].mcp` | 热 | 绑定收窄停掉该频道的运行并重建 Context，纯增宽不打断 |
| `discord.bucket_window_seconds`、`bucket_max_seconds`、`bucket_bump_seconds` | 热 | 只作用于之后新开的 Bucket，开桶时的值写在 Bucket 行里 |
| `discord.admins` | 热 | 命令执行时直接读运行中的配置 |
| `discord.process_bot_messages` | 热 | 每条消息读当前发布值；值变化时中止 Discord 的 running Invocation（`process_bot_messages_changed`），Telegram 与房间不受影响；与 Telegram 同一套 |
| `discord.chats[<id>].timezone` | 重启 | 与 Telegram 一致 |
| `discord.mention_typing_enabled` | 重启 | 不在白名单里 |

要让 `timezone`、`mention_typing_enabled` 热更新就得连 Telegram 的同名字段一起改，没有放进第一版。应用流程本身（两遍校验、`candidate_invalid`、待重启字段的记录、原子发布、失败码、`publish_incomplete` 的重跑）宿主中立，Discord 不另写；token 的连接生命周期（应用不等连接、最新配置赢、切换期间不开工、停止流程）见 [discord-host.md](discord-host.md#连接生命周期)。

## Provider

内置 Provider 复用 Pi AI 的供应商目录：baseUrl、API 适配器、认证与供应商特有逻辑都由 Pi 提供，但**模型列表必须在配置里显式写出**。Pi 目录里有、配置里没写的模型，运行时不可用——`models[]` 同时充当「启用模型」子集，Telegram `/model` 的列表也只列配置里的模型。

```jsonc
{
  "providers": {
    "google": {
      "kind": "builtin",
      "provider": "google",
      "api_key": { "env": "GOOGLE_API_KEY" },
      "models": [
        {
          "id": "gemini-3.7-flash",
          "reasoning": true,
          "thinking_levels": ["low", "medium", "high"],
          "input": ["text", "image"],
          "context_window": 1048576,
          "max_tokens": 65536,
          "cost": { "input": 0.3, "output": 2.5, "cache_read": 0.075, "cache_write": 0.3 },
        },
      ],
    },
  },
  "agent": {
    "provider": "google",
    "model": "gemini-3.7-flash",
  },
}
```

`provider` 是 Pi 的供应商 id，必须同时满足：目录非空、目录内至少有一个模型的 API 属于受支持的四类（混合目录可用）、`baseUrl` 有具体取值、带 `auth.apiKey`。不满足时 `check-config` 直接拒绝（`mistral`、`google-vertex`、`cloudflare-workers-ai` 等都不满足）。builtin 的 `api` 由 Pi 目录推导，`base_url` 取自 Pi，两者都不写进配置。

预设菜单对混合目录的供应商照常开放，记录的 `api` 是目录里第一个受支持的 adapter，优先级为 `openai-completions` → `openai-responses` → `anthropic-messages` → `google-generative-ai`（如 OpenRouter 记录 `openai-completions`）；运行时每个配置模型仍按自己目录条目的 api 派发（`builtinModelApi`），预设的 `api` 只用于模型发现的列表端点选择。

新增 Provider 的预设菜单（面板 `GET /provider-presets` 与 `configure` 向导，共用 `listBuiltinPresets()`）另外排除 Coding / Agent 订阅套餐：`github-copilot`（目录混合了受支持的 API，不排除会凭优先级 fallback 进入菜单）、`kimi-coding`、`zai`（Pi 的 base URL 是 GLM Coding Plan 端点）、`zai-coding-cn`、`qwen-token-plan*`、`xiaomi-token-plan-*`，名单在 `src/platform/builtin-providers.ts` 的 `SUBSCRIPTION_PLAN_PROVIDERS`。这类套餐的条款面向交互式编程/Agent 工具，部分明确禁止后端或脚本调用，全天跑群聊有封号风险，所以不放进菜单防止误用。这只是菜单过滤：配置里已有的这类 alias 照常通过 `check-config`、列表、改 key 与运行；`POST /providers` 直接指定这些 id 也不拒绝。Pi 升级引入新的套餐预设时，`test/admin/providers.test.ts` 的特征匹配会失败，需要把新 id 补进名单。

自定义 Provider 必须显式声明 API 兼容层和模型元数据：

```jsonc
{
  "providers": {
    "gateway": {
      "kind": "custom",
      "base_url": "https://example.invalid/v1",
      "api": "openai-responses",
      "api_key": { "env": "GATEWAY_API_KEY" },
      "models": [
        {
          "id": "model-id",
          "reasoning": true,
          "compat": { "supports_developer_role": false },
          "input": ["text", "image"],
          "context_window": 128000,
          "max_tokens": 8192,
          "cost": { "input": 0, "output": 0, "cache_read": 0, "cache_write": 0 },
        },
      ],
    },
  },
}
```

可用 `api`：`openai-responses`、`openai-completions`、`anthropic-messages`、`google-generative-ai`。`google-generative-ai` 的 `base_url` 必须已经包含版本路径（例如 `https://generativelanguage.googleapis.com/v1beta`），Pi 不会再追加版本号。`anthropic-messages` 相反：Anthropic SDK 会自行追加 `/v1/messages`，注册模型时会把模型 `baseUrl` 末尾连续的 `/v1`（可带末尾 `/`）剥掉作为兜底，避免 OpenRouter 这类 OpenAI 风格根路径被拼成 `/v1/v1/messages`；其它 adapter 不改写 `base_url`。

Provider alias 必须匹配 `^[A-Za-z][A-Za-z0-9_-]{0,63}$`：它出现在 Admin API 的路径段和 reload 报告的 `providers.<alias>.*` 路径字符串里。

配置了 `agent.provider`/`agent.model` 时模型必须支持 text；若同时支持 image，用户 Photo/图片 Document 直接作为多模态输入，否则保留为 `read_image` capability 并由独立 `vision` 模型按需解析。配置了 `vision.provider`/`vision.model` 时模型必须支持 image，也负责 Sticker 的按需理解与后台索引；配置输出上限不能超过注册模型上限。未配置时的降级见下文「`vision` 约束」。

模型条目的可选字段 `nickname`（1–64 字符）只影响 Telegram 命令展示：设置后 `/status`、`/model`、`/effort` 用昵称替代 `provider / model`，`/model` 列表行只显示 `序号. 昵称`，不显示 Provider、模型 ID 或上游 `name`；未设置时保持原样。定位、切换与校验始终使用真实 `provider`/`model`，昵称不要求唯一，Admin Panel 继续显示真实名称。

### 模型 thinking 级别

`thinking_levels`（可选）列出这个模型接受的 thinking 级别，取值是 Pi 的 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，按这个顺序从弱到强；列表至少一项、不能重复，写入顺序无所谓。只有 `reasoning: true` 的模型可以写，非推理模型写了直接拒绝。

| 模型 | 接受的级别 |
| --- | --- |
| `reasoning: false` | 只有 `off` |
| `reasoning: true`，没写 `thinking_levels` | Pi 的默认：`off` 到 `high`；`xhigh` 与 `max` 必须显式声明 |
| `reasoning: true`，写了 `thinking_levels` | 列表里的级别 |

注册模型时声明的列表转成 Pi 的 `thinkingLevelMap`（`src/platform/thinking-levels.ts`）：没列的级别映射为 `null`，`xhigh` / `max` 映射为同名值，其余列出的级别不写映射，由各 API 适配器发送自己的取值（例如 Gemini 的 `LOW`）。这样 Pi 的 `getSupportedThinkingLevels` 与配置校验得到的是同一张表。

`agent.thinking_level` 必须是 agent 模型接受的级别，否则 `validateSemantics` 拒绝（`agent.thinking_level … is not supported by … (supported: …)`）。因此把 agent 模型的级别列表改得不再包含当前级别，会在写入前被拒绝：要先调整 `thinking_level`，再改模型。Chat 的 `thinking_level` 覆盖按同样的规则对照该 Chat 解析后的生效模型校验（`chat <id>.thinking_level … is not supported by …`）。

`vision.thinking_level`（可选）是 vision 分析的级别，写了就按同样的规则对照 vision 模型校验（`vision.thinking_level … is not supported by …`）。不写时由 `defaultVisionThinkingLevel`（`src/platform/thinking-levels.ts`）按模型推导：接受 `low` 就用 `low`，否则用最弱的非 `off` 级别；不推理的模型只有 `off`，不发送任何 reasoning 参数，`off` 同样不发送。Admin 的 `PUT /vision` 只换模型时会删掉新模型不接受的已存级别，见 [admin-panel.md](admin-panel.md#api)。

Admin Panel 从 models.dev 的 `reasoning_options` 预填级别（`src/platform/models-dev.ts` 的 `extractThinkingLevels`）：`effort` 的取值直接对应 Pi 级别，其中 `none` 是 `off`；`toggle` 额外提供 `off`；只有 `budget_tokens` 时取 Pi 能换算成预算的 `minimal`–`high`，预算本身不代表能关闭。models.dev 没有给出可选级别时（没有 `reasoning_options`、空列表即始终推理、只有开关）不预填，模型沿用 Pi 默认。与其它元数据一样，跨 Provider 或模糊匹配得来的级别需要管理员确认；缺失的级别不需要确认。

**已知限制（暂缓修复）：Anthropic 原生接口没有 adaptive thinking。** Pi 的 `anthropic-messages` 适配器只在模型带 `compat.forceAdaptiveThinking === true` 时按 effort 发送 thinking（`low`–`max` 原样传给 API），否则走 token 预算：`clampReasoning` 把 `xhigh` / `max` 折成 `high`，预算固定为 16384。Pi 的模型目录给 Opus 4.6+、Sonnet 4.6+ 与 Fable 5 标了这个字段，但本项目不使用 Pi 的模型目录（模型只来自配置 `models[]`），而 `anthropic-messages` 的 compat 白名单是空的（`src/platform/config/semantics.ts` 的 `COMPAT_FIELDS_BY_API`），配置里也写不进这个字段。结果是：经 builtin `anthropic` 或 `api: "anthropic-messages"` 的 custom Provider 调用这些 Claude 模型时，即使声明并选了 `xhigh` / `max`，实际也只按 `high` 的预算思考；这些模型是否仍接受预算模式，尚未用真实 API 验证。经 OpenRouter 等 `openai-completions` 路径调用不受影响，effort 会原样发送。同一原因还让这些模型丢了 Pi 目录里的 `supportsTemperature: false` 与 `supportsStrictTools`。Claude API 价格高，项目暂不直连，需要时再修：给 `anthropic-messages` 开放 `force_adaptive_thinking` compat 字段并在 `mapCompat` 映射，或在注册 builtin `anthropic` 模型时继承 Pi 目录里同 id 模型的 compat。

### 模型 compat

OpenAI (Chat Completions) 在细节上各有方言，`compat` 是 Pi 自动检测的覆盖开关。每个字段都可以省略，省略即「自动」（由 Pi 按 provider id 与 baseUrl 检测），因此升级 Pi 后检测改进会自动生效；写死一个值等于冻结它。

| 配置字段 | Pi 字段 | 适用 API | 取值（省略即「自动」） |
| --- | --- | --- | --- |
| `supports_developer_role` | `supportsDeveloperRole` | openai-completions、openai-responses | `true` / `false` |
| `thinking_format` | `thinkingFormat` | openai-completions | `openai`、`openrouter`、`deepseek`、`together`、`zai`、`qwen`、`string-thinking`（需要额外 kwargs 的取值不开放） |
| `max_tokens_field` | `maxTokensField` | openai-completions | `max_completion_tokens` / `max_tokens` |
| `requires_reasoning_content` | `requiresReasoningContentOnAssistantMessages` | openai-completions | `true` / `false` |
| `cache_control_format` | `cacheControlFormat` | openai-completions | `anthropic`（Pi 用 `??` 合并，无法强制关闭，因此是「自动 / anthropic」二态） |

模型的 API 不适用某个字段时 `validateSemantics` 直接拒绝；`anthropic-messages` 与 `google-generative-ai` 没有可开放的字段。Admin Panel 只显示当前 API 适用的字段，并能预填 `requires_reasoning_content`（models.dev 的 `interleaved.field === "reasoning_content"`），其余一律留在「自动」。

`configure` 向导与 Admin 的「获取模型列表」按 API 选择列表端点：OpenAI 系拼 `${base_url}/models`（Bearer）；Anthropic 系拼 `${base_url}/v1/models`（`x-api-key` + `anthropic-version`，按 `has_more`/`last_id` 翻页）；`google-generative-ai` 拼 `${base_url}/models`（`x-goog-api-key`，按 `nextPageToken` 翻页，只保留 `supportedGenerationMethods` 含 `generateContent` 的模型）；Vercel AI Gateway 是特例，拼 `${base_url}/v1/models`（Bearer，只保留 `type === "language"`）。该响应只用于发现可路由的模型 ID；`reasoning`、输入能力、上下文、输出上限与费用由供应商扩展字段、models.dev 或管理员确认后写入。

### 模型 tool schema 关键字

`tool_schema_keywords`（可选）决定这个模型的 Tool 定义里能带哪些 JSON Schema 关键字，由运行时而不是 Pi 读取（`src/platform/tool-schema.ts`）。省略即原样发送：Tool 参数按 TypeBox 写成什么样就发什么样。取值 `minimal` 时把 schema 收敛成「能折叠成解码文法的形状」：

- 丢掉只用于事后校验的注解（以 `ANNOTATION_KEYWORDS` 为准）：`minLength`、`maxLength`、`pattern`、`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`、`multipleOf`、`minItems`、`maxItems`、`uniqueItems`、`minProperties`、`maxProperties`、`default`、`format`、`$schema`、`patternProperties`；
- `anyOf` / `oneOf` 收敛成第一个带 `type` 的变体的那个类型（联合里的 `enum`、`pattern` 不保留）——文法折叠器拒绝「同一个值有两种读法」，无类型的属性在它看来正是这种歧义；`allOf`、`not`、`if`/`then`/`else`、`contains`、`propertyNames`、`dependent*`、`unevaluated*` 一并丢掉。没有变体带 `type` 时只能整段丢掉，属性退化成只剩 `description` 的文档。

为什么需要它：把 Tool 参数折叠成解码文法的端点会拒绝不认识的写法，而且是整个请求 400，模型一个 token 都没生成：

```
failed to translate request: folding the request grammar: grammar rejected:
tool "read" parameter schema: parameter "uri": unsupported schema keyword "minLength"
```

同一个端点还会在联合类型上再拒一次（`tool "brave__brave_web_search" parameter schema: parameter "goggles": more than one JSON reading of the same emitted value`）。

一次这样的失败就让 Invocation 以 `model_error` 结束，对应的 Bucket 落 `failed`，那批消息不重试（实际案例见 OpenRouter 上 `qwen/qwen3.8-27b:free` 路由到的 ModelRun）。收敛不会放松运行时的边界：每个 Tool 在自己的边界上重新校验参数（MCP Tool 用服务端发布的原始 schema 编译自己的校验器，与发给模型的那份副本无关），这些关键字本来就只是给模型的提示，不是强制手段。

主 Agent 的 Tool 注册表（含 allowlist 的 MCP Tool）按 agent 模型声明的 profile 发送，Vision 的 Sticker 分析 Tool 按 vision 模型声明的 profile 发送；两者各自读自己那条模型配置。Admin Panel 的模型编辑弹窗把它放在 thinking levels 之后，三态为 `Automatic` / `minimal`。

## Agent 与 Vision

`agent` 段整体可选：整段省略、写成 `null` 或空对象 `{}` 都通过配置校验，其余字段按 `AGENT_DEFAULTS`（`src/platform/config/resolve.ts`）自动填充——`daily_budget.max_tokens` 1_000_000_000、`max_concurrency` 4、`context_stop_ratio` 0.8、`history_messages` 20、`context`（`retained_sends_target` 20、`retained_sends_max` 30、`hard_token_ratio` 0.6、`ref_ttl_hours` 72、`idle_grace_seconds` 0、`max_wall_clock_seconds` 1800、`agent_cache_size` 32）、`rate_limits`（`sends_per_window` 100、`window_seconds` 300、`turns_per_injection` 24），语义校验（如 `retained_sends_target < retained_sends_max`、`hard_token_ratio <= context_stop_ratio`、`idle_grace_seconds` 与 `max_wall_clock_seconds` 的相互约束）按解析后的生效值执行。模型引用与 thinking 级别校验只在 `provider`/`model` 都给出时进行。

只有 `provider`/`model`/`thinking_level` 三元组决定会不会发起 Invocation：三者缺一即「agent 未配置」，加载时产生 warning 但照常启动；之后到期 Bucket 直接以 `skipped_budget`/`agent_unconfigured` 关闭而不创建 Invocation，attach 到运行中 Invocation、完成回执投递与启动补偿走同一闸门。热更新把三元组改成不完整后下一次到期同样跳过，补全即恢复；Chat 覆盖可逐项补齐三元组（`resolveAgentSettings`），全局未配、某 Chat 配齐时该 Chat 照常发起 Invocation。Admin 各模型视图此时以 `null` 字段表示未配置。

- `daily_budget.max_tokens`: 主 Agent 与聊天触发的 `read_image` 共享的全局每日 Token 上限；各 Chat 用量仍分别写入 `daily_usage`。它是防止循环、失控 Invocation 与 Tool loop 的安全熔断，不是成本预算，因此计的是一次模型调用涉及的全部 token：非缓存输入、缓存读取、缓存写入与生成（`meteredTokens`，`src/store/sleep.ts`）。模型是否收费、缓存是否便宜都不影响计量，免费模型同样受限。pi-ai 规范化后的 `input` 已扣除缓存读写，四项互不重叠，直接相加不会重复计数；Provider 原始 `total_tokens` 不参与计量。缓存读写仍在 `model_calls` 与 Admin Panel 的 Model call 明细里单列，`vision.daily_budget` 的 `vision_tokens` 同口径。
- `system_prompt_file`（可选）: 指向运维侧人格提示的 Markdown 文件，缺省为空 Prompt，路径相对配置文件目录，内容必须非空（剔除 HTML 注释后仍需有正文）。消息分区、安全边界、Tool 选择原则和副作用成功判定由代码内 Core Agent Protocol 固化；具体 Tool 的触发条件、禁用情形、调用顺序与收尾规则由 Tool description 固化，不应重复塞入人格文件。人格提示和 Chat 的 `instructions_file` 支持 `{{ agent.nickname }}`、`{{ agent.provider }}`、`{{ agent.model }}`、`{{ vision.provider }}`、`{{ vision.model }}`、`{{ timezone }}` 模板变量；`agent.nickname` 读取当前生效模型条目的昵称，未设置时渲染为 `provider / model`；模板只执行严格白名单替换，未知或格式错误的表达式会拒绝配置。
- Prompt 注释：`system_prompt_file` 与 `instructions_file` 中的 `<!-- ... -->` HTML 注释在组装 Agent system prompt 时被剔除（配置、面板编辑框与版本历史都保留原文），可以写给人看的说明而不占模型上下文；注释可跨行，整行只有注释时该行一并消失。未闭合的 `<!--` 不构成注释，按原文保留；加载时的非空与模板校验针对剔除后的文本，因此注释里可以出现任意 `{{ ... }}` 文本。提示文件含 NUL 字符时拒绝加载。
- 模板中的 `agent.provider` 与 `agent.model` 是当前 Invocation 实际使用的模型（按 Chat 解析后的生效值，未覆盖时即全局默认），因此 Admin Panel 或 `/model` 的运行时切换会反映到下一次会话；`vision.*` 始终来自配置。模板值只注入 Prompt，不会注入 Memo Pad；Memo 内容按原文保留。
- `max_concurrency`: 全局并行 running Invocation 上限；`history_messages` 是每个新开 Invocation 冻结 history 快照的条数上限（attach 进运行中 Invocation 的批次不带 history）。渲染时会跳过保留 transcript 里已经有的消息，所以真正注入的只是 transcript 从没见过的那部分，例如被参与闸门挡住、从未注入过的消息；并不是只在冷启动时才生效。单次运行不再有 `max_turns`/`max_sends`/`timeout_seconds`（字段已删除，写进配置会被拒绝），运行边界见「Conversation Context」。
- `context_stop_ratio`: 估算输入 Token 达到 `context_window × context_stop_ratio` 后进入收尾模式：下一次模型调用只带 `send` 和当时可用的 `zzz`，模型用这一轮把话说完；这一轮结束后运行以 `completion_reason = context_limit` 结束。收尾轮只给一次，模型调用使用的是本次运行实际生效的模型（含 `/model` 热切换后的模型），GC 的 token 判据同理。
- `send_max_text_length`（可选，默认不限制）：`send` 工具文本消息的最大字符数。超出时 Tool Call 记为 `send_text_too_long` 错误，不消耗发送配额、不调用 Telegram；Sticker 不受影响。
- `send_disallow_blank_lines`（可选，默认 `false`）：开启后，文本包含任何空行（两个换行符之间只有空格/Tab 也算空行）时 Tool Call 记为 `send_blank_lines` 错误，不消耗发送配额、不调用 Telegram；段落只能用单个换行分隔。Sticker 不受影响。
- `send_nudge_enabled`（可选，默认 `false`）：开启后，当 agent 即将自然停止、本轮未调用任何工具且产生了去除首尾空白后非空的普通 Assistant 文本，又从未调用过 `send` 时，注入一条 harness 级 user 消息提醒其用 `send` 发送面向群聊的文本。判定排在「注入下一批」与空闲等待之前，因此该提醒按**注入批次**计数（每个批次至多触发一次），而不是按 Invocation 计数；触发与提醒文本记录在 `agent_messages` 中，role 为 `harness_nudge`。用于稳定性不足、偶尔把回复写成私文本却忘记调用 `send` 的模型。
- `send_barrier_enabled`（可选，默认 `false`）：开启后，一轮里第一次即将真正发出的 `send` 前，若同一 Conversation 已有 `collecting` Bucket（模型组织回复期间又来了可触发消息），这批立即 attach 进当前 Invocation，本次 `send` 以 `send_barrier` 拒绝，新批次在下一个 turn 边界注入，模型读完再决定发什么，从而把「一句话被窗口切成两批、各回一次」合并成一次回复。每轮至多拦一次，行为细节见 [Telegram 与 Agent 流程：send 屏障](telegram-agent-flow.md#send-屏障)。
- `end_invocation_enabled`（可选，默认 `false`）：开启后向模型暴露 `end_invocation` 原语，模型判断该安静了（例如被群友嫌话多）时可以自己结束当前 Invocation。同一条回复里的其他 Tool Call 照常执行，这一轮结束后运行以 `completion_reason = end_invocation` 停止，不再空闲等待、不再 attach 新批次；之后的消息由 Scheduler 按正常入场路径决定是否开新 Invocation，Conversation Context 不受影响。运行中的 Invocation 用启动时快照，下一次 Invocation 与场景重放使用新值；全局字段，无 per-Chat 覆盖。行为细节见 [Telegram 与 Agent 流程：模型主动结束运行](telegram-agent-flow.md#模型主动结束运行)。
- `allow_reply_message_multiple_times`（可选，默认 `false`）：默认开启按消息的 Reply 去重——同一 Conversation 内对同一条消息（`reply_to_message_id`）只允许一次回复，文字、贴纸、图片共享一次机会：已有 `success` 拒绝为 `reply_already_sent`，已有 `pending` / `outcome_unknown` 拒绝为 `reply_delivery_unknown`，只有明确失败可重试，且只依赖在线保留窗口内的发送审计、不承诺清理后的去重。被本守卫拒绝的文本或贴纸在当前 Invocation 内烧毁：删掉或改换引用目标重投同一内容会以 `send_bypass` 拒绝，本次运行结束后失效；图片与屏障/限流拦截不触发烧毁。设为 `true` 时禁用这一按消息的 Reply 去重连同烧毁，允许对同一显式目标多次发送；不会绕过授权、预算、发送限流或 send 屏障，也不关闭图片 generation/asset 交付去重或结果未知保护。`send` 工具描述随该值切换（开启时说明「当前配置允许对同一消息多次回复，但每次发送仍需有依据」），运行中的 Invocation 用启动时快照，显式应用配置后下一次 Invocation 与重放使用新值；全局字段，无 per-Chat 覆盖。细节见 [Telegram 与 Agent 流程：send Tool](telegram-agent-flow.md#send-tool)。
- `send_duplicate_guard_enabled`（可选，默认 `true`，只有显式 `false` 才关闭）：同一 Invocation 内，与一条已被 Telegram 接受的 `send` 完全一致的文本或贴纸（按归一化后的 kind、内容、`parse_mode` 与 `reply_to_message_id` 比较），以及与本次运行上一条成功 `send` 内容相同（只比 kind + 文本或贴纸 file id）而改换或省略引用目标的文本或贴纸，都以 `send_duplicate` 拒绝，不调用 Telegram、不占发送额度；被拒超过 3 次时该次运行以 `duplicate_send` 结束。与 `allow_reply_message_multiple_times` 互相独立：后者放开同一消息的多次回复时，本守卫仍拦原样重复。图片不受本守卫约束，走自己的 generation/asset 交付去重。全局字段，无 per-Chat 覆盖；行为细节见 [Telegram 与 Agent 流程：send Tool](telegram-agent-flow.md#send-tool)。
- `send_empty_text_strategy`（可选，默认 `reject`）与 `send_empty_text_fallback_texts`（可选，默认 `["……"]`）：`send` 或 `send_reply` 的某一条解析为文本却没有 `text` 时按三态策略处理。`reject` 保持原行为，以 `send_input_invalid` 拒绝；`silent_success` 返回成功结果但明确说明没有发送任何消息，不写 `host_sends`、不占发送额度，并计入连续静默发送熔断（按 Tool 调用计数，三次连续静默成功以 `silent_send` 结束本次运行）；`random_text` 从兜底列表随机取一条按纯文本发出，仍受长度、空行、Reply 去重、重复发送守卫与限流约束。列表至少一项，每项是含非空白字符的单行（不得含换行，因为 Harness 页按「一行一条」编辑），最长 4096 字符。全局字段，无 per-Chat 覆盖；行为细节见 [Telegram 与 Agent 流程：send Tool](telegram-agent-flow.md#send-tool)。
- `thinking_level`（可选）: 全局默认的 thinking 级别，取值同上，必须是 agent 模型接受的级别（见「模型 thinking 级别」）；被 Chat 的 `thinking_level` 覆盖时只影响未覆盖的 Chat，语义见「Telegram Chat 与 Topic」。切换全局 agent 模型（Admin Panel 或全局路径）时一并重置为新模型接受的最弱级别；可在 Admin Panel「Models」页的 In use 面板单独修改，热应用。

Agent 不再配置 `max_output_tokens`：每次请求的输出上限直接使用目标模型在 provider 中声明的 `max_tokens`。Provider 注册的模型必须满足 `max_tokens ≤ context_window`，且 agent 模型必须支持 text。

运行时热切换分两层：**全局**沿用 Admin Panel「Models」页面（`GET /api/providers` 与 `PUT /api/model`），把 `agent.provider` / `agent.model` 写入 `config.jsonc`，同时把 `agent.thinking_level` 重置为新模型接受的最弱级别（各模型的级别不同，旧模型的级别新模型未必有）。继承全局模型但单独覆盖 thinking 的 Chat，若原档位不兼容，也会在同一次写入中显式重置到新模型的最弱档，成功后弹窗列出受影响 Chat 与前后档位；兼容的档位覆盖和独立模型覆盖保留原值。然后重新加载配置，因此重启 `serve` 后仍然生效。**按群**可在 Admin「Chats」页编辑覆盖，或由 Telegram `/model` 完成：只写当前 Chat 的 `telegram.chats[<id>]` 覆盖并重置该 Chat 的 thinking 为目标模型最弱档，`/model default` 删除该 Chat 的三项覆盖恢复继承全局；只想调整思考强度时用 Telegram `/effort <级别>`，它只写该 Chat 的 `thinking_level`、保留模型覆盖，`/effort default` 只删这一项覆盖，`/effort` 不带参数列出当前生效模型接受的级别；命令细节见 [telegram-agent-flow.md](telegram-agent-flow.md#bot-commands)。两层都只对后续启动的 agent session（Invocation）生效，不影响进行中的会话。若稳定系统提示的渲染结果因此变化（模板里出现 `{{ agent.provider }}`/`{{ agent.model }}`，或模型的图片能力改变了图片处理说明），该 Conversation 的 Context 会在下一次运行时重建——仅在稳定段内容实际变化时重建，渲染结果与图片说明都相同的切换不清空历史，见「Conversation Context」。`/status` 命令展示当前 Chat 的生效模型。

`vision` 约束：

- `vision` 段可省略、为 `null` 或部分对象，与 `agent` 同构：`resolveVisionSection` 用 `VISION_DEFAULTS`（`src/platform/config/resolve.ts`）补齐除 `provider`/`model` 外的字段，运行时消费者读到的始终是具体值。
- `provider` 与 `model` 只有同时写出才校验模型引用并注册 `visionModel`；缺一时 `check-config` 只给 warning，`RuntimeConfiguration.visionModel` 为 `undefined`，降级为：`read_image` 拒绝调用（`tool_calls.error_code = vision_unconfigured`，不写 `media_analyses`）；Sticker 后台索引 `runOne` 直接返回、行保持 `pending` 不累计失败与退避；稳定系统提示的图片说明改为「无法检查图片」版本（多模态 Agent 仍直接接收新注入的图片），模板变量 `{{ vision.* }}` 渲染为空串；`doctor` 跳过 vision 探针并在输出里给 `vision: null`。`provider`/`model` 是热字段，补齐后热应用即恢复，无需重启。
- 独立 Provider/Model 与输出上限，用于 text-only Agent 的普通图片回退和 Sticker 分析。
- 前台 `read_image` 并发由 `max_concurrency` 控制。
- `prompt_version` 参与视觉缓存版本；改变描述规则时递增。
- `daily_budget` 同时限制 Token 和图片数，但只作用于后台 Sticker 索引（`daily_usage` 的 `system`/`sticker_index`）；聊天触发的 `read_image` 计入全局 `agent.daily_budget.max_tokens`。

## Image 生成

`image` 段是**可选**段：没有该段就是「图片生成禁用」，bot 照常启动。段的增删与内部任何字段都属热更新（见热更新白名单，`image` 在 `diff-merge.ts` 的 `HOT_PATHS`、`image.` 在 `HOT_PREFIXES` 里）：Admin「图片设置」页的启用开关写 `image` 段并立即重载，禁用→启用→再禁用全程不需要重启。

进程启动时会解析已保存的图片凭据并发布图片配置快照，因此有效配置在重启后自动恢复启用，不需要再次保存。若凭据解析或快照校验失败，仅禁用图片能力并记录脱敏的 `image_service_warning`；`image_service_started.enabled` 反映初始化后的真实状态。修复后可通过 Admin 应用配置恢复。

结构：

```jsonc
{
  "image": {
    "credentials": {
      "openrouter": { "env": "OPENROUTER_API_KEY" }
    },
    "models": [
      {
        "id": "gpt-image-1",
        "name": "GPT Image",
        "description": "示例偏好：日常插画优先选用；用自然语言描述主体、构图和光线",
        "provider": "openrouter",
        "upstreamModel": "openai/gpt-image-1",
        "credentialRef": "openrouter",
        "providerTag": "openrouter",
        "capabilities": {
          "imageInput": true,
          "maxInputImages": 4,
          "maxOutputs": 4,
          "aspectRatios": ["1:1", "3:4", "4:3", "9:16", "16:9"],
          "resolutionClasses": ["low", "medium", "high"],
          "sizeControl": "pixels",
          "outputSizes": ["auto", "1K", "2K", "4K"]
        }
      }
    ]
  }
}
```

字段语义：

- `credentials`: 凭据名 → SecretRef，与 Provider 的 SecretRef 同一机制（明文只能进 keychain，文件里写 `{jar}` / `{env}` / `{command}` 引用）。Admin 设置页保存时，提交的新密钥或选用的条目写入 keychain，文件只留条目名；条目不会随段删除被回收，孤儿等显式清理。
- `models[]`: 可路由的生图模型，上限 64 个。`id` 是模型在 Admin 下拉与 Agent 工具参数里的标识；`credentialRef` 必须指向 `credentials` 里的条目；`provider`/`providerTag` 描述经哪个 Provider 连接与上游打标；`upstreamModel` 是上游真实模型 ID。`description` 可选（最长 1000 字符，可空）：该模型路由的独立备注，说明它适用的画风/任务与提示词风格。备注只作为 Agent 选型与编写提示词的指导——系统不自动拼接备注原文、不把它作为独立字段发送给生图上游、也不能覆盖任何工具授权；Agent 经只读的 `list_image_models` 能力读取（见 [telegram-agent-flow.md](telegram-agent-flow.md#image-生成)），Admin「图片设置」的模型卡片可直接编辑并随保存热应用。`capabilities` 由 image-service 包在准备快照时做能力契约校验（host schema 只做结构校验）：`imageInput` 决定能否携带参考图，`maxInputImages`/`maxOutputs` 约束参考图数量与单次输出数，`aspectRatios`/`resolutionClasses`/`outputSizes` 是参数白名单——模型接受的取值必须列在这里，否则该次提交在参数校验阶段以 `unsupported_capability` 拒绝（不创建记录、不计费）。`resolutionClasses` 是**质量**（映射上游 `quality`），`outputSizes` 才是**分辨率**（画面像素体积），两者互不影响。
- `capabilities.sizeControl`（可选，缺省 `none`）/ `capabilities.outputSizes`（可选，缺省 `["auto"]`）：分辨率意图与端点形状。`resolution` 把档位作为上游 `resolution` 枚举与比例一同发送；`pixels` 用 `pixelSizeFor`（`packages/image-service/src/size.ts`）把档位与比例算成 `宽x高` 作为上游 `size`，此时**不**发比例；`none` 不发任何尺寸参数。`outputSizes` 必须含 `auto`，显式档位取自 `auto`、`512`、`768`、`1K`、`1.5K`、`2K`、`4K`：`none` 只能声明 `["auto"]`，`pixels` 只能用 `auto`/`1K`/`2K`/`4K`，上游列出的 `8K` 之类不在词汇表内、永不请求。面板按供应商端点自动填（映射规则见 [admin-panel.md](admin-panel.md#图片设置与模型目录)），手写同样生效；缺这两个字段的旧配置按 `none` 与 `["auto"]` 运行，照常生成，但 Agent 的 `image_generate` 与面板都只有 `auto` 可选。旧模型不必删除重加：「图片设置」的「同步能力」按每个已保存模型的端点重新读取能力、把这两项填进草稿（上游改了模型支持的档位后同样用它刷新），点「保存并应用」才写入文件。
- **软校验降级**：`loadConfig` 对 `image` 段单独校验，结构不合法的段被剥离（记录 warning），进程以「图片生成禁用」状态启动——坏掉的 image 段永远不会阻止 bot 上线，管理员随后经 Admin 面板修复或启用。剥离信息记录在 `LoadedConfig.warnings`，Admin 配置状态页可见。
- 图片快照随每次 reload 原子发布：reload 重新解析 `credentials` 的 SecretRef 并重建快照，同一轮生成的凭据在轮次开始时固定（轮次中途轮换密钥不影响进行中的生成）；运行中的生成不受 reload 影响，下一次提交才用新配置。
- 原始生成图与参考图存放在 `<data_dir>/images`，按 SQLite 中的资产行索引；`backup` 把该目录快照为备份文件旁的 `<备份名>.images/`（best-effort：目录缺失就跳过，拷贝失败只记日志不中断备份；SQLite 快照与目录拷贝之间没有跨库原子性）。
- 数据保留遵循 `retention.online_days`：图片生成记录与资产行随在线数据一起清理，原图文件随目录清理。

Agent 侧使用（`image_generate` 工具、图片技能、发送与审计链路）见 [telegram-agent-flow.md](telegram-agent-flow.md#image-生成)；Admin 三页与启用开关的端点语义见 [admin-panel.md](admin-panel.md#api)。

## Dictionary 与 Tool Model

```jsonc
{
  "dictionary": { "injection_mode": "on_demand" },
  "tool_model": { "provider": "google", "model": "gemini-3.7-flash", "thinking_level": "low" },
  "telegram": {
    "chats": [{ "id": -1001234567890, "dictionary_injection_mode": "off" }],
  },
}
```

- `dictionary.injection_mode` 是全局辞典自动注入策略，取 `off`、`on_demand`（缺省）或 `aggressive`。`off` 不自动注入（Agent 仍可主动查询）；`on_demand` 只注入与本批消息命中的词条（匹配忽略汉字与 ASCII 字母／数字边界的水平空白，其他字符和大小写保留）；`aggressive` 预加载全局加本群的全部启用词条。无论哪种模式都受现有上下文窗口限制，新消息优先，装不下的词条会被丢弃而不是突破窗口。
- `telegram.chats[].dictionary_injection_mode` 按 Chat 覆盖全局模式（同群 Forum Topic 共用）；缺省继承全局。私聊只读全局词条，不受群覆盖影响。
- 去重基于实际保留的 canonical Context，而不是永久标记：同一 id+revision 仍在保留段时不重复注入，被 Context GC 淘汰后可以重新注入，词条更新（新 revision）会刷新。见 [telegram-agent-flow.md](telegram-agent-flow.md#context-生命周期)。
- 词条本身不在配置文件里：它们是 `dictionary_entries` 表的数据，由 Admin 或当前群的 Agent 工具维护，见 [dictionary.md](dictionary.md) 与 [data-layer.md](data-layer.md#dictionary_entries迁移-034)。
- `tool_model` 是系统级辅助模型选择（首个用途是辞典融合），复用同一套 Provider 注册表、凭据与 thinking 支持列表；三个字段都必须写出。缺省时继承**全局** `agent` 的 provider/model/thinking_level，不继承任何按 Chat 覆盖——一个群的对话模型不该改变系统级辅助调用。取值在 `check-config` 与每次配置应用时校验（模型存在、支持 text、接受该 thinking 级别），写入经 Admin 的 `PUT /tool-model` 热应用。辅助调用失败或未配置不影响辞典的其它功能。

## Conversation Context

每个 Conversation（Chat + Forum Topic）只有一份持久 transcript，跨 Invocation 与进程重启存在；`agent.context` 控制这份历史如何保留与裁剪，`agent.rate_limits` 控制长生命周期运行的节流。表的语义见 [data-layer.md](data-layer.md#conversation-context长期会话-transcript)。

```jsonc
{
  "agent": {
    "context_stop_ratio": 0.75,
    "history_messages": 30,
    "context": {
      "retained_sends_target": 20,
      "retained_sends_max": 40,
      "hard_token_ratio": 0.7,
      "ref_ttl_hours": 72,
      "idle_grace_seconds": 60,
      "max_wall_clock_seconds": 900,
      "agent_cache_size": 32,
    },
    "rate_limits": {
      "sends_per_window": 3,
      "window_seconds": 120,
      "turns_per_injection": 24,
    },
  },
}
```

`agent.context` 与 `agent.rate_limits` 及其每个字段都可以省略，按 `AGENT_DEFAULTS`（`src/platform/config/resolve.ts`）的默认值填充；只有多余的键会因 `Strict` 被拒绝，让 `check-config`/`serve` 直接失败，错误信息会点名该键。`agent.context`：

- `retained_sends_target` / `retained_sends_max`: 保留窗口的目标与上限，单位是成功 `send` 的次数：保留段的发送数超过 `retained_sends_max` 时触发 GC，GC 以「仍保留至少 `retained_sends_target` 次发送」为选点目标。选点规则与 Token 压力下的例外见 [Context 生命周期](telegram-agent-flow.md#context-生命周期)。
- `hard_token_ratio`: Token 安全阀，相对模型的 `context_window`。估算输入加预留输出达到 `context_window × hard_token_ratio` 就会触发 GC，用于发送稀疏但 Tool 链很长的历史；这类历史的选点退路见 [Context 生命周期](telegram-agent-flow.md#context-生命周期)。
- `ref_ttl_hours`: 能力引用（`img_`/`stk_`/`reply:`）在 Conversation Context 内的有效期；引用一旦到期，或携带它的历史行被 GC 丢弃，就解析不出来了。
- `idle_grace_seconds`: 运行本该自然结束时，仍保持打开等待下一个 Bucket 的秒数；等待期间有新批次就继续这一轮，否则结束；`0` 表示关闭长生命周期运行（每批消息都会结束这次运行，下一次由新的调度启动）。
- `max_wall_clock_seconds`: 单次运行的墙上时钟上限，达到即结束这次运行。
- `agent_cache_size`: 内存中缓存 Pi agent 实例的 Conversation 数（LRU）。缓存只是加速——被逐出或进程重启后都从 SQLite 的 Conversation Context 重新播种，不丢历史。

`agent.rate_limits`：

- `sends_per_window` / `window_seconds`: 按 Telegram Chat 计算的滑动窗口发送上限，统计窗口内所有已发往 Telegram 的 `host_sends`（`success`/`pending`/`outcome_unknown`/`error` 都算，失败的尝试同样消耗额度）。命中时 Tool Call 记为 `send_rate_limited` 错误，不调用 Telegram；长生命周期运行可以发很多次，但循环不能刷屏。
- `turns_per_injection`: 自最近一次消息注入以来允许的最大 turn 数，达到即结束这次运行；注入新批次后计数清零。

`check-config` 另外校验这些关系（Schema 通过不代表组合合法）：

- `retained_sends_target < retained_sends_max`。
- `hard_token_ratio <= agent.context_stop_ratio`。
- `idle_grace_seconds` 为 `0`（关闭长生命周期运行）或不小于每个 host 的 Bucket 最长收集时间（`resolveBucketTiming(...).maxSeconds`，当前即 `telegram.bucket_max_seconds`，缺省等于 `telegram.bucket_window_seconds`；Playground 房间为 0）；比它还短的等待会让一轮结束时仍在收集、又被新消息延长的 Bucket 在运行结束后才到期，看似启用实则失效，因此在配置期直接拒绝。只配置固定窗口时 `maxSeconds` 等于 `bucket_window_seconds`，此条即要求 `idle_grace_seconds` 为 `0` 或不小于 `bucket_window_seconds`。
- `telegram.bucket_max_seconds >= telegram.bucket_window_seconds`。
- `max_wall_clock_seconds > idle_grace_seconds`。

稳定系统提示与重建：人格提示、Chat `instructions` 及其模板变量渲染结果都属于稳定段。改 Prompt 文件或 `instructions_file`、运行时切换模型导致模板或图片说明变化，只要稳定段实际变化，该 Conversation 的整份 Context 就会重建。稳定段与注入段的拆分、哈希与重建效果见 [Telegram 与 Agent 流程：Context 生命周期](telegram-agent-flow.md#context-生命周期)。

## MCP

支持两种 transport：

```jsonc
{
  "mcp": {
    "servers": [
      {
        "alias": "search",
        "transport": "stdio",
        "command": ["node", "server.js"],
        "tools": "*",
        "payload_max_bytes": 32768,
        "result_max_bytes": 32768,
        "default_tool_policy": {
          "read_only": true,
          "timeout_seconds": 20,
        },
      },
    ],
  },
}
```

Admin Panel 的 **MCP servers** 页（Manage → MCP servers）可以管理这份配置并立即热应用：新增 Streamable HTTP Server（Header 走共享的 SecretInput，明文只进 keychain）、编辑 HTTP 的 URL 与 Header、编辑任一 Server 的 Tool 选择、大小限制与策略（通配 Server 的按 Tool 覆盖也在编辑器里，随保存原样保留；显式列表可以为空，等于不向该 Server 暴露任何 Tool）、删除未被显式绑定的 Server；每个 Server 的实时状态、它发现过的全部 Tool（含被 `tools` 设置隐藏的）与使用它的 Chat 都在页面上。stdio 的连接字段（`command` 与 `env`）在面板里只读：在面板上写一条外部命令或环境变量等于在宿主机上运行任意程序，所以 stdio Server 只能在服务器的 `config.jsonc` 里添加和改连接。Chats 页每行的「MCP servers」入口设置该 Chat 的绑定（继承全部、全部关闭或显式绑定），见 [admin-panel.md](admin-panel.md#mcp-servers-页)。

每个 Server 还有两个可选的呈现字段，它们只决定模型怎么看到同一批 Tool，不改变授权：

- `exposure`：`"direct"`（缺省）把每个 Tool 作为 `<alias>__<tool>` 放进注册表；`"progressive"` 让它们离开注册表，由唯一的 `mcp` 网关原语按需 search/help/call（行为见 [telegram-agent-flow.md](telegram-agent-flow.md#渐进式暴露与-mcp-网关)）。只能按 Server 设置，Chat 绑定不能覆盖。
- `skills`：布尔，省略即 `true`。Server 声明 "MCP with Skills" 扩展时，客户端在每次连接后发现并校验它的 Skill（内存里，不入库）；本字段只决定模型能否读到，`false` 时面板仍列出但标为未暴露。不影响连接，改它不重连、不切替，下一次 Invocation 生效（行为见 [telegram-agent-flow.md](telegram-agent-flow.md#mcp-skills)）。
- `description`：1–1000 字符、不能全是空白，是 `mcp` 网关的 Server 索引里给模型看的说明。可以手写，或由 Admin「MCP servers」页 / `surowan-utils mcp-server describe` / 反向 MCP 的 `surowan_mcp_server_describe` 用工具模型起草后由操作者确认保存；草稿端点本身从不写文件，只为文件与运行中一致、状态为 `ready` 的 Server 起草，发给模型的数据与返回的草稿都经 `SecretStore.redact`，数据量按工具模型的上下文窗口收缩。`progressive` 却没有 `description` 的 Server 会在 Warnings 页显示 `mcp_description_missing`。

Streamable HTTP 使用 `url` 与可选 SecretRef `headers`，且 `follow_redirects` 必须为 `false`。`url` 可以包含服务协议要求的查询参数，但禁止 URL userinfo 与 fragment；机密值应使用 SecretRef `headers`，不应写入查询参数。`tools` 为 `"*"` 时全部 Tool 共享 `default_tool_policy`；`tools` 为显式数组时，每个列出的 Tool 必须在 `tool_policies` 中提供对应策略，`default_tool_policy` 只服务于 `"*"`。策略只包含 `read_only` 与 `timeout_seconds`，没有每日调用次数上限。没有策略的 Tool 不会暴露给模型。

**可用性是运行时状态，不是配置保证**：`serve` 启动不等待也不失败于 MCP——每个 Server 在后台连接，连不上或校验失败发布为 `degraded` 并按退避重连；只有 `ready` 的 Server 向模型暴露 Tool，`degraded` 期间该 Server 的 Tool 从下一次 Invocation 的注册表中消失，重连成功后恢复。`mcp_server_state` 表记录每个 alias 的状态与下次重连时间，Admin Panel 的 Warnings 页在 `degraded` 期间显示 `mcp_server_unavailable` 常驻警告。`required` 字段已**废弃且无效**（启动、热更新、doctor 都不再看它）：仍写着它的配置能正常加载，`check-config` 与 `serve` 的 `config_warnings` 会给出一个列出相关 alias 的告警，Warnings 页显示 `mcp_required_deprecated`，建议删掉。

### 按 Chat 绑定

每个 `telegram.chats[]` 条目可以写一个可选的 `mcp` 数组，把 Server 与 Tool 收窄到该 Chat：

```jsonc
{
  "telegram": {
    "chats": [
      {
        "id": -1001234567890,
        "mcp": [
          { "server": "search", "tools": ["query"] },
          {
            "server": "notes",
            "tools": ["append"],
            // 覆盖该 Server 对这个 Tool 的策略
            "tool_policies": [{ "name": "append", "read_only": true, "timeout_seconds": 5 }],
          },
        ],
      },
      // 写了空数组：这个 Chat 没有任何 MCP Tool
      { "id": 42, "mcp": [] },
      // 不写 `mcp`：这个 Chat 拿到全部 Server 与该 Server 自己的设置（旧配置的行为）
      { "id": -1009876543210 },
    ],
  },
}
```

- 绑定只能**收窄**，不能替换连接：`server` 必须是已配置的 alias；`tools` 缺省继承 Server 的 `tools`，写数组时必须是该 Server 暴露列表的子集（Server 为 `"*"` 时在发现阶段校验），写 `"*"` 表示该 Server 暴露的全部；`tool_policies` 按 Tool 名覆盖该 Server 的策略（覆盖只在选中的 Tool 上生效，名字必须唯一）。
- 每个 Chat 的绑定列表内 `server` 唯一；一个 Chat 无法用绑定给同一个 Server 换命令、URL 或凭据——需要不同连接时再定义一个新 alias（暴露名仍是 `<alias>__<tool>`，`mcp_server_state` 仍按 alias 记录）。
- 工具注册表的 61 个上限与模型上下文窗口校验都按**解析后的集合**逐个 Chat 进行：没有任何 Chat 落到并集上时，并集本身不需要通过；同一集合的 Chat 共享一次校验。每个 Chat 用它自己能运行的模型校验（全局 agent 模型或它的模型覆盖）。
- 解析发生在 Invocation 开始时，因此运行中的 Invocation 保留启动时的集合；改变集合的发布由切替规则处理（见 [telegram-agent-flow.md](telegram-agent-flow.md#mcp-tool-与按-chat-绑定)）。Playground 房间永远没有 MCP。

## web_fetch

```jsonc
{
  "web_fetch": {
    "allow_proxy_synthetic_addresses": false,
    "dangerously_allow_all_ip_addresses": false,
    "accept_markdown": true,
  },
}
```

- 整个 section 可省略。`allow_proxy_synthetic_addresses` 默认 `false`：域名解析到 `198.18.0.0/15` 时 `web_fetch` 拒绝访问，因为任何人都能把自己的域名解析到这个网段，所在网络恰好路由它时就成了 SSRF。
- 只有在 fake-ip 代理后运行（Clash、Surge 等把所有域名都解析到该网段）的部署才设为 `true`，否则 `web_fetch` 取不到任何网页。即使开启，模型直接提交该网段的 IP 仍会被拒绝。
- `dangerously_allow_all_ip_addresses` 默认 `false`。设为 `true` 后跳过全部目标地址校验：环回、私网、链路本地（含云厂商 `169.254.169.254` 元数据端点）、IP 字面量与跳转到这些地址的目标都会放行，此时 `allow_proxy_synthetic_addresses` 不再起作用。URL 规则不变：仍只允许 HTTP(S) 默认端口、禁止 URL 凭据与 fragment、最多 3 次跳转、不发 Cookie。群聊里任何人都能让模型访问内网，只应在信任所有可触发 bot 的人、且确实需要读取自有内网服务的部署中开启。开启后 Tool 描述会告知模型可以访问私网地址。
- `accept_markdown` 默认 `true`：请求的 `Accept` 以 `text/markdown` 优先（HTML 降为 `q=0.9`）。支持内容协商的站点（如开启 Cloudflare「Markdown for Agents」的站点）会直接返回自己的 Markdown，原样交给模型，不再经过本地 HTML 抽取。设为 `false` 时 `Accept` 恢复为不含 Markdown 的旧值；站点返回的 Markdown 质量不如本地抽取时可以关闭。模型传 `raw: true` 时无论开关如何都不声明 Markdown。
- 修改后需要重启（不在热更新白名单内）。

## 网络搜索（web_search）

```jsonc
{
  "web_search": {
    "enabled": true,
    "engines": [
      {
        "id": "main",
        "provider": "tavily",
        "api_key": { "jar": "tavily" },
        "results": 5,
        "timeout_seconds": 15,
        "note": "中文技术博客与更新日志",
      },
      {
        "id": "local",
        "provider": "searxng",
        "endpoint": "https://searx.example.com",
        "note": "私有实例，适合查文档站",
      },
    ],
    "url_filters": ["csdn"],
  },
}
```

- 整段可省略，省略即不启用。提供该段时 `enabled` 可省略，缺省为启用；关闭时只写 `{ "enabled": false }` 即可，其余字段都可省略。总开关关闭或没有任何启用引擎时，`web_search` 能力与 `web-search` Skill 都不出现在索引里；禁用所有引擎与关闭总开关效力相同。
- `engines[].id` 是模型选择引擎时使用的名字（小写字母、数字与 `-`，最长 32）；`provider` 必须是已注册的服务商（见下表）。`enabled` 缺省为 `true`；`endpoint` 覆盖服务商默认地址（SearXNG 必填，其它可省略）；`api_key` 用 SecretRef；`results` 为 1–10，缺省 5；`timeout_seconds` 为 5–30，缺省 15，且不会超过 Invocation 剩余时间；`note` 对 LLM 可见，说明该引擎适合搜索哪些网站或内容。
- 服务商由插件注册，配置检查、启动、热更新与面板保存四条路径都拒绝未注册的服务商与缺失的必填项。

| provider | 默认地址 | 密钥 | 查询上限 | 结果条数 |
| --- | --- | --- | --- | --- |
| `tavily` | `https://api.tavily.com/search` | 必填 | 400 字符 | 支持 |
| `brave` | `https://api.search.brave.com/res/v1/web/search` | 必填 | 400 字符 | 支持 |
| `exa` | `https://api.exa.ai/search` | 必填 | 500 字符 | 支持 |
| `firecrawl` | `https://api.firecrawl.dev/v2/search` | 必填 | 500 字符 | 支持 |
| `deepseek` | `https://api.deepseek.com/v1/tools/search` | 必填 | 128 字符 | 支持 |
| `searxng` | 无（必须配置） | 不允许 | 500 字符 | 不支持（由实例分页决定） |
| `youcom` | `https://ydc-index.io/v1/search` | 必填 | 500 字符 | 支持 |

- 查询最长 500 字符，发送前按所选服务商的上限静默裁剪（按字符而非 UTF-16 单元，不会切碎代理对）。DeepSeek 引擎可在面板里直接复用已配置的 DeepSeek 模型 Provider 密钥，不必另存一份。
- 服务地址必须是 HTTP(S)、不带凭据、查询参数或 fragment；SearXNG 只接入不需要鉴权的实例。
- `url_filters` 是正则表达式列表（每行一条，最多 50 条）：URL 命中任一规则的搜索结果会被丢弃，结果头部会报告被过滤的条数。规则按 RE2 语法（`re2js`，线性时间匹配）在保存前逐个编译，非法表达式直接拒绝；RE2 不支持前后行断言与反向引用，这样 `(a+)+$` 一类规则也不会因回溯卡死事件循环。面板预览用同一引擎。
- 搜索只返回标题、URL 与摘要（单条摘要最多 600 字符，整段结果最多 24 KiB）；需要正文时再调用 `web_fetch`（正文硬上限 30 KiB）。两者都按 UTF-8 字节计算。
- 失败不自动重试。分类覆盖认证失败、额度耗尽（402/432/433）、限流（429）、上游不可用（5xx）、请求被拒（其余 4xx）、重定向被拒、响应过大（>256 KiB）、超时、Invocation 到期、密钥无法解析、响应无法解析与网络失败。无需密钥的服务商返回 403 时提示检查端点的 JSON 输出。
- 服务商重定向一律拒绝，失败响应体不读取、不回显；密钥不进入审计、日志或模型上下文。审计记录本次实际使用的引擎与服务商。
- 能力是否可用在每次 Invocation 装配时按当前配置判定；运行中的 Invocation 保留它启动时的 Tool 集合，但每次调用都会重新读取当前配置：搜索已关闭时返回明确失败，引擎被禁用时（仍有其它引擎启用）通过 steer 提醒模型重新读取列表。

## Admin Panel

Developer 页使用可选的 `developer.record_model_payloads` 与 `developer.record_agent_thinking`（均为 boolean，缺省 `false`）；整个 `developer` 节也可省略。文件层保留缺省状态，`assembleRawConfig` 将运行时值归一为 boolean。两者都可热应用：`record_model_payloads` 在每个模型调用与每次图片生成上游调用开始时读取当前值，关闭期间已在途调用的后续快照回调也停止写入（图片 worker 读的是 `serve` 传入的 `RuntimeConfigurationStore` 运行值）；`record_agent_thinking` 在每条 assistant 消息落库时读取当前值；开启前的消息不补录 CoT，关闭期间模型输出的 thinking 同样不留存。开启不会补录关闭时启动的调用。正常审计、错误与历史快照不受开关影响，历史报文必须通过 Developer 清除操作主动删除。Agent transcript 的 CoT 展示列在开关关闭时保持为空（[agent-doc/data-layer.md](data-layer.md#冻结与重放边界)）。

`developer.agentation`（boolean，缺省 `false`）让已登录管理员的面板懒加载 Agentation 标注工具栏，正式构建里同样可用，用于在线上实例做 UI/UX 审查。它只影响前端：`GET /api/auth/session` 每次读取运行值，只在已认证时返回 `agentation: true`，匿名响应恒为 `false`；不涉及数据库、迁移或 Bot 运行时行为。安全边界与许可证见 [admin-panel.md](admin-panel.md#agentation-工具栏)。

```jsonc
{
  "admin": {
    "enabled": true,
    "host": "127.0.0.1",
    "port": 8787,
    "session_ttl_hours": 168,
    "static_dir": "/opt/surowan/apps/admin-next/dist",
    "public_url": "https://panel.example.com",
  },
}
```

- 整个 `admin` 段必填，缺段会被 `check-config` 拒绝；`enabled` 可省略，缺省为 `true`。
- 显式写 `enabled = false` 时 `serve` 不监听任何 HTTP 端口；若同时 Telegram 处于停用（没有 token），进程拒绝启动并报 `Surowan is useless if neither admin panel is enabled nor telegram is configured`。面板关闭但 Telegram 处于网络异常或配置异常时不触发这条。
- `host` 是任意非空字符串，不做回环限制；绑定非回环地址（如 `0.0.0.0`）会把面板暴露给所在网络，TLS 与访问控制由运维负责。推荐保持回环并经反向代理对外。
- `session_ttl_hours` 同时决定 Session 过期与 Cookie `Max-Age`。
- `static_dir` 可选，缺省时按源码位置推导为仓库内的 `apps/admin-next/dist`；显式写相对路径时按进程当前工作目录解释；目录缺失时审计 API 仍可用，静态路由返回 503 `admin_bundle_missing`。
- `public_url` 可选，**显式配置才启用 Passkey**：未配置时 `/api/auth/passkeys/*` 与 `DELETE /api/auth/password` 返回 404 `passkeys_disabled`，登录页与 Settings 页不显示 Passkey 入口。值必须是**规范 HTTPS origin**：无用户名/密码、路径（仅 `/`）与查询/fragment，可带一个尾部 `/`；仅开发场景允许 `http://localhost`；IPv4/IPv6 字面量不能作为 WebAuthn RP，HTTP 与 HTTPS 下均拒绝（校验在 `adminPublicOrigin`，`src/platform/config/semantics.ts`）。属于 `admin.*`，改动需重启。启用后：WebAuthn 只认配置的精确 origin，RP 是 origin 的 hostname（换域名后旧 key 失效）；Admin **全部写端点**的 Origin 校验从「与 Host 匹配」收紧为「与 public origin 全等」。语义与端点见 [admin-panel.md](admin-panel.md#passkey-登录与凭据)。

详细认证、API 与前端约定见 [admin-panel.md](admin-panel.md)。
