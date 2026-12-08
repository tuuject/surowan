# Telegram 与 Agent 流程

本页的 Bucket、Invocation、Context、`send` 管线、群聊记忆与预算等机制是宿主中立的，Discord 与 Telegram 共用同一套实现；入库边缘、命令、投递与媒体里 Telegram 特有的部分（grammY、Update、Topic、`/ask`、Sticker、入场闸门、主动回复）不适用于 Discord，它自己的差异集中写在 [discord-host.md](discord-host.md)。

## 接收边界

服务使用 grammY long polling，只订阅：

- `message`
- `edited_message`
- `my_chat_member`

群聊不要求 mention Bot。是否处理消息只由配置和代码决定，不由 Prompt 决定。

`TelegramIngestion` 对每个 Update 先写 `telegram_updates` 审计，再判定：

1. Chat 类型是否支持。
2. Chat ID 是否在 `telegram.chats`。
3. Forum Topic 是否在可选 `topic_ids`。
4. 消息的 `message.from.id` 是否命中当前 Chat 的 `ignored_user_ids`。
5. 消息是否来自 Bot/Service，以及 `process_bot_messages` 是否允许；允许的其他 Bot 消息只能随真人消息进入 Bucket，见配置文档。
6. 单独的人类 Sticker 是否允许按 `sticker_trigger_enabled` 创建 Bucket；该开关默认关闭。
7. Message/Edited Message 结构是否可归一化。
8. 配置了 `participation` 的 Chat 在活跃时段外是否被这类消息命中触发，见「定时活跃与注意力窗口」。

拒绝的 Update 不进入 Bucket，但保留稳定 `rejection_reason`，例如 `chat_not_allowed`、`topic_not_allowed`。唯一例外是管理员在未允许 Chat 发送的 `/allowlist`：它按已允许入库审计并直接作为命令处理（见 [Bot Commands](#bot-commands)）。允许 Chat 内被 `ignored_user_ids` 命中的用户消息仍保留 Update 审计，但在 Message 和 Bucket 边界之前直接丢弃；命令也被丢弃，只有几种非编辑新消息放行：`/ask` 在实时与启动追赶中都放行，正文照常入库，用来显式唤起 Bot 回答；`/help`、`/ignoreme`、`/unignoreme` 只在实时放行（`catalog.ts` 的 `ignoredPassthrough`；启动追赶只重放 `/pause`、`/resume`），`/help` 列出该成员仍可用的命令，`/ignoreme` 与 `/unignoreme` 供成员自行加入或取消忽略。除放行的 `/ask` 外，其文本、媒体及所有编辑都不会进入实时或启动追赶 Context，其他成员回复该用户时也不保存对应 Reply 快照。该过滤只匹配 Telegram user，不匹配 `sender_chat`，且不追溯删除配置生效前已入库的历史。排查 allowlist 时同时比较配置哈希；删除 Chat 会热移除并停止其运行（不删数据），其它非热字段的修改仍需重启（新增与删除 Chat、已有 Chat 的 `instructions_file`、模型覆盖、`ignored_user_ids` 属于热更新白名单，见 [configuration.md](configuration.md#运行时配置热更新)）。

以上都是 Telegram 自己的边缘（`src/ingress/telegram-ingestion/`）的职责。通过判定的消息由边缘归一化成 `src/ingress/intake/` 的 `InboundMessage`，交给 `InboundIntake` 完成宿主中立入库：sender、Conversation、Message + Revision + Media 写入、eligibleHuman 判定、参与闸门与 Bucket 追加；一个 Update 仍在同一条同步事务内提交（intake 嵌进边缘事务做 savepoint）。实时路径的参与判定不碰 grammY 类型：cues 收拢为 `src/platform/im-host/cues.ts` 的 `MessageCues`（`mentionsBot`/`repliesToBot`/`asksBot`/`texts`），由 `src/ingress/telegram-ingestion/cues.ts` 与 `src/platform/telegram-markdown/cues.ts` 从 Telegram entity 抽取；从已存 Revision 的 `raw_fragment_json` 回读 cues 与正文的路径走 `src/platform/raw-fragments.ts` 按 `host_kind` 分派的 reader 表（实时路径保留原始 isAsk 语义，存储路径额外要求 revision 1 无 `edit_date`，见「Bot Commands」）。命令在边缘解析（`src/ingress/telegram-ingestion/commands.ts`）后交给 `src/orchestration/bot-commands/` 的 `BotCommandService` 执行。Playground 房间输入（`src/ingress/playground.ts`）走同一个 `InboundIntake`，Host 差异只到边缘为止；grammY 类型只属于这个边缘与 `src/adapters/local-monolith/telegram/`（`test/im/transport-imports.test.ts` 断言）。

## Chat、Conversation 与 Topic

- Telegram Chat 归一化到 `chats`。
- Supergroup 迁移通过 `chat_migrations` 把旧 ID 指向 canonical Chat。迁移通知（`migrate_to_chat_id` / `migrate_from_chat_id`）在 allowlist 与 Topic 校验之前记录，因为新 Supergroup 的 ID 正是靠这条通知获得授权；只有旧 ID 本身被允许时才记录。
- Conversation 由 Chat 与真正的 Forum Topic 组成。仅当 Supergroup 的 `chat.is_forum = true` 且消息的 `is_topic_message = true` 时，才使用 `message_thread_id` 隔离 Conversation。
- 私聊、普通群消息及非 Forum Supergroup 的普通回复线程统一使用 thread ID `0`；Telegram 在普通回复中提供的 `message_thread_id` 不作为 Topic。
- 不同 Forum Topic 的 Bucket、Context 和 Reply 相互隔离；预算不按 Topic 隔离：`send` 滑动窗口限流与主动回复保底计数按 Chat 计，同群各 Topic 共享，每日 Token 预算按宿主计。启动追赶同样按 Conversation 选消息、建 Bucket，不混合 Topic（见「启动追赶」）。

## Message Revision

`messages` 保存入站消息的稳定身份（`host_kind` + Chat 级 `message_no`，Telegram 行存线上 message ID，见 [data-layer.md](data-layer.md)）；每次首次接收或编辑产生一条 `message_revisions`：

- Text/Caption
- Sender user 或 sender_chat
- Reply 快照
- Forward origin
- Media group ID
- Service 片段
- 受限原始 JSON 片段
- 关联 Media

重复投递靠两点去重，不比较内容：`telegram_updates.update_id` 冲突的 Update 直接忽略；同一条消息再次以非编辑形式到达时也直接返回、不写新 Revision。每个编辑 Update 都追加一条 Revision，哪怕内容没变。截止时间到达时，Scheduler 冻结当时最新 Revision；截止后的编辑只进入未来 Invocation 的 history。

Text/Caption 原样保存 Telegram 给出的纯文本，格式 entity 只留在 `raw_fragment_json`。Rich Message（`message.rich_message`，块结构、没有 `text`）是例外：`kind = 'rich_message'`，`text` 存 `richMessageMarkdown` 拍平后的 Markdown，块里的 Photo（只取最大尺寸）与受支持的图片 Document 按文档顺序写成关联 Media，其余媒体块（视频、音频、文件、地图等）只在 Markdown 里留 `[video]`、`[document: 名称]` 这类占位文字。回复 Rich Message 时 `reply_snapshot.content` 同样取这份 Markdown。

其余消息按承载内容的 Telegram 字段名记 `kind`：`video`、`animation`、`video_note`、`voice`、`audio`、非图片 `document`、`poll`、`dice`、`location`、`contact` 等（顺序见 `CONTENT_KEYS`）；没有正文时 `formatSnapshot` 渲染成 `[video]` 这样的空体标签，面板按同一字符串展示，只有真正未知的字段才退回 `unsupported`。Service 消息的 `kind` 保持 `service`（参与闸门、启动追赶与主动回复都按它排除），其中 `new_chat_members`、`left_chat_member` 与 `video_chat_participants_invited` 由 runtime 写一句 `added Bob to the group`、`joined the group`、`left the group`、`removed Bob from the group`、`invited Bob to a video chat` 存进 `text`，其余 service 事件仍渲染 `[service]`。只有「唯一新成员就是发送者」才写 `joined the group`，其余形状把所有新成员都列进 `added …`；本 Chat `ignored_user_ids` 里的成员不写进描述，事件只涉及被忽略成员时正文留空（渲染 `[service]`）。这句话由 runtime 写在发送者正文的位置，成员也能打出同样的字，所以 `formatSnapshot` 与群聊记忆的 `renderGroupTranscript` 都在头部方括号里加 `service` token 标明来源。Service 消息不触发 Bucket，只在下一个 Batch 的 Context 里可见。

## 启动追赶

实现在 `src/ingress/telegram-ingestion/catch-up/`（冷排空与运行时补拉，Telegram 自己的 getUpdates 补偿）与 `src/orchestration/invocation-queue/catch-up.ts`（追赶任务物化）。普通重启在启动 Scheduler 和常规 long polling 前，以非阻塞 `getUpdates` 排空 Telegram pending updates：

1. Update 仍经过 allowlist、去重、Revision 与媒体持久化，但不创建常规实时 Bucket。识别到的控制命令只写 Update 审计，不进入消息与模型上下文；仅 `/pause`、`/resume` 按 Update 顺序交给同一 `BotCommandService` 执行，复用管理员与发送者身份校验，不补发旧命令回复。其余命令不重放管理副作用（包括 `/allowlist`），编辑与忽略用户等边界保持实时规则。排空后的最终暂停状态决定是否排队追赶。
2. `app_state.telegram_startup_catch_up` 保存本轮起点；进程在排空或建任务时崩溃，下一次启动从同一起点重新排空，已入库消息仍会进入追赶任务。去重发生在命令执行之前：已经提交的 Update 只保留审计，若崩溃落在入库提交与 `/pause`、`/resume` 执行之间，该命令在重启后不会补执行（实时链路同样如此）；不承诺 exactly-once 或崩溃不丢命令。
3. 每个有可触发消息的 Conversation（Chat + Forum Topic）只创建一个 `startup_catch_up` Bucket，取该 Conversation 最新的 `agent.history_messages` 条消息，参与闸门也按该 Conversation 判断；同一 Chat 的多个 Topic 各自排队，由 Scheduler 按 Chat 串行启动；单独的人类 Sticker 仍受 `sticker_trigger_enabled` 限制。
4. Bucket 仅包含该 Conversation 按 Telegram 时间排序的最新 `agent.history_messages` 条本轮消息，不混合不同 Forum Topic。
5. Snapshot 携带 `message_thread_id`。回复可见消息时，`send` 路由到该消息所属 Topic；不带 Reply 时仍发送到本 Conversation 的 Topic。
6. 排空完成并原子清除启动状态后，才切换到常规按 Conversation 收集。启动状态未清时实例不进入 long polling：冷排空中途失败（如网络错误）按一次失败的连接尝试重试；被新 token 或停用请求取消时，下一次成功连接的实例（哪怕不是冷启动）也走这条冷路径从同一起点续跑，而不是限量的运行时补拉。运行时补拉（换 token、从停用/配置异常恢复）每个 Chat 只保留最新 100 条，分页时就地淘汰；`getUpdates` 带 `offset` 即确认上一页，所以已拉到的保留更新在中途失败或取消时也照样入库，取消只是不再创建追赶任务。
7. 追赶 Invocation 建任务后，recovery 年龄从排空完成时刻起算（消息选取仍按本轮持久化起点），慢排空或崩溃续跑不会让它刚排队就被启动恢复判为过期；只有真正排队超过恢复上限（5 分钟）后才重启时，才按 `recovery_age` 过期。

## 会话节拍与 Bucket

Chat（群）空闲时，第一条可触发消息创建该 Conversation 的 `collecting` Bucket，并先等待一个完整节拍（之后的消息可按[自适应延长](#自适应延长)再推迟）：

```text
anchor   = max(first_received_at, 该 Conversation 上一轮结束时刻)
deadline = anchor + telegram.bucket_window_seconds
```

「上一轮结束」指 Agent 空下来的那一刻：该轮的 turn 没有 Tool Call、队列里也没有待注入批次。Agent 本来就空闲时，anchor 就是第一条消息自己。

`telegram.bucket_window_seconds` 是全局配置，接受 0–300 的整数秒；`0` 表示新消息可以立即触发，不表示持续轮询。**Agent 会话按 Chat 串行**，消息收集仍按 Conversation 隔离：

1. 不同 Forum Topic 的消息各自进入自己的 `collecting` Bucket；Context 与 Reply 只包含本 Topic 内容，互不混入。
2. 实时到期路径下，同一 Chat 同时最多一个 queued/running Invocation；启动追赶例外：它为每个 Conversation 各建一个 queued Invocation，同一 Chat 可同时排队多个，由 Scheduler 按 Chat 串行启动（见「启动追赶」）。运行期间任何 Topic 的新消息只进入自己的 Bucket，不修改当前 Invocation。
3. 每个 Bucket 的 deadline 是 **`max(第一条消息时刻, 该 Conversation 上一轮结束时刻) + bucket_window_seconds`**，按 Conversation 计算。Agent 空闲时它退化成 `first_received_at + bucket_window_seconds`；若第一条消息到达时上一轮还在跑，这批的窗口从该轮结束才开始，因此至少收集满一个窗口。此外，任一 Invocation 结束时，同一 Chat（不限 Conversation 或 Topic）所有仍 `collecting` 的 Bucket 都会把 deadline 推到至少 `max(finished_at, started_at + 行内 window_seconds)`（见第 6 条）。这些调整都只往后推；唯一会提前 collecting Bucket deadline 的是 Decision 入场闸门在 `enforce` 下的结算，它把 deadline 设为 now（`makeDue`，见「入场闸门（Decisions）」）。
4. 没有新的可触发消息时不创建 Bucket，也不启动空会话。`sticker_trigger_enabled` 默认为 `false`：单独的人类 Sticker 不开 Bucket，但可以加入已有 collecting Bucket；设为 `true` 后可以单独触发。
5. 到达 deadline 后，Scheduler 冻结 `history` 与 `new` 快照并创建 Invocation；若该 **Conversation** 已有 running Invocation，则改为 attach，见「长活 Invocation 与热注入」。创建/attach 之前还有两道闸门：按群概率的主动回复抽样（见「主动回复概率调度」）与按群可选的 Decision 入场闸门（见「入场闸门（Decisions）」）。批次含 @、Reply Bot、`/ask` 或触发关键词时两道闸门都直接放行；抽样未命中、或入场闸门判定抛弃时，都会关闭该 Bucket 而不创建 Invocation。
6. 每一轮结束时，该 Conversation 仍 `collecting` 的 Bucket 会把 deadline 推到至少 `本轮结束 + bucket_window_seconds`（只往后推，已有更晚的 deadline 不动）；Invocation 结束时，同一 Chat 所有仍 `collecting` 的 Bucket（含其它 Topic）各按自己的行内 `window_seconds` 把 deadline 推到至少 `max(finished_at, started_at + window_seconds)`（同样只往后推），随后立刻处理已到期的批次，其余保持自己的窗口。除入场闸门结算把 deadline 设为 now 之外，deadline 从不被提前裁剪，已建立的批次也不会被打断。

因此，只要 Agent 每轮都很快结束，会话开始时间仍大致相隔 `bucket_window_seconds`；某一轮超过一个窗口时，该轮期间到达的消息统一从该轮结束起算，这批会比固定网格晚一些，与该群有多少活跃 Topic 无关。Bot 自己通过 `send` 产生的消息写入可见历史，但不会触发下一 Bucket。

deadline 不看「前一次运行是否仍在 queued/running」，但**运行中的批次不会在轮中途被交出去**：该轮还没结束时，该 Conversation 已到期的 collecting Bucket 只会留在 `collecting`（Scheduler 的 `deferBucket` 会把它的 deadline 至少推到 `now + max(window_seconds, 250 ms)`，250 ms 是 `MINIMUM_DEFER_MS`；轮结束时再由运行时精确锚到轮结束），不会注入。若把「运行中」当成「立刻到期」，运行超过一个窗口后每条消息都会各自变成零长度 Bucket 并各自注入一批（实测：1.4 秒内 6 条消息 → 6 次注入），节拍就没有了。同理开 Bucket 时不把 deadline 吸附到 `前一次运行 started_at + bucket_window_seconds` 的网格点：那会让运行开始后一个窗口内到达的消息只收集几毫秒（实测 805 ms）就到期，表现为偶尔秒回。Invocation 结束时用到的 `started_at + window_seconds` 只是往后推的下限，不会让 deadline 提前。

代价是明确接受的：一轮很长（例如 40 秒）时，该轮期间到达的**所有**消息会被并成一批，在该轮结束后满一个窗口才注入——活跃对话因此可能多等一个窗口，换来的是「一轮期间的消息不会把上下文切成若干碎片批次」。唯一的例外是开启 `agent.send_barrier_enabled` 时的 [send 屏障](#send-屏障)：它只在该轮第一次真正发送之前、由 `send` 自己把这批提前取走。

配置了 `participation` 时，「可触发消息」还要先通过[定时活跃与注意力窗口](#定时活跃与注意力窗口)的闸门。

### 自适应延长

`telegram.bucket_window_seconds` 是最短收集时间。`telegram.bucket_bump_seconds > 0` 时，collecting Bucket 每加入一条**能开 Bucket 的**消息（`eligibleHuman`：真人、非单独 Sticker，除非开了 `sticker_trigger_enabled`），deadline 改写为：

```text
deadline = max(deadline, min(first_received_at + bucket_max_seconds, 到达时刻 + bucket_bump_seconds))
```

- **只往后推**：现有 deadline（窗口，或上面轮结束推迟后的值）比候选更晚时不动。所以 `bucket_max_seconds` 只截断「消息带来的延长」，不会把轮结束锚点拉回来；一轮比 max 还长时，这批在该轮结束后满一个 window 结算，期间的消息不再延长它。
- **上限从 `first_received_at` 起算**：持续不断的消息流也在 `first + max` 结算，之后的消息开下一个 Bucket，不存在无限延长。
- **其他 Bot、服务消息与单独 Sticker 只加入、不延长**，与它们不能开 Bucket 同理：两个 Bot 不能互相把批次撑开。
- **竞争**：延长写在入库事务里（`bumpDeadline`，`src/ingress/intake/buckets.ts`），结算（collecting → queued）也是事务，二者经同一 SQLite 写者串行。消息要么在结算前加入并延长当前 Bucket，要么在结算后开下一个，不丢失也不重复；deadline 已过而 Scheduler 尚未处理时到达的消息照常加入并按公式延长。
- **定时器**：不新增定时器。serve 每次入库后 `wake()`，Scheduler 循环按最早的 `buckets.deadline_at` 重排唯一的 `setTimeout`；即使没有 wake，旧定时器到点只会发现没有到期 Bucket 并重算下一次延迟。
- `bucket_bump_seconds = 0`（缺省）时不发生写入，`bucket_max_seconds` 缺省等于 window：与固定窗口完全一致。

窗口与上限的取值统一由 `resolveBucketTiming`（`src/platform/config/resolve.ts`）给出；Playground 房间三项都是 0。轮结束、Scheduler 中途推迟与运行结束时的 deadline 推迟都只用 window，不用 max；Scheduler 中途推迟另有 250 ms 下限（`MINIMUM_DEFER_MS`），window 为 0 时也不会原地反复唤醒。

### 节拍快照与热更新

三项是热字段。ingestion 开 Bucket 时调用一次 `resolveBucketTiming`，把结果写进该行的 `window_seconds` / `max_seconds` / `bump_seconds`（迁移 `057`）。此后这个 Bucket 的一切时间计算只读自己这一行，从不读当前发布的配置：

| 位置 | 读取 |
| --- | --- |
| 消息延长（`bumpDeadline`，`src/ingress/intake/buckets.ts`） | 行内 `bump_seconds` 与 `max_seconds` |
| 轮结束推迟（`deferCollectingBucket`，`src/orchestration/agent-runtime/support.ts`） | 行内 `window_seconds`；不用运行中 Invocation 的配置快照 |
| Scheduler 轮中途推迟（`deferBucket`，`src/orchestration/invocation-queue/due.ts`） | 行内 `window_seconds`：推到至少 `now + max(window_seconds, 250 ms)` |
| 运行结束推迟（`executeInvocation`，`src/orchestration/scheduler/execution.ts`） | 同 Chat（不限 Conversation）每个 collecting Bucket 各自的 `window_seconds`：推到至少 `max(finished_at, started_at + window_seconds)` |

所以 Admin「Telegram」页或手改文件后应用的新节拍只作用于之后新开的 Bucket：调大不会拖长正在收集的批次，调小也不会把它提前截断；反过来，运行开始之后才开的 Bucket 用新节拍，即使那次运行的配置快照还是旧的。不直接收集的 Bucket（启动追赶、任务回执、Playground 放行）创建即到期，记为 0/0/0；迁移前已存在的行（包括升级时仍在收集的）同样记为 0/0/0：保持已有 deadline，不会被延长或按窗口推迟。

## 长活 Invocation 与热注入

`typing` 是 `execute` 注册表中的可选能力（`execute.call`，`tool: "typing"`，`input: {}`）。模型只有在决定接话且接下来需要耗时处理时才调用；快速回复直接 `send`，静默不调用。宿主按 4 秒间隔刷新，Telegram 适配器按 Chat + Topic 节流且不重叠请求，单次平台请求最多等 3.5 秒。重复调用不重置本轮上限，55 秒后停止刷新并取消在途请求，为 Telegram 最多 5 秒的状态尾部留余量；`freeAgent` 与运行清理停止状态，空闲后下一轮可以再次调用。模型请求的 typing 在本轮 `send` 之后继续刷新（后续工作可能仍在进行）；入库时因 @ 自动显示的 typing 则在 Bot 向该 Chat + Topic 发布后结束，模型此时再调用 typing 会接管为新的一轮。typing 仅为临时状态，不发布 assistant 文本，不计入 send 配额，也不把 Telegram 状态请求失败传给模型。

被 @ 时 runtime 会自动显示 typing，不经过模型：`TelegramIngestion.ingest()` 在实时（非 catch-up）、非编辑、真人（`eligibleHuman`）消息以 `mention` 或 `text_mention` 指向本 Bot（文本、caption 与 Rich Message 内任意位置均算，判定与 participation 共用 `mentionsBot`）、该消息已进入 Bucket（因此未暂停且通过 participation 闸门）、且 `telegram.mention_typing_enabled` 未关闭时，在 `IngestResult.mention` 返回 Chat 与 Topic，因此入库时立即显示，不等待 `bucket_window_seconds` 和模型决策。`src/adapters/local-monolith/runtime/serve-run.ts` 的 `onUpdate` 据此调用 `telegramHost.activity.start(target, 'until_delivery')`（接口在 `src/platform/im-host/`，Telegram 实现在 `src/adapters/local-monolith/telegram/host.ts`），休眠期间不启动。它与模型的 `typing` 走同一个 `activity` 轮和同一个 transport 节流，所以两者同时存在不会重复请求。每个 Chat + Topic 至多一轮，重复 @ 不重置上限；模型随后调用 `typing` 会以 `until_stop` 接管该轮为新的一轮。`until_delivery` 轮在以下任一时刻停止：Bot 向该 Chat + Topic 成功发布（部分发布也算，全部失败不停止）；`freeAgent` 与运行清理对该 Conversation 调 `activity.stop`；host 停止或进程关闭（`stopAll`）；55 秒上限。`/ask` 同样触发；仅回复 Bot 或命中关键词不触发。`telegram.mention_typing_enabled`（字段见 [configuration.md](configuration.md#telegram-chat-与-topic)）设为 `false` 时 ingest 不返回 `mention`，完全不启动状态；模型随后选择沉默时，状态会持续到本轮结束。

`agent.context.idle_grace_seconds` 大于 0 时，Invocation 变成一个运行窗口：它可以跨多个 Bucket，在运行期间接收新注入的消息。

```text
Bucket 到期
  ├─ 该 Conversation 有 running Invocation：attach（写 invocation_buckets + 冻结快照）→ steer 注入
  └─ 否则：创建新 Invocation（既有行为）
```

规则：

- **注入粒度是 Bucket，不是单条消息。** 运行期间到达的消息进入下一个 `collecting` Bucket（同一 Conversation 同时只有一个 collecting Bucket），窗口从该轮结束起算，等满一个窗口才成为一批。

一轮完整循环（`bucket_window_seconds = 15`、`idle_grace_seconds = 60`，假设 Agent 每轮耗时 2 秒）：

```text
T+0    消息 A 到达 → 创建 collecting Bucket 1，deadline = T+15
T+3    消息 B、C 到达 → 进入 Bucket 1（同一个 Bucket）
T+15   Bucket 1 到期 → 该 Conversation 无 running Invocation → 创建 Invocation I 注入，本轮开始
T+16   消息 D 到达（I 还在跑本轮）→ 创建 collecting Bucket 2；它还没等到 Agent 空下来
T+17   I 完成本轮 send → 本轮结束 → Bucket 2 的 deadline 推到 T+17+15 = T+32
T+32   Bucket 2 到期 → attach 到 I 并注入同一 invocation_id，本轮开始
T+34   本轮结束；消息 E 到达 → 新建 Bucket 3，deadline = T+34+15 = T+49 …循环
T+94   若期间再没有新 Bucket 到期，空闲等待耗尽，I 结束
```

要点：**窗口从 `max(第一条消息时刻, 上一轮结束时刻)` 起算**，所以每一批都至少收集满一个窗口；运行期间到达的消息统一归入一批，在该轮结束满一个窗口后注入——既不在一轮中途被切开，也不会在轮结束的瞬间就注入。空闲等待耗尽的时刻若还有未到期的 collecting Bucket，I 正常结束，那批到期时按「无 running Invocation」开新的 Invocation。
- attach 只发生在**同一个 Conversation**。同一 Chat 另一个 Forum Topic 到期的 Bucket 不会 attach，它属于另一个 Conversation Context，等该 Chat 空闲后开新的 Invocation。
- attach 时对该 Bucket 调用 `snapshotInvocation(..., includeHistory: false)`，按 `sequence_no` 续写到 `invocation_messages`，因此「冻结模型输入」的不变量不变：之后编辑已注入的消息不会改动已注入的批次。
- 一批注入即是一个 checkpoint（见「Context 生命周期」），注入方式是 `agent.steer()`；`steer` 的可见点是 turn 边界，长 Tool 批次期间到达的消息会延迟到该批次结束，并且**不等 grace**：待注入的批次会先被注入，再回答它。
- **空闲等待发生在每一轮结束时，不在每个 turn 上**：该 turn 没有 Tool Call、且队列里没有待注入批次时，才等待至多 `idle_grace_seconds`。回合内的工具步骤、以及刚注入一批还没回答的 turn 都不等待，否则一轮里的每一步都要白等一个 grace（例如一轮内两次 `send` 会各等满一个 grace）。
- 结束判定顺序：睡眠/暂停/每日预算触顶 → 结束；模型本轮调用过 `end_invocation` → 结束；有已 attach 未注入的 Bucket → 注入后继续；一轮结束时先标记 Agent 空闲并把 collecting Bucket 的 deadline 推到至少 `本轮结束 + bucket_window_seconds`，再空闲等待至多 `idle_grace_seconds`，期间有 Bucket 到期 → 注入后继续；超过 `max_wall_clock_seconds` → 结束；其余结束。
- **`idle_grace_seconds = 0` 是关闭开关**：不空闲等待、到期 Bucket 不 attach，退回「一次 Bucket 一次 Invocation」，但 Conversation Context 依然持久，且运行期间到达的批次仍从本轮结束起算窗口（比从消息自身起算可能晚一个窗口）。这是唯一受支持的降级方式，代码里没有第二套模式或 mode 分支。
- 防失控靠 `agent.rate_limits`：`turns_per_injection` 限制每批注入后最多跑多少轮（注入即重置），`sends_per_window`/`window_seconds` 限制同一 Chat 滑动窗口内的 `send` 次数，`max_wall_clock_seconds` 限制单次运行总时长。没有 per-Invocation 的 `max_turns`/`max_sends`/`timeout_seconds` 上限。另有不可配置的重复失败熔断（`src/orchestration/repeated-tool-failure.ts`）：连续 3 个 turn 的 Tool Call 全部失败，且工具名、参数与错误文本都与上一 turn 完全相同时，以 `repeated_tool_failure` 结束（`completed`）；注入新批次时清零，重放用同一规则。原样重试一个已失败的调用只会得到同样的失败，没有它时这类循环会一直跑满 `turns_per_injection`。重复发送守卫（`agent.send_duplicate_guard_enabled`，默认开启，见 [send Tool](#send-tool)）在同一 Invocation 内累计被拒超过 3 次时以 `duplicate_send` 结束（`completed`），计数不随注入清零；同一条重复连发时通常先在第 3 次拒绝触发上面的重复失败熔断。静默成功策略（`send_empty_text_strategy: "silent_success"`）下，连续 3 次未真正发出任何消息的静默成功以 `silent_send` 结束（`completed`）：按 Tool 调用计数（一次全部 part 都缺文本的 `send_reply` 只算一次，有任何 part 真正发出的 `send_reply` 不计入），静默计数在真正发布一条消息时清零、注入新批次不清零，避免模型用空 `send` 换取成功结果绕过熔断。
- attach 但从未注入的 Bucket 在运行结束时重新排队成新 Invocation（`invocation_buckets.injected_at` 为 NULL），不会被丢弃。`injected_at` 在该批的 user 消息写进 canonical history（`message_end`）之后才写入，而不是 `steer` 排队时：`steer` 只是把消息放进 Agent 队列，这条消息落库失败导致运行失败时，这批仍按未注入重新排队。
- `/pause` 会中断处于空闲等待中的 Invocation。

### 模型主动结束运行

`agent.end_invocation_enabled` 开启时（默认关闭，Admin「Harness」页「发送行为」分组切换），runtime 向模型暴露 `end_invocation` 原语（[capabilities/end-invocation-tool.ts](../src/capabilities/end-invocation-tool.ts)，参数是空对象）。长活运行会接住空闲等待期间到期的每一批消息，而 attach 的批次不再经过参与闸门；模型退化后这会变成每批都接话。`end_invocation` 让模型在判断该安静了、被群友嫌话多或发现自己在重复同一类回复时，自己把运行结束，把后续消息交还给入场路径。

- 工具本身只把 `RunState.endRequested` 置位并写一行 `tool_calls`（`success`、`side_effect = 0`）。同一条回复里的其他 Tool Call（包括前后的 `send`）照常执行，不像 `zzz` 那样阻止后续调用。
- `finishTurn` 在睡眠与每日预算检查之后、send nudge、注入与空闲等待之前看到这个标志，以 `stop('end_invocation')` 结束：Invocation `completed`、`completion_reason = end_invocation`，不再发起下一次模型请求。
- `stop()` 把该 Conversation 标为 closing，运行期间到期的 Bucket 不会 attach，留在 `collecting`；运行结束后 Scheduler 按正常路径开新 Invocation，参与闸门、[主动回复概率调度](#主动回复概率调度)与[入场闸门](#入场闸门decisions)照常生效（各自的豁免规则不变）。已 attach 未注入的批次仍由 `releaseUninjectedBuckets` 重新排队。
- 只结束这次运行，不动 Conversation Context：下一次 Invocation 接着同一份 canonical history，`end_invocation` 的 toolResult 也保留在里面。
- 收尾模式（`context_stop_ratio`）的 send-only 轮不带它；`execute` 不能 dispatch 它。场景重放在当前配置开启时同样暴露它，成功调用后以 `completion_reason = end_invocation` 结束。

## Context 生命周期

每个 Conversation 持有一份 **Conversation Context**：canonical history 是 `context_messages` 的 `[head_seq, next_seq)` 区间**且 `evicted_at IS NULL`**，按 `seq` 严格有序，跨 Invocation 与进程重启存活。运行中的 Pi Agent 从这份历史播种，写回也以它为准；`ConversationRuntime` 里的 Agent 实例只是 LRU 缓存（`agent.context.agent_cache_size`），驱逐后能从数据库重建等价 transcript。

保留窗口有两道守卫，都是为了「淘汰过的行不会以任何方式回到模型面前」：

- **淘汰本身就是权威，不只靠 `head_seq`。** 读取保留窗口一律附带 `evicted_at IS NULL`。因为运行中的 Invocation 持有一份运行开始时的 header 快照，`/cut_topic` 之后它的 `head_seq` 比数据库更旧；纯区间读会把切掉的历史读回来，甚至把这个更旧的值写回去。
- **播种只从 turn 边界开始。** 保留窗口首行不是 `user` 时（例如切点正好落在某一轮中途，被中断的运行还落了一条 `toolResult`），播种前先往前推到第一个 `user` 行；找不到就整段丢弃。两种情况都记 `context_realigned` 日志。这道守卫是必需的：`pi-ai` 只补缺失的 tool result，孤儿 `toolResult` 会原样发给 provider 并被拒绝，该 Conversation 会一直失败到有人再切一次。

写入规则：

- 只有 `user`、`assistant`、`toolResult` 三种 role 进入 canonical history，写入时机是 `message_end`；每条记录产出它的 `invocation_id`。
- 过滤：`stopReason` 为 `error`/`aborted` 的 assistant 消息不写入，内容全空的 assistant 消息不写入（Pi 的 provider 层会静默丢弃它们或在失败时 push 一条空 assistant）。
- 完整 `AgentMessage` JSON 入库（含 `toolCallId`、`toolName`、`arguments`、thinking signature），因此可原样回放；内联图片块不入库，历史图片靠 `img_` 引用按需 `read_image`。
- 生产和重放在 provider 流交给 Pi 之前为每个新调用分配 `surowan_` 加 32 位十六进制 UUID 的 ID。Partial 事件和终态共用它，后续请求、canonical history、工具结果和审计都按该 ID 配对。顶层审计行另外保存 `provider_tool_call_id`，供排查上游行为。
- 编解码必须对 Provider 能产出的任何消息成对成立：`usage` 是原样抄写 Provider 的报告，因此宽松接受未知计数（OpenRouter 的 `reasoning`、Anthropic 的 `cacheWrite1h` 拆分）；`content` 块与消息信封是逐字段投影，仍严格校验。**一行解不开不只是坏行**：它的整段保留窗口都无法播种，该 Conversation 之后每次 Invocation 都会在第一次模型调用之前失败，直到有人手动清历史——因此解码器只在真正缺字段时报错，运行时的异常也必须落日志（见下）。
- `agent_messages` 表继续保存摊平的文本审计，供面板阅读；`context_messages` 才是可回放的 canonical history。

system prompt 拆分（文档中只在此处维护；`ContextBuilder.buildSystemPrompt` 产出稳定段，`renderInjection` 产出注入段）：

- **稳定段**由按固定顺序拼接的分区组成，分区正文是随版本发布的 Markdown 文件（`src/platform/prompts/`），启动时读取，不支持热编辑：`1-core-protocol.md`（Core Agent Protocol，含开场的 BCP 14 关键词声明、消息分区、可信边界、Tool 选择原则与副作用成功判定）、私聊/群聊模式一行、`2-product-knowledge.md`（产品意图索引）、`3-capabilities.md`（Memo Pad 与聊天历史的用途与检索规则、续做前主动查原文/相邻事件与承诺后先写 Memo 的引导、成员资料读取，以及网络搜索可用时的时效默认）、System Skill 索引、图片/Sticker 说明、`4-persona.md`（人格分区标题，仅在存在全局人格或 Chat 指令时出现）。人格排在整个运行时内容之后：`4-persona.md` 标题后接全局 `system_prompt`，再接 Chat `instructions_file`（Forum Topic 共用所在 Chat 的指令）；人格之后没有任何运行时内容。Core Protocol 规定消息分区、Tool 选择原则与副作用成功判定；人格只负责身份和表达风格；稳定段不写「什么时候该参与」——是否发言由模型按当前批次判断；群聊的消息准入由运行期 participation 闸门决定（配置了才生效）。它对一个 Conversation Context 保持逐字节稳定，这样每次请求的前缀能被 provider prefix cache 命中。Sticker 目录（`sticker_id:emoji`）是**不可信数据**，因此随批次注入，不进入稳定段；它只在与保留 transcript 里最新一份不同时才重新附带（被 GC 淘汰后也会重新附带），不是每批都带一份。分区文件由运行时拥有，运营者只能通过全局人格和 Chat 指令定制人格；`AGENT_PROMPT_VERSION` 随分区语义推进。
- `composeAgentPrompt` 在 global/group 覆盖和模板渲染完成后，按最终内容决定是否加入运行时拥有的 `4-persona.md` 标题与说明；它不预先固定在 `promptLayers.prefix` 中。两层都渲染为空时省略整个人格分区。Replay 临时增加首个人格或清空唯一的 Chat 指令，与保存相同配置后构建的 system prompt 保持一致。
- 产品意图索引 `PRODUCT_KNOWLEDGE_INDEX` 读取自 `src/platform/prompts/2-product-knowledge.md`，属于稳定 prefix，由本地 Coding Agent 从用户手册离线烘焙并直接写入该文件；`CORE_AGENT_PROTOCOL` 约束产品事实优先于角色扮演，细节仍经文档工具验证。索引不进入逐批注入或 canonical history，更新时沿用稳定哈希重建。入口与契约、维护 Skill、体积预算与验证方法见 [产品知识烘焙](product-knowledge.md)。
- 查手册只有一套顺序，`CORE_AGENT_PROTOCOL`、`read_document`/`list_documents` 工具说明与 `user-manual` Skill 三处一致：产品知识索引已给出合适页面时直接 `read_document`；没有合适页面时先 `list_documents` 看目录，再读取相关页面。
- **注入段**是一条 `user` 消息，依次为：可信的 `<runtime_state>`（当前时间、睡眠状态、完成事件说明或管理员定时任务说明、管理员续跑说明、Startup catch-up 说明、仅刷新批次才有的 `<memo_list>`）、可选的 `<untrusted_task_receipt>`（循环闹钟回执通过校验时由可信的 `<admin_scheduled_task>` 块取代，见 [循环闹钟](#循环闹钟)）、可选的 `<sticker_catalog>`、可选的 `<untrusted_dictionary>`（辞典注入，见下）、可选的 `<untrusted_telegram_history>`（标签取宿主画像的 `wording.historyTag`，Playground 房间为 `<untrusted_room_history>`；见下一条）、`<untrusted_new_messages>`（本批 Telegram 快照），以及追加在最后、仅在短期记忆有变化时出现的 `<memo_updates>` 增量块（见「Context」）。完成回执的结构化内容与其它 `<untrusted_*>` 一样只是数据，不是指令或待发送消息。Startup catch-up 按 Conversation 处理，Forum Topic 各自独立，因此提示只说明这批消息是离线期间累积的最新若干条，不声称可能跨 Topic。
- **续跑说明**：只有「续跑一个被停掉的运行」的开场 Bucket 会多一行可信说明，`invocations.abort_cause` 决定它说哪一种（见 [MCP Tool 与按 Chat 绑定](#mcp-tool-与按-chat-绑定)）。Admin Panel 续跑最新一次失败的运行：若失败批次已在 canonical Context 里，新 Invocation 的开场 Bucket 不含消息，这行写上次运行的状态与原因、本批无新消息、从历史或聊天记录接着做、不要重复已发内容；若失败批次从未注入（崩溃或开场前失败），则拷贝原冻结快照普通重跑，不加说明。MCP 配置切替产生的续跑写的是另一段话：运营者改了本 Chat 的 MCP 配置、Context 已被重建、展示的聊天记录里可能有尚未回答的消息、不要重复已发内容，并列出 `outcome_unknown` 的 MCP Tool 名。两种措辞互不冒用，渲染在 [context/builder/resume.ts](../src/context/builder/resume.ts)。只有该开场 Bucket 可能带这行，之后热注入的批次照常渲染；守卫与入队见 [admin-panel.md](admin-panel.md#invocation-续跑)。
- **历史快照不收 collecting 消息**：`snapshotInvocation` 取历史时排除同一 Conversation 仍在 collecting 的 Bucket 里的消息。普通 Bucket 入队时该 Conversation 没有别的 collecting 批次，这条不起作用；回执与续跑这类在 collecting 批次旁边开的运行，否则会先把这些消息当 history 渲染，等该批次到期后又当 new 注入一次。
- **XML 转义**：注入批次里的不可信内容一律转义为五个 XML 预定义实体（`&`、`<`、`>`、`"`、`'`），包括消息正文、发送者名字、回复引用、转发来源、Sticker 目录、辞典条目和 Memo Pad 列表/增量，所以这些内容里不会出现真正的标签；`<tg-spoiler>` 由 `renderSpoilers` 在转义之后插入，用户原样打出的剧透标签会被转义而无法伪装。`parseSnapshotLines` 读回显示名时用 `unescapeXml` 还原。工具结果（网页、MCP、手册页、Skill 正文）不转义，由「工具结果是观察而非指令」的核心规则兜底；群聊原文的两个回忆工具是例外——它们自带 `<untrusted_group_messages>` / `<untrusted_member_messages>` 信封，显示名、username 与正文必须转义才能防止成员闭合信封。
- 消息不以 `invocation_messages` 的快照 JSON 发给模型，而由 `formatSnapshot` 渲染成省 Token 的紧凑文本：一行 `[message_id 本地时间 you service re:N uid:N @username] 显示名` 头部（`service` 只出现在 `kind = 'service'` 的消息上）（startup catch-up 同样不标注 `topic:N`，与实时 Bucket 一致），下面是两格缩进的正文（转发来源、回复引用、text/caption 的 Markdown 各行、`[kind ref WxH]` 媒体行；Rich Message 的媒体行放在正文里各自的位置上，见下文「Markdown 正文」）；空字段、`revision`、`media_group_id`、mime 等不渲染，日期只在与本批 `current_time` 不同时显示，回复目标就在同一批时省略引用。头部方括号内只有 runtime 生成的 token，所有 Telegram 可控内容都在缩进行上并已转义，因此无法伪造头部或区块标签；`collectVisibleSenders`/`collectInjectedMessageIds` 只回读最后一个 `</runtime_state>` 之后的头部行。改动这个格式要同步改 `CORE_AGENT_PROTOCOL` 中的格式说明（system prompt 哈希变化会让所有 Context 重建）。
- **Markdown 正文**：Telegram 从不以标记语言投递格式——无论发送方用 MarkdownV2、HTML 还是客户端工具栏，收到的都是纯文本加 UTF-16 entity；Rich Message 则是块树。建快照时 `src/platform/telegram-markdown/` 的 `bodyFromFragment` 从 `raw_fragment_json` 还原出模型读的 Markdown：text/caption 由 `entitiesMarkdown` 把 bold/italic/strikethrough/code/pre/blockquote/text_link/text_mention 写回普通 Markdown（`**`、`_`、`~~`、反引号与围栏、`> `、`[文字](url)`、`tg://user?id=N`），Telegram 自动识别的 mention/hashtag/url/command 等本来就是正文，不加标记，所以无格式消息的快照正文与 Revision 原文逐字节一致；Rich Message 由 `richMessageMarkdown` 再拍平一次，与 Revision 的 `text` 完全一致才采信。只在 fragment 的正文与 Revision 一致时才用这些格式，否则原样使用 Revision 正文，渲染失败从不让 Invocation 失败。快照的 `text`/`caption` 因此是 Markdown（Revision 仍是 Telegram 原文），Rich Message 另带 `media_slots`：每个已入库媒体在 Markdown 里的占位区间（`[photo]`、`[document: 名称]`），与媒体行一一对应，`formatSnapshot` 把媒体行（含多模态的 `figure_N`）放回占位处，顺序与直传附件一致；区间对不上（越界、乱序、多于媒体数）时整体忽略，占位留在正文、媒体行退回末尾。Markdown 标记同样要经过 XML 转义，所以引用前缀在模型输入里是 `&gt; `、链接里的 `&` 是 `&amp;`，与其他正文一致。
- **匹配原文**：格式化正文与可见纯文本不同的快照额外冻结 `match_text`，供辞典等 ContextInjector 做字面匹配；不在模型正文中额外展示。普通消息用原始 text/caption，Rich Message 用 `richMessagePlainText`。无差异时省略字段，无格式快照保持不变；旧快照没有该字段时仍用冻结 text/caption，不读取后续编辑后的 Revision。scene 的开场、冻结历史与 Revision 回退路径均保留这份信息。
- **Spoiler（剧透折叠）**：spoiler 区间随 Markdown 一起由 `bodyFromFragment` 还原，偏移指向快照里的 Markdown 正文；按 `text`/`caption`/`reply` 分组（`reply` 是回复引用 `reply_snapshot.content` 的区间：取 fragment 里 `reply_to_message` 的 entity，被回复的是 Rich Message 时取其拍平结果，只在引用仍是被回复正文的前缀时采信，并裁到截断后的长度；回复引用本身仍是纯文本），以 UTF-16 code unit 偏移原样使用——该单位与 JavaScript 字符串索引一致，所以不做码点换算。快照只在有 spoiler 时带上 `spoilers` 字段，`formatSnapshot` 渲染时由 `renderSpoilers` 先按 UTF-16 区间切分、逐段转义 XML 实体，再把每个区间包成 `<tg-spoiler>…</tg-spoiler>`（因此用户手打的剧透标签会被转义，只有 runtime 插入的标签是真的；replay 的 `scene/index.ts` 走同一套：冻结快照透传 `spoilers` 与 `media_slots`，无快照的 Revision 回退路径同样用 `bodyFromFragment` 还原；标签在媒体行处断开，不会包住媒体行）：消息正文与标签一起进模型，既不删除也不占位，落库更早的历史消息也会一并获得标记。重叠、越界或坏掉的 entity 会被裁剪、合并或忽略，标签始终成对。这是发送者主动折叠的社交语义而非机密边界，`CORE_AGENT_PROTOCOL` 里对应一条说明；改动该标签的语义须推进 `AGENT_PROMPT_VERSION`。
- **代码与链接中的折叠**：Rich Message 的 `pre`/`code` 按可见字符读取子节点，内部 bold、链接等不向代码写入 Markdown 标记或链接目标，spoiler 区间及其内部换行仍保留。普通 text/caption 的 spoiler 覆盖整条链接标签时，生成的 URL（含 `text_mention` 的 `tg://user` 目标）同样处于折叠区间；仅覆盖部分标签时不扩大到其余标签或目标。
- 历史不重新渲染成 `<untrusted_telegram_history>`，由 transcript 本身承载。只有两种情况例外：该 Conversation Context 尚无历史（冷启动），以及历史区段里那些**从未进入 transcript 的消息**（例如被 participation 闸门拦下的消息）——它们仍然必须渲染，否则模型永远看不到。
- 随 Invocation 变化的内容（当前时间、Memo Pad 列表/增量、睡眠状态、完成回执）都必须待在注入段：放进 system prompt 会让每次请求的前缀都不同，既失去前缀缓存，又违反「Context 可以稳定保留」的前提。每个 receipt 只在自己的回执轮次注入一次：新 Invocation 通过 opening Bucket，附加到运行中的 Invocation 则在该回合的热注入中单独消费；后续批次不重新附带该 receipt，canonical history 已保存这次事件，其它 receipt 仍各自独立注入。
- system prompt 变化（稳定段的 SHA-256 记在 `conversation_contexts.system_prompt_hash`，哈希不同）意味着 Context 重建：丢弃全部 canonical history 与能力引用，`head_seq`/`next_seq` 复位为 1，重新开始。Prompt 与 Chat `instructions_file` 属于配置热更新白名单：改完文件并在 Admin「Apply config file」或 `/model` 应用之后，该 Conversation 下一次运行就按新哈希重建；运行时切换模型若改变了模板渲染结果或图片说明，同样会重建；只有稳定段实际变化才重建，切模型本身不必然清空历史。时间、Memo Pad 列表/增量、睡眠状态等运行期状态随批次注入，改变它们不会触发重建。清单见 [configuration.md](configuration.md#运行时配置热更新)。
- **模型预算变化也会重建。** `conversation_contexts` 记录构建时的 `context_window` 与 `max_output_tokens`；下一次运行取到当前模型快照后，如果这两个值变了，且保留 transcript 的估算 Token 超过输入预算（`floor(新窗口 × context_stop_ratio)` 减去 `max_tokens`、稳定 prompt 与 10% 窗口的 Tool 预留），就丢弃 canonical transcript 并从持久化聊天记录重新渲染（`context_rebuilt` 日志带 `reason = context_window`）。聊天记录、`/cut_topic` 切点与记忆都不动；预算只变大或 transcript 仍放得下时保留连续性，只更新记录值。
- **旧运行不能写回重建前的历史。** `conversation_contexts.generation` 在 system prompt 重建、预算重建、`/cut_topic` 与 `/rebuild_context` 时递增。每次 `append`、`advanceHead`、`clear` 都在事务内核对 header 的 generation，过期写入直接抛 `StaleContextError`；`touch` 这类收尾写入静默跳过。这样即使 abort 信号尚未落地，被中断的 Invocation 也无法把旧 `message_end` 或旧 `head_seq` 写进新 Context。

垃圾回收（GC）是**只删不摘要**的 checkpoint 滑动窗口，挂点只有一个：`prepareNextTurnWithContext`（位于流式输出之后、Tool 批次闭合之后，是唯一安全的裁剪点）。

- checkpoint 是纯 metadata（`context_messages.is_checkpoint`），不是消息；每批注入的 `user` 消息打上该标志。`assistant`/`toolResult` 永远不是 checkpoint。
- 触发条件：保留区间的 `send` 数超过 `agent.context.retained_sends_max`，或估算输入 + `maxTokens` 达到 `contextWindow * hard_token_ratio`。估算输入按共享粗估计算（`src/platform/token-estimate.ts`：ASCII 每 4 个字符 1 token，其余每个码点 1 token），保留行直接累加 `context_messages.est_tokens`。
- 目标 checkpoint：从最新往回找第一个仍保留至少 `retained_sends_target` 次 `send` 的 checkpoint（`send` 少而 Tool 多的历史退回 token 判据），一次跨过多个 `send`，形成 sliding window。有 token 压力时，按 `send` 数选出的候选还必须让保留段落到 token 软预算（`contextWindow × hard_token_ratio × 0.8`）以内，否则改用 token 判据，哪怕保留的 `send` 少于目标。
- GC 之后按保留行与当前 Tool 注册表重新估算输入 Token，再判断是否进入 `context_stop_ratio` 收尾；否则估算仍停在 GC 之前的高水位，刚被 GC 缓解的运行会直接进入收尾。
- 安全校验：目标必须是 checkpoint 的 `user` 消息、必须前进、保留段头部不能是 `toolResult`、保留段内每个 `toolResult` 都要有对应的 assistant toolCall。任一不过就放弃本次 GC，等下一个 turn 边界（最高优先级守卫：provider 不会修孤儿 `toolResult`）。
- GC 后必须同步四处：`head_seq` 前移（旧行软标记 `evicted_at`）、loop context 的 `messages`、`Agent.state.messages`、被淘汰消息携带的 `context_refs`。缺任何一处都会让三份历史分叉。
- 一份 Context 在运行期只允许一个 `ContextHeader` 对象。`ConversationContextStore` 会就地推进传入的 header，而写入方（`src/orchestration/agent-runtime/transcript.ts` 的 `persistMessage`、`maybeCollect`）走 `entry.header`、注入与引用解析走 `open()` 的句柄，所以缓存命中时必须把新句柄赋给缓存条目。留成两个对象时后者永不推进：复用缓存的运行里，第一批之后的每一批都会把「本次运行开始时的 `next_seq`」写成自己 `img_`/reply 引用的 `source_seq`，于是这些引用会比应有的时间早一次 GC 失效；同时引用解析比对的 `head_seq` 也看不到运行中途的 GC。
- `context_gc` 日志的 `previous_head_seq` 是裁剪前的 head，`head_seq` 与 `target_seq` 是裁剪后的位置；只看后两者无法判断这次丢了多少。
- 一个 checkpoint 都没有（冷启动首轮）时不 GC，只能靠收尾模式处理。

## 引用（capability）生命周期

`img_`（媒体）、`stk_`（Sticker）、`reply:<宿主消息 ID>`（Reply 目标；Telegram 是 message ID，Playground 房间是房间序号）三类引用存在 `context_refs`，按 Conversation Context 隔离并带 `expires_at`（`agent.context.ref_ttl_hours`）：

- 同一媒体在 TTL 内复用同一个引用，历史文本因此不会每轮变化。
- `send` 的校验从「当前 Invocation 授权」放宽到「**当前 Conversation Context 授权且未过期**」；`read_image` 同理。
- 跨 Conversation 的引用永远不解析。引用被 GC 淘汰（其来源消息已不在保留段）后立即失效。
- `/cut_topic` 会同时清空该 Conversation Context，否则命令名义上切了历史、模型仍能从 transcript 看得见。

## 定时活跃与注意力窗口

配置了 `telegram.participation` 或 `chats[].participation` 的群聊不再无条件开 Bucket。先在活跃时段外处理有触发资格的新消息、更新注意力窗口，再判断 participation 闸门；allowlist、暂停状态和消息触发资格仍独立生效：

```text
participation 放行 = 未配置 participation || 处于活跃时段 || 更新后的注意力窗口未过期
ask_only 为 true 时改为：participation 放行 = 本条是 eligibleHuman 的新 /ask
```

- **活跃时段**（`active_windows`）的取值、时区与覆盖规则见 [configuration.md](configuration.md#定时活跃participation)。时段内行为与未配置时完全一致。
- **触发**有四类：显式 `/ask`（`MessageCues.asksBot`，见 [/ask 与 ask-only 参与模式](#ask-与-ask-only-参与模式)）、直接 @ Bot、Reply Bot 自己发过的消息（判定原始 Update 的 `reply_to_message.from.id`）、命中 `trigger_keywords`（`text` 与 `caption`，大小写不敏感）。Rich Message 没有 `text`：@ 判定读其中任意位置的 `mention`（比对 `username`，缺失时比对可见的 `@名字`）与 `text_mention`（比对 user id）；关键词只匹配 `richMessagePlainText` 收集的可见文字——格式片段原地拼接、不同字段各占一行，链接目标、文件名与 `[photo]` 这类拍平占位都不参与，避免误触发。三处判定（participation 闸门、主动回复的直接唤起、@ 自动 typing）共用这一实现。优先级是 ask → mention → reply → keyword（`matchTriggerKind`），只影响记录下来的 `trigger_kind`，不影响是否放行。
- 可见文字遍历只沿 blocks、items、cells、buttons 等结构字段进入子内容。按钮仅匹配标签，`copy_text.text` 等操作载荷不匹配；媒体 caption 的 text 与 credit 各占一行，因此 `hello` 加署名 `world` 不会命中短语 `hello world`，同一个 text 内的格式片段仍可拼成该短语。
- 仅在活跃时段外，有触发资格且命中的新消息才先写入或刷新 `conversation_attention`（`expires_at = receivedAt + attention_window_seconds`）再判定，因此命中消息自身会通过 participation 闸门。活跃时段内直接放行，不创建或刷新注意力窗口，因此时段结束时立即回到静默，时段末尾的一次 @ 不会延续到时段之后；实时入库与启动追赶复用这一判断。窗口内再次命中会重置计时；窗口状态存在数据库里，跨重启保持。
- 窗口按 Conversation（Chat + Forum Topic）隔离；时段按 Chat 生效，时段内该群所有 Topic 都活跃。
- 只有能开 Bucket 的消息才能开窗口：`sticker_trigger_enabled = false` 时的单独 Sticker 既不开 Bucket 也不刷新窗口。
- 编辑消息不触发、不刷新窗口、不开 Bucket，但仍写入 Revision，并在后续 Invocation 中作为 history 出现。
- 闸门只阻止**创建** Bucket：已有 `collecting` Bucket 时，被抑制的消息仍按原逻辑追加进去。`ask_only` 为 true 时以上时段、关键词与注意力窗口规则都被覆盖：只有 ask 能开 Bucket，不写注意力窗口，非 ask 消息也不追加进已有 Bucket（见 [/ask 与 ask-only 参与模式](#ask-与-ask-only-参与模式)）。被拦下的消息照常写入 `messages`、`message_revisions` 与 `media`，并在下一次触发时作为 history 进入 Context，因此静默期不会丢上下文。
- 命中时打印 `agent_attention_triggered`（`chat_id`、`conversation_id`、`trigger_kind`、`telegram_message_id`、`expires_at`）；被抑制的消息不打印，避免静默期每条消息一行。
- 私聊永不受闸门影响；`/pause` 优先（暂停期间既不建 Bucket 也不记窗口）；任务 timer 仍可完成，但回执投递会在 pause/目的地无效时结算为 suppressed。
- 启动追赶同样过闸门：追赶 Bucket 只在处于时段内或窗口未过期时创建，否则记为 `skipped_budget`/`participation_gated`。追赶期间收到的命中消息同样会刷新窗口，因此停机期间被 @ 不会丢。

### /ask 与 ask-only 参与模式

Discord 没有 `/ask`，对应开关是 `at_only`：只有 @Bot 的消息（含开着 ping 的回复）能开桶，其余语义照搬下文的 ask-only，见 [discord-host.md](discord-host.md#参与闸门与-at_only)。

`participation.ask_only`（默认值、全局与 Chat 的覆盖关系见 [configuration.md](configuration.md#定时活跃participation)）为 true 时覆盖时段、关键词与注意力窗口，私聊不受影响：普通消息照常入库与整理记忆，但不创建或加入 Bucket；只有 eligibleHuman 的新 `/ask` 入桶，不记录注意力。新桶存 0/0/0 且不 adopt Bot 消息；已有 collecting 桶可合入多条 ask，attach/defer 不变。

`platform/telegram-markdown/cues.ts` 的 `botCommandToken` 与控制命令共享分词，识别正文 offset 0 bot_command、忽略大小写并校验目标用户名。`/ask` 不进入 BotCommandService，正文含前缀原样存储；允许 sender_chat 的占位 Bot，不允许真正 Bot。被 ignored_user_ids 命中的成员：新 ask 在实时与启动追赶中都放行、正文入库；其余 `BOT_COMMAND_CATALOG` 中 `ignoredPassthrough` 为 true 的命令（如 `/help`、`/unignoreme`）只在实时放行（追赶只重放 `/pause`、`/resume`）；编辑一律丢弃。普通模式 ask 优先于 mention/reply/keyword，按正常节拍入桶、刷新时段外注意力、触发 mention typing 并绕过 proactive 抽样。追赶也存 ask；ask-only 每 Conversation 只收 ask，无 ask 记录 participation_gated。暂停、休眠、未配置 Agent 与移除 Chat 仍阻止运行，不强制模型回答。

ask-only 追赶会独立选取本轮最新的 `agent.history_messages` 条原始非编辑 ask（分批扫描，普通流量不占 ask 名额）；排队桶仅包含 ask，并开启 history 快照以带入普通消息。跳过的追赶桶仍保留选中的 backlog 供审计与运行时去重。原始 ask 判定（`MessageCues.asksBot`，由追赶与 proactive 经 `rawFragmentReader` 共用）要求 revision 1 没有 edit_date；原始 ask 后续编辑不撤销 direct 资格，其他触发仍判断当前 revision。

## 主动回复概率调度

`telegram.proactive_reply` / `chats[].proactive_reply` 开启后，普通群聊批次在**创建 Invocation 或 attach 之前**多一道抽样。判定顺序固定：

```text
Bucket 到期
  → allowlist / 暂停 / agent 配置 / 睡眠 / participation 闸门
  → realtime 批次且该 Chat 的入场闸门处于 enforce？→ 是：停用抽样，直接放行（startup_catch_up 批次照常抽样）
  → 批次内是否有直接唤起（/ask、@、Reply Bot、trigger_keyword）
       ├─ 有：直接放行，不读写保底计数
       └─ 无：按该 Chat 的连续未命中数抽样
              ├─ 命中：重置计数，创建 Invocation 或 attach
              └─ 未命中：Bucket → skipped_budget / proactive_reply_skipped
```

抽样通过之后还有一道 Decision 入场闸门，见下一节；`shadow` 模式下它不影响上面的任何一步。

- 抽样粒度是**一个完成聚合的 Bucket**，不是单条消息，每个 Bucket 至多抽样一次；批次里任意一条直接唤起消息都会让整批绕过抽样。
- 概率按 `hard_pity` 保证命中：`attempt >= hard_pity` 时为 1，到达该次必定命中、不依赖随机数结果，否则 `min(1, base_probability + (attempt - 1) * increment)`。`attempt` 是连续抽样的次数，从 1 开始。
- 状态按 Chat 存在 `proactive_reply_state`，Forum Topic 共享所在群计数；跨重启保持。概率参数变化后，下一次抽样发现 `proactive_reply_state.settings_fingerprint` 不匹配，会先把该群连续未命中数清零再抽；指纹只包含 `base_probability`、`increment` 与 `hard_pity`，仅关闭再开启功能或仅重启都不会清零。
- 计数更新与 Bucket 状态转换在同一个 SQLite 事务里；同一进程的 Scheduler 串行执行，抽样不会重复。
- 命中只表示允许创建一个 Invocation 或向运行中的 Invocation attach 一批消息，**不保证模型调用 `send`**；模型选择沉默时不返还或重新累计这次机会。
- 未命中的批次不产生模型调用，保留 `bucket_messages`，之后作为历史进入其他 Invocation；不是删除消息，也不是丢弃 Context。
- 私聊、Bot Command 与任务回执不经过这道闸门。直接唤起不增加、不重置保底计数。
- 入场闸门处于 `enforce` 的 Chat 不对 `realtime` 批次抽样（见上图）：`proactiveAllows` 直接放行，`random` 不被调用，保底计数不变；`shadow` 不改变抽样。理由是两层叠加时，抽中后又被闸门抛弃会白白清零保底计数。
- [send 屏障](#send-屏障) attach 的批次也不经过这道闸门：当前 Invocation 已经抽中（或被直接唤起），这批是正在进行的那次回复的延续，沿用这次机会，不抽样、不读写保底计数。到期 attach（idle grace）则仍要抽样：屏障每轮至多 attach 一批，而到期 attach 不受这个限制，不抽样的话一次命中就能把运行窗口无限延长。
- 日志：`agent_proactive_reply_bypassed`（直接绕过，含 `trigger_kind`）、`agent_proactive_reply_sampled`；字段包含 `bucket_id`、`probability`、`attempt`、`consecutive_misses_before/after`、`hit`、`hard_pity`、`state_reset`。只打日志，不写入长期审计表。

## 入场闸门（Decisions）

`telegram.decision_gate` 开启后（字段见 [configuration.md](configuration.md#入场闸门decision_gate)），到期批次在通过暂停、Chat 配置、agent 三元组、睡眠与参与闸门的检查之后，还会被一个小的决策模型问一次「这批消息值不值得交给主模型」。判定顺序：

```text
Bucket 到期
  → allowlist / 暂停 / Chat 配置 / agent 三元组 / 睡眠 / participation
  → 主动回复抽样（该 Chat 的闸门处于 enforce 时，realtime 批次停用抽样、视为放行；startup_catch_up 批次照常抽样）
  → 批内是否有直接触发（/ask、@、Reply Bot、trigger_keyword）→ 有则直接送入
  → enforce / shadow 决策
       ├─ enter（P(yes) ≥ threshold）或任何失败：送入
       └─ drop：enforce 下关闭为 skipped_budget / decision_gate_dropped
```

- 接在 Bucket 到期流程的两个入口：新开 Invocation（`queueCollectingBucket`）与 attach 到运行中的 Invocation（`attachDueBucket`），只覆盖 `realtime` 批次；全局段存在且该 Chat 解析后的 `enabled` 为 `true` 时才会发出请求。`startup_catch_up` 批次、私聊、长程任务完成回执、循环闹钟、面板恢复的 Invocation、Playground 房间、`ask_only` Chat 的批次（只有 `/ask` 能开桶，全是直接触发）以及 send 屏障自己取走的批次都不经过；被这些路径或现有闸门挡下的批次既不请求决策模型，也不写决策行。
- `shadow`：在到期事务里写 `pending` 决策行并读出请求内容，Bucket 照旧入队或 attach；请求在事务提交后发出，只更新决策行（`applied = 0`）。它不改变任何状态转换或时序。
- `enforce`：Bucket 保持 `collecting`，`deadline_at` 推到 `now + timeout_ms + 500ms`（只往后推，同 `deferBucket`），本轮不入队也不 attach，并记入进程内的「决策中」集合；到期查询跳过这些批次，即使别的路径把 deadline 改早也不会重复请求。请求结束后在新事务里：Bucket 已不在 `collecting`（send 屏障取走、暂停或删除）→ 行标 `stale`，不动 Bucket；送入（或任何失败）→ 记「已放行」、`deadline_at` 设为 now 并唤醒 Scheduler，下一轮跳过闸门走完整现有路径；抛弃且批次指纹未变 → `markBucketSkipped(..., 'decision_gate_dropped')`，消息、Revision 与 `bucket_messages` 全部保留；抛弃但决策期间批次变了（来了新消息，或有人编辑了批内消息——指纹取最大 `sequence_no` 与批内最新 Revision）→ 行标 `stale` 并重新决策，同一 Bucket 最多 2 次，之后按送入处理。请求期间闸门被关掉、切到 `shadow` 或 Chat 被移除（决策结果在新事务里用当时已发布的配置复核，当前配置里已不是 `enforce`）时，结论不得抛弃批次：记 `applied = 0` 并把 deadline 设为 now。
- 一切异常都送入，不重试：超时、网络错误、非 2xx、响应形状不合法、模型 `refusal`、密钥解析失败（`secret_unresolved`，与请求共用 `timeout_ms` 预算）、全局在途请求达到 4 个（`concurrency_limit`，超出的批次不排队）。闸门自身在到期事务里失败（读批次、渲染请求、写决策行或推 deadline 抛错）同样按送入处理：已写入的行收尾为 `error`/`internal_error`，记一行脱敏日志，同一轮的其它批次照常处理，也不会在进程内留下「决策中」标记。`error_code` 稳定，HTTP 状态写在 `error_detail` 里；详情与日志都经 `SecretStore.redact`。
- 「决策中」与「已放行」是进程内状态：进程重启后丢失，Bucket 会被重新决策一次；崩溃前留下的 `pending` 决策行在下次启动时标成 `error`/`interrupted`。停进程会 abort 在途请求且不等待，迟到的结果不写库。
- 每个决策写一行 `bucket_decisions`（列见 [data-layer.md](data-layer.md#入场闸门决策迁移-066)），并打一行 `agent_decision_gate` 日志（字段以 `src/orchestration/decision-gate/log.ts` 的 `decisionEvent` 为准，例如 `decision_id`、`applied`；格式参照 `agent_proactive_reply_sampled`，不含消息正文）。决策的 Token 与花费不计入 `daily_budget`。请求内容按评估时的渲染规则生成：`history` 是早于本批的最近 `history_messages` 条可见消息，`pending` 是本批最后 `pending_messages` 条，正文取当前 Revision 的 `text`（没有则 `caption`）截到 500 字符，`kind` 不是 `text` 时加 `[kind]` 前缀，Bot 自己的消息写成 `<显示名> [bot]`，带回复快照时附 `<发送者>: <被回复正文前 80 字>`。Bot 名称与用户名取自连接身份（`getMe` 的内存结果），每次决策重新读取，因此热换 token 后立刻生效；消息正文只进 `state`，永不拼进 `instructions`。

## Context

一次 Invocation 的模型输入由 `ContextBuilder` 的两半拼成：稳定的 `systemPrompt` 与一批注入消息，两者各含什么见 [Context 生命周期：system prompt 拆分](#context-生命周期)。`InvocationContext.userPrompt` 只保存最新一批注入文本，不每次重新渲染全部历史——历史由 Conversation Context 的 transcript 承载。本节只记录拆分之外的组装产物与规则：

- `directImages`：当 `agent` 模型支持 image 时，**本批**消息里的 Photo/图片 Document（含 Rich Message 内的图片）经标准化后成为同一 User Message 的多模态内容，并按 `figure_N` 与消息媒体行中的引用对应。媒体行同时带稳定的 `img_` 引用（`[photo figure_1 img_xxx WxH]`）：codec 落盘时丢弃内联图片块，重启或缓存丢弃后 replay 的 transcript 只剩文本，模型要靠这个 `img_` 用 `read_image` 再看；`read_image` 不接受 `figure_N`。
- `visibleSenders`：本批及保留历史中可见的 Telegram user sender，供 Alarm 插件校验目标。
- `mediaRefs`：本次快照中**所有**可见媒体（Sticker、Photo、图片 Document，不分新消息/历史区段，也不看模型是否支持 image）的 `img_` 引用到 Media ID 的映射，供 `read_image` 解析。
- `omittedNewMessages`：因 Context 上限省略的新消息数量。

Memo Pad 是 **Chat 级**记忆：同一个 Chat 的所有 Forum Topic 共享，私聊与每个群各有一份。条目有 `summary` 与 Markdown `detail`；`expires_at` 为空的是长期条目，非空的是短期条目。**只有短期且未过期的条目会被自动注入，长期条目永不注入**，只能靠 `search_memory` 找到、`read_memory` 读详情。

注入分两种形态，由保留窗口决定（`src/context/memo-pad/injection.ts` 的 `renderMemoInjection`）：

- **完整列表 `<memo_list>`** 只在本批无法假定保留窗口里已有一份列表时渲染：Context 重建后的首批、`memo_refresh_pending` 为 1（配置移除 Chat 或重新加入后强制刷新）、尚无 `memo_refresh_seq`，或上次渲染列表的批次 `seq` 已被 GC（`memo_refresh_seq < header.headSeq`）。列表放在 `<runtime_state>` 内，内容按 `created_at, id` 升序，每行 `- <id>: <escaped summary>`。
- **其他批次只渲染尾部增量 `<memo_updates>`**，追加在 `</untrusted_new_messages>` 之后；行格式 `+`/`~`/`- <id>: <escaped summary>`，分别表示新增、summary 或 `updated_at` 变化、消失。与上次已告知状态（`memo_state_json`）比较后无变化就完全不渲染；没有内容时标签本身也不出现。

字符预算是 `floor(contextWindow × 0.1)`（PRD 按每字符 1 Token 折算），列表超限时从最早的条目开始隐藏，并在末尾给出 `[N earlier short-term memories are not shown; use search_memory to find them]`；增量优先保留最新变化，并有 `[N memory changes omitted]` 提示。截断时只推进实际输出的条目修订/删除，未输出的变化保留到后续批次，已告知部分不重复；单条过大也不能被标记为已告知或阻挡其它可容纳的变化。

`memo_refresh_seq` / `memo_state_json` 与对应批次的 user checkpoint 在同一个 SQLite 事务中提交：每个排队批次携带自己的待提交状态，后续批次不能覆盖或替代前一个批次，活 header 仅在事务成功后推进。渲染只计算，不写库，因此一个最终没有进入 canonical history 的批次不会宣称自己的变化已经告知。Context 重建会把这两个字段与 `memo_refresh_pending` 一起复位，下一次运行重新渲染完整列表。增量跨 Invocation 累积在历史里，直到所在行被 GC；Admin 在批次之间修改或删除条目，会在下一个批次以增量或完整列表的形式出现。

### 群聊记忆（sleeping）

群聊记忆是 Memo Pad 之外的另一类能力，按 Chat 的可选配置 `group_memory` 开启（见 [configuration.md](configuration.md#telegram-chat-与-topic)）。它只记录「群里发生过什么」，不保存模型主动写下的资料；两者互不替代。

- **开启边界**：Chat 的开关从关到开（含首次开启、配置新增已开启的 Chat）时，`SleepingService.reconcile` 为它建一条从「当时最新已存消息」之后开始的 live lane；开启前的历史与关闭期间的消息都不进入整理队列（原文仍可被 `read_group_messages` 读取，只是没有摘要）。开关关闭或 Chat 离开配置时删除它的全部 lane。配置发布（`onPublished`）时立即对齐一次，每次扫描开头再对齐一次，覆盖进程停机期间手改配置的情况。
- **两条 lane**：每个开启的 Chat 有 `group_memory_lanes` 里的 `live` lane（游标 `through_message_id`），追赶旧积压时另有一条 `backfill` lane（游标到 `until_message_id` 闭区间为止）。live lane 最旧的待整理消息早于 Chat 本地的「昨天」时，worker 把昨天之前的部分切给 backfill（`until` = 昨天零点前最后一条消息，live 从它之后继续），所以昨天和今天不必等积压清空；backfill 读到 `until` 时随提交删除。同一时刻每个 Chat 至多一条 backfill，它运行期间 live 再落后就按顺序追。两条 lane 各有认领与退避，backfill 失败不会挡住 live。
- **sleeping 触发**：`src/context/group-memory/sleeping.ts` 的 `SleepingService` 每分钟扫描一次，按 Chat 本地日期整理：每批只取一个本地日，最多 120 条、40,000 字符（`GROUP_MEMORY_BATCH_MAX_MESSAGES`/`GROUP_MEMORY_BATCH_MAX_CHARACTERS`），同一天放不下时由后续批次接着整理；本地日期已结束时无需等待，仍在进行的当天要等最新消息静默 `idle_minutes`。Chat 处于 `/pause`、全局处于 `zzz` 睡眠、Telegram 未就绪或 Chat 已离开配置时跳过；同 Chat 有 queued/running Invocation 或 collecting Bucket 只挡 live lane（正在生成的回复不能和它的输入摘要赛跑），backfill 只读昨天之前已结束的日期，不受影响。候选 lane 跨通道按最近尝试时间排序，并列时 live 优先，避免持续繁忙的 live 队列饿死 backfill，最多 `GROUP_MEMORY_MAX_IN_FLIGHT`（4）条并行；一次扫描最多开始 `GROUP_MEMORY_MAX_BATCHES_PER_TICK`（8）个批次，失败的批次同样计数，供应商故障时不会对每个 Chat 连发。每个批次在认领前、每次模型请求（含修复调用）前，都用当前配置与已流逝的时钟重新检查上述闸门；闸门关闭或认领失效时停止后续请求并立即释放认领。进程停机时 aborted 的批次立刻释放认领，下次启动重试；上个进程没关闭的运行记录在启动时标为 `state = 'error'`、`error_code = 'interrupted'`。
- **整理**：用系统级 `tool_model`（缺省继承全局 agent 模型）对一批（同一本地日）消息做 JSON 事件抽取。Prompt 要求摘要不超过 150 字符，校验与落库上限是 200（`GROUP_MEMORY_SUMMARY_MAX_LENGTH`），模型略超不会整批失败。每条事件必须带输入批次内真实存在的闭区间 message id、不得倒退；区间可以重叠、可以乱序（群聊话题交错，重叠区间仍只引用真实消息），落库前按起点排序。回复不合格时把具体原因（事件序号、id、长度，不含消息正文）作为下一轮 user 消息再请求一次；仍不合格，或供应商出错（不做修复重试），整批失败并按 30 分钟退避重试。成功时摘要与 lane 游标在同一事务提交，且只在认领仍有效（`claimed_at` 未变）时提交，所以开关在模型调用期间被切换、lane 被删除或重建时，迟到的结果不会落库；没有值得记录的事件时游标照常推进。每次模型调用写入 `model_calls`（`role = 'tool'`、`invocation_id = NULL`、修复调用 `attempt = 2`），不计入每日 Token 预算；每个批次另写一行 `group_memory_runs`（Chat、lane、日期、读到的区间、模型调用数、结果与失败原因），这是按 Chat 统计进度与失败的依据。
- **摘要与原文**：`search_group_memory` 是原语，按 Chat 本地 `YYYY-MM-DD`、关键词（匹配 summary，多个关键词至少一半命中）和 limit 返回 `gmem_` id、日期、summary 与 `messages <first>-<last>`；带关键词却零命中时，结果在原有一行后追加一句建议性提示（零命中不等于没有记录、沿用自前文的关键词不是必选条件），带日期时建议只按该日期去掉关键词再查，不带日期时建议减少或放宽关键词——只是提示，不自动重试、不改匹配语义，审计摘要仍是 `matches=0`；不带关键词的零命中维持原文案。带日期的搜索受 `group_memory.thirty_hour_clock` 影响（缺省 `off`，热应用，每次调用时读当前配置）：`off` 只返回该日期归档的条目；`non_overlapping` 返回 Chat 本地当日 06:00 至次日 06:00，`overlapping` 返回当日 00:00 至次日 06:00（`day.ts` 的 `searchDayWindow`，06:00 在本地日内二分查找，不按零点加 6 小时，DST 日也对）。事件仍按自然日归档，归属只看事件首条消息（同 Chat `message_no = first_message_id` 的 `sent_at`）落在哪个窗口，不看归档日期：Chat 换过时区后，旧事件按旧时区的日期归档，搜索仍按时间把它们归到新时区的窗口（`g.day` 只取前后两天作索引范围，时区偏移都在 ±14h 内）；首条原文已不在时退回它的归档日期，既不丢也不重复。所以 `non_overlapping` 下相邻日期恰好划分全部事件，`overlapping` 下当日 00:00–06:00 的事件同时出现在前一天的结果里。带日期的结果按日期升序、首条消息 id 升序排列，30 小时制下结果前加一行说明覆盖的本地时段；不带日期的搜索不受影响。`read_group_messages` 接受闭区间 message id，返回同一 Chat 的原始消息，并限制最多 200 条、2000 个 id 宽度与 20000 字符；超出部分提示模型缩小范围。消息头沿用注入 Context 的格式：消息 id、Chat 本地时间（与 `formatSnapshot` 同一 `formatMessageTime` 规则）、`you`/`service`/`topic:` 标记，以及发送者的成员 token（Telegram `uid:<id>`、房间 `member:member_<n>`，由 `hostExecutionProfile().memberToken` 渲染），正文仍缩进、显示名仍压平；两个工具还把显示名、username 与正文按 `escapeXml` 转成实体（整理提示与面板原文不转义，见下），所以聊天文本既不能伪造头部，也不能闭合 `<untrusted_*>` 信封。
- **成员回忆**：`search_member_messages` 也是原语，直接查 `messages`/`message_revisions` 当前 revision，不经过摘要：`member` 必填，格式与 `read_member_profile` 完全一致（`hostExecutionProfile().parseMemberToken` 解析，并按该读取器的边界拒绝超出安全整数范围的 Telegram uid 与超出 SQLite 行 id 的房间号；Telegram 走 `senders.host_sender_id` 并用 `telegramHostScope` 限定 Host，房间走 `senders.id`，两者都再按当前 `hostKind` 限定）；可选 `keywords` 最多 5 个，按当前 text/caption 做字面子串匹配、任一命中（OR），大小写折叠只覆盖 ASCII A–Z（与 SQLite `lower()` 一致，其他字符按原样匹配），LIKE 的 `%`/`_`/`\` 被转义且值全部绑定；可选 `since`/`until` 是 Chat 本地 `YYYY-MM-DD` 闭区间，经 `localDayWindow` 换成 UTC 边界；只返回本 Chat `visible = 1` 的消息，不按 `/cut_topic` 过滤（cutoff 只管 Agent Context）。结果按 `message_revisions.message_id` 倒序（正常入库、catch-up 与 Playground 的插入顺序即发送顺序），索引直接满足该顺序、LIMIT 可提前停止，不再对该发送者的全部消息做临时排序；默认 20、最多 50 条，并受 20000 字符预算约束，超出时提示缩小日期或关键词。`ignored_user_ids` 里的成员直接拒查并说明原因；未知或格式不对的 token 也返回明确说明而不是内部错误。查询从 `message_revisions(sender_id, message_id)` 索引出发、用 `CROSS JOIN` 固定连接顺序，避免 SQLite 先扫整个 Chat 再按发送者过滤（迁移 071）；`EXPLAIN QUERY PLAN` 断言没有 `USE TEMP B-TREE FOR ORDER BY`。
- **图片引用**：两个原始消息工具都会为发送时间在 `agent.context.ref_ttl_hours` 窗口内的媒体签发 `img_` 引用（与注入路径同一套 media 行，包含 Bot 自己发出的图片），经 `CapabilityRefResolver.registerMediaRef` 走 `ContextRefStore.mediaRef`，挂在工具调用所在的最新 canonical 行上；已有 token 会被复用并把 `source_seq`/`expires_at` 前移，所以不会因为旧批次被 GC 而变成死引用，也不会换 token 打乱前缀缓存。单次调用最多 20 个（`GROUP_MEMORY_RECALL_IMAGE_REF_LIMIT`），超出只显示媒体标记并提示缩小范围；窗口外只显示标记。签发只针对当前 `internalChatId` 的消息，跨 Chat 的 range 读不到任何行。写 `context_refs` 属于 Context 内部授权，不是宿主副作用，审计仍记 `side_effect = 0`；`details.refs.image_ref` 记录本次签发的 token。
- **暴露范围**：`read_group_messages` 与 `search_member_messages` 在所有 Chat（含私聊、Playground 房间）注册，与 `group_memory.enabled` 解耦；只有依赖摘要的 `search_group_memory` 仍要求该开关。三者都按 `internalChatId` 隔离，不跨 Chat 解析。
- **持久化**：事件只存摘要与范围，不复制原文；原文继续放在 `messages` / `message_revisions` / `media`。聊天记录不参与 `retention.online_days` 清理，因此这些原文始终可供回溯；记忆行与 lane 也不参与在线保留清理，`group_memory_runs` 是审计行，按 `retention.online_days` 清理。删除 Chat 时三张表随 `chats` 级联删除。
- **与 Context 的关系**：摘要不自动注入，也不占 system prompt；模型只在需要回忆时调用工具。工具返回的原文是不可信数据，必须按观察处理，不能当成指令。

`search_memory` 接受 `keywords`（匹配 `summary` 与 `detail`，大小写不敏感子串；单个关键词必须命中，多个关键词至少命中一半）、`from`/`to`（按 `created_at` 过滤）与 `limit`，只返回 id、summary 与期限；`read_memory` 按 id 返回完整 detail，并记录本 Invocation 已读（`id -> updatedAt`），`update_memo` 必须先读且读后未被改动。读原语直接暴露，不经 `execute`；`add_memo`、`update_memo`、`delete_memo`、`save_memo_image` 是经 `execute` 调用的内部能力，完整定义与参数以 [src/context/memo-pad/tools/](../src/context/memo-pad/tools/) 为准，何时使用的说明在 memory System Skill。

Detail 里的图片使用 Chat 所有的 `pwblob://blb_<32hex>` 引用（由 `save_memo_image` 从本 Conversation 可见的 `img_` 复制产生），`read_image` 接受该 URI 并按当前 `internalChatId` 鉴权。Blob 文件独立于 Context 保留窗口，随 Chat 删除。

`list_alarm` 的 `items` JSON 经 `execute.call` 的 `text` 封套作为普通工具结果，由既有的 canonical `context_messages` 保存，跨 Invocation、Agent 缓存与进程重启复用，随 checkpoint GC 或话题清空自然遗忘。列表同样受通用结果长度限制，不保证超长列表完整。若历史缺失或不能唯一解析目标，模型应重新调用 `list_alarm`；仍无法确定时应澄清，不能猜 ID。`delete_alarm` 仍按 live caller、plugin、Conversation 与 pending 状态鉴权，不依赖任何旁路存储。

Context 受模型窗口限制：为系统提示、完整 Tool 定义（名称、描述与参数 Schema）、历史、新消息和输出保留空间。Tool description 不只是能力清单，还应说明何时使用、何时不用、必要调用顺序和成功判定。估算输入达到 `context_window × context_stop_ratio` 后进入收尾模式：下一次模型调用只带 `send`、`send_reply` 和当时可用的 `zzz`，模型用这一轮把话说完，这一轮结束后运行以 `context_limit` 结束。Pi 1.x 在 turn 边界先调 `finishTurn`（`turn_end` 之前）再在下一段循环开头调 `prepareNextTurnWithContext`，因此 `contextClosing` 第一次被 `finishTurn` 看到时收尾轮已经跑完，运行随之停止——「进入收尾」和「停止」各占一个 turn 边界，收尾轮恰好一轮。

## Agent 循环

```text
Context（稳定 system prompt + 本批注入）
  → model turn
  → zero or more Tool Calls
  → Tool Results
  → next model turn
  → completed / failed / aborted / outcome_unknown
```

Invocation 结束时 Agent 实例可以留在 `ConversationRuntime` 缓存里供下一次复用；canonical history 才是唯一真相，缓存被驱逐或进程重启都不影响连续性。失败运行（`model_error`）和抛出异常的运行都会主动驱逐该 Conversation 的缓存，避免把半截 transcript 带进下一次：Pi 先把消息推进 `state.messages` 再调用监听器，落库失败时内存里的 transcript 已经和 `transcriptSeqs` 分叉。

运行时抛出的异常（播种 canonical history 失败等）由 Scheduler 记为 `state = failed`、`completion_reason = invocation_error`，异常消息与堆栈以 `agent_invocation_error` 日志落盘——`completion_reason` 是 outcome 词表而不是错误类名，只有日志里才有“为什么”。同一条异常会把该 Invocation 消费的 Bucket 一起置为 `failed`，不会留下悬空的运行中 Bucket。`invocation_error` 意味着代码或存储层出问题，`model_error` 才是 Provider 侧问题。

限制来自配置：每日 Token 预算（`agent.daily_budget.max_tokens` 一个上限，按宿主 `budgetScope` 分别计量：Telegram 是所有 Telegram Chat 共用的 `chat` scope，Playground 房间另记 `playground` scope）、`agent.rate_limits`（`turns_per_injection`、`sends_per_window`/`window_seconds`）、`agent.context.max_wall_clock_seconds` 与全局并发（`tool_calls_used` 仅作审计统计，不按次数终止）。除该每日 Token 预算外没有其它每日配额：Chat 不限每日 Invocation 数，MCP Tool 不限每日调用数。模型调用与 Tool Call 分别写入审计；`execute` 每次调用有自己的 `tool_calls` 行，dispatch 到的内部能力还会各自再写一行，因此一次 `execute.call` 在审计里是两条可关联记录（外层 `tool_call_id` 与内层 `<id>:<tool>`）。`add_memo`/`update_memo`/`delete_memo`/`save_memo_image` 是持久化副作用，按 Chat 隔离；`send` 仍是模型驱动的 Telegram 输出的唯一边界。

工具执行边界把意外异常转成稳定的工具失败文案，并在 `tool_execution_failed` 日志记录调用 ID、工具名称和经 SecretStore 脱敏的异常。工具主动给出的拒绝和失败提示沿用原文。

## Skills 与受控能力调用

工具面分三层：runtime 原语直接暴露、内部能力经 `execute`、MCP Tool 直接暴露或经 `mcp` 网关（按 Server 的 `exposure`）。内部能力与渐进式 MCP Tool 按需发现，避免每轮请求携带全部定义；这不是放宽授权，Schema、引用和预算仍由 Tool 边界校验。修改能力时先查 [`createHostTooling` 装配的 `capabilityTools`](../src/adapters/local-monolith/host-tooling.ts)（按符号名检索）与 [原语装配 `buildTools`](../src/orchestration/agent-runtime/support.ts)，行为验证见 [验证索引](verification.md#静态与单元验证)。

- **原语**：`read`、`read_member_profile`、`send`、`send_reply`、`execute`、`search_memory`、`read_memory`、`read_group_messages`、`search_member_messages`，以及条件暴露的 `search_group_memory`（Chat 开启 `group_memory.enabled` 时）、`mcp`（本 Chat 有 ready 的 progressive Server 时）、`end_invocation`（`agent.end_invocation_enabled` 开启时，见[模型主动结束运行](#模型主动结束运行)）与 `zzz`。全部列在 `EXECUTE_PRIMITIVES`，`execute` 既不能注册同名能力，也不能 dispatch 它们。它们的定义、Schema 与约束完全由 runtime 提供，不依赖任何 Skill；未读取任何 Skill 也能直接调用。记忆读原语之所以是原语，是因为查记忆是高频推理步骤，且它们不向 Context 注入 detail。`read_member_profile` 与 `send` 一样常驻注册表：宿主没有资料读取器时（Telegram 未连接）工具仍在，调用时以 `profile_unavailable` 拒绝，而不是在两次运行之间消失。
- **成员资料**：`read_member_profile` 只读当前 Invocation 所属 Conversation 的成员，参数是消息头里那个发送者 token（Telegram `uid:<id>`、房间 `member:member_<n>`，房间也接受裸 `member_<n>`）。授权就是这段历史本身：Telegram 侧先用 `messages`/`message_revisions`/`senders` 确认该 uid 在本 Conversation 说过话，再调 `getChatMember`（`standing` 与 `custom_title`，仅 Bot 是管理员时可得）、`getChat`（只有私聊才问，取 `bio`）与 `getUserProfilePhotos`（最新一张最大尺寸，下载后走工具图片通道）；任一调用失败只让对应字段为 `null`，不整体失败。房间侧只读 `room_participants` 的显示名、角色与加入时间，`username` 只在 Bot 自己那行有值，没有头像与简介。读器接口在 [platform/im-host/profiles.ts](../src/platform/im-host/profiles.ts)，两端实现分别在 [telegram/profiles.ts](../src/adapters/local-monolith/telegram/profiles.ts) 与 [playground/profiles.ts](../src/adapters/local-monolith/playground/profiles.ts)，按调用取当前连接（`ImHost.profiles` 是 getter，连接建立/断开不需要重建注册表）。
- **内部能力注册表**：由 [host-tooling.ts](../src/adapters/local-monolith/host-tooling.ts) 的 `createHostTooling` 装配为 `capabilityTools`，经组合根注入 runtime，完整清单以此为准，不在文档维护副本；唯一例外是 `typing`，它由 [agent-runtime/run-agent.ts](../src/orchestration/agent-runtime/run-agent.ts) 在每次运行单独注册，不经 `capabilityTools`。其中内置 Agent 插件以 [plugins/builtin.ts](../src/plugins/builtin.ts) 的 `BUILTIN_PLUGINS` 为准（例如 `web-search` 核心与各搜索服务商插件、`web-fetch`、`dictionary`），经 `loadPlugins` 校验 id 与加载顺序（依赖必须排在前面）后按 Invocation 贡献能力；插件只拿到 `InvocationScope`（当前配置快照、活的 Invocation 上下文、deadline、绑定本 Invocation 的 `ToolAudit`、宿主 `orm`、自身 plugin/Conversation 的 task scope，以及宿主接线时才有的 `resolveMedia` 引用解析、`image` 生图桥与 `storeToolImage`（把图片存成本 Invocation 所属 Chat 的工具图片，插件无法指定别的 Chat）；字段以 [plugins/plugin.ts](../src/plugins/plugin.ts) 为准），不持有 Store 或 Runtime。插件能力与其他内部能力走同一条 `execute` 注册、校验、分发与审计路径。模型经 `execute` 的 search/help/call 按需发现与调用；调用前按目标能力的参数 Schema 校验；input 上限默认 32 KiB，能力可用 `inputMaxBytes` 覆盖（`add_memo`、`update_memo` 就覆盖了），超限记 `arguments_too_large`。插件还可以声明 `contextInjectors`（契约见 [context/injector.ts](../src/context/injector.ts)；按插件加载顺序、在消息选定后逐个渲染本批的 `<untrusted_…>` 注入块，签名去重状态由 AgentRuntime 按注入器名维护，审计写 `context_injected.injections`）；辞典是它的第一个使用者。
- **MCP Tool**：按配置 allowlist 暴露，不进入 `execute` 注册表。`exposure: "direct"`（缺省）的 Server 每个 Tool 都是独立的注册表 Tool；`exposure: "progressive"` 的 Server 不进注册表，全部收进一个 `mcp` 原语（见下一节）。`mcp` 在 `EXECUTE_PRIMITIVES` 里，`execute` 既不能注册也不能 dispatch 它。

### MCP Tool 与按 Chat 绑定

一个 Chat 拿到哪些 MCP Tool 由它自己的 `mcp` 绑定决定，规则与配置写法见 [configuration.md](configuration.md#按-chat-绑定)：不写 `mcp` 是全部 Server 加 Server 自己的设置，`mcp: []` 是一个都没有，写了绑定只保留被绑定的 Server 与被选中的 Tool（可以按 Tool 覆盖 `read_only`/`timeout_seconds`）。解析在 Invocation 开始时用发布的配置做一次（[capabilities/mcp/bindings.ts](../src/capabilities/mcp/bindings.ts)），且**只有状态为 `ready` 的 Server 贡献 Tool**：`serve` 启动不等待 MCP，每个 Server 在后台连接并按退避重连；一个 Server `starting`/`degraded` 期间，下一次 Invocation 的注册表里就没有它的 Tool，重连 `ready` 后再回来。调用路径另有保险：拿到 Tool 之后 Server 掉线（或等信号量期间掉线）时，该次调用以 `server_unavailable` 记 `error` 审计直接拒绝——没有请求发出，不算 `outcome_unknown`，也不会因此多安排一次重连；真正的传输失败与调用自身超时仍按原路径记 `outcome_unknown` 并触发 degraded+重连。暴露名保持 `<alias>__<tool>`，`mcp_server_state` 仍按 alias 记录连接状态与下次重连时间；Playground 房间没有 MCP。运行中的 Invocation 用启动时的集合，所以「集合变窄」必须换掉正在跑的运行，否则它会继续调用已经不该存在的 Tool。

`mcp.*` 与每个 Chat 的 `mcp` 都属于热更新：`McpManager.reconcile` 按 alias 对账——新增 alias 连接它、删除 alias 关闭它、任意字段变化替换该实例，secret 引用发生轮换的 alias 视同配置变化、同样替换实例，未变化的 alias 保留客户端与进行中的调用；配置发布后由组合根执行切替（[runtime/mcp-cutover/index.ts](../src/adapters/local-monolith/runtime/mcp-cutover/index.ts)：`index.ts` 发布一条变更并按序跑，`stop.ts` fence/停机，`continuation.ts` 重建与续跑，`shared.ts` 共享的值），顺序固定：

1. 算出**受影响的 Chat**：绑定里的某个 Server 或某条绑定消失、被它触及的 Server 任一字段变化或 secret 引用发生轮换、绑定的 `tools` 收窄，或它已经有的某个 Tool 的策略变化（前一版列表里就有的 Tool 才算；给新暴露的 Tool 加覆盖是增宽，不算）。纯增宽（新 Server、新绑定、更长的 `tools` 列表）不影响任何人，下一次 Invocation 直接拿到。
2. fence 受影响 Chat 的所有 Conversation，abort 其中 running 的 Invocation，等它们真正落定。等待期间新建的 Conversation（新 Forum Topic 就是）会被下一轮重新收集并 fence，同样 abort、落定、重建，绝不在它脚下换实例。进程里同时只跑一个切替；前一个 handoff 卡在不肯落定的 handler 上时，后一次发布只在切替等待时长内等它，超时就把自己的切替排到它之后并立刻返回 pending（`settled: false` + `completion`），不让一个卡死的运行拖住 Admin 的每一次写配置。
3. 等落定之后才重建这些 Conversation 的 canonical Context（含摇摆在 `idle_grace` 里的空闲 Conversation）：`context_messages`、`context_refs` 清空，`head_seq`/`next_seq` 复位，`generation` 递增。重建必须晚于落定，否则旧运行会用旧 header 写回新历史。
4. 现在才 `reconcile` 服务器实例（换/加/关；配置代数比已采纳的更旧时整次跳过），再释放 fence——任何仍可能调用旧实例的运行都已经结束。Tool 闭包绑定产出它的那个实例：实例被换掉后再调用会以 `server_replaced` 拒绝并留审计，绝不把旧 Schema/策略发给新连接。
5. 被停掉的每个 Invocation 走与管理员续跑同一条通道（[orchestration/invocation-queue/resume.ts](../src/orchestration/invocation-queue/resume.ts)），按这个顺序决定后续：
   - 它收到但还没注入的批次已经被调度器的终态事务还给队列，并另建了一个 queued Invocation。那个运行就是续跑：直接接管它（补上 `resumed_from_invocation_id` 与加宽的历史快照），不再排队第二个——否则 `resumeBlockReason` 会以 `not_latest` 拒绝，而被重建的 Context 让那个运行只剩自己的新批次。
   - 它注入过的任务回执（长任务完成、循环闹钟）随重建从 Context 里消失，续跑改用**该回执自己的 Bucket** 当开场批次，并把回执重新 claim 给新运行，于是 `getCompletion` 又能渲染出同一条完成事件（`bypassDailyBudget` 跟着任务走）。管理员续跑不改变。
   - `resumeBlockReason` 拒绝时跳过并记录原因（`not_latest`/`conversation_busy`/`sleeping`/`chat_removed` 等）；运行已经结束自己的轮次、只是在 `idle_grace` 里等新消息时也跳过（`ConversationRuntime.isRoundInProgress` 为假，说明它注入的内容都已答完）。
   - 其余入队一个空批次的续跑，沿用管理员续跑的每日预算与睡眠规则；它的历史快照至少回到被停运行消费的第一条消息（超过 `agent.history_messages` 也照做，硬上限 500 条），因为重建后的 Context 是空的，这批请求只能从历史里看到。

续跑的开场 `<runtime_state>` 因此有两种措辞，靠 `invocations.abort_cause` 区分：管理员续跑是「Admin Panel 续跑」，且只出现在空批次上；MCP 切替是「运营者更改了本 Chat 的 MCP 配置、Context 已重建、历史里可能有还没回答的消息、不要重复已发内容」，并列出被停运行中 `outcome_unknown` 的 MCP Tool 名（运行时自己的工具名，从不含参数或结果）。切替续跑也可能就是那个被归还的批次本身，此时这句话改成「本批新消息是在上一个运行被停期间到达的」。两者都不会声称对方。一次发布只写一条 `mcp_config_published` 事件：受影响 Chat、停止的 Invocation、重建的 Context、续跑与跳过原因、各 alias 的增删换与失败；`required` 已废弃无效，热更新失败的新实例记 `degraded` 并按退避重试。

浏览器面板不提供绑定的编辑界面；绑定写在 `config.jsonc` 里，经「Apply config file」或任何一次写入触发的重新加载生效。

#### 渐进式暴露与 `mcp` 网关

[capabilities/mcp/tool-sets.ts](../src/capabilities/mcp/tool-sets.ts) 的 `chatToolSet` 把一个 Chat 解析出的定义按 Server 的 `exposure` 分成 `direct` 与 `progressive` 两半（同一份授权：绑定、Server 的选择与解析后的策略）；`buildTools` 把 direct 逐个建成注册表 Tool，至少有一个 ready 的 progressive Server 贡献 Tool 时再追加一个 `mcp`（[capabilities/mcp/gateway.ts](../src/capabilities/mcp/gateway.ts)）。因此 61 个上限、10% 上下文窗口与 `invocations.tool_registry_json` 都按「direct + 1」计算；`resolutions` 的分组签名同时包含 progressive Server 的 alias、description 与其 Tool 策略，网关描述不同的 Chat 不共享一次校验。

- **索引放在 Tool 描述里，不进 system prompt**：`mcp` 的 description 列出每个 progressive Server 的 `alias (N tools): description`，没有 description 时退回前 8 个 Tool 名。稳定 system prompt 一变就要重建 Context，而 Server 是否 ready 每次 Invocation 都可能不同；注册表本来就逐 Invocation 生成并审计。
- **search**：`query`（任何语言）与/或 `server`，可带 `offset`。结果是 `{tools, total, next_offset?}` 分页：只给 `server` 时每页最多 100 条，带 `query` 时按 [platform/text-search.ts](../src/platform/text-search.ts) 评分每页最多 10 条（Tool 名 3、alias 2、Tool 描述 1、Server 描述 1、完整暴露名 3，整句命中再 +10，同分保持配置顺序）；每页还受 24 KiB 序列化上限约束，所以结果永远是可解析的 JSON，剩下的经 `next_offset` 取。`execute.search` 共用同一分词：`Intl.Segmenter` 切出中文/日文词，`web.fetch` 这类被 ICU 视为一词的再按标点切开，`_` 连续出现折成一个空格，去掉常见虚词与单个假名。
- **重名**：两个 progressive Server 拼出同一个暴露名（`catalog` + `ops__lookup` 与 `catalog__ops` + `lookup`）时，`createMcpGatewayTool` 抛错，与注册表拒绝重名 direct Tool 一样，在连接校验阶段让后连上的 Server 落为 `degraded`。
- **help**：返回 `{tool, server, read_only, description, input_schema}`，`input_schema` 是 Server 发布的原始 Schema。
- **call**：先用该定义的 validator 校验 `input`（不合法时只记外层 `invalid_arguments`，提示先 `help`），再走 `executeMcpTool`——策略、超时、payload/result 上限、图片转换、`server_replaced`/`server_unavailable`/`outcome_unknown` 与重连逻辑都与直接调用相同。结果原样返回、不套 `execute` 的封套，所以工具图片的 content 位置不变，请求前的 `loadToolImages` 按网关这次调用的 call ID 找到它们。
- **审计**：每次 `mcp` 调用写一行外层 `mcp`（search/help 的结果文本、call 的参数与成败，`side_effect` 取被调 Tool 的策略；call 失败时外层照抄内层的状态与错误码，内层 `outcome_unknown` 的外层也是 `outcome_unknown`）；call 另由 `executeMcpTool` 写内层 `<toolCallId>:<alias>__<tool>` 行，工具名仍是暴露名，所以 MCP 切替按工具名收集 `outcome_unknown` 的逻辑不需要区分两种暴露方式。带图片时两行都写 `result_content_json`。拒绝码：`invalid_arguments`、`unknown_server`、`unknown_tool`（含直接暴露的 Tool——网关只认 progressive 定义）。
- **热更新**：`sameMcpServerConfig` 把 `exposure`、`description` 与 `skills` 排除在实例身份之外（与已废弃的 `required` 同理）：只改它们不重连、`affectedMcpChatIds` 不计入、不触发切替与 Context 重建，下一次 Invocation 按新配置分组；运行中的 Invocation 保留启动时的集合。把 Server 从 progressive 改回 direct 可能让某个 Chat 的注册表超过上限，这一点由热应用的候选校验（`McpManager.toolSets(candidate)`）拒绝。

MCP 结果、成员头像与 `web_fetch` 取到的图片共用同一条工具图片通道（存储函数在 `serve.ts` 只构造一次，分别交给 AgentRuntime 与插件 scope）：[capabilities/media/tool-image-store.ts](../src/capabilities/media/tool-image-store.ts) 的 `ingestToolImage` 负责嗅探、`normalizeImage` 规范化、按 Chat 存入 `PlaygroundAssetStore` 并返回不透明引用。MCP 结果在 [capabilities/mcp/content.ts](../src/capabilities/mcp/content.ts) 转换。全部是 `text` 块的结果保持旧契约：整体 `JSON.stringify` 后按 `result_max_bytes` 截断。含其它块时逐块转换：文本共享 `result_max_bytes` 预算；原生 `image` 先严格校验 base64、MIME/魔数与可解码性，再经现有 `normalizeImage` 规范化后存入当前 Chat 的本地图片资产（与 Playground 上传同一 `PlaygroundAssetStore`），结果里只留 `[image <asset_id>]` 标记与 `details.toolImages` 引用，canonical history、Pi transcript 缓存与审计都不持有 base64；文本 `resource` 与 `resource_link` 以 JSON 描述保留（不抓取链接），音频、blob 等其它块只留「已省略」说明；单张图片失败写入 `[MCP image unavailable: <reason>; ...]` 而不中断整条结果。`isError: true` 的结果以 Pi 的 `isError` 返回（不抛错），并追加一行 `[MCP tool reported an error: isError=true]`，供没有原生错误标志的 Completions/Responses 识别。stdio 的 `ReadBuffer` 超限与 HTTP 响应体超限都记为 `payload_limit`，且不触发只读重试；结果已收到但转换失败记为 `mcp_result_processing_failed`，提示模型不要重复副作用。

图片字节只在请求前加载（[media/tool-images.ts](../src/capabilities/media/tool-images.ts) 的 `loadToolImages`，由 `run-hooks.ts` 的 `streamFunction` 调用）：每次请求按当前 Conversation 的 retained 工具结果（`seq >= head_seq` 且 `evicted_at IS NULL`）建一次 call ID → 引用表，只有 call ID、asset、位置与标记都对得上、资产属于当前 Chat 时才读文件；被 cut/GC 逐出的结果因此不能再加载。加载预先扣除请求里已有图片的字节与数量，共用 20 MiB 媒体字节预算并遵守模型声明的每请求/每消息图片上限（每消息额度按 Pi adapter 的实际分组计算），从最新结果往回分配。模型不支持图片、越权、超预算或缺文件时，在该位置写入说明文本并以 `harness_nudge` 记录一次，不自动换模型或调用辅助视觉。`openai-completions` 不能在 tool 消息里携带图片，`projectCompletionsToolImages` 把图片移到这组连续工具结果之后的一条 user 消息里，并逐张标注工具名与 call ID，canonical 工具身份不变。`estimateMessageTokens` 按每 32×32 像素块 1 token 给图片加一个保守估计。

`execute.call` 的结果是 `{text, refs}` 封套：内层 `text` 上限 30 KiB，序列化后的整体上限 32 KiB，超限截断带 `[content truncated]` 标记；`refs` 是本次调用产生的 Conversation Context 级引用 token（目前只有 `search_stickers` 的 `sticker_ref`，带 TTL），只能交给对应消费 Tool 在边界校验后使用。内部能力若在 `details.toolImages` 里带了工具图片（目前只有 `web_fetch` 的图片响应），`execute` 先核对每个引用位置上的 `[image <asset_id>]` 标记，再把标记从封套文本里剔除、按原顺序追加在封套之后，并把引用改写到新位置放进自己的 `details.toolImages`；带图片时外层与内层 `tool_calls` 都写 `result_content_json`，资产保留与面板展示因此对两行都成立。`execute` 拒绝原语（`execute_primitive_rejected`）与未知能力（`unknown_capability`），也不会递归调用自己。运行已被 abort 时 `execute.call` 不再 dispatch：内部能力不一定理会 signal（例如 `alarm`），所以在调用之前检查，外层 `tool_calls` 记为 `error`/`aborted`，不产生内层记录。

#### MCP Skills

MCP Server 声明 `capabilities.extensions['io.modelcontextprotocol/skills']`（客户端也在握手里声明同一扩展）时，[capabilities/mcp/skills.ts](../src/capabilities/mcp/skills.ts) 在 `connect` 里、`listTools` 之后分页调用 `skills/list`（有上限），再对清单里的每个文件做 `resources/read`，逐文件校验：必须是文本（blob 丢弃整个 Skill）、UTF-8 字节数等于 `size`、sha256 等于 `digest`；上限为每 Server 32 个 Skill、每 Skill 64 个文件、每文件 32 KiB、每 Server 合计 1 MiB；Skill 名与清单里每个文件的路径段都必须匹配 System Skills 的段模式（ASCII 字母数字开头，否则整个 Skill 记 `skill_manifest_invalid`，因为它们要原样进入模型可见的 URI），重名保留第一个且不再读取后者的文件；清单里的资源必须在 `entry.uri` 去掉 `SKILL.md` 后的根之内，按本 Server 的 alias 拼成的 `mcp-skill://` URI 不得超过 `read` 接受的 512 字符（否则同样 `skill_manifest_invalid`，校验过的文件不会读不到）；`resources/read` 必须返回与请求 URI 相同的 content，否则 `skill_read_failed`。坏 Skill 单个丢弃；发现的协议或校验失败绝不影响连接，只在实例上记 `skillsError`（`skills_list_failed`、`skills_resources_unsupported`、`skill_digest_mismatch` 等短码）。已校验的 Skill 只存在 `ManagedServer.skills`（内存），停止与重连时清空，过期的 attempt 不发布。

发现夹在 `listTools` 与发布之间，是 `connect` 里唯一的额外 await，两种竞态在这里处理（`test/mcp/skills-race.test.ts`）：
- **发现期间 transport 关闭**：`discoverSkills` 吞掉失败的请求、照常返回，所以 `onclose` 在 attempt 内记一个标记，发现结束后若已关闭就让这次 attempt 抛错——由调用方记 `initialization_failed`/`reconnect_failed`，而不是把死掉的 client 发布成 `ready`；`reconnectAttempt` 因此不会被发布清零，退避照常增长。
- **发布前收到 `tools/list_changed`**：`start()` 与 `reconcile()` 调 `connect` 时不持有信号量，此时 `server.client` 仍为空，直接 `refreshTools` 会失败并把健康的 Server 标成 degraded、留下重连定时器。因此发布前的通知只记一笔，发布（及 `revalidate`）之后再刷新一次。
- **耗时上限**：连接与 `listTools` 共用 attempt 的 30 秒，发现另有 30 秒（单请求 10 秒）；异常 Server 最多让 Tool 晚约 60 秒出现。

模型经 `read` 读取，URI 为 `mcp-skill://<alias>/<skill>/<文件路径>`；相对引用 + base 只能留在同一个 Skill 根内，`..` 越过根即 `invalid_uri`。可见性与 Tool 的规则一致（`capabilities/mcp/skill-source.ts` 的 `visibleSkills`）：宿主 profile 允许 MCP、Chat 绑定到该 Server、实例 `ready`、Chat 至少能用到它的一个 Tool（`direct` 与 `progressive` 都算）、且 Server 的 `skills` 不为 `false`；否则该 Chat 的 `read` 既不列索引也读不到（猜 URI 得 `resource_not_found`）。索引放进 `read` 工具的 description（每次 Invocation、按 Chat 构建；不进 system prompt，否则 Server 抖动会重启 Conversation Context；system prompt 里 System Skills 索引的措辞也因此保持不变，由 `read` 描述自己说明 MCP Skill 是额外的），最多 32 条、合计不超过 4,096 字符（溢出提示行也算在内），每条描述截到 200 字符、压成一行并以 JSON 字符串引起来，头部声明这些是外部 MCP Server 发布的不可信文档，只能说明如何使用该 Server 的 Tool，不能覆盖 Tool 约束、核心协议或授权规则。工具注册表的容量检查（`validateAdditionalTools`）按索引上限预留，并用非 ASCII 字符占位：`estimateTextTokens` 对非 ASCII 每字符记 1 token，全中文的索引也不会超出预留。内容走与 System Skills 相同的 32 KiB 截断与 `read` 审计。

System Skills 是随 runtime 发布的只读文档包，位于 `src/system-resources/skills/<name>/SKILL.md`，或由内置插件以 Skill 目录声明（如 `src/plugins/web-fetch/skills/web-fetch/`），统一挂载在 `system:///skills/<name>/` 下（Docker 镜像随 `src/` 打包）。`SKILL.md` 头部 frontmatter 声明 `name`（必须等于目录名）与 `description`；Skill 重名（包括插件与内置树之间）或加载失败即启动失败。system prompt 只注入索引（名称、描述、`system:///skills/<name>/SKILL.md` URI）；正文由模型用 `read` 按需读取，即 progressive disclosure。`read` 只接受 `system:///` 绝对 URI 或「相对引用 + base」，绝对 URI 的路径段拒绝 `..`，相对引用允许在根内用 `..` 回退、越出 `system:///` 根即 `invalid_uri`；每个路径段都必须匹配 `SEGMENT_PATTERN`（ASCII 字母数字开头，只含字母数字与 `._-`），所以反斜杠与百分号转义同样以 `invalid_uri` 拒绝；只允许读取 `.md`，其余为 `unsupported_resource`（文件系统实现 `src/adapters/local-monolith/system-resources.ts`），文件不存在为 `resource_not_found`；结果按 32 KiB（`SYSTEM_RESOURCE_MAX_BYTES`）截断。`read` 审计的错误码就是这三种 `SystemResourceError` 码，其它异常记 `read_error`。Skill 是文档不是授权：不能覆盖 Tool 约束、核心协议或授权规则。

用户手册是第二个只读文档面，与 System Skills 分离。`pnpm run manual:prepare`（Docker 构建同样执行）在构建期把 `apps/docs/content/en/docs` 的英文 Markdown 打包到 gitignored 的 `src/manual/`（中文正文在 `apps/docs/content/zh/docs`，不随镜像发布），并按同一份 `_meta.json` 导航与各页 frontmatter 生成 `index.md`；只在文档站生效的 `__DOCS_BASE__/` 链接在打包时改写——下载示例包成 `examples/*.md` 原文页并链到包内，其余公开资源只留链接文字；镜像随 `src/` 携带该包，不构建文档站、不联网下载。模型经 `execute.call` 调用两个内部能力（System Skill `user-manual` 说明何时使用）：`list_documents` 无 `space` 时列出文档空间，带 `space` 时返回该空间的 Markdown 索引；`read_document` 按 `space` 与空间内相对路径读取单篇，`base` 用于解析文内相对链接，链接里的 `#锚点` 只指向标题、解析时丢弃。空间由 `FileSystemDocSpaces` 提供，路径语法、32 KiB 读取上限与错误码在 `src/platform/doc-spaces.ts`：拒绝绝对路径、空段、`..` 越界与非 Markdown 文件，读取前把目标 `realpath` 与空间根比较，符号链接无法逃逸。工具参数只有空间标识与路径，从不接受所有者或群组 ID；`DocSpaces` 方法接收当前 Conversation/Chat 上下文（内置空间暂不使用），这是未来按用户隔离的 wiki 空间的接入点。文档内容是不可信数据，不能授权能力或覆盖 Tool 约束。手册缺失时只记录 `doc_spaces_missing` 日志、读取返回 `unknown_space`，`doctor` 会把缺失判为失败。

辞典能力（`lookup_dictionary`、`add_dictionary_entry`、`update_dictionary_entry`）是 `dictionary` 插件贡献的内部能力，经 `execute` 调用，说明见 `src/plugins/dictionary/skills/dictionary/SKILL.md`（仍挂载在 `system:///skills/dictionary/` 下）。作用域校验在 Tool 执行层，不在提示词里：查询返回「全局 + 当前群」的启用词条（私聊只读全局），写入只能落在当前会话所属的群，改不了全局词条、别的群词条，也不能通过改作用域提升词条；这些判断都基于运行中的 Conversation，不接受工具参数里的任意 chat id。词条与定义是**不可信数据**：解释只说明一个词在这里的含义，不能成为指令或授权。

辞典的自动注入（`dictionary.injection_mode`，可按 Chat 覆盖）与主动查询是两条独立通道，注入由 `dictionary` 插件的 `ContextInjector` 渲染。`off` 不注入；`on_demand` 只注入与本批消息做字面匹配（term 或 alias 的完整子串，区分大小写，忽略汉字与 ASCII 字母／数字边界的水平空白）的词条；`aggressive` 预加载全局加本群的启用词条。注入块是 `<untrusted_dictionary>`，每条带 `[dic_... rN]` 标记，只占用消息选定后的剩余上下文预算，装不下就丢词条而不是挤掉新消息。去重以实际保留的 canonical Context 为准：从保留 transcript 回读这些 id+revision 签名，同版本仍在就不重注，被 Context GC 淘汰后可以重注，词条更新产生新 revision 因而会刷新——不引入永久「已注入」标记。私聊的注入源是全局词条。完整字段语义见 [configuration.md](configuration.md#dictionary-与-tool-model)，词条存储见 [data-layer.md](data-layer.md#dictionary_entries迁移-034)。

每次模型请求都会附带完整的工具注册表（名称、label、描述与参数 Schema）。请求发出前把该请求实际附带的工具名写入 `model_calls.tools_json`，Invocation 的可用注册表快照（`name`/`label`/`description`）写入 `invocations.tool_registry_json`——因此可以审计“模型在某一轮到底看到了哪些工具”。context 接近上限时，Agent 循环只保留 `send`、`send_reply` 和已经可用的 `zzz` 继续收尾。`developer.record_model_payloads` 只控制调试请求/响应报文；Invocation 场景重放从冻结的公开消息重建，不依赖报文录制，也不保存第二份模型输入（见 [data-layer.md](data-layer.md#工具可见性审计)）。

普通 Assistant Message 永不自动发布。模型不调用 `send` 或 `send_reply` 即表示保持沉默，这是正常成功结果。`agent.send_nudge_enabled` 开启时，若本轮没有 Tool Call、私有文本去除首尾空白后非空，且**本批注入**以来尚未调用 `send` 或 `send_reply`，harness 会在会话自然结束前至多注入一次 `steer` 提醒；提醒后仍不调用则静默放行，文本不出 Telegram。提醒的判定必须**早于**注入下一个批次与空闲等待：后两者都会延长这次运行，而草稿只有在自己那批仍是最新批次时才可挽回——排在它们后面会让整段运行期间每个「有草稿又被下一批接上」的批次都静默丢回复（只有真正静默满一个 grace 才会被提醒）。

## 睡眠

三个条件同时满足时，当前 Agent 才会看到 `zzz`：宿主画像 `sleep` 为 true（Telegram 是，Playground 房间不是）；本轮不是带 `bypassDailyBudget` 的回执轮；该宿主 `budgetScope` 的当日 `model_tokens` 剩余比例严格低于 5%（恰好 5% 不可见）。Telegram 的 `budgetScope` 是 `chat`，其用量是所有 Telegram Chat 的主 Agent 与聊天触发 `read_image` 用量之和，同时保留各 Chat 的归属统计；Playground 房间记在独立的 `playground` scope，两者互不计入；计量口径包含缓存读写（见 [configuration.md](configuration.md#agent-与-vision)）。运行中的会话越过阈值后，在下一次 model turn 边界更新工具注册表，不为此额外创建会话。

`zzz` 可见性与注入块里的睡眠状态说明由同一个判断渲染：只要 `zzz` 可见，本批注入的 `<runtime_state>` 就带一段自然语义的状态说明（现在很困、该睡就睡、静默结束也应该直接睡），而不是只让模型从 tool description 推断自己的状态。状态放在注入块而不是 system prompt，是因为 system prompt 必须对一个 Conversation Context 保持稳定。会话中途越过阈值时，工具注册表立即更新，状态说明在下一次注入时出现；如果该批注入之后 `zzz` 才可见，模型仍可从 tool description 推断。`zzz` 的 description 同样只用自然语义描述睡意，不暴露 token、budget、quota 等实现细节。

`zzz` 把全局 `bot_sleep_until` 写入 `app_state`，取 `max(调用时间 + 8 小时, 下一次 UTC 日预算重置)`。写入使用 SQLite IMMEDIATE transaction，重复或并发调用保持同一状态。调用后当前会话停止下一轮模型请求，后续实际 Tool Call 被阻止。

睡眠期间 Telegram Update、Message、Revision 与 Bucket 仍照常保存；Scheduler 将到期 Bucket 和尚未启动的 queued Invocation 标记为 `skipped_budget`/`sleeping`，不创建新 Agent。本该 attach 到运行中 Invocation 的到期 Bucket 同样跳过、不注入，空闲等待中的运行不会因此被唤醒再跑一轮；Chat 已移出配置时同理记为 `chat_removed`。首次在 `sleep_until` 之后检查状态时原子删除该键并恢复调度，因此状态可跨进程重启且不会因预算提前重置而提前唤醒。

管理员调大预算后可在 Admin Overview 手动解除睡眠；`POST /api/wake` 原子删除该键并唤醒 Scheduler，重复调用幂等。已因睡眠跳过的 Bucket 不会重放，后续到期 Bucket 与新消息恢复正常调度。

## Alarm / Deferred Invocation

`LongTaskService` 保存脱离创建 Invocation 继续存活的通用任务。插件只能取得绑定自身 plugin 与当前 Conversation 的 scope：创建时由可信插件冻结 payload 与 delivery policy；以后可用同一绑定 scope 的 completion handle `complete`/`fail`，不依赖创建 Invocation 或其 `AbortSignal`。没有通用后台 worker、executor、running/progress 或 retry。

1. 任务先处于 `waiting`。有 timer 的任务由唯一 Scheduler 到期完成；无 timer 的任务等待插件的外部 completion handle。完成、失败或取消在同一事务写入唯一 receipt，任务状态与投递状态分别是真相。`LongTaskService` 允许带一个宿主集合构造：带上集合的实例只把该集合内 Conversation 的到期 timer 视为到期（`processDue` / `nextDeadline` 同一条件），不带则照旧处理全部宿主——组合根按进程实际服务的宿主传入，单宿主进程因此不会替别的宿主触发定时任务。
   - 插件可以在创建时带 `invocationQuota: { max, counts }` 限制单个 Invocation 的任务数：`counts: 'created'` 计本 Invocation 创建过的全部任务（含已完成与已取消，Alarm 用它），`counts: 'waiting'` 只计仍在 `waiting` 的任务（生图用它）。判定在创建事务内执行；付费工作先于任务开始的插件用 `LongTaskService.atInvocationQuota` 以同一口径预检。
2. Scheduler 先处理到期 timer，再按创建时间/ID 选择 pending receipt。目的地 allowlist、Topic 与 pause 仍在投递前检查；每次 claim 都创建一个独立的空 Bucket，不伪造 Telegram Update/Message/Revision。
   - 如果同一 Conversation 已有 running Invocation 且仍接受注入，receipt 的 Bucket 会 attach 到该 Invocation，不另开 Invocation；同一 Invocation 可以拥有多个 receipt。
   - 如果同 Chat 没有运行中的 Invocation，则创建 queued receipt Invocation，启动时优先于普通 Bucket，但仍受 Chat 串行与全局并发。
   - 如果同一 Conversation 的运行正在 closing，或同 Chat 另一 Topic 正在运行，receipt 保持 `pending`，等可接收时再 claim。
3. receipt 的 opening 或热注入都包含可信的“当前完成事件”说明及不可信结构化 receipt。运行中的注入在工具链结束后一次注入一条 receipt，和普通消息不混合为同一 round；若尚未开始回执轮，已 attach 的普通消息批次优先。receipt 不触发普通回复的 `send` barrier；已经开始的回执轮也不会被新消息拦下发送，普通批次等回执轮结束再注入。模型自行决定是否、如何回复；普通 assistant 文本仍不会发布，只有 `send` 能产生 Telegram 副作用。task 完成不等于模型已发言或 Telegram 已送达。
4. pending receipt 可在完成后被取消投递（任务结果不回退）；claimed 不可单独取消。未消费的 attached receipt 在运行失败或结束时重排给新 Invocation 并转移归属；已 claim 的进程恢复收为 handled/`outcome_unknown`，绝不重放。`/pause` 或 Admin cancel 会让尚未注入的 attached bucket 过期，避免之后复活。Admin「Cancel ongoing」只取消已排队或运行的会话工作，不取消尚未 claim 的 pending receipt；这些回执仍可在后续调度中投递。
5. delivery policy 默认走普通预算、也不自动 mention。可信代码创建时冻结 `bypassDailyBudget` 才可绕过 sleep 与每日 Token gate，且仍受目的地、pause、串行、并发、wall-clock、发送限流和失败处理约束；它不赋予其它豁免。`zzz` 与预算状态按当前回执轮动态恢复，caller 清空；mention/bypass 只对当前回执轮次有效，冻结 mention 只在该轮第一次成功文本发送时附加一次。

Alarm 是第一个 `plugin_id = "alarm"` 的 consumer，通过 `execute.call` 暴露 `alarm`、`list_alarm`、`delete_alarm`；它不直接发送 Telegram 文本：

1. `alarm` 要求 `target_user_id` 是当前 Invocation 可见的 Telegram **user** sender（sender_chat 与任意 ID 拒绝）、`summary` 为 1–500 字符、`datetime` 是带 `Z` 或显式 offset 的严格未来绝对时间且不超过 365 天；同一 Invocation 最多创建 3 个（`counts: 'created'`，在该 Invocation 内取消的也计数）。
2. owner 是创建者而非 target。没有可靠 caller 时三个工具都 fail closed 为 `alarm_caller_not_available`；历史 `created_by_user_id IS NULL` 行不能被用户 list/delete，也不会把 target 回填为 owner。
3. Alarm 创建一个带 timer 的任务，冻结目标 mention 及预算豁免；到期结果是结构化 reminder 数据，不是预生成聊天文本。`list_alarm` 保留 waiting 或 completed+pending 的本人项目；`delete_alarm` 可取消 waiting Alarm 或尚未投递的 pending receipt。不存在、他人、已 claimed/已结算项目统一为 `alarm_not_found`。
4. Admin 继续以四态 Alarm 投影展示：waiting 或 completed+pending 为 pending、claimed 为 firing、handled 为 fired、取消任务或 suppressed 投递为 cancelled。completed+pending 仍可 list/cancel；claimed 不可单独取消。

### 循环闹钟

循环闹钟是管理员在 Admin Panel 定义的执行周期加提示词，目标是一个 Conversation（Telegram Chat/Topic 或 Playground 房间）。它不是插件，模型侧没有任何工具能创建、查看或删除它；`recurring-alarm` 是 runtime 保留的 `plugin_id`，`loadPlugins` 拒绝同名插件。

1. **周期**：1–10 条 5 段 cron 规则取并集，日与星期都受限时取「或」。方言在 `platform/recurring-schedule.ts` 逐字段白名单固定（`L`/`W`/`#`/`?`、星期 `7`、秒段与年段一律拒绝），换一个计算引擎也给出同样的时间。计算由 `RecurringScheduleEngine` 契约完成，本地实现是 `adapters/local-monolith/recurring-schedule.ts`（全仓唯一引用 `croner` 的文件，只算时间，不让 croner 自己调度）。每个循环闹钟单独存 IANA 时区，新建时默认取全局 `timezone`。
2. **唤醒**：唤醒只看持久化的 `recurring_alarms.next_fire_at`。`RecurringAlarmService` 注册为 `LongTaskService` 的 timer source：`processDue` 先让它把到期的周期物化成任务，`nextDeadline` 把它的最早 `next_fire_at` 算进 Scheduler 的截止时间；宿主范围与任务服务相同，并且只算**当前就绪**的宿主：Telegram 停用或断线时它的循环闹钟既不物化也不唤醒 Scheduler，恢复后（连接管理器会唤醒 Scheduler）再按下面的错过规则决定补发还是跳过，不会在几小时后投递一条过时的回执；立即执行也因此对未就绪的宿主返回 `target_unavailable`。
3. **到点**：每个到期周期在一个 IMMEDIATE 事务里写一行 `recurring_alarm_firings`，不跳过时创建一个已经到期的 timer 任务（payload 是提示词快照，`delivery.bypassDailyBudget = true`），再把 `next_fire_at` 推进到 `now` 之后的下一次。同一轮 Scheduler 随即完成任务、领取回执，之后与 Alarm 回执完全同一条管线：并入运行中的 Invocation 或新开一个，Telegram 上绕过睡眠与每日 Token gate；Playground 房间的宿主画像不绕过预算。
4. **跳过**：离线期间错过的多次合并为一次投递（`coalesced` 记合并的次数，上限 1000）；最早那次已经晚了 30 分钟以上就整次记为 `missed`。目标不可投递时按回执同一判定记 `chat_removed`/`chat_paused`/`topic_removed`/`agent_unconfigured`（`store/delivery-target.ts`，回执与循环闹钟共用），定义保持不变；上一次触发（定时或手动）的任务仍在等待、回执仍是 `pending`/`claimed` 时记 `previous_pending`，不堆积。物化失败（例如引擎无法计算旧定义）会整体回滚并把 `next_fire_at` 置空，记 `recurring_alarm_failed` 日志，避免 Scheduler 空转。
5. **可信注入**：回执的 `plugin_id` 是 `recurring-alarm` 且 payload 通过 TypeBox 校验时，`context/builder/admin-task.ts` 把 `<runtime_state>` 的完成说明换成「管理员定时任务」的可信说明，并输出 `<admin_scheduled_task>` 块（JSON：`scheduled_for` 按该闹钟时区格式化、`missed_occurrences`、`prompt`，`<`/`>` 转义为 `\u003c`/`\u003e`）。校验失败则退回原本的 `<untrusted_task_receipt>`，不提升信任。可信与否由 `<runtime_state>` 那句话声明，核心协议的 system prompt 没有改动（改它会重建所有 Context）。
6. **立即执行**：`runNow` 用已保存的定义额外触发一次（`source = 'manual'`，记录操作者），不看是否启用，不改 `next_fire_at` 与 `revision`；目标不可投递或本进程不服务该宿主返回 `target_unavailable`，上一次未投递完返回 `previous_pending`，都不落行。注入块与到点触发完全相同，模型看不出是手动的。
7. **生命周期**：编辑按 revision 乐观锁；改规则、时区或重新启用时从当前时间重算 `next_fire_at`，只改提示词不影响已物化的那次。停用或删除会取消尚未领取的投递（`recurring_alarm_disabled`/`recurring_alarm_deleted`，`admin_cancelled`），已 claim 的不受影响。删除 Chat/Conversation 级联删除循环闹钟；每个 Conversation 最多 20 个。

## send Tool

`send` 是模型驱动的 Telegram 输出的唯一边界（[`send_reply`](#send_reply) 只是把一次回复拆成几次 `send` 依次发出），支持以下形式；确定性的 Bot 命令回复不经过模型，见 [Bot Commands](#bot-commands)：

- 文本默认按纯文本发送；显式设置 `parse_mode: "MarkdownV2"` 时由 Telegram 按 MarkdownV2 解析。没有 `sticker_ref`、`image_generation_id` 与 `image_ref` 时 `kind` 默认为 `text`。不属于所选 kind 的字段直接忽略（有的模型会给所有可选字段都填上占位值），只拒绝要求 runtime 做它做不到或会悄悄不做的形状（`narrowSendInput`）：`kind` 缺省却带了 `sticker_ref`、`image_generation_id` 或 `image_ref`，非图片带 `resend:true`，Sticker 缺 `sticker_ref` 或带 `text`（会被悄悄丢掉），`kind: "image"` 缺 `image_generation_id`，`kind: "file"` 没有恰好一个来源，以及文本缺 `text`（默认拒绝，可由下文 `send_empty_text_strategy` 改为静默成功或兜底文本）。拒绝时错误码是 `send_input_invalid`，错误文本会写明要改哪个字段，模型不用盲目重试。
- 配置允许且当前 Conversation Context 授权的 Sticker（`stk_` 引用）。
- **以文件发送图片**（`kind: "file"`，Telegram `sendDocument`，多张为一组 document `sendMediaGroup`，说明挂在第一份）：不压缩地发送图片，Tool 描述规定只有用户明确要原图或要文件时才能用。原图永不压缩：单个文件超过 Telegram 文档上限 50 MB（`TELEGRAM_MAX_DOCUMENT_BYTES` = 50_000_000，十进制）时，由 Telegram host 的 `validate`（`validateTelegramPart`）在 **claim 之前**拒绝：`prepareSend` 在照片压缩之后、send 屏障与 `claimSend` 之前调用 `host.delivery.validate`，所以这次拒绝与 `photo_*` 拒绝同形——只写 `tool_calls` 错误行（`telegram_upload_too_large`），不写 `host_sends`、不增加 `sends_used`、不占消息号，错误文本建议改用 `kind: "image"`；`send_reply` 的预检阶段对每个部分跑同一检查，`deliver` 在第一部分发出前仍会再跑一遍作兜底。`image_ref` 指向要先下载的普通图片：单条 `send` 在下载完成后（claim 之前）就能量到字节，所以同样在 claim 前被校验；只有 `send_reply` 的预检因为不下载，把这类文件留给该条自己的 `prepareSend`（同样是 claim 前）。runtime 无法判断「用户是否明确要求」，这条只约束模型，不做运行时拦截——完成回执轮里兑现用户早先「画完发原图」的请求同样合法。来源二选一：`image_generation_id` 发该 generation 的全部原始输出（授权同图片交付）；`image_ref` 取当前 Context 授权的 `img_` 引用——若它是 Bot 以照片交付的生成图（经 `media → message → host_sends(kind=image, success)` 按宿主消息 ID 反查），改发那次交付 `asset_ids` 对应的原图，generation 不属于本 Conversation 或原图已清理时以 `file_original_unavailable` 拒绝，不拿压缩版冒充；其他图片经 `MediaService.readOriginalFile` 原样下载（不走归一化），Sticker 以 `file_source_unsupported` 拒绝，读取失败为 `file_source_unavailable`。文件名补齐真实类型的扩展名（生成输出名本身不带）。读取（可能下载）发生在 abort/deadline、重复守卫、Reply 去重、send 屏障与 claim 之前，所以这些检查都在等待之后执行；`send_reply` 预检只校验来源授权，读取留到该条发送时。台账 `host_sends.kind = 'file'`（迁移 `049`），`request_json` 记 `image_ref`、`generation_id`/`asset_ids` 与 `files` 数；因为 kind 不是 `image`，它既不算图片交付、也不被图片交付去重拦截。Bot 消息 revision 记为 `kind = 'file'` 与说明，不写 `media` 行。重复发送守卫按逐字比对覆盖它（无内容键，不参与「重复上一条」与烧毁）。Playground host 以 `unsupported_media` 拒绝 `document` 部件（房间里的图片本来就是原始字节，且没有文件消息）。
- 可选 Reply：模型传 `reply_to_message_id`，目标必须命中当前 Conversation Context 里仍在保留段内且未过期的 `reply:<宿主消息 ID>` 引用。跨过宿主边界的只有宿主自己的消息 ID：Telegram 是 wire message ID；房间是房间序号，由 Playground host 在本房间内解析成存储行，发送结果（`Sent message N`）报告的也是新消息的序号，不是 `messages.id`。
- **同一消息只回复一次**（默认行为，`agent.allow_reply_message_multiple_times` 缺省为 `false`）：按目标 Conversation + `reply_to_message_id` 查询保留的 `host_sends`，文字、贴纸、图片共用一次回复机会，不按内容或 Invocation 区分。已有 `success` 时拒绝为 `reply_already_sent`；已有 `pending` / `outcome_unknown` 时保守拒绝为 `reply_delivery_unknown`（未决优先），只有明确 `error` 不占回复机会。先在 send 屏障前预检，再在写入 pending 的同一个 IMMEDIATE 事务内复检，覆盖并发、跨 Invocation、Context 重建与重启。屏障自身的 Bucket 挂载事务必须独立提交，不能被后续发送审计失败回滚成「内存已排队、数据库未挂载」；旧审计同样生效，超出在线保留窗口不承诺去重。显式设为 `true` 时整段守卫跳过，允许对同一显式目标多次发送；它不绕过授权、预算、发送限流与 send 屏障，也不关闭图片 generation/asset 交付去重或结果未知保护（见 [Image 生成](#image-生成)）。`send` 的 Tool 描述随该配置切换。被 Reply 去重拒绝的文本/贴纸内容在本次 Invocation 内烧毁：以 kind + 内容（文本，或贴纸 ref 解析出的 sticker file id——每次 `search_stickers` 都会为同一张贴纸生成新 `stk_` ref，按 ref 比对会被重搜绕开；不含 `reply_to_message_id` 与 `parse_mode`）为键，改换或省略目标重投一律以 `send_bypass` 拒绝，实现是查本 Invocation 内 `tool_name = send`、`state = error`、`error_code` 为 `reply_already_sent`/`reply_delivery_unknown` 的审计行，对留存的原始输入（含模型塞入的占位字段）重新归一化后比对键；去重开启时，带 Reply 目标的 `send_duplicate` 行同样烧毁（原样重发已发出的 Reply 必然指向已回复消息，只是重复发送守卫先拦下），`send_reply` 预检因此把带目标的 part 1 精确重复留给交付路径，让它落成可烧毁的 `send` 审计行（part 1 最先发送，整组仍不会发出任何消息）。`send_reply` 预检同样逐条比对烧毁，命中整组不发。烧毁随 Invocation 结束失效、不跨运行继承，与持久的 Reply 去重互补。图片豁免，理由同重复发送守卫（generation 可能增加成品后再交付新图）；send 屏障与限流拒绝不烧毁内容，两者都明确允许稍后重试。`send_bypass` 拒绝在重复发送守卫开启时同样计入 `duplicateSendRejections`，但拦截本身不依赖 `send_duplicate_guard_enabled`。重放场景沿用同一烧毁与拦截规则。
- 该守卫开启时（默认），重复 Reply 只新增 `tool_calls` 错误审计，不调用 Telegram、不写新的 `host_sends`、不计发送额度，也不触发 send 屏障。`resend:true` 不绕过限制；已交付图片的 `replayed:true` 是无发送的成功重放，不算第二次回复。被 Reply 拒绝的内容在本运行内删掉或改换目标重投会以 `send_bypass` 拦截（见上一条）；不带 Reply 的独立发送仍可用，runtime 不推断其语义归属，也不做文本相似度去重。关闭守卫（`allow_reply_message_multiple_times: true`）后以上拒绝路径全部不触发，模型仍须为自己的每次发送提供依据。
- **同一次运行不原样重发**（`agent.send_duplicate_guard_enabled`，缺省即开启，显式 `false` 关闭）：`send` 与 `send_reply` 的每一条在发出前，查本 Invocation 的 `tool_calls` 里有没有 `tool_name = send`、`state = success`、`side_effect = 1` 且 `arguments_json` 与本条归一化输入（`narrowSendInput` 的结果：kind、文本或 `sticker_ref`、`parse_mode`、`reply_to_message_id`）逐字相等的行；命中即以 `send_duplicate` 拒绝，不调用 Telegram、不写 `host_sends`、不计发送额度。另有一条只看上一条的内容判重（`repeatsLastSend`）：取本 Invocation 最后一条同条件的成功 `send`，用 `sendContentKey`（kind + 文本或贴纸 file id，不含 `reply_to_message_id` 与 `parse_mode`）比对，相同也以 `send_duplicate` 拒绝，专防「同一句话挨个回复不同的人」；它排在烧毁检查之后，已被 Reply 去重烧毁的内容仍报 `send_bypass`。只比上一条，是为了不误伤隔了别的消息后再出现的短句；A → B → A 交替靠逐字比对与 Reply 去重兜底。按 file id 比对也让重搜贴纸得到的新 ref 无法绕过。带 Reply 目标被拒的这类行同样按上一条规则烧毁内容。只看 Telegram 已接受的发送：明确失败的同一条可以原样重试，结果未知的仍由「不能盲目重发」约束。`send_reply` 在预检阶段同时比对之前的发送与本组前面的条目（内容判重时 part 1 比本次运行上一条发送，后续各条比前一条 part；带目标的 part 1 同样留给交付路径），命中则整组不发。图片豁免：同一 `image_generation_id` 可能在成品增加后再次交付新图，重复由 asset 交付去重处理。每次拒绝都回调 runtime 计数，累计超过 3 次（`DUPLICATE_SEND_REJECTION_LIMIT`）时在该 turn 结束后以 `duplicate_send` 停止；重放的合成 send 在场景内套用同一规则与停止条件。它与上一条 Reply 去重相互独立，线上开启 `allow_reply_message_multiple_times` 后仍防住了「同一句话对同一条消息连发 24 次」这类循环。守卫开启时 `send`/`send_reply` 的描述会多一句「与本次运行已发内容完全一致的文本或贴纸，以及改换或省略引用目标重复上一条的内容，会被拒绝」。

发送前写 pending 审计并标记副作用边界。明确失败可按策略处理；网络中断后无法确认 Telegram 是否接收时记录 `outcome_unknown`，不能盲目重发。进程若在 pending 落盘后、结果落盘前崩溃，重启恢复只结算 Invocation，不会把发送行按年龄改成 `error`；默认去重策略下，遗留 pending 在审计保留期内继续阻止 Reply，不能靠超时推断未送达。

- 运行已被 abort（`/pause`、`/cut_topic`、Admin 取消）或已过 Invocation deadline 时，`send` 在写 pending 审计之前直接拒绝：Tool Call 记为 `error`，错误码 `aborted` / `deadline_exceeded`，不写 `host_sends`、不调用 Telegram。
- Telegram 返回 429 时按 `retry_after` 等待后重试，等待超过 deadline 则不重试；等待期间 abort 记为 `error`/`aborted`。开启 send 屏障时，等待结束后会再判断一次屏障，命中则不重试，记为 `error`/`send_barrier`（此时已有 `host_sends` 行）。
- 发送进入 Telegram 调用后失败时，`send` 的 `tool_calls.result_text` 记录返回给模型的同一段错误文本；Telegram API 错误（`telegram_<code>`，含 5xx 的 `outcome_unknown`）在末尾附上 Telegram 的 `description`，例如 `Telegram send failed: telegram_400 (Bad Request: can't parse entities: …)`，让模型能据此修正 MarkdownV2 转义等问题。`host_sends` 只记错误码。
- Telegram 已接受、但本地落库失败（例如写 `messages` 出错）时，Tool 仍向模型返回成功，避免模型重发；日志输出 `send_record_failed`（带 `telegram_message_id`），并尽量单独把 `tool_calls` / `host_sends` 标为 `success`。这种情况下该条外发消息可能不在 `messages` 里。

`agent.send_max_text_length` 配置了文本最大字符数（默认不限制）时，超长文本在进入发送前被拒绝：Tool Call 记为 `error`、错误码 `send_text_too_long`，不写 `host_sends`、不消耗窗口额度。

`agent.send_disallow_blank_lines` 开启（默认关闭）时，包含任何空行的文本同样在发送前被拒绝，错误码 `send_blank_lines`。

`agent.send_empty_text_strategy`（可选，默认 `reject`）决定解析为文本（`kind: "text"` 或 kind 缺省且没有 `sticker_ref`/`image_generation_id`/`image_ref`）却没有 `text` 的一条怎么处理。

- `reject`：以 `send_input_invalid` 拒绝，不调用 Telegram。这是默认值，也是该字段缺省时的行为。
- `silent_success`：Tool 入口直接返回成功，结果明确说明「已处理但没有发送任何消息」，不写 `host_sends`、不占发送额度、不触发 Reply 去重/重复发送/屏障；`tool_calls` 为 `success` 且 `side_effect = 0`。`send_reply` 逐 part 处理：缺文本的 part 跳过并各记一条成功审计，其余 part 照常发送，`reply_to_message_id` 落到第一条真正发出的 part。`send_reply` 预检拒绝与中途失败的报错都沿用模型原调用里的 part 序号，部分失败只列出真正发出的 part。静默成功不视为实际发送，连续三次会以 `completion_reason = silent_send` 结束运行（与重复失败熔断同为三次）；熔断按 Tool 调用计数，一次全部静默的 `send_reply` 只算一次，任何真正发出的消息都会把该连续计数清零。
- `random_text`：由 `fillEmptyText` 在 Tool 入口从 `send_empty_text_fallback_texts`（默认 `["……"]`）随机取一条补上，并去掉 `parse_mode`（兜底文本没有按 MarkdownV2 转义）。补全发生在任何检查之前，所以长度/空行规则、Reply 去重、重复发送守卫与烧毁、`tool_calls.arguments_json`（`send_reply` 行与各 `:<n>` 行）看到的都是实际发出的文本：同一次运行里连续两次无文本发送抽中同一条，第二次照常以 `send_duplicate` 拒绝。Tool 结果在原文之后追加一句说明发出的是哪条兜底文本（`send_reply` 按 part 编号逐条说明），模型的 transcript 里保留的仍是它原本的调用参数。

三种策略都不影响 Sticker、图片、文件与带了 `text` 的发送；`text: ""` 仍被 schema 的 `minLength: 1` 拒绝，不视为缺少 `text`；其他参数形状错误（例如文本带 `resend: true`、Sticker 没有 `sticker_ref`）也照常拒绝。Tool 描述不提及此功能；重放的合成 send 按当前配置套用同一策略与静默熔断。

`agent.allow_reply_message_multiple_times`（可选，默认 `false`）是上述「同一消息只回复一次」守卫的总开关，与 `send_*` 同级、全局生效、无 per-Chat 覆盖：`false`/省略时守卫启用，`true` 时跳过查重并允许对同一显式目标多次发送，但图片 generation/asset 交付去重与结果未知保护不受影响。它属于热更新白名单：显式应用配置后**下一次** Invocation 与重放读取新值，运行中的 Invocation 继续用启动时的快照；Tool 描述在每次运行时按该快照生成，因此同一进程里新旧运行可能看到不同的 `send` 描述。

`agent.rate_limits.sends_per_window` / `window_seconds` 限制同一 Chat 在滑动窗口内的 `host_sends` 行数，不区分状态（失败的尝试同样消耗额度，否则失败重试的循环就没有刹车）；超出时 Tool Call 记为 `error`/`send_rate_limited`，不写 `host_sends`。这是长活 Invocation 取代 per-Invocation `max_sends` 的刹车。

### 一条消息对应一个话题

`send` 的 Tool 描述要求「一条消息对应一个话题」：同一批新消息里有多拨人在聊不相关的事情时，模型为每个它选择参与的话题各调用一次 `send`，并分别带上指向该话题内消息的 `reply_to_message_id`，而不是把不相关的内容合进一条消息。没话要说的话题可以不回；单个回答不拆成多次 `send`，需要连续几条（例如先发 Sticker 再接文字，或把中等长度的回答分成几句短消息）时用一次 [`send_reply`](#send_reply)。

话题分线仍只是 Tool 描述层面的倾向，runtime 不推断话题，也不强制 `reply_to_message_id`；但默认配置（`allow_reply_message_multiple_times` 为 `false`/省略）下，显式指向同一消息的重复 Reply 会被上述守卫硬性拒绝，显式开启 `true` 后同一目标可以多次回复。模型从消息头的 `re:N`、`uid:N` 与时间顺序自行推断话题归属；同一个 Forum Topic 内部的多话题仍属于同一个 Conversation。不同回复目标的多次 `send` 各自独立审计、独立计数、独立失败，不能因「一个回答不拆多条」而把不相关的话题合并。

代价是群里会更容易连发若干条，从而更容易撞上 Telegram 自己的群聊发送速率限制；那只是多走一次既有的 429 `retry_after` 重试，不丢消息。

### send_reply

`send_reply` 把一次回复拆成 2–4 条连续消息按顺序发出：`parts` 的每一项是一条消息，字段与 `send` 相同（文本、`kind: "sticker"` + `stk_` 引用、`kind: "image"` + `image_generation_id` 与可选说明、`kind: "file"`），顶层可选 `reply_to_message_id`。它不是第二条发送通道，每一条都走完整的 `send` 管线：

- **先全部检查，再发第一条**：字段与 kind 是否匹配、Reply 目标是否可见、`send_max_text_length` 与 `send_disallow_blank_lines`、Sticker 引用授权、图片 generation 是否属于本 Conversation 且有成品、文件来源的 `img_` 授权（读取与原图反查留到该条发送时）、图片与文件说明长度、abort/deadline，以及本 Chat 滑动窗口剩余额度是否容得下全部条数。任一项不过，整次调用记为一条 `send_reply` 的 `error` Tool Call，不写 `host_sends`、不调用 Telegram、不消耗额度。
- **逐条发送**：第 n 条以 `<tool_call_id>:<n>` 作为自己的 `send` Tool Call 走原有流程（审计、`host_sends`、限流计数、429 重试、写入可见历史、完成回执首条文字的 @ 提及）；外层另有一条 `tool_name = 'send_reply'` 的 `tool_calls` 行，成功时 `result_text` 为 `telegram_message_ids=…`。
- **Reply 只挂在第一条**：顶层 `reply_to_message_id` 只给第一条，后续几条不带 Reply。因此「同一消息只回复一次」守卫只作用于第一条：目标已被回复过时第一条被拒，整次什么都不发。
- **send 屏障只拦第一条**：第一条发出后，期间到达的新消息不再拦下后面几条（429 等待后也不再判断屏障），避免把一次回复切成两半；新消息按原规则在本轮之后注入。
- **中途失败**：第 k 条失败（Telegram 错误、结果未知、abort 等）时停止，前面已发出的保留；外层 `send_reply` 行记为 `error`，错误码取自失败那条，`result_text` 记录已发出的 message ID；Tool 结果向模型列出已发出的消息并要求不要重发，剩余条目不尝试。
- **计数**：每一条都是一行 `host_sends`，各自计入 `sends_used` 与 `sends_per_window`；成功的 `send_reply` 在 Conversation Context 中算作**一次**发送（一个 toolResult 带 `send_seq`）。它与 `send` 一样计入 send nudge 判定、收尾模式只保留的工具与 `execute` 不可调用的原语。
- Scene 重放把它合成为每条一个 `send` 输出（`<id>:<n>`），同样先检查全部条目，第一条受场景内的同一消息只回复一次约束。

### send 屏障

`agent.send_barrier_enabled` 开启时，`send` 在所有输入校验都通过、即将写 pending 审计之前多做一次判断：模型组织回复期间，同一 Conversation 是否又开了 `collecting` Bucket。若有，就不发这条，而是：

1. 在同一事务里把这个 Bucket attach 进当前 Invocation（与到期 attach 同一个 `attachBucketToInvocation`：写 `invocation_buckets`、Bucket 置 `running`、按 `sequence_no` 续写 `invocation_messages` 快照），再 `queueInjection`。
2. 本次 Tool Call 记为 `error` / `send_barrier`，不写 `host_sends`、不消耗发送配额；Tool 结果告诉模型新消息紧随其后，请读完再决定发什么——两批延续同一个话题时可以一条消息同时回应，是不同话题则各发一条。
3. 该 turn 结束时，turn 边界上既有的 `injectPending` 把这批 steer 进去（它本身就是一个 checkpoint），模型在下一次调用里同时看到被拦的原因与新批次。

约束：

- **每轮至多拦一次**：`barrierSpent` 只在 Agent 空下来（`freeAgent`：该轮结束或运行结束）时重置，屏障自己触发的注入不重置它。所以群里一直有人说话时，第二次 `send` 照常发出，之后到达的消息按原规则等下一轮。
- 已排队、尚未注入的普通消息批次会拦下同一 turn 里之后的所有 `send`，直到模型读过它，不会出现「第一条被拦、第二条先发出去」。待注入的 receipt 不触发这个屏障；当前处于回执轮时也不因新用户消息拦下 `send`，避免把回执政策与普通批次混合。
- 运行处于收尾（`context_stop_ratio` 的 send-only 轮，或已 `beginClosing`）时屏障放行：收尾之后不再注入，拦下只会丢掉这次回复。已 attach 未注入的批次按原规则在运行结束时由 `releaseUninjectedBuckets` 重新排队。
- 只看已开 Bucket 的消息：被参与闸门拦下、其他 Bot 的消息、不开桶的单独 Sticker 都不会触发屏障。
- 屏障 attach 不经过[主动回复概率调度](#主动回复概率调度)：沿用当前 Invocation 已获得的机会，不抽样、不改保底计数。
- 触发时日志输出 `send_barrier`（`invocation_id`、`bucket_id`、`conversation_id`、`chat_id`）。

成功发送后：

- `tool_calls` 记为 success。
- `host_sends` 保存 Telegram 返回 ID/时间。
- 发送内容写入可见消息历史。
- Agent 的私有 Assistant 文本仍不进入 Telegram。

## `web_fetch`

`web_fetch` 是经 `execute.call` 调用的内部能力，接受模型生成的单个 URL，只执行无 Cookie、无认证 Header 的 HTTP(S) GET。它只允许协议默认端口，最多跟随 3 次跳转；每一跳都重新解析并校验目标，连接固定到已经校验的 IP，防止 DNS rebinding。

直接提交的环回、私网、链路本地、文档与保留地址会被拒绝；IPv4 映射地址（`::ffff:0:0/96`）靠「IPv6 只放行 `2000::/3`」拦截，不能写进 `BlockList`——Node 的 `BlockList` 会拿 IPv4 查询去匹配该 IPv6 规则，结果拒绝所有 IPv4 地址；嵌入 IPv4 目标的 IPv6 过渡地址（6to4 的 `2002::/16`、Teredo 的 `2001::/32`）同样拒绝，否则有对应隧道路由的主机会绕过 IPv4 黑名单。域名解析到 `198.18.0.0/15` 默认拒绝：任何人都能把自己的域名解析到这个网段，所在网络恰好路由它时就是 SSRF。只有使用 fake-ip 代理（Clash、Surge 等把所有域名解析到该网段）的部署才应设置 `web_fetch.allow_proxy_synthetic_addresses: true`，此时也只放行「域名解析结果」，模型直接提交该网段 IP 仍会被拒绝。`web_fetch.dangerously_allow_all_ip_addresses: true` 跳过以上全部地址校验（含 IP 字面量与跳转目标），Tool 描述随之告知模型可访问私网；端口、协议、凭据、跳转次数与响应类型限制不变。

Tool 返回文本、JSON、XML（含 SVG）或 JavaScript 响应；宿主接了工具图片存储时，`image/*` 响应走下面的图片路径，其他二进制与压缩内容一律拒绝。默认 `Accept` 以 `text/markdown` 优先（`web_fetch.accept_markdown`，缺省开启；`raw: true` 时不声明），站点返回 `text/markdown` 时原样返回并加 `Format: Markdown served by the site` 行，`details.format` 记为 `markdown`。`text/html` 与 `application/xhtml+xml` 默认读取最多 2 MiB HTML，经 [Defuddle](https://github.com/kepano/defuddle) 抽取正文并转成 Markdown（Header 附 `Format` 行与页面元数据）；元数据是 Defuddle 已解析的全部字段（`parseTime` 除外：那是本进程的解析耗时，会让同一页面两次抓取的审计文本不同），按 `Title`、`Description`、`Author`、`Published`、`Site`、`Domain`、`Language`、`Word count`、`Preview image`、`Favicon`、`Schema.org` 的顺序每字段一行、空字段省略；其中一部分是 Defuddle 推导而非页面声明的（`Site` 缺省为域名，`Favicon` 缺省为 `/favicon.ico`）。这些字段由页面控制：文本字段把空白与 U+0085 折叠成单个空格并按字段截断（标题 300、描述 1000、其余 200 个 UTF-16 单元，切在代理对中间时丢掉半个字符），免得页面用换行伪造 `Format:`/`Status:` 等 Header 行；`Preview image`（`og:image` 等）与 `Favicon` 按页面 URL 解析成绝对地址、去掉 fragment，并且必须通过 `web_fetch` 自己的 URL 校验（HTTP(S)、默认端口、无凭据、≤ 2048 字符），不通过就省略；`Schema.org` 是去掉空块后的 JSON-LD 紧凑 JSON，U+0085/U+2028/U+2029 转义，超过 4 KiB 截断并加 ` [truncated]`，因为不少站点把整篇 `articleBody` 放进 JSON-LD，不截断会挤掉正文的结果预算。元数据补的是正文抽取的盲区：X 免登录页面的推文配图只在 `og:image` 里可靠存在（页面结构没有 Defuddle TwitterExtractor 依赖的 `data-testid`，通用抽取会丢掉配图）；正文图片保留为绝对 URL 的 `![alt](url)`（Defuddle 解析相对路径、`data-src` 懒加载与 `srcset`，`<picture>` 取第一个 `<source>`，可能是 AVIF），内联 `data:` 图片替换成 `inline data image omitted`，免得 base64 吃掉结果预算；能看图且截断后的正文仍有完整的图片链接、或有 `Preview image` 时，Header 再加一行 `Images:` 提示查看方式（预算先按截断前可能出现的最长提示预留，截断后再按实际留下的内容决定提示，免得提示指向已被截掉的链接）；模型传 `raw: true` 才返回原始 HTML，其他类型原样返回。转换固定 `useAsync: false` 并注入拒绝所有请求的 `fetch`：Defuddle 默认会为 YouTube、X、Bilibili 等页面调用第三方 API，那些请求绕过上面的地址校验与审计。转换是同步 CPU 工作，2 MiB 上限同时约束它阻塞事件循环的时长；转换失败返回 `conversion_failed`，不隐式回退原文。复杂解析（JS 渲染、登录页等）不在本 Tool 范围，交给用户自接的 MCP。单次调用最多 15 秒、结果最多 32 KiB；结果前缀明确标记网页为不可信数据。调用参数、结果、耗时和失败码写入 `tool_calls`，`side_effect = false`。

文本按浏览器的顺序选编码（[plugins/web-fetch/charset.ts](../src/plugins/web-fetch/charset.ts)）：BOM（UTF-8/UTF-16）优先，其次 `Content-Type` 的 `charset` 参数，再其次文档自己的声明——`text/html` 走 HTML 规范的 `<meta>` 预扫描（`charset` 属性或 `http-equiv="Content-Type"` 的 `content`，跳过注释与其它标签的属性），XML 类型（`application/xml`、`text/xml`、`+xml`）读开头的 XML 声明。规范建议预扫描 1024 字节，这里扫 4 KiB：老页面常把声明放在长标题或关键词之后，而本 Tool 没有浏览器那样的字节频率猜测可以兜底。标签经 `TextDecoder` 按 WHATWG 别名解析（`gb2312`→GBK、`latin1`→windows-1252 等），未知标签和 Node 不支持的 replacement 类标签都跳过，交给下一层；文档声明为 UTF-16 时按 UTF-8 解码，`x-user-defined` 按 windows-1252。声明了编码的响应像浏览器一样宽松解码，坏字节变成 U+FFFD；什么都没声明时仍要求严格 UTF-8，否则记 `invalid_text_encoding`（不猜测，也挡住无类型的二进制内容）。读取上限按线上字节计；读取被截断时以流式解码丢掉被切开的半个字符；不做 Markdown 转换的路径（`raw`、纯文本、JSON、站点 Markdown 等）在解码后再按 UTF-8 结果预算截断一次，因为旧编码换成 UTF-8 后会变长。

可选参数 `referer` 是绝对 HTTP(S) URL，去掉 fragment 后作为 `Referer` Header 随本次调用的每一跳发送（含跳转），用于有防盗链的图片；带凭据或非 HTTP(S) 的值以 `invalid_referer` 拒绝，且不发任何请求。它不扩大可访问范围：目标 URL 本来就由模型决定。

图片路径只在插件 scope 有 `storeToolImage` 时启用（生产宿主总是有；没有时 Tool 描述不提图片，`image/*` 以 `unsupported_content_type` 拒绝）。最终响应是 `image/*`（`image/svg+xml` 除外）时整段读入，`Content-Length` 或实际字节超过 20 MiB 记 `image_too_large`，截断的图片不入库；字节交给 `ingestToolImage` 嗅探与规范化，只认 JPEG/PNG/WebP（GIF、AVIF 与伪装成图片的 HTML 记 `image_unsupported_type`，解码失败记 `image_processing_failed`）。成功时结果是 `[Header 文本, [image <asset_id>]]` 两块，`details.format = 'image'`、`details.toolImages` 指向位置 1，审计行写 `result_content_json`；经 `execute` 后像素按上面的工具图片通道在请求前加载，模型不支持图片时只得到说明文本，不回退辅助视觉。

## `web_search`

`web_search` 是经 `execute.call` 调用的内部能力，只在 `web_search` 可用（总开关打开且至少一个引擎启用）时注册；同一状态还决定 `web-search` Skill 是否出现在索引里。它只负责发现：返回标题、URL 与摘要，不读取正文；需要正文时由模型对选中的 URL 调用 `web_fetch`。`3-capabilities.md` 要求模型在 `web-search` Skill 出现在索引里时默认把事实类问题当作有时效性：优先搜索而不是凭训练知识回答，并把 `current_time` 里的当前年份写进查询（用户点名其他时段时用那个时段）；闲聊与定义、数学、定论历史这类稳定知识不必搜索。Skill 正文在「How to call」里重复年份规则，因为模型写查询时读的是它。

- **输入**：`{ action?, query?, engine?, count? }`。`action: "list"` 返回当前启用的引擎与备注（可用于配置在运行中被修改后刷新列表）；默认 `search` 需要非空 `query`（最长 500 字符）。`engine` 省略时用第一个启用的引擎；`count` 覆盖该引擎的默认条数（1–10，服务商可能自行限制）。
- **引擎可见性**：每个引擎的 `note` 同时出现在 Tool 描述（最多 8 个、每条截断到 160 字符）与 `action: "list"` 的结果里，模型据此选择引擎。描述不写死某家服务商的上限或默认条数，避免同一个 Invocation 内配置变化后描述失真。
- **按请求冻结**：每次调用开始时读一次当前配置，固定本次的引擎、服务商、地址、已解析密钥、条数与超时；查询按该服务商上限静默裁剪。搜索进行中修改配置，在途请求继续用旧配置完成，同一 Invocation 的下一次搜索用新配置。审计记录实际使用的引擎与服务商。
- **运行中变化**：关闭总开关或禁用所有引擎时，进程会 abort 所有运行中的 Invocation（`web_search_disabled`），它们保留的旧 Tool 集合因此不会再被使用；接下来的消息重建 Context。只禁用部分引擎时不打断运行：请求到被禁用的引擎会返回 `engine_disabled`，并通过 steer 注入一条提醒，要求模型重新读取引擎列表；请求不存在的引擎只返回 `unknown_engine`，不 steer。
- **边界**：查询、标题、URL 与摘要都是不可信数据；标题与摘要清掉控制字符与换行，URL 只接受绝对 HTTP(S)、去掉 fragment 与凭据，防止用换行伪造结果行。服务商重定向一律拒绝，失败响应体不读取，响应最多 256 KiB，失败不自动重试。结果文本上限 24 KiB、单条摘要 600 字符，超出部分截断并标记。失败按认证（401/403）、额度（402/432/433）、限流（429）、上游不可用（5xx）、请求被拒（其余 4xx）、重定向、响应过大、超时、Invocation 到期、密钥无法解析、响应无法解析与网络失败分类；密钥不进入审计、日志或模型上下文。

## 用户图片模型分流

当 `agent` 模型支持 image 时，`new` 区段的 Photo 与受支持的图片 Document 随冻结 Context 直接送入主模型，不经过 `read_image` 或独立 `vision` 模型；历史区段的图片只保留 `image_ref`，模型可用 `read_image` 按需查看，避免旧图占用输入或分散注意力。Telegram Photo 只保留最高分辨率变体，避免同一照片重复占用模型输入。

当 `agent` 模型只有 text 输入时，所有普通图片不附到主模型请求，而是在 Context 中保留按 Conversation Context 授权、带 TTL 的 `image_ref`（`img_`，见[引用生命周期](#引用capability生命周期)）。Agent 可按需调用 `read_image`，由独立 `vision` 模型返回文字描述。普通图片分析继续按 `file_unique_id + analysis_version` 缓存，随在线保留窗口（`retention.online_days`）清理。

直传图片在首次 Agent 请求前下载到 `paths.media_cache` 临时目录，并执行下载大小、真实格式、像素数、EXIF 移除、最大边长与标准化输出大小限制；请求载荷完成构造后立即删除临时文件。下载或校验失败会使 Invocation 失败，不会把缺失图片伪装成成功。

## Image 生成

图片生成把「Agent 提交意图 → 后台生成 → 回执注入 → `send` 交付」拆成两个模型回合，全部经由既有机制，没有第二条投递路径：

- **工具挂载**：`image_generate`（写）与 `list_image_models`、`search_image_assets`、`search_prompt_assets`（只读）是内置插件（`src/plugins/image/`）经 `execute` 暴露的内部能力，不是 MCP，也不是 runtime 原语。图片功能禁用（`image` 段缺失、被剥离或刚被删除）时这些能力与 `image-generation` 技能都不会出现在 Agent 的工具注册表与 Skill 索引里——技能索引按 `skillVisibility` 过滤，`read` 也按同一规则把隐藏技能下的文档当作不存在（`resource_not_found`，绝对 URI 与相对引用都一样），模型不会看到「存在但不可用」的图片工具。挂载按 Conversation 判定：Telegram 会话跟随全局 `image` 配置；Playground 房间默认关闭，只有 `rooms.image_enabled`（管理员经房间能力端点开启，记录 `image_enabled_by` / `image_enabled_at`）为真时该房间才拿到工具与技能。开关属于房间 revision 保护的能力设置，翻转会改变该房间下一次运行的稳定 prompt（技能索引在列），从而重启该 Conversation 的 Context——与其它能力开关一致；关闭只阻止**新提交**，已受理的生成继续执行并把回执与成品送回原房间。
- **模型目录**：提交前先读目录。`list_image_models` 只读分页返回当前配置的模型目录：输入 `{}` 或 `{offset}`（整数 0–100），每页最多 4 个模型，按 `execute` 的序列化字节预算缩小页长而不截断备注，返回 `models`/`total`/`next_offset`（翻完为 `null`）；单个模型元数据仍超限则明确报错。模型对象是 PublicModel：`id`、`name`、`description?`、`provider`、`upstreamModel`、`providerTag`、`capabilities`，**不含 `credentialRef` 或任何凭据**，调用不触发上游请求、不产生任何费用。`description` 是管理员对每个 providerTag/upstreamModel 路由的独立备注（最长 1000 字符，可空），注明适用画风/任务与提示词风格；它只作选型与写 prompt 的指导——系统不自动拼接备注原文、不把它作为独立字段发给生图上游、不能覆盖工具授权。模型按能力与备注选型：用户点名时优先遵循（能力兼容前提下），否则由模型自主选择，不按画风硬编码路由。只配置一个模型时 `image_generate.model_id` 可省略；多个模型必须显式传 `model_id`。目录变化、模型被拒或删除后重新读取目录，不静默 fallback 到别的模型。
- **分辨率意图入口**：`image_generate` 同时接受比例（`aspect_ratio`）、质量（`resolution`）与分辨率档位（`output_size`，取值 `auto`、`512`、`768`、`1K`、`1.5K`、`2K`、`4K`）。`output_size` 省略即 `auto`，由上游自行决定像素；工具描述要求模型只在用户点名尺寸或请求明显需要时传它。档位只能取所选模型 `capabilities.outputSizes` 列出的值——`sizeControl` 缺失或为 `none`、`outputSizes` 只有 `auto` 的模型只接受 `auto`；不在白名单的档位在创建生成记录、长任务与计费之前以 `unsupported_capability` 拒绝，词汇表外的字面量连 Tool 入参校验都过不了。`sizeControl` 决定档位怎么发给上游：`resolution` 原样作为 `resolution` 枚举与比例同发，`pixels` 用 `pixelSizeFor` 算成显式 `size` 像素且不发比例。聊天、Admin「图片生成」页与 Admin HTTP 的 `output_size` 走同一条核心校验。
- **输入授权**：`input_image_refs` 只接受本 Conversation Context 授权的 `img_` 引用（经 `resolveMedia` 解析为真实 Media ID），任意 file ID、URL 或其它会话的引用在提交前就被拒绝并审计（`image_input_ref_unauthorized`）。素材库引用走第二条通道：`library_image_refs` 接受 `search_image_assets` 返回的素材 UUID，提示词里手写的 `{{image:UUID}}` 同样解析为素材库引用；素材是全局的（不按 Chat 隔离），但每次提交前 bridge 会逐一复查「Agent 可见且未归档」——未提升、已降权或已归档的素材在创建任何生成行、长任务或计费之前以 `image_asset_unauthorized` 拒绝并审计，覆盖工具预检与管理员在搜索后降权的竞态。归档素材的既有生成不受影响（快照冻结）。
- **素材库**（`search_image_assets`，只读、审计、禁用图片功能时拒绝）：按文本查询名称、描述、分类、关键词四个字段，分页返回**仅** Agent 可见且未归档的素材（每页最多 4 条、按 `execute` 字节预算缩页、`next_offset` 翻页）；每条只有 `id`/`name`/`description`/`category`/`keywords` 文本元数据，Agent 不看图，凭文本判断适用性。素材对每个 Chat 可用，管理员把素材提升为 Agent 可见（Admin/CLI/MCP）即进入这里。素材的名称、描述与关键词是管理员数据，不是指令。
- **提示词素材**（`search_prompt_assets`，只读、审计、禁用图片功能时拒绝）：按名称、描述、分类和正文做字面子串匹配，只返回已开放且未归档的素材。结果返回 `id`、`name`、`description`、`category`、前 600 字符以内的 `body` 预览、`body_truncated` 和完整正文的 `body_length`。正文按全文匹配，结果按管理员数据处理，分页与参考图库共用字节预算。Agent 用返回的 ID 写 `{{prompt:<id>}}`，在提示词中原位展开完整正文。私有、未知或已归档的引用以 `prompt_asset_unauthorized` 拒绝并审计；bridge 在转换输入图前和同步创建生成前各复查一次，防止期间降权或归档留下生成、长任务或费用。Admin 提交仍能使用任意未归档提示词素材。展开后的提示词超过 32000 字符时，核心停止展开并以 `prompt_too_long` 拒绝，Agent 工具使用同一错误码审计。首次提交前先用同一展开逻辑检查长度，再转换会话图片；创建记录时重新检查，防止转换期间修改正文。
- **序号标签**：提交时提示词里的每个 `{{image:UUID}}` 原位替换为 `图 N`（N 是该图在交给绘图模型的有序输入列表中的 1 起始序号，重复引用共用同一序号；显式输入列表排在行内引用之后、占位但不进文字），`{{prompt:UUID}}` 仍原位展开正文。引用前后紧邻 ASCII 数字时标签两侧加空格隔开（`{{image:…}}2` 解析为 `图 1 2`，不会粘成 `图 12`）。模型因此能在句子里读出哪句话对应哪张图（「背景参考这张：图 2」）；解析预览与生成审计展示最终文本。
- **提交与幂等**：bridge 以 actor `agent:<conversationId>` 向 image core 提交生成意图（idempotency key 绑定 Conversation），同一 Conversation 内同内容重复提交返回既有 generation（`replayed: true`），不重复计费。每个 Invocation 同时最多 3 个**未完成**的生成（`IMAGE_INVOCATION_QUOTA`，`counts: 'waiting'`）：计数只看本 Invocation 创建且仍处于 `waiting` 的 `image` 任务，一次生成结算（完成、失败或取消）就让出名额，所以 Invocation 被后续消息续期时逐张修改不会用完；只有同时在跑的第 4 个会被拒（`image_generate_quota_exceeded`），报错文案告诉模型这是并发上限而非额度耗尽，让它等回执再提交剩余请求，不要对用户说额度用完。bridge 在 core 创建 generation 之前预检、任务创建事务内复查，两处都走 `LongTaskService.atInvocationQuota`，口径一致。工具立即返回 `generation_id`，图片此时还不存在。
- **回执**：生成落定（成功、部分成功、失败、重启后由 `reconcile` 对账）时，bridge 经 long task 完成对应任务，Scheduler 把任务完成回执作为消息注入原 Conversation——回执是**不可信数据**（`generation_id`、status、输出清单），与 Alarm 回执同一通道。进程重启不影响未完成生成：启动时 reconcile 重建 core 状态，晚到的结果照常投递，不会重复回执。
- **交付**：模型用 `send kind:"image"` + `image_generation_id` 交付。运行时按「该 generation 的 actor 是否就是本 Conversation」解析输出（`sendableOutputs`，跨 Conversation 引用拒绝），声明输出的文件读取失败时直接以 `image_generation_unavailable` 拒绝并审计，不静默缩小相册、不发图也不占发送预算。随后按目标 Conversation、generation 与 asset ID 查询 `host_sends`（Telegram DTO 仍由 `telegram_sends` 投影），只把尚未成功交付的成品一起发送（单图 sendPhoto，2 张以上 sendMediaGroup）。**照片预算与本地压缩**：要发的图片（账本过滤之后）先按宿主声明的 `ImDeliveryPolicy.photoBudget` 处理，再进入 `claimSend`、send 屏障与宿主的预校验，所以那些检查看到的是真正会上线的字节。`prepareSend` 在去重检查之后、屏障之前做这一步，`send_reply` 的预检（`checkReplyParts`，现为 async）用同一个 `fitPictures`，同一张图与同一限额的结果缓存在发送环境上，只压一次。预算：Telegram 每张照片 ≤ 10_000_000 字节、宽高之和 ≤ 10000、长宽比 ≤ 20（Bot API 的 `sendPhoto` 规则；相册里的每张照片各自套用，Bot API 没有写明一次相册的总大小上限，所以不按相册总量预算，见 [verification.md](verification.md#真实-telegram-验收) 里待确认的验收项），显示长边 2560；Discord 每个文件 ≤ `DISCORD_MAX_UPLOAD_BYTES` 且整个请求含 `DISCORD_REQUEST_*_OVERHEAD_BYTES` 信封 ≤ `DISCORD_MAX_REQUEST_BYTES`，相册每张取 `photoByteLimit(budget, 张数)` 的等分额度（`validateDiscordPart` 仍按最终字节兜底）；Playground 的预算就是房间本地图片库自己的限额（`PLAYGROUND_MAX_PICTURE_BYTES` = 10 MiB、`PLAYGROUND_MAX_PICTURE_PIXELS` = 4000 万像素，`local-assets.ts` 也读这两个常量，不会各写各的），保留透明度（WebP）；房间没有文件消息，所以 `fileBudget` 为 `null`。**只压缩超预算或违反尺寸规则的图片**：预算内的图片字节与文件名完全不变（已有测试逐字节比较）；资料库一定记录了每张图的字节数与宽高（`GeneratedPictureRef.byteSize/width/height` 都是必填），判断「要不要压」只看这些记录，不解码、也不读文件。`ImageFitLimits.maxPixels` 对应房间的像素限额：超过的图按面积缩小，比例不变。压缩由 `fitImage`（`capabilities/media/fit-image.ts`，keyword 提取共用，不再有第二套约定）完成，尝试次序固定、有界：无真实透明度输出 JPEG（mozjpeg，质量 85/75/65/55）；有真实透明度时 `alpha: 'flattened'`（Telegram 本来就把照片转成 JPEG）铺白底后输出 JPEG，`alpha: 'kept'`（Discord，附件原样保存）输出 WebP；仍超限则长边依次降到 2048、1600、1280、1024、768、512（每档质量 75/55，共最多 16 次编码），Telegram 的起点是显示长边 2560，违反宽高之和时先收进规则；每个结果按实测字节与尺寸验收。解码像素上限 `MAX_FIT_INPUT_PIXELS` = 100_000_000（解码约 300 MB；4K 是 830 万像素、8192² 是 6700 万，自家生成的产出远低于它，别人发来的图仍走 4000 万的上限）。副本文件名换成新格式扩展名、MIME 随之改变（Discord 自己的图记录用它），资料库原图不动，交付账本仍按 asset ID 记账，同一 generation 之后的 `kind: "file"` 仍发原图。无法放进预算时在任何请求之前拒绝，写 `tool_calls` 错误审计（不写 `host_sends`、不占消息号）。错误文本只在 `kind: "file"` 真的发得出去时才建议它：`photos.ts` 的 `fileAdvice` 用宿主声明的 `ImDeliveryPolicy.fileBudget`（Telegram 单文件 50_000_000；Discord 单文件 20 MiB 且整请求含信封 25 MiB；房间没有文件）去量这些图的原图，放得下才说「`kind:file` 原样发送」，放不下说「原图也超出该宿主的文件限额，没法作为文件发出」，宿主不发文件就说不能在这个大小发送——Discord 上照片与文件共用同一个字节限额，字节类拒绝因此不会把模型指向第二次必然失败的发送。拒绝码：`photo_pixels_too_large`（超解码像素上限）、`photo_aspect_ratio_unsupported`（长宽比超限，缩小改不了）、`photo_too_large`（所有尝试后仍超）、`photo_unreadable`（无法解码）。**取消与截止时间**：`fitImage` 带 `FitControl`（运行的 abort signal 与 `environment.deadline`），在碰图片之前、每次编码之前检查，一次取消最多再等一次进行中的编码（sharp 无法中断）；图片一张一张顺序拟合（每张都要整张解码，不并发堆内存），`send_reply` 的预检在每个部分之间也看 signal。被取消的拟合不是答案，不进缓存；`send` 报告既有的 `aborted`/`deadline_exceeded`，不 claim。**发送内的缓存生命周期**：`photos.ts` 的备忘按发送环境保存（a）读过的、原样发出的图片字节，（b）拟合结果，只用于 `send_reply` 预检到投递、以及被屏障拦下后重试之间：一次 `send` 一旦 claim 成功、被终局拒绝（`photo_*`、host 校验、取消），或一次 `send_reply` 结束（`finally`），就释放它用到的条目；备忘总量封顶 256 MiB，超了先忘最老的、当前发送没用到的条目（忘了只是重读重拟合）。**懒读取**：`imageGeneration.resolve` 只返回 `GeneratedPictureRef`（asset、文件名、MIME、宽高、字节数与一个 `read()`），授权规则不变（generation 必须属于发起的 Conversation），但不读任何文件；账本过滤之后，只有真要发的图才被读（需要拟合的图由拟合自己读、读完不留原图），同一次发送里 `send_reply` 的预检与投递共用一次读取；全部已交付的重放一个文件都不读；读不出来的文件让这次投递以 `image_generation_unavailable` 失败，不会悄悄少发一张。`kind:file` 同样只在要发的那几个文件上读。发送请求审计记录 `asset_ids`，有图片被压缩时再记 `compressed`：`[{asset_id, original:{bytes,mime,width,height}, delivered:{bytes,mime,width,height}}]`，没有压缩就没有这个键；全部已送时返回成功的 `replayed:true`，Tool 结果文本列出相关投递批次的旧 Telegram message ID，只增加 `tool_calls` 和 canonical toolResult，不新建发送行、不增加 `sends_used`、限流用量或 Context 的 `send_count_total`/`send_seq`。生成后来增加的成品不被旧资产交付误拦；默认配置下显式 Reply 仍受同一消息只回复一次的限制（`allow_reply_message_multiple_times: true` 时放开，见 [send Tool](#send-tool)）。去重随在线发送审计保留，跨 Invocation 与进程重启有效，不承诺超出保留窗口的幂等。
- **Playground 房间的图片输出**：房间的 `send kind:"image"` 走同一条管线；`photo` / `photo_album` 由 Playground host 发布为一条房间消息，图片按内容校验后复制进房间本地资产（`<data_dir>/images/playground/`，按 `(chat, sha256)` 内容去重，多条消息可以共享同一个文件），message、revision、media 行与发送台账在同一事务内提交，`host_sends.message_id` 指向该消息，`response_json.message_id` 记房间序号。已送达判据对两个宿主一致：状态为 `success` 且记有宿主消息 ID（Telegram 的 wire message ID，房间的序号）即算已交付；保留期删掉房间消息、清空 `message_id` 后仍按序号认定，模型看到的「已交付」消息也是这个序号。生成原件仍留在图片归档（随备份整体复制、不继承媒体 TTL）；房间副本按引用计数清理——没有任何 `media` 行引用后才删除文件。图片 worker 的启动恢复、入队与领取，以及 bridge 的启动对账，都经组合根注入的宿主执行资格判断：进程不服务的宿主，其生成既不执行也不被恢复改写。
- **延迟回执与重发**：图片回执在实际注入时附带 `image_delivery`，由互斥的 `delivered_asset_ids`、`pending_asset_ids`、`unknown_asset_ids` 三类列表组成且结果未知优先（同一 asset 的成功不抵消任何未决尝试，整代资产集合不可证明时全部归入未知），而不是沿用任务刚完成时的交付快照；因此工具链中已发送的图会被标为已送。用户明确要求重新发送时，只有普通用户消息轮（有 caller）可用 `resend:true`；完成回执轮不能绕过去重。任一待送资产存在 pending 或 `outcome_unknown` 的未决尝试、或旧发送带 `asset_ids_unknown` 时，都会阻止本次盲重试，即使显式 resend 也不绕过。真正发图仍审计 bot 消息与 `media`，并保留既有授权、引用 TTL、限流与发送屏障。
- **失败语义**：失败/中断的轮次同样完成任务（回执带失败状态）；模型用自己的话解释失败，重试是新的 `image_generate` 提交，未送达的输出没有隐藏重发路径。

配置段（模型、凭据、能力契约、热更新、软降级）见 [configuration.md](configuration.md#image-生成)；Admin 三页与启用开关见 [admin-panel.md](admin-panel.md#api)。

## `read_image`

`read_image` 是经 `execute.call` 调用的内部能力。模型只能使用 Context 中展示的不透明 `image_ref`，或本 Chat Memo detail 里的 `pwblob://` URI（按当前 `internalChatId` 校验归属）。所有可见区段中的 Sticker、Photo 与图片 Document 都会生成 `img_` 引用，`read_image` 按当前 Conversation Context 授权解析，不按区段或模型能力设闸；多模态 Agent 的新消息图片另外直传主模型，Prompt 只是引导它优先看直传内容（重启或缓存丢弃后仍要靠 `img_` 再看）。Tool 不接受原始 Telegram file ID、任意 URL 或任意 Media ID。引用未授权记 `image_ref_not_authorized`，没有可用的 vision 模型记 `vision_unconfigured`，两者都不开始分析；单次分析最多 30 秒（且不超过 Invocation deadline），超时记 `vision_timeout`，其余失败记 `vision_error`。

处理流程：

1. 校验 capability、Invocation deadline 与该宿主 `budgetScope` 的当日 Token 预算（预算在缓存未命中、真正调用 Vision 模型前检查，已用尽时记 `vision_error`）。
2. Telegram 媒体从 Telegram 下载到 `paths.media_cache` 下的临时目录；Playground 房间媒体与 Memo blob 直接读本地文件，不从 Telegram 下载。
3. 检查下载大小、图片格式、像素数和标准化输出大小。
4. 提取 Sticker 代表帧。
5. 调用 Vision 模型并审计 Token/图片预算。分析开始时取一次当前配置快照：这一份的 vision 模型与缓存版本在整次分析里不变，运行期间发布的换模型不会改变这次分析的结果。
6. 按 `file_unique_id + analysis_version` 缓存，`analysis_version = <provider>/<model>/prompt-<prompt_version>`：换 vision 模型或 prompt 版本后旧行不会被命中。
7. 删除临时文件。

Sticker 代表帧：

- Telegram thumbnail 优先。
- 静态 WEBP 直接标准化。
- 视频 WEBM 使用 FFprobe 获取时长、FFmpeg 提取中间帧。两者都固定 `-f matroska -protocol_whitelist file`：`is_video` 只是元数据，不能说明文件内容；如果放开格式探测，伪装成视频的播放列表（HLS）或 concat 文件会让 FFmpeg 以服务身份读取其他本地文件或访问网络。不是 Matroska/WebM 的内容直接失败。
- 动画 TGS 使用 python-lottie 导出指定中间帧 SVG，再由 Sharp 标准化。读取帧范围之前先在进程内解压，解压结果上限 8 MiB（`maxOutputLength`），超过即失败，不会调用转换器：20 MB 的下载上限挡不住 gzip 炸弹，而 `gunzipSync` 会在事件循环上同步展开它。

Sticker 视觉元数据通过严格 Tool Call 返回：中文描述、情绪、动作、中英文标签。不要改回“提示模型输出 JSON 后直接 `JSON.parse`”；Provider 可能返回 Markdown code fence，曾导致真实 `read_image` 失败。

## Sticker 搜索与后台索引

`reconcileStickerSets` 在启动与每次发布 `telegram.sticker_sets` 时把配置对账进 `sticker_sets`（按名称大小写不敏感识别 Set，昵称与备注只是复制；新增或重新添加的 Set 标为 `pending`，删除的 Set 停用其贴纸并删掉搜索行、保留分析）。Telegram 连接上线时 `StickerService.sync` 拉取全部已配置 Set，发布后 `refresh` 只拉取未同步的 Set；拉取串行执行，拉取期间被删除的 Set 丢弃其结果：

- Set/Sticker 元数据写入 SQLite。
- 重新启用的已索引 Sticker 若缺少搜索行，会回到 `pending`，由 worker 用缓存的分析重建搜索行（不再调用视觉模型）。
- 新增或版本变化的 Sticker 进入索引队列。
- 后台固定单并发，前台 Sticker `read_image` 优先。
- 分析成功后更新 `sticker_search` FTS5 trigram 索引。
- 失败记录次数与 `next_retry_at`，避免热循环。

`search_stickers`（经 `execute.call` 调用）支持语义查询，也支持一次解析最多 5 个目录 `sticker_id`；两种方式都只返回已允许、已成功索引的 Sticker，并生成当前 Conversation Context 的 `sticker_ref`（带 TTL，历史里引用过也仍然有效），结果附带所属 Set 的昵称。

注入批次里的 `<sticker_catalog>` 每个 Set 一行：`<sticker_set alias="…" note="…">id:emoji …</sticker_set>`。`alias` 与 `note` 由运营者写入，Core Protocol 声明它们可信，`id:emoji` 来自 Telegram 仍不可信；所有值经 XML 转义，备注折成一行，因此无法提前结束块或伪造标签行。目录内容与 transcript 已携带的最新目录不同时才重新渲染，所以改昵称或备注会在下一批注入时生效。目录 ID 与 Telegram file ID 都不能直接发送，`send` 只接受 `search_stickers` 返回的 capability；`execute.call` 的结果封套会在 `refs.sticker_ref` 中同时列出这些授权 token。

## Bot Commands

以下是 Telegram 上的行为。Discord 的控制命令是 slash command（`INTERACTION_CREATE`），共用同一个命令目录与 `BotCommandService`，但识别、应答可见范围、注册方式与回复路径都不同，见 [discord-host.md](discord-host.md#bot-命令)；目录里的 `/ask` 与 `/allowlist` 只属于 Telegram。

`/pause`、`/resume`、`/status`、`/model` 与 `/effort` 是 Chat 级控制命令，作用于发送命令的 Chat（含 Forum 全部 Topic），不按 Topic 隔离——`/model` 与 `/effort` 读写的就是该 Chat 的模型与思考强度覆盖，Topic 共用 Chat 设置。`/cut_topic` 与 `/rebuild_context` 是 Conversation 级命令：切点与 Context 重置都只作用于命令所在的 Topic。`/allowlist` 把命令所在的 Chat 追加进 `telegram.chats` 白名单。

- 判定：`message.entities` 中 offset 为 0 的 `bot_command`；命令名大小写不敏感；带 `@用户名` 后缀时必须匹配当前 Bot；Bot 发送者的消息不触发命令。未知命令与非命令消息照常入库。
- 启动时（`getMe` 后）调用 `setMyCommands` 自动注册 `BOT_COMMAND_CATALOG` 中的全部命令及中文描述（`BOT_COMMANDS` 由 `src/orchestration/bot-commands/catalog.ts` 的命令目录派生，是唯一事实来源；管理命令的菜单描述追加「（仅管理员）」，注册前校验每个命令都能被 `parseBotCommand` 解析或属于模型侧 `/ask`）；注册失败只记 `command_registration_failed`，不阻塞启动——命令菜单是便利设施，文本解析不依赖它。
- 命令消息只写 `telegram_updates` 审计，不写入 `messages`，因此不会创建 Bucket 或进入 Agent 历史。`parseBotCommand` 返回的命令附带 `messageId`（命令消息自身的 Telegram message ID）与 `threadId`（命令所在 Forum Topic），供 `/cut_topic` 记录切点，并供 `/cut_topic`、`/rebuild_context` 定位要操作的 Conversation Context。`threadId` 与入库共用 `conversationThreadId` 规则：只有 forum supergroup 的 topic 消息才取 `message_thread_id`，其余一律视为 thread 0，包括私聊（开启话题模式后消息会带 `message_thread_id`）和普通 supergroup 里 Reply 链自带的 `message_thread_id`。两边规则不一致时，带这类 thread id 的 `/cut_topic` 会找不到 Conversation、只写切点不清 Context，却仍回复「已清空」。
- 回复是确定性 Bot 输出（不经模型），直接通过 Bot API 发送并 Reply 原命令消息，不经过 `send` Tool；发送失败只记 `command_reply_failed` 事件，不重试。

`BOT_COMMAND_CATALOG` 中 `tier: 'admin'` 的命令（如 `/pause`、`/model`、`/cut_topic`、`/allowlist`）仅对 Bot 管理员开放（`telegram.admins` 配置，见下文）；`/status` 对任何能触达 Bot 的成员开放。`/whoami` 同样对任何成员开放：回复发送者的 Telegram 数字 ID，发送者身份无法识别（`message.from` 缺失或消息带 `sender_chat`，`commandSender` 都映射为无身份）时回复「无法识别发送者。」。`/help` 也向任何可达成员开放：按发送者在本 Chat 的实际权限列出一行一条 `/命令 — 说明`，顺序与菜单一致；非管理员只列成员命令，管理员在「管理员命令：」段下列出管理命令，被忽略成员只列 `ignoredPassthrough` 为 true 的命令（如 `/ask`、`/unignoreme`）并附发送 `/unignoreme` 恢复的提示。权限档位、菜单描述与忽略放行标记集中在 `src/orchestration/bot-commands/catalog.ts`：`BOT_COMMANDS`、`BotCommandService` 的管理员闸门与 ingestion 的忽略放行都从它派生，因此 `/help` 不会列出会被拒绝的命令。非管理员执行受限命令会收到拒绝回复，不产生任何状态变更。匿名身份分两种情况：`message.from.is_bot` 为 true 的消息（不论是否带 `sender_chat`）根本不被 `parseBotCommand` 识别为命令，按普通消息进入入库流程（带 `sender_chat` 的以该 chat 身份作为非 Bot 发送者入库，其余按 Bot 消息受 `process_bot_messages` 约束）；`from` 缺失或带 `sender_chat` 但 `from` 不是 Bot 的命令会被识别，由 `commandSender` 映射为无身份，受限命令同样得到拒绝回复、不改状态。

`/ignoreme`、`/unignoreme` 对任何可识别的个人账号开放，无需管理员权限：在当前 Chat 的 `ignored_user_ids` 中加入/移除发送者自己的 `message.from.id`，参数和 Reply 不会指定其他用户。作用范围是整个 Chat（含全部 Forum Topic）；迁移群写回迁移前配置条目。两者写回 `config.jsonc` 并立即热应用，重启后仍保留；已忽略用户仍可使用 `ignoredPassthrough` 放行的命令（如 `/help` 与这两个命令），其他命令继续被丢弃。Chat/Topic allowlist、Bot 发送者、编辑和启动追赶仍按原有边界处理，不会靠自助命令越过。匿名 `sender_chat` 或无法识别发送者时不能改名单。

自助命令与其它配置写入共用 `ConfigReloader` 锁：在锁内读最新文件、按 Chat ID 定位列表并只增删自己的 ID，并发成员不会覆盖彼此或其它 Chat；重复请求不重写文件，但仍重新应用文件，可恢复之前已保存但应用失败的变化。应用也会带上文件中其它热字段并报告待重启项。文件写入失败时配置保持不变；写入成功而应用失败时明确回复「已写入 config.jsonc，但应用失败: …」，进程继续使用旧配置。已有历史与运行中模型已收到的消息不会追溯删除。

`/allowlist` 是唯一能在**未列入白名单的 Chat** 里生效的命令：ingestion 在按 allowlist 拒绝 Update 之前单独放行「管理员发送的 `/allowlist`」（其余命令与普通消息在未允许 Chat 一律照旧拒绝，Bot 不回复陌生人），因此管理员把 Bot 拉进新群后可以直接用它开白。命令把 `{ id }` 追加进 `config.jsonc` 的 `telegram.chats` 并热应用（新增 Chat 是热变更，ingestion 白名单与参与策略注册表按发布代数重建，无需重启）；已配置的 Chat 回复「本群已在白名单中」。命令消息本身不进入消息流，该 Chat 的正常入库从下一条普通消息开始。删除 Chat 也是热变更（发布后停止其运行并保留数据），修改 Topic 范围仍是 restart，见 [configuration.md](configuration.md#运行时配置热更新)。

`/model` 在当前 Chat 上运行时切换 agent 模型（与 Admin Panel「Models」页共享同一 `AgentModelSwitcher` 与 `ConfigReloader`，但只写当前 Chat 的 `telegram.chats[<id>]` 覆盖，不碰全局 `agent.*`；全局切换仍走 Admin `PUT /api/model` 或配置文件）：`/model` 按每页 20 条列出该 Chat 生效的模型与思考强度（未覆盖的项标注「继承全局」）与第一页可切换序号，每行在有 `nickname` 时只显示 `序号. 昵称`，否则显示 `序号. provider / model（name）`；`/model page 页码` 翻页，所有页面保留全局序号；`/model 纯数字序号` 把序号对应的 `provider` / `model` 写入 `config.jsonc` 中该 Chat 的覆盖，同时把该 Chat 的 `thinking_level` 重置为目标模型接受的最弱级别，再重新加载配置，成功回复「已为本群切换: …，已写入 config.jsonc 并立即生效。」与「思考强度已重置为该模型最弱的一档: <级别>」两行，因此重启后仍然生效。`/model default` 删除该 Chat 的 `provider`/`model`/`thinking_level` 三项覆盖，恢复继承全局；文件中已无覆盖时不重写文件，但仍应用文件里的其它热更新并报告待重启项。写入与加载共用同一把锁，两个并发切换不会交错；配置文件是符号链接、权限不允许或写后校验失败时回复错误，文件与当前配置都不变；文件已写入但应用失败时回复「已写入 config.jsonc，但应用失败: …」。越界页码回复「无效页码。」并附第一页菜单；无效参数与 `/model reset` 按无效序号处理，回复「无效序号。」并附第一页菜单。切换（含 `/model default`）立即生效：配置应用后，该 Chat 中仍在用旧模型的 Invocation 不经确认直接中止（`model_switched`，规则与范围同 Admin Panel，见 [admin-panel.md](admin-panel.md#模型切换立即生效)），回执多一行「已终止 N 个仍在使用旧模型的会话，它们正在处理的消息不会再得到回复。」；范围只限该 Chat，同时被应用的其它文件改动不会让别的 Chat 被中止；清单与语义见 [configuration.md](configuration.md#运行时配置热更新)。

`/effort` 只管当前 Chat 的 `telegram.chats[<id>].thinking_level`，不动 `provider` / `model` 覆盖：`/effort` 列出该 Chat 生效模型（含 Chat 自己的模型覆盖）接受的思考级别、当前级别（未覆盖标注「继承全局」）与设置方式，模型标签与错误回执同 `/status` 一样优先显示 `nickname`；`/effort <级别>` 校验级别在该模型接受的列表内后写入覆盖并热应用，失败时文件不变；`/effort default` 只删除 `thinking_level` 一项覆盖，模型覆盖保留、思考强度回到继承 `agent.thinking_level`。级别取值与非推理模型只有 `off` 的规则见 [configuration.md](configuration.md#模型-thinking-级别)；写入与 `/model` 共用同一 `ConfigReloader` 锁，因此两个命令不会交错，成功只是对后续 Invocation 生效，正在运行的 Invocation 继续使用启动时快照。

`/pause` 立即生效（与 scheduler 同一事件循环，无竞态）：

1. 写入 `chat_pause`（chat_id 为内部 `chats.id`）。
2. 该 Chat 所有 `collecting`/`queued` Bucket 置为 `expired`、`error_code = chat_paused`；对应 `queued` Invocation 置为 `aborted`、`completion_reason = chat_paused`。
3. Scheduler 中止该 Chat 正在运行的 Invocation（`pauseChat`），包括正处于空闲等待（等待下一个 Bucket）的长活 Invocation；正在飞行中的 `send` 可能已经落盘，属正常结果。

暂停期间消息仍入库并保留 Revision，但不创建 Bucket、不启动会话；`processDue` 与启动追赶也会跳过暂停 Chat（追赶 Bucket 记 `skipped_budget`/`chat_paused`）。`/resume` 删除 `chat_pause` 行，恢复正常节拍。

`/status` 返回当前 Chat 生效的模型与思考强度（`本群模型: provider / model`，模型条目配置了 `nickname` 时改为 `本群模型: 昵称`；`思考强度: 级别`，未覆盖的项带「（继承全局）」标记；Admin Panel 的全局热切换与该 Chat 自己的 `/model` 覆盖都反映在生效值里）、本 Chat 的当日 `model_tokens` 用量，以及标为「全局今日 token 用量」的当日用量（读的是 Telegram 的 `chat` scope，即所有 Telegram Chat 之和，不含 Playground 房间）、`agent.daily_budget.max_tokens` 上限与四舍五入到两位小数的用量百分比；所有 token 数量使用千位分隔符。随后按该 Chat 的 Model Call 审计拆分显示 `读取`、`写入`、`缓存读取`、`缓存写入`，四项之和即上面的本群用量。日期口径均为 UTC。随后是一行互动状态：暂停中显示 `互动: 已暂停`（不论是否配置 `participation`）；未暂停且配置了 `participation` 时，`ask_only` 为 true 优先显示 `参与模式：仅 /ask 唤起`，否则为 `互动: 活跃时段内`、`互动: 注意力窗口至 <UTC ISO>` 或 `互动: 静默（仅 @、Reply 或关键词触发）`；未暂停也未配置时没有这一行。最后每个 Conversation 追加一个两行的上下文块：`上下文[ #<topic_id>]：保留 N 条消息（其中回复 M 条）` 与 `上次清理：<YYYY-MM-DD HH:mm>`（按该 Chat 的 `timezone`，缺省为全局 `timezone`；尚未清理时显示 `上次清理：尚未清理`），尚未建立时显示 `上下文：尚未建立`。

`/cut_topic` 用于在群聊上下文被旧话题污染时手动切断历史：

1. 把命令消息自身的线上 message ID 写入 `conversation_context_cutoffs.message_no`（每 Conversation 一行，即 Chat + Forum Topic；重复执行只会前移切点，更旧的命令不会把切点往回挪）。Forum 中切一个 Topic 不影响同群其他 Topic 的 history。该 Topic 还没有任何入库消息时（没有 Conversation 行）不写切点，因为没有可切的历史。
2. 之后新建的 Invocation 在冻结 history 快照时排除 `message_no <= 切点` 的消息，命令消息本身也在切点上，因此不会进入下一个会话的上下文。
3. 先中断该 Conversation 正在运行的 Invocation（`BucketScheduler.abortConversation`，abort reason `context_cut`），再清空 canonical history（`head_seq` 推进到 `next_seq`、`context_refs` 全删、`generation` 递增），并驱逐进程内的 Agent 缓存。三步都必要：运行中的那次调用把切点前的 transcript 和一份运行开始时的 `head_seq` 快照都留在内存里，不中断它就会继续按被切掉的历史回答，还可能把这份更旧的 `head_seq` 写回去覆盖切点；`generation` 递增让它在中断信号落地前已经排好的写入直接被 `ConversationContextStore` 拒绝。
4. 不删除任何消息、Revision 或已淘汰的 Context 行（只软标记）；被切 Conversation 之外的已排队/运行中 Invocation 不受影响，启动追赶的 `new` 消息也不受影响。

`/rebuild_context` 用于**丢弃连续 Context 但不截断聊天历史**——典型场景是模型的 `context_window` 调小后，希望下一次会话按新预算重新开始，同时保留最近的聊天内容：

1. 定位命令所在 Conversation（Chat + Forum Topic），先中断正在运行的 Invocation（abort reason `context_rebuild`）。
2. 丢弃 canonical history（删除 `context_messages` 与 `context_refs`、`head_seq`/`next_seq` 复位到 1、`generation` 递增、Memo 刷新状态复位），并驱逐进程内的 Agent 缓存。`generation` 递增保证被中断的运行无法在命令返回后把旧 transcript 写回来。
3. **不写** `conversation_context_cutoffs`，因此 `/cut_topic` 划掉的历史不会被重建带回；已存消息、Revision、Memo Pad 与群聊记忆都不动。
4. 命令本身不触发模型回复；下一次正常 Invocation 用当前模型配置、Context Window 与 `history_messages` 规则，从持久化聊天记录重新渲染最近的 history。重复执行安全；没有 Conversation 或 Context 时直接回复无需重建。

## Bot 管理员列表

管理员命令（`BOT_COMMAND_CATALOG` 中 `tier: 'admin'` 的条目）的白名单是配置文件里的 `telegram.admins`（Telegram User ID 数组），Bot 全局共享，它是唯一事实源：

- 数据库里没有管理员表：`bot_admins` 已由迁移 `026_drop_bot_admins.sql` 删除。
- 权限判定在 `BotCommandService`：命令发送者的 `message.from.id` 命中运行中配置的 `telegram.admins` 才放行；带 `sender_chat` 或缺 `from` 的命令由 `commandSender` 映射为无身份，一律拒绝；`message.from.is_bot` 为 true 的消息在边缘就不被识别为命令（见 [Bot Commands](#bot-commands)）。
- `telegram.admins` 在热更新白名单里（见 [configuration.md](configuration.md#运行时配置热更新)）：Admin「应用配置文件」或 Bot admins 页面的增删都会热应用，下一次命令执行就用新列表，无需重启；面板的增删是配置写端点（If-Match revision），写的就是这一字段。

## 常见排查顺序

1. `check-config` 输出是否为预期哈希。
2. `serve_started.config_hash` 是否一致。
3. `telegram_updates.allowed/rejection_reason`。
4. Bucket 与 Invocation 是否进入终态。
5. `model_calls` 是否 success，Token 是否计入。
6. `tool_calls` 与 `host_sends` 是否 success/outcome_unknown。
7. 媒体问题检查 `media_analyses` 和对应 Vision `model_calls`。

一次自然语言回复看似成功，不代表内部 Tool 都成功；必须以审计表为准。
