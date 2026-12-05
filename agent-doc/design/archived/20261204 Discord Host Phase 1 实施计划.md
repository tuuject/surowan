# Discord Host Phase 1 实施计划

没有对应 PRD。本文是 AI 直出的实施契约，来源是 2026-12-04 与用户的讨论；用户在讨论中确认的内容见[已确认](#已确认)，其余内容未经逐条审核，范围见[未经确认的推断](#未经确认的推断)。判断现状仍以源码为准。

文中的 `path:line` 大多取自提交 `b8db9188`，其中一部分来自只读调研而非逐行复核。行号会漂移，实施前按标识符重新定位，不要把行号当事实。

本文提交时 develop 已到 `1121b8e6`，其间合入了 `end_invocation` 原语与「从原始历史回忆图片和成员消息」两项改动。受影响的结论（群聊记忆工具、成员 token、迁移编号）已按新基线核对并改写；其余章节里这些文件的行号可能偏移了几行：`src/platform/host-profile.ts`、`src/platform/config/{index,schema-sections,diff-merge}.ts`、`src/orchestration/agent-runtime/support.ts`、`src/ingress/admin/{group-memory,harness}.ts`、`src/context/builder/format.ts`、`src/context/refs.ts`。

## 背景

Surowan 目前有两个 `HostKind`：`telegram` 与 `playground`。用户希望增加第三个宿主 Discord：Bot 待在一个 server 的 channel 里监听发言并回应，能用 bot command，Bucket 时间设置与 Telegram 一致。

宿主边界已经为此铺好：身份与存储宿主中立，新增 Host 的固定清单在 [architecture.md](../../architecture.md#新增一个-host-的固定清单)。本文在那份清单之上补齐 Discord 特有的决定、调研中发现的障碍，以及各子系统的改动点。实施时两份都要对照。

## 已确认

以下由用户在讨论中明确确认：

1. Discord 是第三个 `HostKind`。一个 guild channel 对应一个 Chat。
2. **消息编号**：Discord 边缘为每个 Chat 分配连续序号作为 `message_no`，另存 Snowflake 与序号的映射。Snowflake 不直接当 `message_no`。
3. **Bucket**：`discord` 配置段有自己的 `bucket_window_seconds`、`bucket_max_seconds`、`bucket_bump_seconds`，语义与 Telegram 相同。
4. **`/ask`**：Discord 侧砍掉。`ask_only` 在 Discord 上的对应物叫 `at_only`。
5. **图片**：Phase 1 要图片输入与图片发送。
6. **插件**：Phase 1 所有内置插件都要在 Discord 上可用（alarm、dictionary、image、web-fetch、web-search）。群聊记忆也进 Phase 1。
7. **离线补偿**：可以没有。停机期间的消息不补。
8. **字数上限**：`agent.send_max_text_length` 的上限保持 4096。Discord 实际按 2000 生效，Telegram 按用户设置的值生效；设置值超过 2000 时显示警告。
9. **Admin Panel**：所有展示群聊名称的地方加宿主前缀，例如 `[Telegram]`、`[Discord]`。
10. **SDK**：用精简的 Discord SDK 组合，不用整包 discord.js。
11. **Thread**：Phase 1 不支持。
12. **面板**：Phase 1 提供 Discord 的 token 页与 Chat 管理界面。
13. **忽略用户**：被 `ignored_user_ids` 忽略的用户 @Bot 时放行。
14. **预算**：Discord 的每日预算使用独立的记账空间，不与 Telegram 共用。
15. **回复通知**：Bot 回复某条消息时通知被回复者。
16. **命令回复的可见范围**：只与调用者有关的命令用 ephemeral 回复（仅调用者可见），改变群状态的命令公开回复。
17. **面板配置与热重载**：Discord Bot 的配置要能在 Admin Panel 里完成，并且热重载生效；边界情况的处理参照 Telegram 的经验。细则见[面板配置与热重载](#面板配置与热重载)。
18. `at_only` 完全照搬 `ask_only`（新桶 0 秒、不留注意力窗口），触发条件换成 @Bot。「@Bot」指消息的 `mentions` 里有 Bot 的用户 ID，所以开着 ping 的回复也算，`@everyone` 与角色提及不算。
19. Discord 段拿到完整的 `participation` 结构（活跃时段、注意力窗口、关键词），全局默认加 Chat 覆盖。
20. 配置里的 Discord ID 只收字符串。
21. Discord 不提供 `parse_mode`，正文原样发送。
22. 管理员判定只认 `discord.admins` 的用户 ID 列表，不看 Discord 角色权限。
23. 保留 `/whoami`，砍掉 `/allowlist`。控制命令走 slash command。
24. 允许只配 Discord、只配 Telegram，或两者同时运行。
25. Playground 房间也加 `[Playground]` 前缀。
26. Discord 贴纸（至少在 Phase 1）不支持。
27. `proactive_reply` 与 Decisions 入场闸门（`decision_gate`）不进 Phase 1。
28. 命令的可见范围按[执行与回复](#执行与回复)里的表划分：`pause`、`resume`、`cut_topic`、`rebuild_context`、`model`、`effort` 公开，`help`、`status`、`whoami`、`ignoreme`、`unignoreme` 仅调用者可见。
29. 命令被拒绝时（权限不足、频道不在白名单、调用者被忽略），拒绝提示一律仅调用者可见。

## 范围

**Phase 1 做：**

- Gateway 长连接收消息，REST 发消息。
- 文本、回复、编辑修订、图片输入、图片与文件发送、typing。
- 配置长度 Bucket、`participation`（含 `at_only`）、暂停与恢复。
- Slash command 形式的控制命令。
- 五个内置插件、群聊记忆、Memo Pad、MCP、sleep。
- Admin Panel 的宿主前缀、审计列表纳入 Discord 数据、连接状态与警告、Discord 的 token 页与 Chat 管理界面。
- `doctor` 的 Discord 探针、配置文档、用户文档。

**Phase 1 不做：**

- Thread、Forum 帖子、DM。
- Discord 贴纸的收发与视觉索引。
- 离线补偿（REST 回填历史）。
- 消息删除事件。
- `proactive_reply` 与 Decisions 入场闸门（`decision_gate`）。
- `/ask`、`/allowlist`。
- Embed、组件、投票、反应。

## 总体形态

```text
Discord Gateway（WebSocket，Bot 主动外连）
  ├─ MESSAGE_CREATE / MESSAGE_UPDATE
  │    → DiscordIngestion（src/ingress/discord-ingestion/）
  │        ├─ 白名单（channel id）与类型过滤
  │        ├─ Snowflake → 每 Chat 连续序号
  │        └─ 归一化成 InboundMessage
  │    → InboundIntake（原样复用）→ Bucket → Invocation → send
  └─ INTERACTION_CREATE
       → 解析成 ParsedCommand → BotCommandService.run() → interaction 回调

send Tool → ImHost（discord）.delivery → Discord REST → 分配序号 → 审计
```

Gateway 不需要公网端点，部署形态与 Telegram 的 long polling 等价。Discord 的 HTTP 回调（Interactions Endpoint URL）不使用；如果应用在 Developer Portal 里配置了它，interaction 就不再走 Gateway，`doctor` 与用户文档要提示把它留空。

## Host 身份与特征

### `HOST_KINDS` 与线上 ID

- `src/platform/im-host/identity.ts:2`：`HOST_KINDS` 加 `'discord'`。
- `wireChatId`（同文件 `:141`）加 `case 'discord'`：与 Telegram 一样返回 `hostChatId`，缺失时抛错。
- `ImConversationRef.topicId` 在 Discord 上恒为 `null`，`threadId` 恒为 `0n`。

Snowflake 是 64 位无符号数，现实取值远小于 2^63，能放进 SQLite INTEGER 与 `bigint`。`chats.host_chat_id` 存 channel id，`senders.host_sender_id` 存用户 id。迁移 064 已经去掉了 `host_kind` 的 CHECK，存 `'discord'` 不需要迁移。

### 执行特征（`src/platform/host-profile.ts`）

`PROFILES` 加一条 `DISCORD_PROFILE`，逐项给值，不继承别的 Host：

| 特征 | 取值 | 说明 |
| --- | --- | --- |
| `mediaRead` | `true` | 图片输入 |
| `stickers` | `false` | |
| `mcp` | `true` | |
| `sleep` | `true` | |
| `budgetScope` | 新取值，例如 `'discord'` | 独立记账，见下 |
| `budgetBypass` | `true` | 闹钟回执需要 |
| `hiddenSkills` | `['sticker-search']` | `stickers: false` 不会自动隐藏这个 system skill |
| `chatSource` | `'config'` | |
| `intake` | `'bucket'` | |
| `deliveryRecord` | `'sequence'` | 见下 |
| `mediaSource` | `'download'` | |
| `connection` | `'registry'` | |
| `memberToken` | `uid:<用户 id>`，只对 `host_sender_type` 为 `user` 的发送者给出 | 与 Telegram 的形状相同 |
| `parseMemberToken` | 解析 `uid:<十进制>`，上限取 int64 最大值 | 不能照抄 Telegram 的 `MAX_TELEGRAM_USER_ID`（2^53−1），Snowflake 会被它拒掉 |
| `snapshotFormat` | 新常量，例如 `plasticwan.invocation-snapshot.discord.v1` | 见[快照](#快照) |
| `wording` | Discord 自己的一套 | 例如 `historyTag: 'untrusted_discord_history'` |

`deliveryRecord` 取 `'sequence'` 的理由：这个特征目前只决定发送结果的措辞（`src/capabilities/send/support.ts:297-322`、`deliver.ts:211`、`publish.ts:209`）。`'wire'` 会让模型看到 `telegram_message_id=N` 与「Telegram delivery message」。Discord 报告的正是边缘分配的序号，`'sequence'` 的中性措辞 `message_id=N` 合适。是否由宿主自己落库由 `recordedByHost` 决定，与这个特征无关。实施时确认没有别的读者。

`budgetScope` 用新取值的理由：Telegram 用 `'chat'`，`daily_usage` 按宿主原生 chat id 记账。Discord 也用 `'chat'` 的话两个宿主共用一个 ID 空间。两者数值上不会相撞，但这违背「两个宿主不共用规则」的原则。改动点：

- `BudgetScope` 类型（`host-profile.ts:4`）加新取值。
- 读写 `daily_usage` 的地方已经大多经 `profile.budgetScope`（`agent-runtime/run.ts:130`、`run-hooks.ts:97`、`support.ts:179`、`media/vision-analysis.ts:118,339`）。`bot-commands/status.ts:31-42` 写死了 `'chat'`，改成读 profile。
- 检查 `daily_usage.scope` 有没有 CHECK，有的话加一条迁移。
- 面板里展示用量的地方如果按 scope 过滤，同样要认新取值。

### 会话策略（`src/platform/im-host/policy.ts`）

`resolveConversationPolicy` 加 `case 'discord'`：

| 字段 | 取值 |
| --- | --- |
| `delivery.reply` | `'inline'` |
| `delivery.mention` | `'entity'` |
| `delivery.maxTextLength` | `2000` |
| `delivery.maxCaptionLength` | `2000`（Discord 的说明文字就是带附件消息的 `content`） |
| `delivery.albums` | `true`（单条消息最多 10 个附件） |
| `activity.kind` | `'typing'` |
| `activity.refreshMs` | `8000`（Discord 的 typing 持续 10 秒） |
| `activity.capMs` | 与 Telegram 同量级 |
| `senderRef` | `'uid'` |

Discord 文档只说上限是 2000「characters」，没说按码点还是 UTF-16 单元。本仓库的上限按 UTF-16 单元计，比码点更严，所以按 2000 个 UTF-16 单元校验是安全的。

## 配置

### 配置段

`src/platform/config/schema.ts` 新增可选的 `discord` 段，结构对齐 `telegram` 段：

```jsonc
"discord": {
  "token": { "jar": "discord-bot" },
  "process_bot_messages": false,
  "bucket_window_seconds": 15,
  "bucket_max_seconds": 60,
  "bucket_bump_seconds": 5,
  "mention_typing_enabled": true,
  "admins": ["123456789012345678"],
  "participation": { "at_only": true },
  "chats": [
    {
      "id": "1122334455667788990",
      "timezone": "Asia/Shanghai",
      "group_memory": { "enabled": true }
    }
  ]
}
```

- 必填项与 Telegram 一致：`process_bot_messages`、`bucket_window_seconds`、`chats`。
- 不包含：`sticker_trigger_enabled`、`sticker_sets`、`proactive_reply`、`decision_gate`。
- Chat 条目不包含：`topic_ids`、`proactive_reply`、`decision_gate`。其余字段与 `ChatSchema` 相同（`timezone`、`instructions_file`、`ignored_user_ids`、`group_memory`、`participation`、`dictionary_injection_mode`、`mcp`、`provider`、`model`、`thinking_level`）。
- `participation` 用 Discord 自己的 Schema：没有 `ask_only`，有 `at_only`。Telegram 的 Schema 不接受 `at_only`。
- 段缺失或没有 token 时 Discord 停用，行为对齐「Telegram 停用」。`RawConfig.discord` 像 `RawConfig.telegram` 一样始终存在，由 resolve 层填默认值与 `chats: []`。

### ID 一律字符串

Discord 段里的所有 ID（`chats[].id`、`admins[]`、`ignored_user_ids[]`）都是十进制字符串，Schema 用形如 `^[1-9][0-9]{16,19}$` 的 pattern。

原因是 Snowflake 超过 `Number.MAX_SAFE_INTEGER`，而配置由 `jsonc-parser` 解析成 JS number，数字字面量在解析那一步就丢了精度。`JSON.rawJSON` 只管序列化，帮不上读取。Telegram 段保持整数不变。

共享类型因此要放宽，这是本计划里牵涉面最广的一处。已知的 number 假设：

| 位置 | 现状 |
| --- | --- |
| `src/platform/config/index.ts` 的 `ChatConfigEntry` | 就是 Telegram 的 chat 类型，`id: number` |
| `src/platform/config/index.ts:170` | `instructionsByChatId: ReadonlyMap<number, …>` |
| `src/platform/config/projection.ts:112` | `HostIntakeSettings.admins: readonly number[]` |
| `src/platform/config/semantics.ts:108,129,144` | `isSafeInteger` 校验，以及用 `id > 0` 判私聊 |
| `src/platform/config/write.ts:159-166` | `BotCommandConfigWriter` 的参数是 number |
| `src/platform/config/diff-merge.ts` 的 `classify` 附近 | 热更新路径的 `\[-?\d+\]` 正则 |
| `src/orchestration/bot-commands/config.ts:47-50` | `Number(ref.hostChatId)` 加安全整数检查 |
| `src/adapters/local-monolith/config/reload-chat.ts:66,92` | 写入路径写死 `['telegram','chats',…]`，并拒绝大于 2^53 的用户 ID |
| `src/ingress/admin/chats.ts:25,73-78` | `ChatIdSchema` 限 16 位，`parseChatId` 返回 `Number(value)` |
| `src/plugins/dictionary/admin.ts:35,191`、`src/ingress/admin/routes/dictionary.ts:98` | 16 位正则 |

做法：跨宿主共用的类型把 ID 放宽为 `number | string`（或在 projection 层统一成 `bigint`），所有比较经 `BigInt(entry.id)`，不允许对 ID 调用 `Number()`。按 host 写配置的接口都要带上宿主。Telegram 的校验规则（包括 `id > 0` 判私聊）只留在 Telegram 分支里。

### Projection 与校验

- `src/platform/config/projection.ts`：`configuredChats`、`mapHostChats`、`hostIntakeSettings`、`resolveChatConfig`、`storedChatsForConfig` 各加 `discord` 分支。Discord 没有 `chat_migrations`，直接按 `BigInt(entry.id) === hostChatId` 匹配。
- `hostIntakeSettings` 的 Discord 分支：`sticker_trigger_enabled`、`proactive_reply`、`decision_gate` 为 `undefined`。
- `src/platform/config/resolve.ts:169` 的 `resolveBucketTiming`：参数类型加上 `discord`，分支读 `discord.*`，默认值规则与 Telegram 相同（`bucket_max_seconds` 缺省等于窗口）。
- `src/platform/config/semantics.ts`：Discord 段的 `bucket_max_seconds >= bucket_window_seconds`、Chat ID 唯一、ID 格式。`idle_grace_seconds` 的校验按 `HOST_KINDS` 循环，自动覆盖。
- `src/platform/config/validate.ts:106` 的 `plaintextSecrets`：加上 `discord.token`。
- 热更新白名单见[面板配置与热重载](#面板配置与热重载)。
- `src/adapters/local-monolith/runtime/index.ts:34-43` 的启动守卫：「面板关闭且 Telegram 停用」改成「面板关闭且所有连接型宿主都停用」。

### 字数上限警告

- `src/platform/warning-catalog.ts` 加一个 standing 警告码：配置了 Discord，且 `agent.send_max_text_length` 显式设置并大于 2000 时出现，载荷带上设置值与 2000。没有显式设置时不警告。
- 面板的 warning card 逐码手写渲染（`apps/admin-next/src/components/warnings/warning-card.tsx`），四个 locale 都要加文案。
- Harness 页该字段旁可以再加一行前端提示，但服务端警告是必须的。

## 面板配置与热重载

用户要求 Discord Bot 的配置能在面板里完成并热重载，边界情况参照 Telegram。Telegram 这一套的现行规则在 [configuration.md](../../configuration.md#运行时配置热更新) 与 [operations.md](../../operations.md#telegram-停用)，实现在 `src/adapters/local-monolith/telegram/{index,connection-*}.ts`。下面逐条列出 Discord 要对齐的行为。总原则：同名字段的生命周期与 Telegram 相同，不要因为是新代码就另立一套。

### 字段的生命周期

| 字段 | 生命周期 | 生效方式 |
| --- | --- | --- |
| `discord.token` | 热 | 交给连接管理器，见下 |
| `discord.chats` 的新增与删除 | 热 | 白名单、参与规则、`resolveChatConfig` 都读发布后的配置 |
| `discord.chats[<id>]` 的 `instructions_file`、`provider`、`model`、`thinking_level`、`ignored_user_ids`、`dictionary_injection_mode` | 热 | 仅限发布前后都存在的 Chat |
| `discord.participation` 与 `discord.chats[<id>].participation` | 热 | `ParticipationRegistry` 按发布代数重编译 |
| `discord.chats[<id>].group_memory` | 热 | 开关变化时走 fence、中止、等落定、重建 Context 的切替 |
| `discord.chats[<id>].mcp` | 热 | 绑定收窄会停掉该 Chat 的运行并重建 Context |
| 三个 Bucket 字段 | 热 | 只作用于之后新开的 Bucket；开桶时的值写在 Bucket 行里 |
| `discord.admins` | 热 | 命令执行时直接读运行中的配置 |
| `discord.chats[<id>].timezone` | 重启 | 与 Telegram 一致 |
| `process_bot_messages`、`mention_typing_enabled` | 重启 | 与 Telegram 一致，不在白名单里 |

实现位置：

- `src/platform/config/diff-merge.ts`：`HOT_PATHS`、`HOT_PREFIXES` 与按 Chat 的正则各加 Discord 的对应项。正则目前匹配 `\[-?\d+\]`，Discord 的 ID 是纯数字，写法要核对。
- `src/platform/config/diff.ts`：`mergeTelegram`、`mergeChats`、`mergeChat` 各需要 Discord 的对应逻辑。token 的整个 SecretRef 当作一个值比较，不逐个合并 `jar`、`env`、`command`。
- 没列进白名单的字段默认需要重启，这是现有规则。表里三项需要重启的字段，用户看过并接受：要让它们热更新就得连 Telegram 一起改，不放进 Phase 1。
- `test/docs/lifecycle.test.ts` 复核文档里的生命周期矩阵，用户文档的矩阵要同步。

应用流程本身（两遍校验、`candidate_invalid`、待重启字段的记录、原子发布、失败码、`publish_incomplete` 的重跑）是宿主中立的，Discord 不另写。

### token 与连接管理器

组合根只对连接管理器调用三件事：启动、应用 token、关闭。照 `TelegramConnectionManager` 的做法，下面每一条都是 Telegram 已经踩过的边界：

1. **应用不等连接。** 配置应用把解析后的 token 交给管理器就返回，HTTP 响应不等连接结果。连接失败是连接状态，不是应用失败。
2. **坏的 SecretRef 不让应用失败。** token 的解析放在 reload 的 `prepare` 钩子里（`serve-run.ts` 的 `telegramConfig`），取不到值时发布 `config_error`（`token_unreadable`）并停掉现有实例，本次应用照常成功。
3. **按解析后的值判等。** 新 token 与运行中实例的 token 相同时什么都不做。所以换一种 SecretRef 写法但值不变不会重连；被引用的 keychain 条目轮换则会。
4. **最新的配置赢。** 新请求到来时中止上一个请求还在等的东西（退避中的重连），请求经一条串行队列执行，相同的待处理请求去重。
5. **切换期间不开工。** 从开始应用到连接结果落定（包括重试期间），就绪闸门保持关闭，调度器不为 Discord 启动任何工作。
6. **启动不被慢连接拖住。** 启动时只等第一次尝试落定（连上、配置错误或第一次网络失败），之后的重试在后台进行。
7. **网络失败退避重试。** 状态为 `network_error`，指数退避，上限 60 秒，服务端给了重试延迟就按它来。
8. **配置错误不重试。** token 无效（4004）与 intent 未开启（4014）发布 `config_error` 并停掉实例，等用户改配置。
9. **停用是运行状态。** 清空 token 或删掉整段即停用：停掉实例，状态为 `disabled`，不发警告。之后在面板保存 token 就重新连上，不需要重启进程。
10. **发布状态时保留上一个 Bot 身份**，仅限 `disabled` 与 `config_error`，方便面板显示。启动阶段的 `network_error` 不能带旧身份，否则调度器会以为宿主就绪。
11. **token 进脱敏名单。** 拿到 token 后登记到 `SecretStore`，所有错误输出经 `redact`。

Discord 与 Telegram 的两处差别：

- **连接中途的状态来源不同。** Telegram 靠 `TelegramPoller` 监视 long polling。Discord 的断线重连与 resume 由 SDK 自己做，管理器要把 SDK 的事件映射成连接状态：就绪与恢复对应 `connected`，断开与重连中对应 `network_error`，不可恢复的关闭码对应 `config_error`。管理器自己的退避重试只负责首次连接。
- **没有 `conflict`。** Telegram 用同一个 token 开两个 long polling 会得到 409。Discord 允许同一个 token 开多个 Gateway 会话，两个进程都会收到事件，不会报错。单实例锁只保护同一个 `data_dir`，用另一份配置启动的第二个实例发现不了。写进用户文档的注意事项。

### 停止一个实例

token 被替换、清空或变得不可读时，管理器先跑一遍固定的停止流程，再连接新 token。参照 `connection-stop.ts`：

1. 标记实例已停止，关闭 Gateway 连接，停掉 typing。
2. 在一个事务里：让 Discord 会话下收集中与排队中的 Bucket 过期，中止排队中的 Invocation。
3. 中断运行中的 Invocation，原因码用 Discord 自己的（对应 `telegram_stopped`），最多等 10 秒让它们落定。
4. 把确实没开始投递的长任务回执退回 `pending`，实例恢复后再投递。这一步保证闹钟不会因为换 token 而丢失。
5. 记录一条停止日志，带上各项数量。

要点：

- 范围只限 Discord 的会话。Telegram 的查询用 `telegramHostSql` 限定，Discord 的版本同样按宿主限定，不能碰 Telegram 与 Playground 的队列。
- 这样做的目的是：换了一个 Bot 之后，旧 Bot 已经排队的回复不会由新 Bot 发出去。
- **进程关闭不走这套流程。** 关闭只停连接，不作废已存的工作，重启后按现有的崩溃恢复继续。
- 新 token 属于另一个应用时，Bot 的用户 ID 与应用 ID 都会变。连接成功后重新注册命令，自身消息的判定改用新 ID。历史里旧 Bot 发的消息靠已存的 `sent_by_bot` 标记识别，不受影响。

### 调度器与未就绪的宿主

现有规则对 Discord 原样适用，实现上只需要 `isHostReady` 的 Discord 分支：

- 调度器的到期处理、启动、回执认领、图片 worker 只放行已就绪的宿主。Discord 未就绪时，它的排队 Invocation、到期回执与排队中的图片生成保持原样，不跳过也不执行。
- timer 照常到点完成，回执留在 `pending`。
- 启动时的崩溃恢复按静态宿主范围运行，宿主未就绪也会关闭上个进程留下的工作。

### Chat 的增删

参照 `serve-run.ts` 的 `onPublished` 钩子：

- 删除 Chat 在发布时停掉该 Chat 的运行中 Invocation 与长任务（原因 `chat_removed`），并让它的 Memo 列表刷新，但不删除已存数据。数据只在面板的删除操作里清除。
- 钩子里的 `removedTelegramChatIds`、`addedTelegramChatIds` 是 Telegram 专用的，Discord 需要对应的一份，或者改成按宿主遍历。
- 钩子必须能对同一份配置重复执行，因为 `publish_incomplete` 之后下一次应用会重跑。

### 面板

- **Discord 页**以 Telegram 页为模板（`src/ingress/admin/telegram.ts` 与 `apps/admin-next/src/pages/telegram.tsx`）：
  - 读取：`revision`、连接状态、段是否存在、token 是否已配置、token 来源（只对面板 Session 返回）、Bucket 时间的已保存值与运行值。
  - 写 token：请求体是明文、已有 keychain 条目的引用，或 `null`。明文写进 keychain，配置文件里只留条目名。清除是幂等的。明文先校验格式（非空、无空白与控制字符、长度上限）。
  - 写 Bucket 时间：单独的端点。
  - 没有重连端点。token 是热字段，保存即生效。
- **状态展示**：连接状态要能区分停用、已连接、网络异常与各种配置错误。Discord 多出的「intent 未开启」要有自己的说明文案，并指向 Developer Portal 的开关。
- **已保存值与运行值**：热字段保存后两者一致；待重启字段沿用现有的「Running: X」提示与 `RestartBanner`。
- **并发写入**：沿用 `If-Match` 与 config revision。没有 reloader 时返回 503 `config_reload_unavailable`。
- **Chat 管理**：新增与删除保存后立即热应用。面板删除还要清除该 Chat 的数据，见[连接页与 Chat 管理](#连接页与-chat-管理)。
- **通过命令写配置**：`/model`、`/effort`、`/ignoreme`、`/unignoreme` 写文件后走同一套热应用，写入接口要带宿主，见[需要改的 Telegram 假设](#需要改的-telegram-假设)。

## 消息编号

### 为什么不用 Snowflake

Snowflake 的高 42 位是毫秒时间戳，两条相隔 1 毫秒的消息 ID 差约 419 万。core 里多处默认 `message_no` 是小而密的整数，例如 `read_group_messages` 的区间宽度限制（`src/context/group-memory/tools/recall.ts:119`）与两处 `Number(delivered.messageId)`（`src/capabilities/send/publish.ts:165`、`record.ts:124`）。`InboundMessage.messageNo` 的注释也规定平台编号不合要求时由 adapter 先映射（`src/ingress/intake/index.ts:63-72`）。

### 表

新增一条迁移（编号取实施时的下一个空号，`1121b8e6` 上最高是 071），两张表，都 `STRICT`，都以 `chats(id) ON DELETE CASCADE` 为外键：

- **每 Chat 一行的状态表**：`chat_id` 主键、`guild_id`、`next_message_no`（默认 1，`>= 1`）。
- **映射表**：`(chat_id, message_no)` 主键，`discord_message_id` 非空，`(chat_id, discord_message_id)` 唯一。

要点：

- 计数器必须是一行状态，不能用 `MAX(message_no) + 1`。Bot 自己发出的消息由调用方在稍后的另一个事务里写入 `messages`（`src/capabilities/send/publish.ts:171-188`），`MAX + 1` 会和入站消息抢号。可以参照 `rooms.next_seq` 的读后写模式（`src/store/playground/admission.ts`），但没有可直接复用的分配器。
- 序号从 1 开始。群聊记忆的 Schema 与 `group_memories` 的 CHECK 都要求 `message_no >= 1`。
- 不需要保留规则。`purgeExpiredData`（`src/store/store.ts:31-133`）只处理点名的表，这两张表随 Chat 级联删除。
- 备份没有表清单，新表自动进入 `VACUUM INTO`。
- `src/store/schema/` 同一次提交内同步；参照 `test/tasks/migration.test.ts` 给新表补一个约束与索引的检查。

### 分配规则

- **入站新消息**：边缘在包住 intake 的同一个事务里，先按 Snowflake 查映射。没有就取 `next_message_no` 并自增，写映射，再调用 `InboundIntake.ingest`。
- **入站编辑**：按 Snowflake 查到已有序号，以 `edited: true` 交给 intake。查不到说明原消息在停机期间发出，此时分配一个新序号并当作新消息入库，但不触发 Bucket（与 Telegram「首个修订本身是编辑」的处理对齐，实施时核对 `telegram-ingestion/messages.ts`）。
- **出站**：`deliver` 在 REST 成功后分配序号、写映射，把序号作为 `ImDeliveredMessage.messageId` 返回。一个相册或一组文件是一条 Discord 消息，占一个序号。
- **Bot 自己的回声**：Gateway 会把 Bot 发的消息再推回来。边缘按 `author.id` 等于 Bot 自己的 ID 在分配之前丢弃，所以不会和出站分配冲突。
- **重放**：Gateway resume 可能重放事件。映射表的唯一约束加上 intake 的「已存在且非编辑则忽略」保证幂等，不复用 `telegram_updates`。
- 入站被 intake 丢弃（例如未开启 `process_bot_messages` 的其他 Bot）会留下空号。空号无害，但尽量在分配前判掉。

### 回复

- **入站**：`message_reference.message_id` 查映射得到 `replyToMessageNo`，查不到就是 `null`。`referenced_message` 存在时生成 `replySnapshotJson`。
- **出站**：`replyToMessageId` 是服务端已授权的序号，查映射得到 Snowflake，以 `message_reference` 发出，`fail_if_not_exists` 设为 `false`。

已知瑕疵（用户已接受）：停机期间错过的消息没有序号，之后只能靠回复快照显示，模型无法再引用；没见过的旧消息被编辑时拿到的新序号在顺序上偏后。

### `/cut_topic`

`cutTopic`（`src/orchestration/bot-commands/session.ts:73`）把命令消息的 `message_no` 写进 `conversation_context_cutoffs`。Slash command 没有对应的消息，Discord 边缘传入该 Chat 当前已分配的最大序号（`next_message_no - 1`）。语义等价于「到目前为止的历史全部切掉」。

## 连接与 transport

### 依赖

精确版本锁定，与 `grammy` 的写法一致。调研时 npm 上的最新版本：`@discordjs/ws` 2.0.4、`@discordjs/rest` 2.6.3、`discord-api-types` 0.38.62。实施时重新查一次，并用 context7 核对 `WebSocketManager` 与 `REST` 的当前用法。依赖变更同步提交 `pnpm-lock.yaml`。

### 目录

- `src/adapters/local-monolith/discord/`：按现有约定拆成 `index.ts`（连接管理器）、`host.ts`（`ImHost`）、`instance.ts`、`connection-*.ts`、`transport.ts`（SDK 适配）、`media.ts`、`profiles.ts`、`events.ts`（事件处理）。
- `src/ingress/discord-ingestion/`：入库边缘与命令解析。
- SDK 的 import 只允许出现在这两个目录（以及需要时的 `doctor.ts`）。

### 可注入的 seam

照 `TelegramTransport`（`src/adapters/local-monolith/telegram/host.ts:65-97`）的做法，定义一个比 SDK 窄的 `DiscordTransport` 接口，测试用假实现替换。至少包含：发消息（含附件与回复）、触发 typing、按 ID 取消息、取成员、注册命令、回应 interaction、取自身与应用信息。Gateway 侧同样抽成可注入的事件源。

注意现有缺口：`runtime/serve.ts:235-249` 构造 Telegram 连接管理器时没有传 `createBot`，所以注入只在测试直接构造管理器时可用。Discord 的管理器照同样方式暴露注入点即可。

### Gateway

- Intents：`GUILDS`、`GUILD_MESSAGES`、`MESSAGE_CONTENT`。
- `MESSAGE_CONTENT` 是特权 intent。Bot 所在 server 不到 100 个时可以在 Developer Portal 直接打开，超过后需要验证与审批。没有它时，Bot 只能看到 @自己、回复自己（且开着 ping）的消息正文，其余消息的 `content` 与 `attachments` 为空。
- 请求了未开启的特权 intent 时 Gateway 以关闭码 4014 断开；token 无效是 4004。两者都归为配置错误，不重试。
- 从 `READY` 取 Bot 用户 ID 与应用 ID。从 `GUILD_CREATE` 得到 channel 所属的 guild 与名称，写入状态表的 `guild_id` 与 `chats.title`。
- 断线重连与 resume 交给 SDK。超出 resume 窗口的消息直接丢失，不回填。

### 连接注册表与就绪

- `src/platform/im-connection.ts`：`ImConnectionState` 的 `config_error` 原因目前是 `unauthorized | conflict | token_unreadable`，加一个表示 intent 未开启的原因。
- `src/platform/warning-catalog.ts:144-147` 的 `connectionWarnings` 是对 `HostKind` 全量的记录，加 `discord` 一行，对应两个新警告码（网络错误、配置错误）。
- 连接管理器的生命周期对齐 Telegram，逐条规则见[面板配置与热重载](#面板配置与热重载)。

### 运行时装配点

| 位置 | 改动 |
| --- | --- |
| `runtime/serve.ts:108-112` | `ServeHosts` 加 Discord host |
| `runtime/serve.ts:161` | `servedHosts` 加 `'discord'`（影响图片资格与 `LongTaskService`） |
| `runtime/serve.ts:162-172` | `isHostReady` 加分支 |
| `runtime/serve.ts:228` | `downloaders` 注册 Discord 的 `MediaDownloader` |
| `runtime/serve.ts:235-249` | 构造 Discord 连接管理器与 ingestion |
| `runtime/serve-run.ts:141` | `hosts` map 加 `discord` |
| `runtime/serve-run.ts:148` | Bot 身份，见下 |
| `runtime/serve-run.ts:207-232` | token 热更新与 Chat 增删的 reload 钩子 |
| `runtime/serve-run.ts:311-353` | 启动 Discord 连接 |
| `runtime/support.ts:47-63` | `ServeState` 加槽位 |
| `runtime/index.ts:120-131` | 关闭时停止 Discord 连接与 activity |
| `runtime/serve-run-admin.ts:75` | 见[媒体](#图片输入) |
| `runtime/serve-run-admin.ts:122-128` | `serve_started` 日志只读 Telegram 的状态 |
| `orchestration/runtime.ts:31-37` | 调度器的宿主范围取自 `hosts` 的键，必须与 `LongTaskService` 一致 |

### Bot 身份是单例

现状：`serve-run.ts:148` 把 `TelegramConnectionIdentity` 作为所有宿主共用的 Bot 身份，`recordOutgoingMessage`（`src/capabilities/send/record.ts`）用 `environment.bot.id` 写 Bot 的 sender 行。Discord 直接沿用会把 Bot 记成「Telegram Bot ID 或 0」。

必须改成按宿主取身份。`ImConnectionRegistry` 已经有 `botOf(host)`，可以作为数据源。所有消费 `bot` 的地方按当前会话的 `hostKind` 解析，包括出站 sender 行、历史行里的 `[you]` 标记、cue 判定与 `rawFragmentReader` 的 `bot` 参数。`InboundIntake` 的 `botId` 是构造参数，Discord ingestion 用自己的 Bot ID 构造即可。

## 入库边缘

### 处理顺序

`DiscordIngestion` 对一条 `MESSAGE_CREATE` 的处理，整体在一个事务里：

1. 丢弃没有 `guild_id` 的消息（DM）。
2. 白名单：`channel_id` 不在 `discord.chats` 里就丢弃，不入库。Thread 的 `channel_id` 是 thread 自己的 ID，天然不在白名单里。
3. 丢弃 `author.id` 等于 Bot 自己的消息。
4. 类型过滤：只接受普通消息（type 0）与回复（type 19），其余系统消息丢弃。
5. 忽略用户：读 `ignored_user_ids`，丢弃被忽略用户的消息。例外是 @Bot 的消息，照常放行，对应 Telegram 上 `/ask` 对被忽略成员的放行。
6. upsert `chats` 行（`type` 取 `'group'`）与状态表行。
7. 查映射、分配序号。
8. 抽取 cue，归一化成 `InboundMessage`。
9. `InboundIntake.ingest`。

`chats.type` 必须是 `'group'` 而不是 `'private'`：多处按字面量 `'private'` 分支（`store/participation.ts:53`、`plugins/dictionary/index.ts:38`、`context/builder/index.ts:214` 等）。

### 归一化

- **发送者**：`host_sender_type` 为 `'user'`，ID 取 `author.id`。显示名依次取 guild 昵称、`global_name`、`username`。`username` 取 `author.username`。`isBot` 取 `author.bot`；webhook 消息按 Bot 处理。
- **正文**：把 `<@id>` 换成 `@显示名`（数据来自消息的 `mentions`），自定义表情 `<:name:id>` 换成 `:name:`。频道与角色提及保持原样。同时给出 `match_text`，供 dictionary 的 `on_demand` 匹配。
- **图片**：只把图片附件存成 media 行，对齐 Telegram 边缘对 Photo 与图片 Document 的取舍（实施时核对 `telegram-ingestion/messages.ts`）。其他附件只保留在原始片段里。
- **贴纸**：不产生 media 行。只有贴纸的消息按文本消息入库，正文用贴纸名占位。不要存成 `kind: 'sticker'`，图片管线会按 Telegram 的 `telegram_json` 结构解析它。
- **原始片段**：`rawFragmentJson` 存收到的消息 JSON 的必要子集（作者、正文、`mentions`、回复引用、附件、`edited_timestamp`、类型）。Discord 的 ID 在 JSON 里本来就是字符串，不会丢精度。

### 编辑

`MESSAGE_UPDATE` 不只在用户编辑时触发，链接预览生成 embed 也会触发。只有 `edited_timestamp` 非空且与已存最新修订的原始片段不同时才当作编辑，否则忽略，避免产生一串空修订。载荷是否总是完整消息对象，实施时查当前文档。

消息删除事件忽略。

### Cue

- `mentionsBot`：`mentions` 里有 Bot 的用户 ID。
- `repliesToBot`：被回复消息的作者是 Bot。
- `asksBot`：恒为 `false`。
- `texts`：归一化后的正文。

`src/platform/raw-fragments.ts` 的 `RAW_FRAGMENT_READERS` 加 `discord` 一条，从已存片段还原 `cues`、`asks`（恒 `false`）与 `body`。它的调用方有 `store/invocation-snapshot.ts`、`context/scene/render.ts`、`orchestration/direct-trigger.ts` 与 `invocation-queue/catch-up.ts`。

### 快照

现状：`src/store/invocation-snapshot.ts:61` 只冻结 `snapshotFormat` 等于 `TELEGRAM_SNAPSHOT_FORMAT` 的宿主，插入时还依赖 `snapshot_format` 列的默认值。Discord 不改就没有快照。

做法：

- Discord 用自己的格式常量，不复用 Telegram 的字符串（architecture.md 清单第 13 条）。
- 写入器按 `intake === 'bucket'` 选择宿主，并显式写入该宿主的 `snapshotFormat`，不依赖列默认值。
- `src/context/builder/schema.ts` 与 `render.ts` 的穷举 switch 各加 `discord` 分支。校验与行渲染可以与 Telegram 共用实现，因为配合连续序号后形状一致：`[<序号> <时间> [you] [re:<序号>] [uid:<用户 id>] [@<username>]] <显示名>`。
- `render.ts:88-107` 的 sender 投影加 `discord` 分支，选出 `host_sender_id`。闹钟的目标校验依赖它（`visibleSenders`、`callerUserId`）。
- Telegram 的快照键与模型可见字节不变，由 `test/im/pinned-surface.test.ts` 钉住。

### 追赶

Discord 不调用 `ingestCatchUp`，也不调用 `invocation-queue/catch-up.ts` 的入口。实施时确认启动路径没有按 `intake === 'bucket'` 遍历所有宿主去跑冷启动追赶；如果有，Discord 的结果必须为空。进程重启时 collecting Bucket 的过期恢复是宿主中立的，自动适用。

## 参与闸门与 `at_only`

### 现状

`ask_only` 的语义散在这些位置：

| 位置 | 作用 |
| --- | --- |
| `src/platform/participation.ts:23,46,55,61` | `ParticipationRule.askOnly` 的编译 |
| `src/store/participation.ts:142-145` | `askOnly` 时只有 `triggerKind === 'ask'` 才允许开桶 |
| `src/ingress/intake/index.ts:177-178` | 是否调用 `appendToBucket`，以及传入 `askOnly` |
| `src/ingress/intake/buckets.ts:28,83,106` | `askOnly` 时新桶 0 秒，且不收编待处理的 Bot 消息 |
| `src/orchestration/invocation-queue/catch-up.ts:122,229,245,317` | 追赶路径上的同一套判断 |
| `src/orchestration/bot-commands/status.ts:141-143` | `/status` 输出「参与模式：仅 /ask 唤起」 |
| `src/ingress/admin/chat-participation.ts` | 面板编辑 `ask_only` |

`ParticipationRegistry`（`src/store/participation.ts:36`）本身按宿主取规则，Discord 的 `participation` 经 `hostIntakeSettings` 与 `chats[].participation` 自然接入。

### 做法

把规则里的布尔值换成「必须命中的显式触发类型」，例如 `explicitTrigger: 'ask' | 'mention' | null`：

- 编译时，`ask_only` 为真得到 `'ask'`，`at_only` 为真得到 `'mention'`，否则 `null`。两个字段分属两个宿主的 Schema，不会同时出现。
- `evaluateParticipation` 里，`explicitTrigger` 非空时只有 `matchTriggerKind(cues, [])` 的结果等于它才允许开桶。
- 上表其余读 `rule.askOnly` 的地方改成读 `explicitTrigger !== null`。
- `/status` 的文案按触发类型给出，不写宿主字面量。

`matchTriggerKind` 的优先级是 ask、mention、reply_to_bot。Discord 的 `asksBot` 恒为假，所以 @Bot 得到 `'mention'`。不带 ping 的回复得到 `'reply_to_bot'`，在 `at_only` 下不触发，符合约定的语义。

不采用「让 Discord 把 @Bot 记成 `asksBot`」的捷径。它不用改 core，但会让 `asksBot` 的含义因宿主而异，注意力窗口的触发类型也会被记成 `ask`。

`mention_typing_enabled` 的消费方目前只有 `telegram/updates.ts:32-35`。Discord 的事件处理器要做同样的事：intake 返回 `mention` 时，如果 Bot 不在 sleep，就 `activity.start(target, 'until_delivery')`。

## Bot 命令

### 目录与可用范围

`src/orchestration/bot-commands/catalog.ts` 是宿主中立的唯一命令目录。Discord 上不提供 `ask` 与 `allowlist`，需要给目录条目加上宿主范围，`/help` 的渲染（`help.ts`）与 Discord 的命令注册都按它过滤。

`test/im/host-literals.test.ts` 禁止在 orchestration 里写宿主字面量，只豁免纯粹的 `hosts: [...]` 声明。所以这个范围要用 `hosts: [...]` 的形式表达。

`whoami` 的描述是「查看你的 Telegram 数字 ID」，Discord 上要有自己的文案。

### 注册与接收

- 连接成功后以全局命令的形式批量注册（best-effort，失败不阻断连接，与 Telegram 的 `setMyCommands` 一致）。
- `model` 与 `effort` 各带一个可选的字符串参数，其余命令没有参数。
- 命令限定在 guild 内使用，不允许 DM。
- 全局命令在 Bot 所在的每个 channel 都可见。在白名单之外的 channel 调用时，回复一句「此频道未启用」。

### 执行与回复

1. 收到 `INTERACTION_CREATE` 后解析成 `ParsedCommand`，发送者取 `member.user`，构造 `CommandSender`。
2. 先判断会不会被拒绝：频道不在白名单、调用者被忽略、或管理员命令的调用者不是管理员。被拒绝时直接回一条 ephemeral 消息并结束，不执行命令。
3. 通过后发 deferred 回调，是否带 ephemeral 标志按该命令的可见范围决定。interaction 必须在 3 秒内响应，而 `/model` 这类命令要写配置，可能超时，所以一律先 defer。
4. `BotCommandService.run(command, { hostKind, hostChatId }, sender)`。
5. 用返回的字符串编辑原始响应。token 15 分钟内有效。
6. 重放导致的「已确认」错误静默忽略。命令抛错时记录日志，回复一句通用失败文案。

可见范围：

| 范围 | 命令 |
| --- | --- |
| 公开 | `pause`、`resume`、`cut_topic`、`rebuild_context`、`model`、`effort` |
| 仅调用者可见 | `help`、`status`、`whoami`、`ignoreme`、`unignoreme` |

- 可见范围在命令目录条目上用一个标记表达，不在边缘里按命令名硬编码。Telegram 不读这个标记。
- Deferred 响应的可见范围在 defer 那一刻就定了，之后改不了，所以第 2 步的拒绝判断必须在 defer 之前。拒绝提示一律仅调用者可见，否则非管理员敲一下 `/pause` 就会在频道里留下一条公开的拒绝消息。
- 管理员判定目前是 `BotCommandService` 的私有逻辑（`index.ts:89,119-127`）。给它加一个公开的预检方法供边缘调用，不要在边缘里复制一份权限规则。`run()` 内部的检查保留。
- `model` 与 `effort` 不带参数时只是查看当前值，仍按公开处理，保持规则简单。

被忽略的用户只能使用目录里标了 `ignoredPassthrough` 的命令，其余命令在第 2 步被拒绝。这与 Telegram 边缘的规则一致（`telegram-ingestion/index.ts:151-154`）。

命令回复不经过 `ImHost` 与 `send`，这与 Telegram 一致（`telegram/updates.ts:43-74` 直接调用 API）。它们是确定性的 Bot 响应，不是模型输出。

### 需要改的 Telegram 假设

| 位置 | 问题 |
| --- | --- |
| `bot-commands/index.ts:119-127` | `admins` 是 `number[]`，要支持字符串 ID |
| `bot-commands/config.ts:26-33,47-50,242` | `/model`、`/effort` 写 `telegram.chats[...]`，ID 经 `Number()` |
| `src/adapters/local-monolith/config/reload-chat.ts:65-81,92,113-115` | `/ignoreme` 写 Telegram 路径，并拒绝大于 2^53 的用户 ID |
| `bot-commands/status.ts:31-42` | `daily_usage` 查询写死 `scope 'chat'` |
| `bot-commands/status.ts:108-120` | `listConversationContexts` 只查 Telegram 行（`src/context/store/queries.ts:28-31`），Discord 上会永远显示「尚未建立」 |
| `bot-commands/session.ts:52,81,129` | 回复文案里的 `/resume` 与「此消息」，以及缺少消息 ID 时的报错文案 |

## 发送

### 现状里的缺口

`resolveConversationPolicy` 声明的投递策略大部分没有被 `send` 管线读取：

- 文本上限只看 `config.agent.send_max_text_length`（`src/capabilities/send/deliver.ts:120-132`、`reply-check.ts:70-75`），`policy.delivery.maxTextLength` 没人读。
- 说明文字上限写死 1024（`deliver.ts:165-168`、`reply-check.ts:84-85`）。
- `send` 的 Schema 是模块常量，`text` 的 `maxLength` 写死 4096，`parse_mode` 与 `kind: 'sticker'` 对所有宿主都存在（`index.ts:28-42`）。
- 工具的 label 与描述写着 Telegram（`index.ts:107-108,146-147,258,279`、`support.ts:37,40,67-68,321`、`publish.ts:127,210`、`deliver.ts:212`）。
- `MediaTooLargeError` 的文案写着 Telegram。

Telegram 靠 API 返回错误兜底，所以一直没出问题。Discord 不能这样。

### 做法

- **有效文本上限**取 `min(send_max_text_length ?? 无穷, policy.delivery.maxTextLength)`，说明文字上限取 `policy.delivery.maxCaptionLength`。Telegram 的策略值是 4096 与 1024，与现状等价，行为不变。
- **提示里的上限**（`prompts.ts` 的 `textConstraintsText`）用有效上限，让模型在 Discord 上直接看到 2000。
- **按宿主生成 Schema**：Discord 的 `send` 与 `send_reply` 不含 `parse_mode`，也不提供 `kind: 'sticker'` 与 `sticker_ref`。Telegram 的 Schema 字节不变。
- **措辞**：工具 label、描述与结果文案里的宿主名走 `HostWording`，给 Discord 新增对应字段。Telegram 的字符串保持逐字节不变。
- 超限的发送按现有规则拒绝并写审计，不自动拆分。

### Discord 的 `ImDelivery`

- `compose`：文本原样返回，`markup` 恒为 `null`。带提及时是 `<@用户 id> 正文`。
- `deliver`：逐个 part 发送。`text` 是普通消息；`photo`、`photo_album`、`document` 是带附件的消息，说明文字放在 `content`。`sticker` 返回 `unsupported`。
- `crossConversationTargets`：`false`。
- `recordedByHost`：`false`。调用方照常镜像消息并收尾账本。
- 已发出的图片在 `ImDeliveredPhoto` 里给出 `fileRef` 与 `fileUniqueRef`，编码方式与入站图片一致，这样之后 `read_image` 读 Bot 自己发的图也走同一个下载器。

### 提及必须锁死

Discord 默认会解析正文里的所有提及，包括 `@everyone`。模型输出与它引用的不可信内容都可能带着这些记号。每一次发消息（包括命令回复）都必须带 `allowed_mentions`：

- 默认不解析任何提及。
- 只有 part 带 `ImMentionRequest` 时，把那一个用户 ID 放进允许列表。当前唯一的来源是长任务完成提及（`support.ts:272-281`）。
- 带回复引用的消息打开对被回复者的通知（`replied_user`）。Telegram 的回复天然会通知对方，这里保持一致。

这是安全不变量，要有测试钉住：任何出站请求都带 `allowed_mentions`，不含 `everyone` 与 `roles`，允许的用户只来自上面两条。

### 失败分类

把 REST 错误映射到 `ImDeliveryFailureReason`：

| 情况 | 分类 |
| --- | --- |
| 429 | `rate_limited`，带 `retryAfterSeconds` |
| 5xx | `transient`，`outcomeUnknown: true` |
| 其他 4xx | `permanent` |
| 网络错误 | `network`，`outcomeUnknown: true` |
| 中止 | `aborted`，`outcomeUnknown: true` |

`publish.ts:91-104` 只重试带明确延迟的 `rate_limited`。`@discordjs/rest` 默认会自己排队等待限流，这会让 429 浮不上来。实施时查它的限流选项，让限流以可识别的错误返回，由现有重试策略处理。

稳定的审计码用 `discord_<状态码>`、`discord_network` 这样的形式。

### Typing

`ImActivity` 的轮次逻辑可以照 Telegram 的实现（`telegram/host.ts:194-267`）：按 `conversationKey` 一轮，`until_stop` 接管 `until_delivery`，刷新间隔与上限取自策略。

## 媒体与成员资料

### 图片输入

`MediaDownloader` 的接口只有 `download(fileId, destination, signal)`（`src/capabilities/media/download.ts:9-11`），拿不到 chat、消息或原始 JSON。Discord 的附件 URL 带签名且会过期，重新取消息才能拿到新 URL。

做法：

- 入库时把 `fileId` 编码成 `<channel id>:<message id>:<attachment id>`。`fileUniqueId` 用带宿主前缀的附件 ID。`rawJson` 存附件对象。
- 下载器解析 `fileId`，经 REST 重新取那条消息，从中找到附件的当前 URL 再下载。
- 下载只允许 Discord 的 CDN 域名，禁止重定向，沿用 20 MB 上限与流式复核。
- 重新取消息需要 Bot 有 Read Message History 权限，写进用户文档与 `doctor` 的提示。

其余管线不用改：`image-input.ts` 与 `original-file.ts` 按 `mediaSource` 分派，`download` 分支取 `downloaders[hostKind]`。图片管线只接受 jpeg、png、webp、svg，GIF 会被拒绝，这是现有行为。

Admin 的 Invocation 媒体读取器（`src/ingress/admin/invocation-media.ts:132-141,381`）目前只用一个下载器，不看 `host_kind`。要改成按宿主分派。

### 成员资料

实现 `ImMemberProfiles`（`src/platform/im-host/profiles.ts`）：

- ref 格式是 `uid:<Snowflake>`，与 profile 的 `memberToken` 一致，按 `BigInt` 解析。Telegram 的实现要求安全整数（`telegram/profiles.ts:62-70`），不能照抄。
- `src/platform/prompts/3-capabilities.md` 是各宿主共用的提示，里面按宿主列举了成员 token 的写法（Telegram 与 room）。要补上 Discord，或者改成不列举宿主的说法。任何改动都会改变 Telegram 的 system prompt 字节，实施时确认这是否触及被钉住的测试。
- 授权沿用「该成员在本 Chat 出现过」的查询。
- 数据来自 guild 成员接口，guild ID 取自状态表。昵称、用户名、是否 Bot、加入时间可以给出。头像走 CDN，沿用 10 MB 上限。
- `bio`、`title`、`languageCode` 为 `null`。`standing` 在 Phase 1 为 `null`。
- `HostWording.memberProfileNote` 写明 Discord 能给出的字段。

## 插件、群聊记忆与 Memo Pad

### 挂载声明

`hosts` 列表加上 `'discord'`：`alarm/index.ts:11`、`dictionary/index.ts:18`、`dictionary/injection.ts:164`、`image/index.ts:21`、`web-fetch/index.ts:9`、`web-search/index.ts:18`，以及七个搜索 provider。

`hosts` 管的是能力、长任务、Skill 与注入器。Admin 路由不受它管，core 直接 import 插件的 admin 模块。

### alarm

- 工具的 ID 参数本来就是字符串，Snowflake 能通过（`alarm.ts:16,212-222`）。
- 目标校验依赖 `visibleSenders` 与 `callerUserId`，所以需要[快照](#快照)一节里的 sender 投影分支。
- 回执投递经 `deliveryBlockReason`（`src/store/delivery-target.ts:51-85`），它走 `resolveChatConfig`，需要 Discord 分支。
- 模型可见文案里的 Telegram：`alarm.ts:59,72`、`skills/alarms/SKILL.md:10`。
- Admin 视图（`alarm/admin.ts`）：chat 过滤只认 Telegram，返回项不带 `host_kind`，`telegram_chat_id` 被标成非空。

### dictionary

群级词条的 `chat_id` 存的是宿主原生的 chat id，表里没有宿主列（`migrations/034_dictionary.sql`、`src/store/schema/admin.ts:147-174`）。两个宿主的 ID 在数值上不会相撞，但靠数值范围区分宿主正是本仓库禁止的做法。

改动：

1. **迁移**（需要重建表）：`dictionary_entries` 加 `host_kind`。全局词条为 NULL，现有群级词条回填 `'telegram'`。CHECK 改成「全局时两列都为空，群级时两列都非空」，两个索引改成带 `host_kind`。
2. `DictionaryDraft`、`DictionaryEntryRecord`、`DictionaryListFilter`、`DictionaryToolScope` 加 `hostKind`。
3. `dictionaryChatIdScope`（`store.ts:59-81`）接收宿主，只在 Telegram 下沿 `chat_migrations` 查别名。读写与归属检查都带上 `host_kind`。
4. 工具与注入器把当前会话的 `hostKind` 传下去（`index.ts:33-39`、`injection.ts:193`）。
5. Admin：ID 正则放宽，请求体与查询带宿主，chat 选项返回 `host_kind`，设置路由按宿主写配置（现在写死 `['telegram','chats',…]`）。

`tools.ts:120` 那句「正数 chat ID 是私聊」是过期注释，实际判断用的是 `chats.type`。顺手改掉注释。

### image、web-fetch、web-search

- 除挂载声明外没有宿主依赖。
- 图片的每 Chat 开关：`config` 型宿主只跟随全局开关（`src/image/bridge/index.ts:67-92`），Discord 自动如此。
- 图片的执行资格读 `servedHosts` 与就绪状态，见[运行时装配点](#运行时装配点)。

### 群聊记忆

读取工具现在是三个（`src/context/group-memory/tools/`）：

| 工具 | 可用范围 |
| --- | --- |
| `search_group_memory` | 只在开启了 `group_memory` 的 Chat |
| `read_group_messages` | 每个 Chat 都有，读原始消息 |
| `search_member_messages` | 每个 Chat 都有，读某个成员的原始消息 |

后两个不依赖群聊记忆开关，所以 Discord 的每个 Chat 从第一天起就会用到它们，不是开了群聊记忆才相关。

配合连续序号后，`read_group_messages` 的契约不用改：ID 参数是 number，宽度限制按 ID 差计算（`tools/recall.ts:119`），对密集序号都成立。

改动：

- 启用开关读 `chats[].group_memory`，经 `resolveChatConfig` 与 `storedChatsForConfig`，需要 Discord 分支。
- `search_member_messages` 按成员 token 找发送者：`tools/member.ts:131-152` 的原生 ID 分支用 `telegramHostScope` 限定在 Telegram，Discord 的成员会一个都找不到。改成按当前会话的宿主限定。token 的解析走 profile 的 `parseMemberToken`，见[执行特征](#执行特征srcplatformhost-profilets)。
- 两个原始消息工具会给窗口内的图片签发 `img_` 引用（`tools/shared.ts`）。这意味着很久以前的 Discord 图片也会被读取，正好由「重新取消息拿新 URL」的下载器覆盖；原消息已被删除时下载失败，按现有的失败路径处理。
- 模型可见文案里的 Telegram：`consolidate.ts:34,38`、`tools/recall.ts:38`、`index.ts:8` 的注释。走 `HostWording`，Telegram 的字节不变。
- Admin（`src/ingress/admin/group-memory.ts`）多处 `telegramHostScope` 与 `telegramIdentity`。
- 面板的开关写入路径写死 Telegram（`src/ingress/admin/chats.ts` 的 `updateChatGroupMemory`）。

整理任务的门控是宿主就绪、全局 sleep、暂停与忙碌状态，不读原始片段，Discord 自动适用。

### Memo Pad 与循环闹钟

- Memo Pad 全程按内部 `chats.id` 读写。`memoChatRemoved`（`tools/shared.ts:25-40`）走 `resolveChatConfig`，需要 Discord 分支，否则每次写入都会被判成 Chat 已移除。
- 循环闹钟的存储层宿主中立。Admin 的目标列表（`recurring-alarms/targets.ts:41-64`）只收 Telegram 与 Playground，要加 Discord。

## Admin Panel

### 宿主前缀

现状：没有共用的群聊标签组件，`title ?? id` 的写法散在约 25 处。多数接口的返回里没有 `host_kind`。

做法：

- 后端：凡是带群聊标题的返回都带上 `host_kind`。
- 前端：抽一个共用的群聊标签组件，统一渲染 `[宿主] 标题`，所有站点改用它。筛选下拉框（`components/business/query-form.tsx` 的 `ChatFilter`）与 Review 导出同样处理。
- 前缀文字不进 locale 断言。E2E 不得依赖可见文字。

需要带上 `host_kind` 的接口（目前没有的）：`/contexts`、`/messages`、`/overview` 的暂停列表、`/chats`、`/memories`、`/memories/chats`、`/group-memories` 及其 progress 与 runs、`/alarms`、`/dictionary/chats`。已经有的：`/invocations`、`/decision-gate/decisions`、`/recurring-alarms` 及其 targets。

### 只认两个宿主的地方

| 位置 | 问题 |
| --- | --- |
| `src/ingress/admin/audit/invocations.ts:168-172` | 非 Telegram 一律填 `room_id`，Discord 会被显示成房间 |
| `apps/admin-next/src/stores/review.ts:96` | 未知宿主被当成 Telegram |
| `apps/admin-next/src/lib/api/invocations.ts:9`、`lib/review-export.ts:44,78,363` | 类型与标签只有两个取值 |
| `src/ingress/admin/recurring-alarms/targets.ts:41-64` | 只有 Telegram 与 Playground 两个分支 |
| `src/ingress/admin/chat-ref.ts:8-10` | `configuredTelegramChat` 写死宿主 |

### 审计列表纳入 Discord

这些查询目前用 `telegramHostScope`、`telegramHostSql` 或字面量限定在 Telegram：`audit/conversations.ts`、`audit/messages.ts`、`audit/overview.ts`、`audit/invocation-search.ts`、`decision-gate/decisions.ts`、`group-memory.ts`、`memory.ts`、`prompts/running.ts`、`recurring-alarms/views.ts`、`plugins/alarm/admin.ts`、`plugins/dictionary/admin.ts`。

规则：

- 冻结面不动：`telegram_chat_id`、`telegram_message_id`、`room_seq`、`telegram_sends[]` 这些字段名保持原样，Telegram 行照旧填写。已发布的 `surowan-utils` 依赖它们。
- Discord 行用新增的宿主中立字段表达，例如 `host_kind` 加字符串形式的宿主 chat id，以及消息的 `message_no`。需要对照原消息时可以附上 Snowflake。
- `?chat=` 过滤保持按宿主原生 ID，新增 `?host=` 参数并默认 `telegram`，这样现有客户端不受影响。
- 所有 ID 在 HTTP 与前端都是字符串。不要对 ID 调用 `Number()` 或 `parseInt`。

### 连接状态与警告

- 新警告码在 warning card 里逐码渲染，四个 locale 都加文案。
- Overview 的连接状态卡片目前只显示 Telegram，加上 Discord。

### 连接页与 Chat 管理

用户已确认纳入 Phase 1。放在最后一个 PR，在此之前 Discord 靠手改 `config.jsonc` 配置，token 用环境变量或面板 keychain 页的条目。

- 新增 `/discord` 页，放在导航里 Telegram 那一组旁边。Chat 管理可以并入现有的 `/chats` 页并按宿主区分，也可以单独成页，实施时按界面复杂度决定。
- 以 `src/ingress/admin/telegram.ts` 为模板，提供读取状态、写入或清除 token、修改 Bucket 时间的端点。
- Chat 的增删改与各子路由（`participation`、`group-memory`、`mcp`）目前都按 Telegram 的 number ID 写 `['telegram','chats',…]`，需要带上宿主并换成字符串 ID。`participation` 子路由对 Discord 接受 `at_only` 而不是 `ask_only`。
- 删除 Chat 的数据清理（`deleteTelegramChatData`，`src/ingress/admin/chats.ts:218-280`）写死了 Telegram，需要 Discord 的版本。
- 每个新写端点同步三处：`agent-doc/admin-panel.md` 的写端点白名单、`packages/admin-surface/` 的 `EndpointSpec`、`test/admin/` 的 vitest 覆盖。
- 新路由文件同步 `apps/admin-next/e2e/01-routes.e2e.ts` 的路由表，否则完整性检查会失败。

## doctor 与运维

- `src/doctor.ts`：加 Discord 探针。配置了 token 时取自身信息与应用信息，检查 Message Content intent 是否开启，并提示 Interactions Endpoint URL 应留空。输出加上 Discord 的状态与 Bot ID。没配置时跳过。
- `doctor` 里按 `HOST_KINDS` 逐个做工具注册表容量检查（`:248-252`），Discord 需要一个可用的 host，没有连接时用 `unwiredImHost`。
- `test/helpers.ts` 的 `FixtureConfig` 把 `telegram` 标成必填，需要能写出只含 Discord 的配置。
- `scripts/seed-dev-data.ts` 视需要加 Discord 的示例。

## 数据库迁移

| 迁移 | 内容 |
| --- | --- |
| Discord 消息编号 | 新建状态表与映射表，见[消息编号](#消息编号) |
| dictionary 归属 | 重建 `dictionary_entries`，加 `host_kind`，见[dictionary](#dictionary) |

编号取实施时的下一个空号。命名必须匹配 `^\d{3}_[a-z0-9_]+\.sql$`。重建表的迁移用 `-- @rebuild-tables` 标记，实施前读一遍 `src/store/database.ts` 里它的约定。两条迁移都同步 `src/store/schema/` 与 `agent-doc/data-layer.md`。

`budgetScope` 新增了取值，检查 `daily_usage.scope` 有没有 CHECK，有的话再加一条迁移。

## 测试

按 AGENTS.md 的规则：先写测试再写实现，优先用真实组件端到端驱动，Provider 与外部服务用替身，断言落在审计状态而不只是返回文本。时间要么全部从当前时钟推导，要么全部是固定值。

### 边界测试

- `test/im/host-literals.test.ts`：`LITERAL_PATTERN` 与 `HOSTS_DECLARATION` 加 `discord`，白名单加 `adapters/local-monolith/discord/` 与 `ingress/discord-ingestion/`。
- `test/config/host-projection-boundary.test.ts`：三个正则扩到 `discord`（包括 `services.discord`、`assembly.discord`），白名单同上。
- 仿 `test/im/transport-imports.test.ts` 新增一条，限制 Discord SDK 的 import 只出现在自己的边界目录。
- 白名单条目指向的路径必须存在，所以先建目录再加条目。

不扩正则的话，`'discord'` 字面量与 `config.discord` 读取在任何地方都能通过现有测试。

### 行为测试

至少覆盖这些契约，每条都断言落库与审计：

- **主链路**：假 Gateway 事件经 `DiscordIngestion`、Bucket、Invocation（faux provider）、`send`，断言 REST 请求、`messages` 行的序号、映射行、`host_sends`、`tool_calls`。模板见 `test/runtime/host.test.ts:24-117`。
- **编号**：入站与出站交错时序号连续不重复；回声被丢弃；重放幂等；embed 更新不产生修订；真实编辑产生修订；未知消息的编辑不触发 Bucket。
- **回复**：两个方向的映射；引用未知消息时不报错。
- **Bucket**：窗口、上限、延长都读 `discord.*`，与 Telegram 的设置互不影响。
- **`at_only`**：只有 @Bot 开桶且新桶为 0 秒；不带 ping 的回复不开桶；其他消息只入库。`ask_only` 在 Telegram 上的行为不变。
- **白名单**：未配置的 channel、DM、Thread 不入库。
- **命令**：interaction 经 `BotCommandService` 改变状态，回复走 interaction 回调；管理员判定用字符串 ID；`/help` 不列出 `ask` 与 `allowlist`；`/cut_topic` 的截断点正确；每个命令的回复按目录标记公开或仅调用者可见；权限拒绝、白名单外与被忽略用户的拒绝提示都仅调用者可见，且不执行命令。
- **发送**：超过 2000 被拒并写审计；Telegram 仍按用户设置；Discord 的 Schema 没有 `parse_mode` 与贴纸；每个出站请求都带锁死的 `allowed_mentions`。
- **媒体**：图片附件经重新取消息后下载；过期 URL 不影响读取；非 CDN 地址被拒。
- **宿主隔离**：两个宿主上数值相同的 chat id 不共享 dictionary 词条、参与规则与配置。
- **插件与记忆**：闹钟在 Discord 上创建、到期、带提及投递；`read_group_messages` 在连续序号上读取；`search_member_messages` 用 `uid:<Snowflake>` 找到 Discord 成员，且找不到另一个宿主上数值相同的发送者；群聊记忆的整理与搜索；Memo Pad 写入不被判成 Chat 已移除。
- **配置**：字符串 ID 无损往返；Discord 段拒绝 `ask_only`，Telegram 段拒绝 `at_only`；只配 Discord 能启动；两段都没有 token 且面板关闭时拒绝启动。
- **警告**：字数上限警告只在约定条件下出现；连接错误的两个警告码。
- **热重载**（模板见 `test/telegram/connection-fixtures.ts` 与用它的测试）：
  - 保存 token 后不重启就连上；清空 token 后停用且不报警告；换 token 后旧实例先停、新实例再连。
  - token 值不变时不重连；坏的 SecretRef 让状态变成 `config_error`，但应用本身成功。
  - 连续两次应用时后一次生效，前一次的重试被中止。
  - 停止流程只作废 Discord 的 Bucket 与 Invocation，Telegram 与 Playground 的队列不变；没开始投递的回执回到 `pending`，实例恢复后投递。
  - 切换与重试期间调度器不为 Discord 启动工作；进程关闭不作废已存的工作。
  - 热增 Chat 后下一条消息即被接收；热删 Chat 停掉它的运行与长任务，数据保留；面板删除才清数据。
  - Bucket 时间修改只影响之后新开的 Bucket。
  - 每个字段的生命周期与文档矩阵一致。
- **既有契约**：`test/im/pinned-surface.test.ts` 的 Telegram 字节不变；`test/im/raw-fragments.test.ts`、`test/im/strict-host-kind.test.ts`、`test/playground/host-profile.test.ts`、`test/config/projection.test.ts` 补上 Discord。

顺手修掉两处过期注释：`test/im/strict-host-kind.test.ts:4` 与 `test/im/fixtures.ts:2-4` 还在说 `host_kind` 有 CHECK。

### 收尾验证

- 受影响的测试、`pnpm run check`、`pnpm run lint`，以及完整的 `pnpm test`。
- 面板改动：`pnpm run admin:build` 与 `pnpm run admin:test:e2e`。
- 配置 Schema 与文档改动：`pnpm run docs:build` 与 `pnpm run docs:verify`（`DOCS_BASE_PATH=/` 与 `/surowan/` 各一遍），构建后 `git status --porcelain` 为空。在 Git Bash 下 `DOCS_BASE_PATH=/` 会被改写，用 PowerShell 或加 `MSYS_NO_PATHCONV=1`。
- 新测试文件在 `agent-doc/verification.md` 登记命令与契约。
- 真实环境验收需要人工在一个 Discord server 里走一遍，测试替身覆盖不了 Gateway 与权限。

## 文档

- `AGENTS.md`：项目定位、目录结构、架构概览里的宿主列表与不变量。
- `agent-doc/architecture.md`、`configuration.md`、`data-layer.md`、`operations.md`、`admin-panel.md`、`verification.md`。
- `agent-doc/telegram-agent-flow.md`：补 Discord 的入库与发送差异，或另起一篇并在 README 登记。
- `apps/docs/`：新增 Discord 配置页，`zh` 与 `en` 都要有，并登记 `_meta.json`。页里的 JSONC 片段会被合并进示例配置并校验。`scripts/docs/config-fields/defaults.ts` 的默认值表是手写的，补 Discord。
- 用户手册变了之后重新烘焙产品知识（`surowan-dev-bake-product-knowledge`）。
- 落地后按 write-devlog 流程写开发日志，并把本文移入 `archived/`。

## 实施顺序

这项工作横跨十几个模块，建议拆成几个可以独立合并的 PR。每个 PR 结束时测试、类型检查与 lint 全绿。

1. **骨架**：`HOST_KINDS`、profile、policy、配置段与字符串 ID、projection 与各穷举 switch 的分支、边界测试。此时 Discord 可配置但没有连接，`unwiredImHost` 兜底。配置类型放宽是这一步的主要工作量。
2. **收发主链路**：编号迁移、transport 与连接管理器（含 token 热替换与停止流程）、ingestion、`ImDelivery`、按宿主的 Bot 身份、快照写入器、`send` 的策略上限与按宿主 Schema、typing。其余字段的热更新白名单也在这一步落地，面板页面留到第 6 步。
3. **参与与命令**：`at_only`、slash command、命令目录的宿主范围、配置写入接口带宿主。
4. **媒体与成员资料**：下载器、图片发送、`ImMemberProfiles`。
5. **插件与记忆**：挂载声明、alarm、dictionary 迁移、群聊记忆、Memo Pad、循环闹钟。
6. **面板与运维**：宿主前缀、审计列表、警告、Discord 的 token 页与 Chat 管理、`doctor`、文档。

第 1 步之后各步对 Telegram 的行为都应当是零变化，靠 `pinned-surface` 与既有测试守住。

## 未经确认的推断

讨论中提出的决策点都已得到用户的明确答复，见[已确认](#已确认)，目前没有待用户拍板的项。

各章节里的实现做法（表结构、改动点、测试清单等）是 AI 的设计，用户没有逐条审核。

### 入场闸门之后接入时的参考

Decisions 入场闸门不进 Phase 1 是用户在了解下面的情况后决定的。它被排除是出于范围，不是因为难。核对源码的结论：

- **引擎可以原样复用。** `src/orchestration/decision-gate/` 按 `hostKind` 取设置（`hostIntakeSettings(...).decision_gate` 与 `resolveChatConfig`），查询只碰 `messages`、`buckets` 与修订，没有宿主限定。回复关联用 `message_no = reply_to_message_id`（`query.ts` 的 `REPLY_JOIN`），配合连续序号成立。直接触发的旁路走 `rawFragmentReader(hostKind)`，Phase 1 本来就要实现。
- **配置位置绑在 Telegram 段。** 行为字段与连接字段（`model`、`base_url`、`api_key`、`timeout_ms`）都在 `telegram.decision_gate` 下。校验（`semantics-decision-gate.ts`）用 `chat.id < 0` 与 `chat.id > 0` 区分群与私聊，`validate.ts` 按名字列出 `telegram.decision_gate.api_key`。建议 Discord 段有自己完整的一份 `decision_gate`，API key 引用同一个 keychain 条目。
- **面板与 doctor 写死 Telegram 路径。** `src/ingress/admin/decision-gate/index.ts` 写 `['telegram','decision_gate']` 与 `['telegram','chats',index,'decision_gate']`，决策列表的 chat 过滤只认 Telegram，`src/doctor-decisions.ts` 只读 Telegram 段。
- **阈值没有在 Discord 上校准过。** 默认阈值 0.57 来自对 Telegram 生产数据的离线评估，`request.ts` 的注释要求渲染规则不得漂移。Discord 的正文归一化、消息类型与社区习惯都不同，要先以 `shadow` 模式积累数据再决定阈值。这一条需要 Discord 先跑起来，是它适合放在 Phase 1 之后的主要理由。
- 闸门用的 Bot 名字与用户名同样受[Bot 身份是单例](#bot-身份是单例)影响。
- `at_only` 的 Chat 用不到闸门：只有直接触发才开桶，而直接触发本来就绕过闸门。

无论是否接入闸门，Discord 边缘生成的 `replySnapshotJson` 都要与现有读者兼容：`request.ts` 与 Context 渲染读的是 `sender` 与 `content` 两个字符串字段。

## 调研时核对过的外部事实

来源是 Discord 官方开发者文档，2026-12-04 查询：

- Message Content intent 管控 `content`、`embeds`、`attachments`、`components`、`poll`。没有它时，Bot 自己发的消息、DM、@Bot 的消息、开着 ping 回复 Bot 普通消息的消息仍然带正文。
- 消息正文上限 2000 字符，文档没有说明计数单位。
- 单条消息最多 10 个附件。
- 附件 CDN URL 带 `ex`、`is`、`hm` 签名参数，会过期；重新取消息得到的 URL 是有效的。
- Interaction 必须在 3 秒内给出初始响应，token 15 分钟内有效。
- 普通消息默认解析 `users`、`roles`、`everyone` 三类提及；`allowed_mentions` 可以收窄。
- Typing 指示持续 10 秒。

没有核对、实施时需要查的：`MESSAGE_UPDATE` 载荷是否总是完整消息对象、Bot 上传文件的大小上限、`@discordjs/rest` 的限流选项名、应用信息里表示 intent 状态的标志位。
