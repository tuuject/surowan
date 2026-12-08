# 数据层

Surowan 使用单个 SQLite 数据库保存消息、调度状态、能力索引、预算与审计。`retention.online_days` 只约束审计与调度数据；聊天消息、Revision、Media 与 Conversation Context 不做 30 天清理，只随 Chat/Conversation 删除或显式截断；原始 Telegram Update（`telegram_updates`）既不按在线窗口清理，也不随 Chat 删除，目前没有任何删除路径。

## 打开与迁移

`src/adapters/local-monolith/database.ts` 的 `SqliteStore.open` 使用 better-sqlite3，并启用：

- `defaultSafeIntegers(true)`：整数列读成 `bigint`
- WAL journal
- `synchronous = FULL`
- foreign keys
- 5 秒 busy timeout

表级的 `STRICT` 由迁移 DDL 声明，不是连接选项。

迁移文件位于 `src/store/migrations/`，文件名为 `NNN_name.sql`，按编号排序。每个迁移在 IMMEDIATE transaction 中执行并记录到 `schema_migrations`。已有数据库存在待执行迁移时，先在备份目录创建 `pre-migration-*.sqlite` 副本，随后只在 `pre-migration-*.sqlite` 副本之间按 `retention.backup_copies` 保留最新若干份；`surowan-*` 备份及其 `.images/` 快照不受这一步影响。

SQLite 无法用 `ALTER TABLE` 放宽 `NOT NULL`，只能重建表。`chats` 是整棵消息树的级联父表（外键强制下 `DROP TABLE` 会级联删掉全部 Conversation 与 Message），`messages` 又被 NO ACTION 子表引用（同样条件下直接报错），所以重建只能在关闭外键强制的窗口里做。需要在这个窗口里重建表的迁移，要在文件里单独一行写 `-- @rebuild-tables` 显式声明：runner 只对带该指令的迁移临时关闭 `foreign_keys`，整个迁移仍在单个 IMMEDIATE transaction 内执行，提交前跑 `PRAGMA foreign_key_check`，发现违例就回滚，并在 `finally` 中恢复强制；不带该指令的迁移路径完全不变。这不是「关掉约束蒙混升级」——约束只在 DDL 窗口内让位，且提交前必须通过校验。

迁移 `021` 只删除当时的 `internal_contexts` 旁路观察表，不向 canonical history 回填；模型可见的工具结果只随 `context_messages` 保留（`tool_calls.result_text` 与迁移 `050` 加的 `result_content_json` 只是审计快照，随在线窗口清理，不用于重建模型上下文，见 [MCP 与 Admin](#mcp-与-admin)）。随它一并移除的旧提示词改变了稳定 prompt hash，所以升级后首次打开 Conversation 时按 hash 不一致的既有规则重建 Context（见 [Conversation Context](#conversation-context长期会话-transcript)），不为旧外挂保留兼容通道。

迁移 `022` 把 `task_receipts` 的唯一性从 Invocation 改为非空 `bucket_id`，并为既有回执回填其所属 Invocation 的 Bucket；因此同一 Invocation 可保留多个 receipt，现行关联见下文 `invocation_buckets`。

迁移 `027` 给当时的 `telegram_sends`（迁移 `038` 改名为 `host_sends`）添加图片交付去重索引，并为只记录了 `pictures` 数量的旧图片发送回填 `request_json.asset_ids`（标记 `asset_ids_inferred`）：只取发送当时已存在的资产，后续生成的资产不会回填成旧发送的输出；数量与旧 `pictures` 不一致时标记 `asset_ids_unknown`，阻止把不确定的旧投递当成可重发。去重如何读取这些标记见[工具可见性审计](#工具可见性审计)。

迁移 `037`（`@rebuild-tables`）让共享 Message/Context 存储能同时容纳没有任何 Telegram ID 的虚拟房间与身份：`chats`、`senders`、`messages` 新增 `host_kind`，当时的 Telegram 身份列从无条件 `NOT NULL` 放宽为随 `host_kind` 取值的条件 CHECK（迁移 `064` 移除了这条 CHECK，并把其中 Telegram 命名的列改成宿主中立名），同时新增 `rooms`、`room_participants` 和 `invocation_messages.snapshot_format`。旧库升级只补 `host_kind = 'telegram'` 与快照的 format 标识，行 ID、消息树、revision、Context 与 Telegram DTO 一律不变。

迁移 `038` 把发送台账 `telegram_sends` 改名为 `host_sends`，主键、外键、`state` 取值与 Telegram 响应元数据原样保留，去重索引随之改名；新增的可空 `message_id` 指向虚拟宿主为该次发送落下的消息，`ON DELETE SET NULL` 让消息行被删除时只置空该列，审计行仍在（消息本身不随在线窗口清理）。改名在外键强制下直接 `ALTER` 完成，不需要重建表。

迁移 `046` 建立 Memo Pad（现行语义见 [Memo Pad](#memo-pad迁移-046--047)），并把当时按 Conversation 隔离的 `memories` 行按 `conversations.chat_id` 迁入（`summary` 与 `detail` 都取旧 `content`，保留 `expires_at`、时间戳与旧 `mem_` id），随后删除 `memories`。迁移后同一 Chat 的多个 Topic 共享同一份 Memo Pad，这是有意的语义变化。

迁移 `048` 建立群聊记忆，当时用每个 Chat 至多一行的 `group_memory_state` 保存已整理的 message-id 水位、`idle`/`running` 认领状态与失败退避。迁移 `054`（`@rebuild-tables`）把 summary 上限放宽到 200 字符（重建 `group_memories`），把 `group_memory_state` 换成按 Chat 与通道（`live` / `backfill`）的 `group_memory_lanes`（原水位行迁成空闲的 live lane），并新增按批次的审计表 `group_memory_runs`。现行语义见[群聊记忆](#群聊记忆迁移-048054)。

迁移 `049` 给 `host_sends.kind` 的 CHECK 增加 `file`（图片以文件发送，见 [send Tool](telegram-agent-flow.md#send-tool)）。SQLite 改不了 CHECK，所以原位重建表：没有表引用 `host_sends`，外键全程保持强制，不需要 `@rebuild-tables`。文件发送单独成 kind，是为了让 `kind = 'image'` 的图片交付索引与去重永远不把它算作照片交付。

迁移 `062` 只补索引、不动表结构：`messages_conversation_history_idx`（当时建在 `(conversation_id, telegram_date, telegram_message_id)` 上，迁移 `064` 按新列名重建为 `(conversation_id, sent_at, message_no)`）服务 Invocation 快照历史、pending bot 消息收编、成员资料核查与场景渲染这类按 Conversation 的时间序读取；`bucket_messages(message_id)` 服务收编查询里 `NOT EXISTS` 的 message_id 反查。消息不随在线窗口清理，缺了这两条索引，这些路径都要扫全表。

迁移 `064`（`@rebuild-tables`，重建 `chats`/`senders`/`messages`/`media`）把共享存储里最后一批 Telegram 命名的列改成宿主中立（逐列映射见迁移文件），其中 `messages.telegram_message_id` 与 `local_sequence_no` 按 `COALESCE` 合并为单一 `message_no`（模型看到的 Chat 级消息号，Telegram 行是线上 message ID、房间行是房间序号）；`local_reply_to_message_id` 保持原名。把宿主名烘进 Schema 的身份 CHECK 与 `host_kind` DEFAULT 一并移除，现行规则见下文 `host_kind` 段。升级后旧二进制打不开新库（列名已变），回滚只有迁移前备份这一条路。对外契约没有随之改名：Admin HTTP 字段仍叫 `telegram_chat_id`/`telegram_message_id`（经查询别名投影），冻结快照键与 `snapshotFormat` 字符串不动。

迁移 `067` 只补一条索引、不动表结构：`host_sends(tool_call_id)`。Invocation 实时变更流每一拍（每个打开着的详情页每秒一次）都要回答「这次运行的 tool call 名下有哪些发送」；没有这条索引时计划退化成全表扫 `host_sends` 再用主键探 `tool_calls`，有了它，计划改为从该 Invocation 自己的 `tool_calls` 出发按索引探发送（耗时对比见迁移文件注释）。`test/schema/index-plans.test.ts` 断言两条指纹查询的计划里不出现整表扫描。

迁移 `068` 为 `tool_calls` 增加可空的 `provider_tool_call_id`。它保存顶层调用的 provider 原始 ID，允许重复。迁移后新调用的 `tool_call_id` 由 runtime 分配并受全库唯一约束，派生审计行在父 ID 后追加 `:<能力名>`、`:<MCP 工具名>` 或 `:<part 序号>`。派生行和迁移前的行在新列里都是 `NULL`。

迁移 `070` 给 `model_calls.role` 的 CHECK 加入 `mouthpiece`（语义见[工具可见性审计](#工具可见性审计)）。SQLite 不能原地修改 CHECK，做法与迁移 `034` 加入 `tool` 时相同，原位重建表；没有其它表引用 `model_calls`，所以不需要 `@rebuild-tables`。存量行、对 `invocations` 的级联删除与 `state` 约束都不变，`test/schema/migrations-mouthpiece.test.ts` 从 068 形态的表升级并逐项断言。

迁移 `071` 只补一条索引、不动表结构：`message_revisions(sender_id, message_id)`。`search_member_messages` 在 Invocation 热路径里按成员读本 Chat 的原文，发送者只记在 revision 上且原先没有索引；没有它时 SQLite 从 Chat 历史索引读整段会话再按发送者过滤，有了它计划改为从该发送者的 revision 出发、按主键探 `messages`（读取端用 `CROSS JOIN` 固定这个顺序）。`test/schema/migrations-member-message-index.test.ts` 从 070 形态升级并断言索引与数据，`test/group-memory/member-messages-exposure.test.ts` 断言真实查询计划不再扫 `messages`。

迁移 `072` 建立 Discord 的消息编号（`discord_chat_state` 与 `discord_message_numbers`，Snowflake 不能直接当 `message_no`），结构与分配契约见[表组：Discord 消息编号](#discord-消息编号迁移-072)。迁移 `073` 给 `dictionary_entries` 加 `host_kind`（因 CHECK 要改而重建表，既有群词条回填 `telegram`），见 [dictionary_entries](#dictionary_entries迁移-034)。

`host_kind` 当前取 `telegram`、`playground` 或 `discord`，枚举值由 `src/platform/im-host/identity.ts` 的 `HOST_KINDS` 派生。迁移 `064` 起 Schema 既不 CHECK 枚举也没有 DEFAULT：`host_kind` 的合法性与「该 Host 是否必须有原生 ID」是应用层职责（`identity.ts` 的 `parseHostKind`/`isHostKind` 与 `host-profile.ts` 的 `chatSource` trait 负责），不写 `host_kind` 的写入直接失败而不是被默认成 Telegram 行。`chats` 与 `senders` 的唯一键以 `host_kind` 开头（`(host_kind, host_chat_id)`、`(host_kind, host_sender_type, host_sender_id)`），同一原生 ID 可以每个 Host 各出现一次；`messages` 的唯一键是 `(chat_id, message_no)`。任何读取宿主原生身份列（`host_chat_id`/`host_sender_type`/`host_sender_id`）的地方都要显式表态（`message_no` 只在内部 `chat_id` 内唯一，按它查询必须同时带内部 Chat ID，不需要 Host 限定）：要么用 [src/store/host-scope.ts](../src/store/host-scope.ts) 的 scope/identity helper（`telegramHostScope`/`hostKindsSql`/`telegramIdentity`）把查询限定在目标 Host 集合上，要么把该身份列当可空处理并说明虚拟行意味着什么。按宿主原生 ID 反查内部行的读取（Chats、conversation lookup、reconcile 判定等）禁止散落的 `host_kind = 'telegram'` SQL 字面量（`test/im/host-literals.test.ts` 断言）。禁止用 ID 符号判断群类型或宿主。

新增迁移时：

1. 创建下一个连续编号文件。
2. 使用 SQLite STRICT 表和显式 CHECK/FOREIGN KEY。
3. 不修改已发布迁移。
4. 更新依赖新字段的查询与测试。
5. 验证从空数据库和旧版本数据库升级。
6. 重建的表若被其它表外键引用（外键强制下 `DROP TABLE` 会触发子表的 ON DELETE 动作，或因 NO ACTION 子行直接报错），迁移必须按上文 `@rebuild-tables` 约定声明，不要自行开关 `foreign_keys`；没有表引用的表（如 `049` 的 `host_sends`、`070` 的 `model_calls`）可以在外键强制下直接重建，不需要声明。

## 查询层（Drizzle）

业务查询依赖 `src/store/store.ts` 的 `BusinessStore` 契约，通过 `store.orm` 访问 Drizzle（仍为 `better-sqlite3` 驱动的同步 API；依赖版本见 [package.json](../package.json) 与 [pnpm-lock.yaml](../pnpm-lock.yaml)）。该契约不暴露裸连接、文件路径或关闭方法；本地 `SqliteStore` 实现它。`SqliteStore.db` 仅供连接层自身、doctor 探针、图片宿主连接桥接与测试验证断言使用。表定义在 [src/store/schema/](../src/store/schema/)（按表组分文件，`index.ts` 聚合导出），是迁移终态的类型化映射——新增迁移必须同步更新它。

约定：

- 只用同步方法 `.all()/.get()/.run()/.values()`；禁止 `await orm...`（better-sqlite3 事务回调是同步的）。
- 事务：模块持有 `BusinessStore` 时用 `store.transaction(fn)`（IMMEDIATE）；仅持有 `Orm` 时用 `orm.transaction(fn, { behavior: 'immediate' })`。
- SQLite dialect 没有 bigint 列模式：ID/计数值列用 `sqliteBigInt`（customType，读写 `bigint`），自增主键用 `sqliteBigIntId`（insert 可省略 id，新 id 用 `.returning({ id }).get()`）；0/1 标志列用 `integer(..., { mode: 'boolean' })`。
- `.run()` 的类型就是 better-sqlite3 的 `RunResult`，可以直接读 `changes`/`lastInsertRowid`。`store.ts` 里的 `asRunResult` 是旧驱动留下的类型转换，现有调用仍然有效，新代码不需要它。
- 复杂 SQL（多表 JOIN、子查询、`NOT EXISTS`、`COALESCE`、FTS5 `MATCH`/`bm25()`、动态拼列）保留 `sql` 模板：`orm.all<Row>(sql\`...\`)`；`${}` 一律是绑定参数（禁止拼 SQL 字符串；受控常量片段用 `sql.raw`）。FTS5 虚拟表 `sticker_search` 不进 schema，只能走 `sql` 模板。
- 单行裸 SQL 的仓库惯例是 `.all<Row>(sql\`...\`).at(0)` 再判 `undefined`；在该驱动下 `orm.get(sql\`...\`)` 同样返回行对象或 `undefined`。
- `SqliteStore.close()` 先执行 `PRAGMA wal_checkpoint(TRUNCATE)`，再调用 `close()`；初始化失败与备份连接直接 `close()`。关闭后不得继续使用已创建的 ORM 查询。
- 测试中的裸 SQL 审计断言保留原样：验证层独立于被验证的实现是本仓库的测试惯例。

## 表组

表与列定义见 [src/store/schema/](../src/store/schema/) 和 [迁移目录](../src/store/migrations/)，不在文档维护表数量或字段类型副本；类型、可空性与 CHECK 约束以 schema、迁移与源码为准。下面只记录 schema 读不出来的语义。

### 虚拟房间（`rooms` / `room_participants`）

虚拟房间就是 `host_kind = 'playground'` 的 `chats` 行：没有 Telegram ID，`type` 只是会话形态标记（`PlaygroundStore.createRoom` 写 `group`；群类型判断只读 `host_kind`，不能从 ID 符号推断，`type` 也不参与 Telegram 的准入/暂停判断）。`rooms` 每行保存该房间的 `revision`（房间设置的乐观并发令牌）与 `next_seq`（本地消息序号高水位，只前进不回退，分配出去的序号永不复用，已释放批次因此始终可排序）；`hold` 是输入闸门（输入、Release 与能力设置都递增 `revision`，Bot 输出不递增）；`image_enabled` 是该房间的付费生图开关，默认关闭，迁移 `042` 为它补上 `image_enabled_by` / `image_enabled_at`（操作者与时间），三者一起构成可审计的能力状态。`room_participants` 记录身份归属，也是「没有 Telegram ID 的虚拟身份」唯一的存在形式。两者都随 `chats` 级联删除。`purgeExpiredData` 清理无引用 sender（`store.ts` 里的 `DELETE FROM senders`）时保留仍属于某个房间的 sender，不能只按 `message_revisions` 引用判断。

房间消息对外只有一个编号：`messages.message_no`（房间序号；迁移 `064` 起与 Telegram 行共用这一列，Telegram 行存线上 message ID，两个身份同一地位）。模型看到的消息头、`reply_to_message_id`、`send` 结果与 `host_sends.response_json.message_id` 用的都是它；`messages.id` 只是存储行号，只出现在 `local_reply_to_message_id`、`host_sends.message_id` 这类外键里。Playground host 在投递时把序号解析成本房间的那一行，不存在的序号按 `reply_target_other_room` 拒绝，不会把行号当序号去匹配别的房间的消息。房间消息的 Revision `reply_to_message_id`（线上 message ID 列）一律为空，回复关系只在 `local_reply_to_message_id`。

`playground_mutations`（迁移 `043`）是房间与身份的**创建幂等**记录：`kind` 为 `room`/`participant`，`room_chat_id` 为 0（建房本身，房间还不存在）或所属房间，`(kind, room_chat_id, request_key)` 唯一，`fingerprint` 区分「同 key 同内容」与「同 key 不同内容」，`result_json` 保存原结果（房间 id 或 sender id）。消息、Release 与重试各自有 `playground_inputs` / `playground_releases` / `playground_retries` 上的 key 列，不需要这张表。迁移 `044` 给 `playground_inputs.message_id` 补上部分索引：时间线逐条读取消息的输入状态、保留清理按它把消息已超出在线窗口的 held 输入标为 `expired`（不置空 `message_id`），而这张账本的墓碑永久保留，两者都不能全表扫描。

房间图片有两份文件、两种生命周期，不能混为一谈：生成原件属于图片归档（`<data_dir>/images/`，随备份整体复制、不继承媒体 TTL、不由房间保留清理删除）；房间自己用的副本属于 `playground_assets`（`<data_dir>/images/playground/`，按 `(chat_id, sha256)` 内容去重，一条文件可以被多条 `media` 行共享）。MCP 工具结果图片也落在这张表与目录（表名、目录名与类名 `PlaygroundAssetStore` 为兼容存量安装保留，见「MCP 与 Admin」）。清理以引用为准：资产行超过 staging grace（迁移 `050` 起以 `COALESCE(last_used_at, created_at)` 计时，复用同一内容的资产会续期），且没有任何 `media` 行、`context_messages` 工具结果或 `tool_calls.result_content_json` 引用它时，才可以认领并删除文件。整批认领是一条 `DELETE ... RETURNING`，引用判断与删行在同一语句里，先删行再删文件，避免与并发上传或工具结果互相覆盖。清扫在服务启动、`backup` 前与 Playground 输入路径（每小时至多一次）执行。

### Discord 消息编号（迁移 072）

Discord 的消息编号（迁移 `072`，Snowflake 的高 42 位是毫秒时间戳，相邻两条可以差几百万，不能直接当 `message_no`，所以 Discord 边缘为每个 Chat 自己分连续序号）。`discord_chat_state` 每个 Discord Chat 一行，保存该 Chat 所属的 `guild_id` 与计数器 `next_message_no`（`>= 1`，默认 1）；`discord_message_numbers` 以 `(chat_id, message_no)` 为主键保存 Snowflake 映射，`(chat_id, discord_message_id)` 另有唯一索引，所以一条 Snowflake 在其 Chat 里只有一个号码，Gateway resume 重放同一条事件也不会再分号。两张表都是 `STRICT`，都以 `chats(id) ON DELETE CASCADE` 为外键，不属于在线保留窗口的清理对象，只随 Chat 删除。计数器必须是独立的一行而不能用 `MAX(message_no) + 1`：Bot 自己发出的消息由发送路径在稍后的另一个事务里落库，两者会抢同一个号。读写入口只有 `src/store/discord-numbering.ts`：分配器在调用方的事务里用一条 `UPDATE ... RETURNING` 取号并自增，号码从 1 起连续、不复用，消息写入回滚时号码一并归还。`test/discord/numbering.test.ts` 钉住分配契约，`test/discord/numbering-schema.test.ts` 对照迁移 DDL 检查 `STRICT`、级联外键、CHECK 与唯一索引。

### 冻结与重放边界

`invocation_messages` 是可重放边界，保存 `history`/`new` 两个区段的 Message Revision 快照；长生命周期 Invocation 的多个批次按 `source_bucket_id` 追加进同一个 Invocation（`sequence_no` 在 Invocation 内保持单调）。消息在 Invocation 创建后被编辑只影响未来 Context，不改写已经冻结的快照。`buckets` 区分 `realtime`（配置长度窗口）与 `startup_catch_up`（启动追赶）两种来源，状态机相同。迁移 `057` 给 `buckets` 加 `window_seconds` / `max_seconds` / `bump_seconds`：ingestion 开 collecting Bucket 时写入当时的节拍，之后的延长与推迟只读这三列，`telegram.bucket_*` 因此可以热更新而不影响正在收集的批次（见 [telegram-agent-flow.md](telegram-agent-flow.md#节拍快照与热更新)）。创建即到期的 Bucket（启动追赶、任务回执、Playground 放行）与迁移前的行都是 0/0/0；CHECK 约束 `window >= 0`、`max >= window`、`bump >= 0`。`agent_messages` 是**按 Invocation 展开的扁平审计轨迹**（人类可读的 `assistant`/`tool_result`/`harness_nudge` 文本行；assistant 行的 `text` 是本轮 response 的普通文本，模型的 thinking（CoT）单独放在 `thinking_text` 供 Admin 展示，且仅在 `developer.record_agent_thinking = true` 时记录，缺省关闭，不直接进 Telegram），完整可重放的 transcript 属于 Conversation，见下一节——**Assistant 文本不等于对外发送**，真正发出去的只有 `host_sends` 里的行（迁移 `038` 之前叫 `telegram_sends`）。

### Conversation Context（长期会话 transcript）

`conversation_contexts` + `context_messages` 是 Agent 的**规范 transcript**：粒度是 Conversation（Chat + Forum Topic），跨 Invocation、跨进程重启长期存在。内存里的 Pi agent 只是可丢弃的缓存，缓存被 LRU 逐出或进程重启后都从这里重新播种。

- `conversation_contexts.conversation_id` 带 UNIQUE 约束：**每个 Conversation 至多一行 context**。
- 保留窗口是半开区间 `[head_seq, next_seq)`：`next_seq` 是下一个空位，`head_seq` 是第一条保留行；`context_messages` 以 `(context_id, seq)` 为主键，`seq` 只增不减，被丢弃的行不从编号里移除。
- `send_count_total` 是该 context 累计的成功实发 `send` 次数（一次成功的 `send_reply` 无论几条都算一次），跨 Invocation 累计，`head_seq` 前移时不清零；图片去重返回的 `replayed:true` 只落 toolResult，不增加该计数。
- `system_prompt_hash` 是稳定系统提示的 SHA-256。打开 context 时 hash 不一致按「重建」处理：删除该 context 的全部 `context_messages` 与 `context_refs`，`head_seq`/`next_seq` 复位为 1、`send_count_total` 归零、`active_invocation_id` 清空、`generation` 递增。
- `context_window` / `max_output_tokens`（迁移 `052`，可空）记录构建该 transcript 时的模型预算。下一次打开时模型预算变了且保留 transcript 超过新预算，同样按重建处理；只更新预算或 transcript 仍放得下时保留历史。`NULL` 是升级前写入的旧行，首次打开采纳当前预算并保留历史；但保留 transcript 已超过当前预算时同样按重建处理（reason 为 `context_window`）。
- `generation`（迁移 `052`）是 canonical 重置代数，在 system prompt 重建、预算重建、`/cut_topic` 与 `/rebuild_context` 时递增。`append`、`advanceHead`、`clear` 在事务内核对 header 的 generation，旧运行持过期 header 的写入被 `StaleContextError` 拒绝；`touch` 静默跳过，避免 abort 信号落地前的迟到写入复活旧 transcript。
- `active_invocation_id` 指向当前拥有该 context 的 running Invocation，运行结束时由 `src/orchestration/agent-runtime/run-finish.ts` 调 `clearActiveInvocation` 清空。库里的外键只有 `REFERENCES invocations(id)`（迁移 `017`，之后没有迁移重建该表），没有 ON DELETE 动作；Drizzle 映射里的 `onDelete: 'set null'` 不改变库中约束。删除 Invocation 前必须先清掉指向它的指针，`src/ingress/admin/chats.ts` 的 `deleteTelegramChatData` 就是先置空再删 Invocation。
- `last_active_at` 在每次追加行与 `touch`（Invocation 开始/结束）时刷新；它不参与在线保留清理，`last_gc_at` 记录最近一次 GC 时间。
- `context_messages.payload_json` 保存**完整 AgentMessage JSON**（含 thinking 与 tool call 结构），可以直接解码重放，而不是从文本反推；`role` 只有 `user`/`assistant`/`toolResult`。
- `agent_messages` 与 `context_messages` 的分工：前者是审计轨迹（每 Invocation 扁平展开、人可读、把 harness 提醒单独标成 `harness_nudge`，assistant 行在 `developer.record_agent_thinking` 开启时带单独的 `thinking_text` CoT 展示），后者是生产 Agent 跨 Invocation 续跑的来源（完整结构与 thinking、按 Conversation 保留），不是 Admin 场景重放输入；两者都由 `agent-runtime` 写入，互不替代。
- `is_checkpoint` 标记一条注入批次的首条 user 消息；GC 只会把 `head_seq` 推到 checkpoint 行上。
- `send_seq` 只在「成功实发 `send` 或 `send_reply` 的 toolResult」行上非空（排除图片去重返回），值等于写入时的 `send_count_total + 1`；GC 用它统计保留窗内还剩几次发送。
- `est_tokens` 是逐行 Token 估算，供 GC 与收尾判定使用，不是精确计数；按 `src/platform/token-estimate.ts` 的共享估算计算（ASCII 每 4 个字符 1 token，其余每个码点 1 token）。早先按「字符数除 4」写入的行保留原值，不回填，随 GC 逐步淘汰。
- `evicted_at` 是软删除标记：GC 不立即物理删除行，只打标记；这些行不随在线窗口清理，只有 Conversation/Chat 删除或显式截断才移除。它也是保留窗口的权威条件之一：读取一律附带 `evicted_at IS NULL`，这样运行中的 Invocation 持有的陈旧 `head_seq` 也无法把淘汰行读回来。
- `invocation_id` 记录写入该行的 Invocation，Invocation 被清理时置 `NULL`，历史行本身不随之删除。

`head_seq` 前移有两条写路径，都在同一事务里软标记被丢弃的行、删除对应的 `context_refs` 并更新 `head_seq`：GC 走 `advanceHead`，只处理新起点之前的行与引用，同时更新 `last_gc_at`；`/cut_topic` 走 `clear()`，标记保留窗内全部行、删除该 context 的全部引用，把 `head_seq` 推到 `next_seq` 并递增 `generation`。GC 是**纯丢弃，从不做摘要**：`planContextGc` 决定新起点（默认跳到「仍保留至少 `retained_sends_target` 次发送」的最新 checkpoint，发送稀疏但 Token 压力大的历史退回 Token 预算判定），保留段还必须通过 `isRenderable` 结构检查（必须以 user 消息开头，每个 tool result 都要有对应的 assistant tool call），否则这一轮不裁剪。

`/cut_topic` 的切点存在 `conversation_context_cutoffs`：每 Conversation 一行，值是 Telegram message ID（迁移 `019` 前为按 Chat 的 `chat_context_cutoffs`，迁移时复制到该 Chat 的每个 Conversation）。切点同时决定新批次 history 的下界，并在同一步中断该 Conversation 正在运行的 Invocation、用上文的 `clear()` 清空被切 Topic 的 Conversation Context，否则切点只会裁掉渲染用的 history，模型仍然能从 transcript 里看到全部旧消息。同为 Bot 命令状态的 `chat_pause` 记录 `/pause` 暂停的 Chat。

`context_refs` 是**按 Conversation Context（而不是按 Invocation）记账的能力引用**：

- `kind` 为 `media`/`sticker`/`reply`，`ref` 分别是 `img_<uuid>`、`stk_<uuid>`、`reply:<宿主消息 ID>`（Telegram message ID，房间里是房间序号）；对应 payload 落在 `media_id` / `sticker_file_id` / `target_conversation_id` + `target_thread_id`。
- 授权规则只有一条：`source_seq >= head_seq` 且 `expires_at > now`。`source_seq` 是携带该引用的 context 行，该行被 GC 逐出后引用立即失效，不需要额外的撤销步骤。
- 查询始终带 `context_id`，因此**引用永不跨 Conversation 解析**：另一个 Chat/Topic 的引用即使格式相同也解析不出来。
- `expires_at = 写入时刻 + agent.context.ref_ttl_hours`（reply 引用每次重新注册都会续期）；同一 (context, media) 在未过期时复用同一条 `ref`，避免前缀抖动。

`invocation_buckets` 是 Bucket 到 Invocation 的 join 表：长生命周期的 Invocation 会消费多个 Bucket，`invocations.bucket_id` 只保留「开场 Bucket」这一历史字段。完成回执在 claim 时各自创建一个无消息的 Bucket，以唯一的非空 `task_receipts.bucket_id` 关联；尚未 claim 的 receipt 仍可没有 Bucket。同一 Invocation 可通过多个 join 行消费多个 receipt。receipt 的 Bucket 不含 `bucket_messages`，但仍参与注入、终态、重排与过期处理。

- 主键 `(invocation_id, bucket_id)`，`attached_at` 是挂载时间。
- `injected_at` 为 `NULL` 表示「已挂到该 Invocation，但还没进入模型 transcript」。Invocation 结束时 `releaseUninjectedBuckets` 把这些 Bucket（开场 Bucket 除外）重新排队成新的 Invocation，批次不会被静默丢弃。
- Bucket 终态与重启恢复按 join 表判断：Invocation 结束时把它名下的所有 running Bucket 一起置为同一终态，进程重启时也只把这些 Bucket 标成 `aborted`/`outcome_unknown`。

迁移 `060` 给 `invocations` 加可空的 `resumed_from_invocation_id`（自引用，`ON DELETE SET NULL`，带索引 `invocations_resumed_from_idx`）：管理员续跑最新失败运行时，新 Invocation 指向被续跑的那一次。续跑的开场 Bucket 同样无 `bucket_messages`，失败批次不重新冻结；链接只是审计，源运行被保留清理或随 Chat 删除时置空，索引让这次置空不必为每个被删行扫全表；但保留清理会跳过仍被 queued/running 续跑引用的源运行，续跑开场注入的可信说明要从它读取。语义见 [admin-panel.md](admin-panel.md#invocation-续跑)。

迁移 `061` 给 `invocations` 加两列，记录「这次运行为什么被运营者的配置切替停掉」：`abort_cause`（运行期码，当前只有 `mcp_config_changed`）与 `abort_unknown_tools`（JSON 数组，被停运行里 `tool_calls.state = 'outcome_unknown'` 且属于该运行 MCP 工具集的暴露名）。普通失败、管理员取消、进程重启等一切其它终态都不写这两列；续跑的开场 `<runtime_state>` 用 `abort_cause` 选择措辞，用工具名提醒模型不要盲目重复。解析与编码在 [store/abort-cause.ts](../src/store/abort-cause.ts)：两个值都按运行期词表校验后才允许进入可信提示行。

Admin Panel 的 `contexts` 接口只读展示 `head_seq`/`next_seq`/`send_count_total`、保留消息数与最近 GC 时间，不写入该表组；`/status` 只把保留消息数、其中成功发送数与最近清理时间讲给群成员，不再暴露 `head_seq`。

### 长程任务与完成回执

`long_tasks` 是任务状态唯一事实源：任务归属 plugin 与 Conversation，创建 Invocation 在删除后置 `NULL`；它保存有界 JSON payload、可选 timer deadline/result、创建时冻结的 delivery policy，以及 `waiting`、`completed`、`failed`、`cancelled` 四态。`task_receipts` 是每个终态任务至多一份的投递状态唯一事实源：`pending`、`claimed`、`handled`、`suppressed` 与结果/错误、关联 Invocation（删除后置 `NULL`）、取消和结算审计分离保存。

- payload、timer result、result 各不超过 16 KiB UTF-8；error 不超过 8 KiB，delivery 不超过 4 KiB。服务层拒绝非 JSON 值、非有限数、循环、稀疏数组、访问器和非 plain object；DDL 同时以 `json_valid` 与字节长度 CHECK 兜底。
- 到期 timer 从 `waiting` 原子转为 `completed` 并生成 pending receipt；插件也可在以后通过绑定 plugin/Conversation 的 completion handle 完成或失败无 timer 的任务。没有通用 executor、running/progress 或 retry。
- 取消 waiting 任务会生成 suppressed cancelled receipt；已完成但 pending 的 receipt 可以被取消投递，任务本身仍保持完成。claimed 不可单独取消。重启时 claimed receipt 结算为 handled/`outcome_unknown`，绝不重放。
- `delivery_json` 只在创建时由可信插件代码写入；默认普通预算且不 mention。可信 `bypassDailyBudget` 会令该 receipt 投递跳过 sleep 与每日 token gate，但不绕过 Chat/Topic 配置、pause、串行、并发、wall-clock、发送限流或失败处理。外部完成默认仍走普通预算。
- retention 不删除 waiting 任务或 pending/claimed receipt。无 timer 的任务依赖插件显式完成、失败或取消；创建 Invocation 结束或删除不表示任务已失效，不能据此清理。只有任务已终态且 receipt 已 handled/suppressed 才按在线窗口一起删除；不单独删 receipt，以免留下孤立任务。删除 Conversation 级联两表。

### 循环闹钟（迁移 056）

`recurring_alarms` 是管理员定义的执行周期，随 Conversation 级联删除：标题（1–80 字符，只在面板显示）、提示词（1–4000 字符且 ≤12 KiB）、`rules_json`（1–10 条已规范化的 5 段 cron 字符串）、`input_mode`（`builder`/`cron`，只决定面板默认打开哪个编辑器）、IANA `time_zone`、`enabled`、`next_fire_at`、乐观锁 `revision` 与创建/更新人和时间。`next_fire_at` 是唤醒的唯一依据：启用且有未来触发时非空，CHECK 保证停用行一定为空；部分索引 `(next_fire_at, id) WHERE enabled = 1 AND next_fire_at IS NOT NULL` 服务到期查询与 `nextDeadline`。

`recurring_alarm_firings` 每处理一次周期或立即执行就落一行：`source`（`schedule`/`manual`）、`occurrence_at`（计划时间，手动为点击时刻）、`outcome`（`scheduled`/`skipped`）与 `skip_reason`、合并的错过次数 `coalesced`（0–1000）、`task_id`（`long_tasks` 删除后置 `NULL`）、手动执行的 `triggered_by`。部分唯一索引 `(recurring_alarm_id, occurrence_at) WHERE source = 'schedule'` 让同一次计划时间只落一行；手动执行不进这条约束。每次到点创建的是普通 `plugin_id = 'recurring-alarm'` timer 任务，payload 冻结当时的提示词。

retention 按 `retention.online_days` 删除早于窗口的触发记录，但保留任务仍在等待或回执仍 `pending`/`claimed` 的那一行，因为下一次触发靠它判断 `previous_pending`；定义本身不随窗口清理。

### Alarm owner

Alarm 是 `plugin_id = 'alarm'` 的任务投影。`long_tasks.created_by_user_id` 是可信 owner：新建时由当前 Invocation 的可靠 caller 写入；迁移历史行允许为 `NULL`，这些旧行不会被用户 list/delete，也不会把 target 冒充 creator 回填。

### Memo Pad（迁移 046 / 047）

`memo_pad_entries` 是按 **Chat**（`chats.id`，不是 Telegram chat id）隔离的记忆，同一个 Chat 的所有 Forum Topic 共用；Agent 与 Admin Panel 都通过 `MemoPadStore`（[src/context/memo-pad/store.ts](../src/context/memo-pad/store.ts)）读写。`memo_pad_entries` 与下文的 `memo_blobs` 都随 `chats` 级联删除。

- `summary` 1–150 字符、`detail` 1–32768 字符：SQLite `CHECK` 兜底，Tool Schema 与 Admin API 先校验。`add_memo`/`update_memo` 的 execute 输入字节额度单独容纳最大字符数及 UTF-8/JSON 转义开销，其它能力仍沿用默认 32 KiB。
- `expires_at IS NULL` = 长期条目，**不参与自动注入**；非空 = 短期条目，按 `expires_at > now` 过滤后注入。`CHECK(expires_at > created_at)` 兜底；`ttl_seconds` 只受 [src/context/memo-pad/index.ts](../src/context/memo-pad/index.ts) 的 `MEMO_TTL_MIN_SECONDS`/`MEMO_TTL_MAX_SECONDS`（60 秒至约 5 年）约束，Tool Schema 与 Admin API 共用这对边界。创建时 `ttl_seconds` 缺省或 `null` 表示永久；更新时 `null` 表示提升为永久，缺省则保持原到期时间。
- `updated_at` 每次更新严格递增，即使同毫秒写入或时钟回退也不能复用旧值。`read_memory` → `update_memo` 的读-改-写用它判断「读后是否被改过」；Admin 或其他写入者修改会使旧读取失效，模型成功更新后也消耗本次已读授权，再次修改前必须重读。
- 创建与删除写路径机会性清除该 Chat 的过期行，`purgeExpiredData` 也会删除（见「保留清理」）。过期状态与短期/长期分类按查询时的当前时钟计算，不依赖 Context。

`memo_blobs` 是这个 Chat 所有的二进制对象（Chat 自己的图片附件）：

- `id` 为 `blb_<32hex>`，detail 里以 Markdown `pwblob://blb_<32hex>` 引用；按 `(chat_id, sha256)` 去重，同 Chat 多条 detail 可以共享一个 blob，跨 Chat 永不共享。
- `storage_path` 相对 `<data_dir>/images/memo-blobs`，实际文件位于 `<data_dir>/images/memo-blobs/<chatId>/<blobId>.<ext>`；因为落在 `images/` 下，现有备份的旁路 `.images/` 目录快照会一并携带它（见[备份](#备份)）。
- 更新/删除 detail 后，只删除不再被该 Chat 任何 detail 引用的 blob：写路径与 Admin 调用 `cleanupAfterDetailChange`，确认同 Chat 其他条目未引用后删行、再删文件。`MemoBlobStore.sweep()` 按同一引用规则清理孤儿行与文件，在服务启动、备份前与写路径调用；迁移 `047` 增加 `last_saved_at`，保存或去重重用都会刷新十分钟保护窗口，`created_at` 保持不变。候选查询后，实际 DELETE 再检查引用与保护窗口，只有成功删行才删除文件。
- `read_image` 接受 `pwblob://` URI，按当前 `internalChatId` 鉴权后读取；Admin 的 blob 内容端点见 [admin-panel.md](admin-panel.md#api)。
- `save_memo_image` 在准备图片及存储的异步边界重新检查取消信号和当前 Chat 授权；撤权后不提交 Blob 元数据、不继续续租去重行，失败只清理本次拥有的临时/最终副本，不删除并发保存者的文件。

`conversation_contexts` 的三个 Memo 列（`memo_refresh_seq`、`memo_state_json`、`memo_refresh_pending`）记录短期记忆注入状态：完整列表所在 checkpoint 的实际 `seq`、已告知模型的状态快照，以及强制刷新标记。Context 重建会把三者复位；消息、序号与 Memo 状态在同一个事务中提交，失败时数据库和活 header 都不推进。刷新判据与预算见 [telegram-agent-flow.md](telegram-agent-flow.md#context)。迁移 `052` 另给该表加了 `generation`（重置代数）、`context_window` 与 `max_output_tokens`（构建预算），见上一节。

### 群聊记忆（迁移 048、054）

`group_memories` 是 **Chat** 级（`chats.id`）的只读事件索引，同一个 Chat 的所有 Forum Topic 共用；写入只由 sleeping worker 完成，模型只能通过两个读原语查询。

- `summary` 1–200 字符（迁移 `054` 前为 150；整理 prompt 仍要求 150，留出余量），是给模型看的检索索引；`first_message_id` / `last_message_id` 是事件对应的闭区间 Telegram message id，`CHECK(last >= first)` 兜底。没有 detail：第二层披露直接回放原始消息，不复制一份摘要正文。
- `day` 是 Chat `timezone` 下的 `YYYY-MM-DD`，`CHECK` 只校验形态；合法日历日由 [src/context/group-memory/day.ts](../src/context/group-memory/day.ts) 计算。一天可以有多条事件，批次上限是 120 条消息或 40000 字符（再按工具模型窗口收窄），超出部分在下一个批次继续。
- `group_memory_lanes` 主键是 `(chat_id, lane)`：`live` 的 `through_message_id` 是已提交批次的最大 Telegram message id；`backfill` 另有 `until_message_id`（闭区间终点，`CHECK` 要求不小于游标，live 必须为 NULL），读完随提交删除。lane 行只在 Chat 的群聊记忆开启期间存在：开启时建 live lane，起点是当时最新的已存消息（不回填历史），关闭或 Chat 离开配置时删除全部 lane，所以重新开启会跳过关闭期间的消息。摘要、游标与成功批次审计在同一个 IMMEDIATE transaction 提交，失败时都不推进；提交还要求 `claimed_at` 仍等于认领时的值，lane 被删或重建后迟到的批次什么都不写。`state = 'running'` + `claimed_at` 是数据库认领；超过 30 分钟的认领由 `recoverStale()` 释放，失败写入 `next_attempt_at` 退避并累加 `consecutive_failures`，不会对同一批无限调用模型。两条 lane 的认领与退避互不影响。
- 摘要范围可能不覆盖批次里的每一条消息（模型可以跳过寒暄与命令），但游标仍推进到批次末尾，避免噪声让同一批永久重试。区间允许重叠。
- `group_memory_runs` 每个批次一行：lane、日期、读到的首尾 message id 与条数、`running`/`success`/`error`、事件数、模型调用数（含一次修复调用；每次请求前与 `model_calls` 准备行在同一事务写入，进程中断后仍保留）、`error_code` 与不含消息正文的 `error_detail`。它是审计行，`purgeExpiredData` 按 `retention.online_days` 删除已结束的行；进程启动时把上个进程留下的 `running` 行改为 `state = 'error'`、`error_code = 'interrupted'`。Admin 的整理进度面板与 `group-memory runs` 读它。
- 原始消息的保留：`purgeExpiredData` 不删除也不匿名化 Message、Revision 与 Media；它们只在删除 Chat 时随 `chats` 级联清理。记忆行本身也没有 TTL：`group_memories` 与 `group_memory_lanes` 都随 `chats` 级联删除，不参与在线保留窗口。

### 注意力窗口

`conversation_attention` 每个 Conversation 至多一行，记录 `expires_at`、命中的 `trigger_kind`（`ask`/`mention`/`reply_to_bot`/`keyword`）与触发消息的 `message_no`（列名 `trigger_message_no`）。它只回答「这个会话现在算不算活跃」：行过期即无意义，读路径只比较 `expires_at > now` 且从不惰性删除，清理交给 `purgeExpiredData`。窗口要跨进程重启保持，因此放在 SQLite 而不是内存。

`trigger_kind` 的 `ask` 由迁移 `063` 加入：该迁移重建 `conversation_attention` 以放宽 CHECK，列、现有行、级联外键与 expiry 索引保持不变。ask-only（`participation.ask_only`）不写这张表。

### 主动回复计数（迁移 036）

`proactive_reply_state` 每个 Chat 至多一行，记录 `consecutive_misses`、`settings_fingerprint` 与 `last_sampled_at`。它只服务主动回复概率调度的硬保底：抽样在 Bucket 状态转换的同一事务内完成，命中清零、未命中加一；`settings_fingerprint` 只包含三个数值参数，任一变化后下一次抽样先清零，仅开关 `enabled` 或重启则保留。按 Chat 而不是 Conversation 计数，因此 Forum Topic 共享所在群的保底。行随 `chats` 级联删除，不参与在线保留窗口的清理。

### 入场闸门决策（迁移 066）

`bucket_decisions` 每个决策请求一行，是「这批消息为什么没被交给主模型」的唯一审计。它没有复用 `model_calls`：那张表的 `role` 有 CHECK 约束表达不了这个调用者，而且被闸门抛弃的 Bucket 根本没有 Invocation 可挂。

- 两个外键都是级联删除：`bucket_id` 指向 `buckets`，`conversation_id` 指向 `conversations`。删除 Bucket 就删掉它的决策行，因此[保留清理](#保留清理)不需要为这张表单写一条 DELETE——`purgeExpiredData` 删掉终态且过期的 `buckets` 行时，决策行随外键一起消失。
- `mode` 与 `state`（`pending` / `success` / `error` / `stale`）、`outcome`（`enter` / `drop`，未得出时为 NULL）、`applied`（是否真的决定了 Bucket 的去向）都有 CHECK 或 0/1 约束。`applied = 0` 的 `stale` 行表示判断做完了但 Bucket 已经不在 `collecting`，结论被丢弃。
- 存的是设置与结果而不是请求体：`model`、`threshold`、`history_count`、`pending_count`、`probability`、`input_tokens`、`cost`、`duration_ms`，加上 `error_code` 与经 `SecretStore.redact` 处理的 `error_detail`。消息原文已经在库里，按 `bucket_id` 可以从 `bucket_messages` 重建请求。
- 索引 `bucket_decisions_conversation_time_idx`（`conversation_id, created_at, id`）服务「某个 Conversation 的决策、按时间倒序」；`bucket_decisions_bucket_idx` 服务按 Bucket 取行。
- 写入分两段：到期事务里写 `pending`（`state = 'pending'`，含模式、模型、阈值与此刻的 `history_count` / `pending_count`），请求返回后在新事务里补结果。`shutdown` 时在途请求被 abort 且不等待，迟到的结果不写库。
- 进程启动时（`recoverQueue`）把残留的 `pending` 行标成 `error`、`error_code = 'interrupted'`、`outcome = NULL`、`applied = 0`，只处理本进程宿主范围内的 Conversation 行。
- `applied = 1` 只在 `enforce` 下由真正决定 Bucket 去向的那一行写入（送入、失败送入、或抛弃）；`shadow` 行与 `stale` 行恒为 0。`stale` 有两种来源：Bucket 在决策期间已经离开 `collecting`，以及判定为抛弃但批次随后变了（新消息或编辑了批内消息，此时会重新决策，最多 2 次）。重新决策次数用尽后按送入处理，该行记为 `outcome = 'enter'`、`applied = 1`，`probability` 仍保留原值，所以 `probability < threshold` 与 `outcome = enter` 同时出现时表示「被重新决策上限救回」。

### dictionary_entries（迁移 034）

辞典词条表（迁移 `073` 加了 `host_kind`）。作用域为 `global`（所有配置型宿主的会话可读；辞典插件在 Telegram 与 Discord 生效，Playground 房间没有辞典工具，也没有辞典注入）或 `group`（归属一个宿主的一个 Chat，同群 Forum Topic 共用）：

- `id` 是 `dic_` 前缀的独立主键；词条不依赖 `term`，因此同名/同别名可以共存，冲突检测是一次查询而不是约束。
- `host_kind` 与 `chat_id` 一起标识群词条的归属，`chat_id` 存的是**宿主原生的 chat ID**（Telegram chat ID 或 Discord channel Snowflake），不是 `chats.id`：一个群词条可以在 Bot 收到该群第一条消息之前就存在（例如刚加入 allowlist 的群）。两个宿主可能发出数值相同的 ID，所以每次读写、归属检查都同时带 `host_kind`，靠数值范围区分宿主是被禁止的做法。`CHECK` 保证 `global` 的 `host_kind` 与 `chat_id` 都为空、`group` 两者都非空。迁移 `073` 因 CHECK 要改而重建了表：既有群词条的 `host_kind` 回填为 `telegram`，全局词条保持 NULL；`chat_migrations` 的别名链只对 Telegram 沿用（Snowflake 不会迁移），见 `src/platform/config/projection.ts` 的 `chatIdAliases`。
- `aliases_json` 是去重后的字符串数组（`json_valid` 兜底）；`term` / `definition` 的长度有 `CHECK`，Tool Schema 与 Admin API 先校验。
- `enabled` 为 0 的词条不参与查询与自动注入，但保留历史；`revision` 是词条自己的乐观锁 token，每次写入递增，Admin 的 `If-Match` 用它防止旧表单覆盖并发修改。Agent 的 `update_dictionary_entry` 不接收 revision：它在同一次调用里读出词条后立刻以当时的 `revision` 写回，因此会覆盖模型看到该词条之后 Admin 做的修改。
- 索引 `dictionary_entries_scope_idx`（scope, host_kind, chat_id, id）与 `dictionary_entries_term_idx`（scope, host_kind, chat_id, term）前者支撑按作用域列举；term/alias 匹配是区分大小写的字面子串，只折叠汉字与 ASCII 字母／数字交界处的水平空白（语义见 [dictionary.md](dictionary.md#匹配冲突和注入)），在 JS 中完成（`src/plugins/dictionary/match.ts` 的 `dictionaryTextMatches`），不走 term 索引。

`purgeExpiredData` 不清理词条：辞典是人工维护的数据，不随在线保留窗口过期；删除只能经 Admin（单条删除 `deleteDictionaryEntry` 与融合确认时删除来源，都在 `src/plugins/dictionary/admin.ts`），Agent 工具只有查询、新增与修改。表由核心 schema 持有（`store/schema/` + 迁移 034、073），使用它的 `dictionary` 插件（[src/plugins/dictionary/](../src/plugins/dictionary/)）不自带表定义；把表迁进插件需要单独设计迁移排序、备份与保留。

### 系统警告（迁移 045）

`warnings` 只保存**事件警告**；常态警告由 Admin API 每次按 active 配置与进程内 IM 连接状态即时推导，不落库、没有历史行，因此条件解除后自然消失。

- `code` 是警告目录里的稳定代码（`src/platform/warning-catalog.ts`），`severity` 为 `warning`/`critical`，`variables_json` 是受 `json_valid` 约束的 JSON 对象（服务端限制 8 KiB，只接受 JSON 值）。
- 未读警告同一 `code` 只保留一行（部分唯一索引 `warnings_unread_code_unique`）；重复事件更新该行的 `variables_json`/`updated_at`，不追加重复行。标为已读后同一代码再次发生才会新建行。
- `read_at` 为 `NULL` 表示未读。已读行在 `read_at` 超过 `retention.warning_read_days`（缺省 30 天）后删除；运行中的 `WarningService` 启动时清理一次，之后每小时检查，停机期间到期的行在下次启动时删除。它不参与 `retention.online_days` 的会话数据清理。
- 警告不是会话数据：删除 Chat/Conversation 不级联删除 `warnings`；手动 `DELETE /api/warnings` 会清空全部事件警告。`id` 为 `AUTOINCREMENT`，清空或清理后不复用，旧标签页拿过期 `id` 标已读不会命中新警告。
- `invocation_failure_rate` 只取样 `id` 大于浮标 `app_state.warning_invocation_failure_floor` 的 `completed`/`failed` Invocation（最近 40 次），样本不足 20 次不报。未读的该警告被标为已读或随 `DELETE /api/warnings` 清空时，浮标在同一事务里推进到当时最大的 Invocation `id`，已确认的那批失败不会立刻再触发一条新警告；当时仍在运行、`id` 不超过浮标的 Invocation 也不再计入。

### 工具可见性审计

`invocations.tool_registry_hash` 之外还有 `tool_registry_json`：本次 Invocation 实际展示给模型的完整工具快照（`name`/`label`/`description`）；hash 覆盖名称、描述和参数 Schema，Tool 使用策略变化也会产生新 hash。`model_calls.tools_json` 记录该次请求真正附带的工具名数组——Agent 循环在 context 接近上限时会把工具裁剪到 `send`、`send_reply` 和当时可用的 `zzz`，因此同一 Invocation 内不同请求的工具列表可能不同；这两列共同回答“模型当时能看到哪些工具”。

仅在 `developer.record_model_payloads = true` 时保存模型调用的原始报文快照，缺省关闭。`model_calls.request_json` 不复制 `data:image/*;base64,...` 图片正文；对应字符串替换为包含 MIME、Base64 字符数、解码字节数与 SHA-256 的结构化摘要，真实 Provider 请求不受影响。现有 `response_json` 捕获的是 HTTP status 快照，并非完整流式响应体。同一开关也录制图片生成每个输出项的上游往返（`image_generation_attempts.request_json` / `response_json`，见[图片生成域](#图片生成域迁移-024)）。关闭仅跳过这些调试快照，正常模型调用、工具、usage、费用、状态与错误审计照常记录；旧快照不自动删除。

`model_calls.role` 区分调用来源：`agent`、`vision_chat`、`vision_sticker`、`doctor`，以及迁移 `034` 新增的 `tool`（Tool Model 辅助调用，如辞典融合）。`tool` 行不挂 `invocation_id`，也不写入 `daily_usage`：辅助任务不计入 Chat 的每日 Token 预算，但仍记录 provider/model/usage/费用/终态错误审计；这些无 `invocation_id` 的行与 Doctor 调用一样在 `retention.online_days` 后被清理。迁移 `070` 再加入 `mouthpiece`：嘴替草稿（`POST /api/mouthpiece/drafts`，见 [admin-panel.md](admin-panel.md#mouthpiece-页端点)）每次调用一行，同样不挂 `invocation_id`、不写 `daily_usage`，`tools_json` 恒为 `'[]'`，`request_json` / `response_json` 恒为空——运行时不把主人的意思、参考材料与草稿文本落库，只留 provider/model/usage/费用/耗时；失败行另有 `mouthpiece_*` 错误码与 `error_detail`（经 `SecretStore.redact` 的上游错误消息，由供应商撰写，与其它 `model_calls` 行相同）。

Invocation 重放不录制或读取模型请求副本：它从 `invocation_messages` 的开场 Bucket 冻结快照与可证明在当时已入库的公开历史重建场景，使用当前配置的 prompt、模型与工具定义；不读取 `context_messages` 的私有推理或工具历史，也不复制跨 Invocation 的完整 Context。具体边界见 [admin-panel.md](admin-panel.md#invocation-重放) 与 [`scene/index.ts`](../src/context/scene/index.ts)。因此关闭调试录制或清除报文不影响场景重建，在线留存清理仍会使来源或媒体不可用。迁移 `030` 删除迁移 `029` 引入的旧 `model_calls.replay_input_json` 列及其历史内容，不转换为新快照；其余调用审计、工具/发送记录、用量与公开消息快照保留。Developer 清除端点只分批把 `model_calls.request_json` / `response_json` 置为 `NULL`，再用一条语句清空 `image_generation_attempts` 的同名两列，不删除行、不改变关联或 retention，也不触碰 `host_sends` 的同名字段；不执行 `VACUUM`，不修改旧备份。

`side_effect_started` 和 `outcome_unknown` 用于阻止不可逆 Tool 的盲目重试。审计记录应保留稳定错误码；不要依赖解析自由文本错误。图片发送的 `request_json` 记 `generation_id`、`pictures`、`asset_ids`、`resend`，有图片被压缩成更小的投递副本时再记 `compressed`（每项含 `asset_id`、`original` 与 `delivered` 的 `bytes`/`mime`/`width`/`height`，不新增列、不加迁移；没有压缩就没有这个键），资料库原图不受影响。图片交付去重直接读这份发送台账：同一 Conversation 与 generation 下，只有 `success` 且记录了宿主原生消息号（Telegram 行取 `message_no`，房间行取 `response_json.message_id`，见 `src/store/image-delivery.ts`）的 `request_json.asset_ids` 算已交付；`pending`、`outcome_unknown` 按未决处理，已成功的旧发送若带 `asset_ids_unknown` 也不能证明具体交付集合，不能当作可重发。发送审计本身就是交付台账，不引入第二套 outbox，去重范围也受在线保留窗口约束。

Reply 去重也复用 `host_sends`：以 `conversation_id` + `request_json.reply_to_message_id` 为键，`success`、`pending`、`outcome_unknown` 均阻止新的 Reply，明确 `error` 可再尝试。迁移 `033` 只为这三种状态建立非唯一表达式索引，不删除或改写既有重复发送；查重与 pending 占位在同一 IMMEDIATE 事务内完成，不新增独立台账。去重随发送审计的在线保留窗口清理，不受 Context GC/重建影响。`agent.allow_reply_message_multiple_times: true` 时整体跳过这一查重（不做查询、不拒绝，也不新增独立记录）；它只放开按消息的 Reply 去重，图片 generation/asset 交付去重与结果未知保护仍以 `request_json.asset_ids` / `asset_ids_unknown` 在 `host_sends` 上照常执行。

### 媒体与 Sticker 缓存

迁移 `055` 重建 `sticker_sets`：Set 以 `telegram_name` 为身份（唯一），`alias` 只在 `configured = 1` 的行之间唯一（部分唯一索引 `sticker_sets_configured_alias_idx`），新增可空的 `note`。对账先把全部行置为未配置再逐个启用，所以昵称互换或改用已删除 Set 的旧昵称不会撞索引。

`media_analyses` 按 `file_unique_id + analysis_version` 缓存视觉结果。Sticker 分析在 Set 仍受配置允许时可长期保留；普通图片分析按在线保留窗口清理。`vision.prompt_version`、Provider 和 Model 都参与分析版本，避免不同规则错误复用缓存。FTS5 虚拟表 `sticker_search` 不进 Drizzle schema，只能走 `sql` 模板。

### 每日用量

`daily_usage` 只保留 Token 计量：`scope = 'chat'` / `metric = 'model_tokens'` 按 Chat 归属记录 Agent 与聊天触发 `read_image` 的 Token（全局求和后与 `agent.daily_budget.max_tokens` 比较；`scope` 是无 CHECK 的自由文本，每个 Host 记在自己 profile 的 `budgetScope` 下：Telegram `chat`、Playground `playground`、Discord `discord`，各自单独求和，互不消耗对方的预算），`scope = 'system'` / `resource = 'sticker_index'` 的 `vision_images`、`vision_tokens` 服务于后台 Sticker 索引的 `vision.daily_budget`。Token 计量口径为 `input_tokens + output_tokens + cache_read_tokens + cache_write_tokens`（`meteredTokens`），缓存读写同时在 `model_calls` 与 Admin Panel 的 Model call 明细里单列；`model_calls.total_tokens` 是 Provider 原始总数，只作审计。迁移 `018` 是已退役的空迁移，它的早期版本按不含缓存的口径重建过历史行；跑过早期版本的开发库用 `scripts/reconcile-daily-token-usage.ts` 从 `model_calls` 重新对账（默认 dry-run，`--apply` 写入；审计行已被保留期清掉的日期只报告、不猜）。没有 Chat 每日 Invocation 数或 MCP 每日调用数的 metric；Admin Panel 的 Invocation 与 Tool call 曲线直接 `COUNT` `invocations` 与 `tool_calls`，因此覆盖全部 Tool 而不只是 MCP。

### Prompt 版本（迁移 031）

`prompt_versions` 保存两层可编辑 Prompt（全局 `agent.system_prompt_file` 与每个配置 Chat 的 `instructions_file`）的内容历史，每行是一次记录：面板保存（`panel`）、恢复（`rollback`）、启动加载或显式配置应用拾取的手改文件（`external`）。`content` 是 Prompt 文件原文（含 HTML 注释，注释只在组装 Agent system prompt 时剥离），`content_hash` 是它的 SHA-256；迁移前记录的旧版本存的是去注释文本；`chat_id` 全局为 `0`、群级为配置 Chat ID，CHECK 保证两者一致，唯一索引 `(scope, chat_id, seq)` 因此对全局也成立，`seq` 在每个 scope 内单调递增。内容与上一条版本相同则不记录；恢复不删历史，而是追加一条 `rollback`。每个 scope 只保留最近 100 条，按 `seq` 修剪（`PROMPT_VERSIONS_RETAINED`，见 [src/store/prompt-versions.ts](../src/store/prompt-versions.ts)），且**不**随 `retention.online_days` 清理——Prompt 历史是配置，不是会话数据。写端点与版本语义见 [admin-panel.md](admin-panel.md#prompts-页端点)。

### MCP 与 Admin

MCP 只有 `mcp_server_state` 一张自己的表（Server 状态、Tool registry hash、重连次数、错误码）；Tool 调用复用 `tool_calls`，没有自己的调用配额。

迁移 `050` 为 MCP 原生图片结果补了三个可空列：`tool_calls.result_content_json`（工具结果的有界快照：文本块与 `details`，图片位置只放 `[image <asset_id>]` 标记）、`agent_messages.tool_call_id`（Transcript 行与工具调用关联）与 `playground_assets.last_used_at`（staging grace 续期）。图片字节只在 `playground_assets` 文件里；`context_messages` 的工具结果 payload 与 `result_content_json` 只保存 `details.toolImages = { version: 1, items: [{ contentIndex, assetId, mimeType, byteSize, width, height }] }`（`051` 把 050 写入的 `mcpImages` 键与 `[MCP image …]` 标记就地改写，旧行升级后仍能投影图片），读写两侧都按 [platform/tool-images.ts](../src/platform/tool-images.ts) 的 Schema 校验并核对标记位置，不合法即拒绝。由于 Conversation Context 行（含 `evicted_at` 行）不随在线窗口删除，被 canonical history 引用过的 MCP 图片会一直保留到 Conversation/Chat 删除或显式截断；cut 与 GC 只撤销模型读取，不删文件。`tool_calls` 随在线窗口清理后，只被审计引用的图片随下一次清扫释放。

Admin 侧的 `admin_users`/`admin_sessions` 语义见 [admin-panel.md](admin-panel.md#数据表)。密码明文和 Session Token 原文都不入库；`admin_users` 与 `admin_sessions` 不参与在线保留清理（管理员账号不是会话数据），过期 Session 由 `AdminAuth` 在认证、新建 Session 和服务启动时删除。`admin_api_keys`（迁移 `028`，`053` 增加权限）保存程序化 API key 的 SHA-256 摘要、生命周期（`prefix`/`created_at`/`last_used_at`/`revoked_at`）与三个权限列（`read_all` 必须为 1，`write_all` 与 `execute_paid_operations` 独立）；既有行由 `053` 迁移为 read+paid，省略权限列的新插入同样得到 read+paid（迁移列默认值，Drizzle schema 取同值，否则 ORM 插入会显式写 0），明文只在创建/rotate 响应中出现一次；该表同样不参与在线保留清理。`admin_passkeys`（迁移 `032`，并给 `admin_users` 补 `webauthn_user_id`）保存 WebAuthn 凭据：`credential_id` 全局唯一，`public_key`/`counter` 用于验证与防重放（登录以乐观锁更新 `counter`），`rp_id` 记录注册时的依赖方——key 只对注册它的 `rpId` 生效，换域名后旧 key 不可用；`name` 1–80 字符（CHECK 约束），随 `admin_users` 级联删除。`createOrResetAccount`（`admin-account` CLI 的落点）在空表建号、已有唯一管理员时替换用户名与密码 hash，并总是注销该账号全部 Session，只有 `--revoke-passkeys` 才删除全部 passkey；不触碰 `admin_api_keys`；面板没有网页建号，首个账号的另一条来源是 `pairing create --web`（无密码的 `admin`）；`admin_passkeys` 不参与在线保留清理，语义见 [admin-panel.md](admin-panel.md#passkey-登录与凭据)。

迁移 `058` 新增已配对客户端的三张表，语义见 [admin-panel.md](admin-panel.md#已配对-agent-客户端)：`admin_clients` 每个身份一行（`public_key` 为 raw 32 字节的 base64url，`fingerprint` 是展示用的 `SHA256:…`，`revoked_at` 保留行；部分唯一索引 `WHERE revoked_at IS NULL` 保证一个活跃公钥只对应一个 client）；`admin_pairings` 是一次性配对票据（只存 `hashToken(code)` 的 SHA-256 十六进制摘要，`public_key` 可预绑定，`consumed_at`/`canceled_at`/`client_id` 记录生命周期）；`admin_client_nonces`（`WITHOUT ROWID`，主键 `(client_id, nonce)`）持久化已消费的请求 nonce，使重启后的重放仍被拒绝，行随 client 级联删除；`expires_at` 由请求时间戳推导（`ts + 300 + 1` 秒），与请求时间戳仍可通过的窗口等长。实例标识存在既有的 `app_state` 表，键为 `admin_instance_id`，值形如 `ins_` + base64url(16 字节)，由 `serve` 或服务端 `pairing`/`clients` 命令惰性创建。三张表都不参与在线保留清理：`admin_clients` 是身份（同 `admin_api_keys`），只由 `clients revoke` 置 `revoked_at`。

迁移 `059`（`@rebuild-tables`）重建 `admin_pairings`，增加 `purpose`（`client` / `web`）与 `user_id`（引用 `admin_users`，级联删除）。058 留下的票据全部成为 `client`，保留原 id 与生命周期列，`sqlite_sequence` 的高水位一并带过去，所以已清理票据的 id 不会被重新分配。CHECK 把两种用途隔开：`client` 不带 `user_id`，且 `consumed_at` 与 `client_id` 同时为空或同时非空；`web` 必须带 `user_id`，不带 `public_key` 与 `client_id`，三个权限位都为 1。`web` 票据被 `POST /api/auth/pairing` 消费后只记 `consumed_at`，换出的是 `admin_sessions` 行，语义见 [admin-panel.md](admin-panel.md#认证)。

## ID 与 JSON 规则

- SQLite 整数 ID 在 TypeScript 中使用 `bigint`。
- Telegram Chat/Message ID 进入 JSON 快照时字符串化，避免超出 JavaScript 安全整数。
- 允许的 `telegram_updates` 行保存完整 `raw_json`，且不随在线窗口清理；被拒绝的行不保存 `raw_json`，只保存 `update_id`、Telegram `chat_id`、Chat 类型、接收时间与拒绝原因。
- 读取 `snapshot_json`、`telegram_json`、`metadata_json` 时必须在使用前校验结构。

## 图片生成域（迁移 024）

迁移 `024` 建立图片生成域的 `image_*` 表（清单以迁移文件为准），Drizzle 定义在私有包 [packages/image-service](../packages/image-service) 内并由 [src/store/schema/image.ts](../src/store/schema/image.ts) 聚合 re-export；该包同时拥有图片域的查询服务与 worker，宿主借出 SQLite 连接（同一句柄上的第二个 Drizzle 视图）而不移交所有权。与宿主表不同的语义：

- 图片域主键是应用生成的 text UUID，不是 `sqliteBigInt` 行 ID；计数与尺寸列使用包内 `safeInteger` 列（`fromDriver` 强制 `number`），保证宿主 `defaultSafeIntegers(true)` 连接下这些值可安全 JSON 序列化。
- 素材删除是软删除（`deleted_at`），原始图片文件按内容寻址存放于 `<data_dir>/images`，删除素材不删文件；文件不在 SQLite 内，`backup` 以旁路 `.images/` 快照携带（见[备份](#备份)）。
- `image_assets.source = 'generation'` 的行通过 `generation_id + output_index` 关联产出它的生成轮次；输出项级审计在 `image_generation_attempts`（唯一键 `generation_id + round + item_index`）。
- 迁移 `065` 给 `image_assets` 加两列：`keywords`（≤500 字符的搜索标签行，管理员可编辑；列表与 Agent 搜索按子串匹配，`_`、`%`、`\` 是普通字符——共享的 LIKE 谓词带显式 `ESCAPE`）与 `agent_visible`（0/1，Agent 可见开关）。存量行与所有创建路径（面板上传、生成输出、Agent 输入图转换）默认 `0` 与空关键词——把素材提升为 Agent 可调用只能走管理员的更新端点（Admin/CLI/MCP），Agent 侧没有改可见性或元数据的工具；归档的素材即时退出 Agent 的素材搜索。提取接口的关键词条数/长度上限（12 条、每条按行宽推导）从这个 500 字符上限导出，模型的建议拼成一行后必然可存。

- 迁移 `074` 给 `image_generation_attempts` 加可空的 `request_json` 与 `response_json`：仅在调用开始时 `developer.record_model_payloads` 为真才写，写前再读一次开关（中途关闭即停写这次调用尚未写的列），每列至多写一次，写失败只记 worker 警告、不影响尝试结果。格式由宿主 [image/payload-audit.ts](../src/image/payload-audit.ts) 决定、与 `model_calls.request_json` 同款：请求是发给上游的 body（凭据只在 header，不录），`input_references` 的 data URL 换成摘要；响应是 `{ status, body }`（JSON body，`data[].b64_json` 换成摘要）或 `{ status, body_text, body_text_length? }`（非 JSON，截到 64 KiB），读不出 body 时 `body` 为 `null`；落库前过一遍 worker 的 Redactor，所以上游回显的凭据成为 `[redacted]`。`attempts`/列表与 Agent 读取路径不查这两列，只有 `payloadsFor` 读，供 Admin 生成详情端点使用。存量行两列为空。
- 迁移 `069` 给 `image_prompts` 加 `agent_visible INTEGER NOT NULL DEFAULT 0`。存量与新建提示词均为私有，只能由管理员通过更新端点（Admin/CLI/MCP）开放给 Agent。Agent 查询同时要求未归档，按名称、描述、分类和正文做字面子串匹配；生成快照仍冻结当时的正文，不记录这个开关。

## 保留清理

`purgeExpiredData` 由 `serve` 在启动时调用一次、之后每 24 小时调用一次（读取当前发布的 `retention.online_days`，失败只记结构化日志不中断进程），`backup` 也在备份前调用它。逐条语句以 `src/store/store.ts` 的 `purgeExpiredData` 为准；除了把超出窗口的 held 房间输入标为 `expired`，它只删除已完成终态和不再被活跃引用的数据：

- 已过期的 `memo_pad_entries`（按自身 TTL，不参与在线保留窗口）；`purgeExpiredData` 删除的是行，`memo_blobs` 的行与文件由随后的 `MemoBlobStore.sweep()` 按引用清理（服务启动时也会执行一次）。
- 已过期的 `conversation_attention` 注意力窗口行（窗口过期即无意义，不参与在线保留窗口）。
- 终态 Invocation/Send/Bucket 等审计与调度行；`bucket_decisions` 没有独立的清理语句，随被删除的 `buckets` 行级联消失。
- **聊天记录永不按在线窗口清理**：`messages`、`message_revisions` 与 `media` 只在 Chat 被显式删除时级联删除；`telegram_updates` 也不按窗口清理。`purgeExpiredData` 不删除也不匿名化它们，因此 `read_group_messages` 始终能回溯。
- 删除无引用 Sender、过期普通图片分析、所有无 `invocation_id` 的非 pending 模型调用（不分 `role`，如 `doctor`、`tool`、`vision_sticker`、`mouthpiece`）与旧 `daily_usage` 日期。
- 删除已结束（非 `running`）且 `started_at` 早于窗口的 `group_memory_runs`。
- 删除 `created_at` 早于窗口的 `recurring_alarm_firings`，但对应任务仍 waiting 或回执仍 `pending`/`claimed` 的行保留（见「循环闹钟」）。
- 消息 `received_at` 早于窗口且仍为 `held` 的房间输入（`playground_inputs`）改为 `expired`：只改状态，不删行、不置空 `message_id`，消息本身也保留。
- Sticker 长期视觉索引不按普通图片策略删除。
- `long_tasks` 的 waiting 行及 pending/claimed `task_receipts` 永不因 online cutoff 删除；任务终态且 receipt 已 handled/suppressed 后才随在线窗口一起清理。
- `context_refs` 中 `expires_at <= now` 的行（TTL 到期即删，与在线保留窗口无关）。
- 已过期的 `admin_client_nonces`（签名 nonce 只需活过 ±300 秒的时钟窗口，与其无关的在线窗口不参与）；已消费、已取消或已过期且 `created_at` 早于在线窗口的 `admin_pairings`。`admin_clients` 与 `admin_api_keys` 一样不清理。插入 nonce 时还会顺手删该 client 的过期 nonce（`client_id` 限定，不会全表扫描）。
- Conversation Context（`conversation_contexts` / `context_messages`）也是聊天记录：软删除的 `evicted_at` 行与空闲 Context 都不随在线窗口清理，只有 Conversation/Chat 删除或显式截断才移除。GC 按 token 预算推进 `head_seq`，但不按天数删除行。
- `invocation_buckets` 没有独立清理规则，随 `invocations`/`buckets` 的删除级联消失。

聊天记录不受 `retention.online_days` 影响；不要重新引入 `DELETE FROM messages WHERE received_at < ...` 或 Revision/Media 的脱敏清理。

## 备份

```bash
node src/cli.ts backup --config dev-data/config.jsonc
```

流程：

1. 打开现有 SQLite 并启用与服务一致的 PRAGMA。
2. 执行保留清理；随后清扫无引用的本地图片资产（`playground_assets`，含 MCP 工具图片），再运行 `MemoBlobStore.sweep()`，删除不再被任何 Memo detail 引用的 blob 行与文件（过期 Memo 行已在同一步删除）。
3. 使用 `VACUUM INTO` 写入同目录临时文件。
4. 非 Windows 系统将临时文件设为 `0600`。
5. 原子 rename 为 `surowan-<timestamp>-<uuid>.sqlite`。
6. `<data_dir>/images` 存在时，整目录复制为旁路快照 `surowan-<timestamp>-<uuid>.images/`。原图与 Memo Blob（`images/memo-blobs/<chatId>/`）都是归档数据而非媒体缓存，不进 SQLite，因此备份必须成对携带；SQLite 快照与目录复制之间没有跨存储原子性，快照点之后提交的行可能引用晚于复制点的文件。
7. 按修改时间保留 `retention.backup_copies` 份，SQLite 副本与其 `.images/` 快照成对轮换删除；这一步对备份目录里所有 `.sqlite` 统一计数，`pre-migration-*` 副本也占名额、也会被删（只有迁移时的轮换限定在 `pre-migration-*` 之间）。

仓库不自带定时调度；定期备份由宿主机 cron 等外部调度运行，见[运维：Docker 部署](operations.md#docker-部署)。恢复或复制前应额外运行 `PRAGMA integrity_check`；当前备份命令不替代恢复演练。

## 本地路径

开发配置通常使用：

```text
dev-data/
├── config.jsonc
└── data/
    ├── surowan.sqlite
    ├── surowan.sqlite-wal
    ├── surowan.sqlite-shm
    ├── media/
    ├── images/
    └── backups/
```

`dev-data/` 已 gitignore。不得提交数据库、WAL/SHM、媒体缓存、备份或真实配置。Memo Blob 位于 `<data_dir>/images/memo-blobs/<chatId>/`，属于 `images/` 归档，随 `.images/` 备份快照携带。
