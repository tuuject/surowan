# Discord 宿主

Discord 是第三个 `HostKind`（与 `telegram`、`playground` 并列）：Bot 待在一个 server 的文字频道里，一个频道对应一个 Chat。宿主边界、特征表与新增 Host 的固定清单见 [architecture.md](architecture.md#新增一个-host-的固定清单)；Telegram 的入库与 Agent 流程见 [telegram-agent-flow.md](telegram-agent-flow.md)；配置字段与生命周期矩阵见 [configuration.md](configuration.md#discord-段)；部署与排障见 [operations.md](operations.md#discord-停用)；用户面文档在 [Discord 配置](../apps/docs/content/zh/docs/configuration/discord.md) 与 [Discord 命令](../apps/docs/content/zh/docs/developer/discord-commands.md)。本页只写 Discord 与 Telegram **不同**的地方；没提到的行为（Bucket、Invocation、Context、`send` 管线、群聊记忆、预算与睡眠）与 Telegram 共用同一套实现。判断当前行为以源码为准。

## 范围

第一版做：Gateway 长连接收消息、REST 发消息，文本、回复、编辑修订、图片输入、图片与文件发送、typing，配置长度 Bucket 与 `participation`（含 `at_only`），slash 命令，五个内置插件（alarm、dictionary、image、web-fetch、web-search）、群聊记忆、Memo Pad、循环闹钟、MCP 与 sleep，面板的 Discord 页与 Chat 管理，`doctor` 探针。

第一版不做：子区（Thread）、论坛帖子与私信；Discord 贴纸的收发与视觉索引；离线补偿（Discord 不重放历史，边缘没有追赶路径）；消息删除事件；`proactive_reply` 与入场闸门（`decision_gate`）；`/ask` 与 `/allowlist`；Embed、组件、投票与反应；Invocation 重放（profile 的 `replay: false`，面板返回 `replay_host_unsupported`）。

## 代码地图

| 位置 | 职责 |
| --- | --- |
| `src/adapters/local-monolith/discord/` | 宿主 adapter：`transport.ts`（REST 与 Gateway 两个窄接缝与唯一的真实 SDK 装配 `createDiscordLink`）、`transport-gateway.ts`、`index.ts`（连接管理器）、`connection-*.ts`（连接、停止、token、就绪）、`host.ts`（`ImHost`/`ImDelivery`）、`interactions.ts`（slash 命令应答）、`command-registry.ts`、`media.ts`、`profiles.ts`、`channels.ts`（频道目录）、`failures.ts`（失败分类）、`payloads.ts`（外部载荷的校验）、`probe.ts`（doctor 探针） |
| `src/ingress/discord-ingestion/` | 入库边缘：`index.ts`（`DiscordIngestion`）、`messages.ts`（归一化）、`payload.ts`（Gateway 载荷校验）、`chat.ts`、`commands.ts` 与 `interaction.ts`（命令边缘） |
| `src/store/discord-numbering.ts` | 每 Chat 连续消息序号的分配器与映射读写（迁移 `072`） |
| `src/platform/` | `host-profile.ts` 的 `DISCORD_PROFILE`、`im-host/policy.ts` 的 Discord 策略与上限常量、`discord-fragment.ts`（raw fragment 契约与 reader）、`discord-media-ref.ts`、`host-prompts.ts` 与 `prompts/discord-variant.ts`（提示分层） |
| `src/doctor/discord.ts` | doctor 的 Discord 半边 |

依赖：`@discordjs/rest`、`@discordjs/ws`、`discord-api-types`（精简组合，不用整包 discord.js）。SDK 只允许出现在 `adapters/local-monolith/discord/` 与 `ingress/discord-ingestion/`，由 `test/im/discord-sdk-imports.test.ts` 钉住；`'discord'` 字面量与 `config.discord` 读取同样只许出现在这两个目录、特征表与配置投影层（`test/im/host-literals.test.ts`、`test/config/host-projection-boundary.test.ts`）。

## 连接生命周期

`DiscordConnectionManager`（`discord/index.ts`）是进程里唯一持有 Gateway 会话的地方；组合根只对它调用 `start`、`applyToken` 与 `shutdown`。每条规则都对齐 Telegram 的连接管理器：

- **应用不等连接**：配置应用把解析后的 token（`serve-run.ts` 的 `discordConfig.prepare` 解析，`publish` 交给管理器）交出去就返回，连接失败是连接状态而不是应用失败。取不到 token 值（坏的 SecretRef）发布 `config_error`（`token_unreadable`）并停掉现有实例，应用照常成功。
- **按解析后的值判等**：新 token 与运行中实例的相同则什么都不做，所以换 SecretRef 写法值不变不重连，被引用的 keychain 条目轮换会重连。最新的请求赢：新请求到来时中止上一个请求还在等的东西（退避中的重试），请求经串行队列执行，相同的待处理请求去重。
- **切换期间不开工**：从开始应用到连接结果落定（包括重试期间），`DiscordReadiness` 保持关闭，调度器不为 Discord 启动任何工作（`isHostReady` 的 Discord 分支）；Discord 的排队 Invocation、到期回执保持原样，不跳过也不执行。启动只等第一次尝试落定，之后的重试在后台进行。
- **状态来源**：首次连接由管理器退避重试（指数，上限 60 秒，遵从 429 的 `Retry-After`）；连上之后的断线、重连与 resume 由 SDK 自己做，`connection-connect.ts` 只把 SDK 事件映射成状态（就绪与恢复 → `connected`，断开 → `network_error`）。会话的 Gateway intents 恰是 `GUILDS | GUILD_MESSAGES | MESSAGE_CONTENT`，只开一个分片。
- **配置错误不重试**：REST 401 与关闭码 4004 是 `unauthorized`，4014（特权 intent 未开启）是 `intent_missing`，4010–4013（分片、API 版本、intent 位）是 `gateway_refused`，这些都发布 `config_error` 并停掉实例，等用户改配置；在面板重新保存同一个 token（显式保存）会让管理器用同一 token 新开一次连接。
- **停用是运行状态**：清空 token 或删掉整段即停用，状态 `disabled`、不发警告，之后在面板保存 token 就重新连上，不需要重启进程。`disabled` 与 `config_error` 发布状态时保留上一个 Bot 身份给面板显示，启动阶段的 `network_error` 不带旧身份（否则调度器会以为宿主就绪）。
- **没有 `conflict`**：Discord 允许同一个 token 开多个 Gateway 会话，两个进程都会收到事件，不会报错。单实例锁只保护同一个 `data_dir`，另一份配置起的第二个实例发现不了。这是写进用户文档的注意事项，没有检测手段。
- **停止一个实例**（`connection-stop.ts`）：token 被替换、清空、变得不可读或会话以配置类关闭码结束时，先关闭 Gateway、停掉 typing，再在一个事务里让 Discord 会话下收集中与排队中的 Bucket 过期、中止排队中的 Invocation，中断运行中的 Invocation（原因 `discord_stopped`，最多等 10 秒），把确实没开始投递的长任务回执退回 `pending`（闹钟不会因换 token 而丢），记录一条带各项数量的停止日志。范围只限 Discord 的会话，用宿主限定的查询（`store/host-stop.ts`），不碰 Telegram 与 Playground。**进程关闭不走这套流程**，只停连接，重启后按崩溃恢复继续。
- **Bot 身份是单例**：`DiscordInstanceHolder` 是 adapter 读取的唯一槽位，停止时为空；`DiscordConnectionIdentity` 每次读在线实例的身份（无实例时是占位身份，换 token 即改名）。自身消息的判定在入库时用当前 Bot 的用户 ID，历史里旧 Bot 发的消息靠已存的 `sent_by_bot` 标记识别。连接成功后每次都把 slash 命令清单**整体注册一次**（`command-registry.ts` 取自命令目录，批量覆盖应用命令），目录里删掉的命令随之消失。
- **频道目录**：`DiscordChannelDirectory` 记下 Gateway 会话里 `GUILD_CREATE` 与 `CHANNEL_*` 报告的频道（guild、名称、类型），把已配置频道的 guild 写进编号状态、名称写进 `chats.title`；入库问它「这个频道是什么类型」，因为消息本身不带。新 `READY` 清空目录，`RESUMED` 保留；它只更新已存在的 Chat 行，从不凭 guild 列表建 Chat。

## 消息编号

Snowflake 的高 42 位是毫秒时间戳，相邻两条可以差几百万，而 core 里多处默认 `message_no` 是小而密的整数（例如 `read_group_messages` 的区间宽度限制）。所以 Discord 边缘为每个 Chat 自己分配从 1 起连续的 `message_no`，另存 Snowflake 映射：表 `discord_chat_state`（计数器与 guild）与 `discord_message_numbers`（`(chat_id, message_no)` ↔ `(chat_id, discord_message_id)`），迁移 `072`，结构见 [data-layer.md](data-layer.md#discord-消息编号迁移-072)。分配只经 `store/discord-numbering.ts`，在调用方的事务里一条 `UPDATE … RETURNING` 取号：同一条消息在 Gateway resume 重放时保持原号、不耗计数器；入站与出站共用同一个计数器，号码不复用，消息写入回滚时一并归还；Bot 自己的回声消息在**分配号码之前**丢弃，由发送路径在稍后记录自己的号码。Reply 的两个方向都经映射解析，引用未知消息时不报错（`replyToMessageNo` 为空，快照仍保留作者与内容）。`/cut_topic` 没有消息号，切口取「此刻频道已分配的最新号」（`latestDiscordMessageNo`）。

## 入库边缘

一条消息在一个同步事务里处理（`DiscordIngestion.#ingest`）：`parseGatewayMessage` 校验载荷（形状不对的事件被忽略并写脱敏日志，不拖累连接）→ 按 `resolveChatConfig` 看频道是否已配置 → 问频道目录确认它是文字频道（类型 0）或公告频道（类型 5），**子区、论坛帖子、语音频道与未知类型一律不入库** → 丢掉 Bot 自己的回声 → 只收普通消息（类型 0）与回复（类型 19），加入、置顶、加成、子区通知等系统消息不是对话 → 分配号码、记下 guild → 归一化成 `InboundMessage` 交给 `InboundIntake`。私信因没有配置而天然不入库。

- **Bot 与 webhook**：Discord 自己说谁是 Bot（`author.bot`），webhook 一律算 Bot，用户名不作判断依据；快照头给这类发送者加 `bot` 记号（profile 的 `botSenderMarker`）。`process_bot_messages` 为 `false` 时它们被丢弃且不耗号码，为 `true` 时入库但不能创建 Bucket。
- **忽略名单**：被 `ignored_user_ids` 忽略的成员，普通消息与编辑丢弃，只有 @ Bot 的消息放行（计划已确认）；`/help`、`/ignoreme`、`/unignoreme` 经命令边缘放行。
- **正文归一化**：`<@id>` 按消息自带的 `mentions` 写成 `@名字`（不在列表里的保持原样），自定义表情写成 `:名字:`，贴纸只在正文里留 `[sticker: 名字]`，频道与角色提及原样保留；回复快照只留被回复消息的发送者与前 500 字符（`replySnapshotJson` 的 `message_id`、`sender`、`content`，与既有读者兼容）。
- **编辑**：`MESSAGE_UPDATE` 在 Discord 里也用于链接预览解析等非编辑事件，所以只有「完整消息对象且 `edited_timestamp` 更新」才算编辑，产生一条新 revision；Embed 更新不产生修订，同一次编辑重放不重复，未知消息的编辑不触发 Bucket；编辑不带 cue。
- **图片**：只有 JPEG、PNG、WebP 且不超过 20 MiB 的附件成为 media 行，其余附件只留在 raw fragment 里、模型看不到。media 行保存的不是带签名的 CDN 地址（它会过期），而是消息坐标 `<频道>:<消息>:<附件>`（`discord-media-ref.ts`）与 `discord:<附件>` 唯一 ID。
- **raw fragment**：每个 revision 存一份 `DiscordFragment`（`platform/discord-fragment.ts`：作者、正文、mentions、回复、附件、`edited_timestamp`），已存 revision 的 cue 与可检索正文由 `RAW_FRAGMENT_READERS.discord` 读出；cue 只有 `mentionsBot`（`mentions` 里有 Bot 的用户 ID）与 `repliesToBot`，没有 `asksBot`。

## 参与闸门与 at_only

`at_only` 照搬 `ask_only`（新桶 0 秒、不留注意力窗口），触发条件换成 @Bot。实现上 `platform/participation.ts` 把原先的 `askOnly` 布尔换成 `ParticipationRule.explicitTrigger: 'ask' | 'mention' | null`（`compileParticipation` 按各自段的开关编译，Telegram 的 `ask_only` 得 `'ask'`，Discord 的 `at_only` 得 `'mention'`），intake 与启动追赶都改读这个触发类型：只有 `TriggerKind` 恰好等于它的消息才能创建或加入 Bucket，时段、注意力窗口与关键词不再适用。「@Bot」就是 cue 的 `mentionsBot`，所以开着 ping 的回复算（Discord 把被回复者放进 `mentions`），不带 ping 的回复、`@everyone` 与角色提及不算。其余消息照常入库并进群聊记忆。`/status` 对应显示 `参与模式：仅 @Bot 唤起`。

## Bot 命令

控制命令走 slash command（`INTERACTION_CREATE`），目录 `BOT_COMMAND_CATALOG` 是 Telegram 菜单、Discord 注册清单、`/help` 与权限门共用的唯一列表：每个条目有 `hosts`（该宿主是否提供）、`tier`（`anyone`/`member`/`admin`）与 `visibility`（`public`/`caller`，只被能限定回复可见范围的宿主读取）。Discord 提供 `/help`、`/pause`、`/resume`、`/status`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`、`/whoami`、`/ignoreme`、`/unignoreme`，没有 `/ask` 与 `/allowlist`；管理员只认 `discord.admins` 的用户 ID（字符串比较），不看服务器角色。命令只在服务器频道里注册（`contexts: [0]`、`integration_types: [0]`），`/model` 与 `/effort` 带一个可选的字符串选项 `value`。

- **可见范围**：`pause`、`resume`、`cut_topic`、`rebuild_context`、`model`、`effort` 公开，`help`、`status`、`whoami`、`ignoreme`、`unignoreme` 仅调用者可见；命令被拒绝（权限不足、频道不在白名单、调用者被忽略）时拒绝提示一律仅调用者可见，且不执行。
- **先判后应答**（`ingress/discord-ingestion/commands.ts` 的 `screen`/`admit` 与 `adapters/…/interactions.ts`）：Discord 要求 3 秒内给出初始响应，而延迟响应一旦创建，可见范围就定了，所以边缘在应答前先 `screen`（只读，询问 `BotCommandService.refusal` 并加上边缘才知道的两条规则：频道是否已配置、成员是否选择了忽略），再以延迟响应确认（公开或 ephemeral 按目录），确认被接受之后才 `admit`（再问一遍当前配置，通过才记下 Chat 行与 guild）并运行命令，最后编辑那条延迟响应成结果。确认只在连接的有序事件队列里做，命令本身在队列外按 Chat 串行执行；停止连接会等已确认的命令跑完。公开命令在确认之后被二次准入拒绝或执行失败时，**删除那条公开响应并以 ephemeral 追加消息私下回复调用者**，删不掉时频道里只留 `命令未能执行。`。
- **回复是确定性的**：不经 `send` 工具与 `ImDelivery`，不进模型与聊天历史；所有命令应答带零解析的 `allowed_mentions`（`DiscordCommandMentions`，类型上没有地方放用户或被回复者）。超过 2000 字符的回复按字符边界截断（`fitReply`）。
- **配置写入**：`/model`、`/effort`、`/ignoreme`、`/unignoreme` 经 `BotCommandConfigWriter` 写 `discord.chats[…]`（目标是宿主加条目 ID，ID 以字符串写回）。因为回复整个频道可见，写入失败只回 `配置未能应用，详情已记入运维日志。`，路径等细节只进运维日志（`CommandConfigFailure`），成功回执里同时应用的其它修改也只报条数（profile 的 `commandWording.configReplies: 'counted'`）。命令措辞由 `commandWording`（`accountId`、`cutPoint`）按宿主给出。

## 发送与投递

`send` 管线（`send`、`send_reply` 与全部审计）原样复用，宿主差异只在策略与 `ImDelivery`：

- **策略**（`resolveConversationPolicy` 的 Discord 分支）：回复内联、提及用实体、相册可用；文本与说明文字上限都是 2000（`DISCORD_MAX_TEXT_LENGTH`/`DISCORD_MAX_CAPTION_LENGTH`，按 UTF-16 单元计，比码点更严所以安全）；`agent.send_max_text_length` 保持 4096 为上限，生效值取它与平台上限的较小者并写进给模型的提示，超过的消息被拒绝并审计 `send_text_too_long`。Telegram 仍按用户设置的值。`parse_mode` 不存在，正文原样发送；`send` 的 Schema 按宿主给（`profile.sendSurface: 'plain'`），没有 `parse_mode` 与贴纸。
- **提及锁死**：每个出站请求都带 `allowed_mentions`，类型上 `parse` 恒为空数组，所以正文里的 `@everyone`、`@here`、角色与用户提及都不会被解析；只有请求明确列出的用户 ID 与（回复时）被回复者会被通知，`message_reference.fail_if_not_exists` 为 `false`（被回复的消息没了仍然发出）。假 REST 对任何缺锁请求直接抛错，所以 `test/discord/` 下所有测试都隐含检查它。
- **上传限制**：一条消息最多 10 个附件（`DISCORD_MAX_ATTACHMENTS`），单个文件最多 20 MiB（`DISCORD_MAX_UPLOAD_BYTES`，是所有服务器共有的保底值，Bot 无法知道服务器的实际档位），整个请求（文件加 JSON 与 multipart 外壳，按 `DISCORD_REQUEST_BASE_OVERHEAD_BYTES` 与每文件 2 KiB 保守估算）最多 25 MiB；一次投递只接受一个部分，超限在请求发出前被拒绝（`discord_upload_too_large`、`discord_request_too_large`、`discord_too_many_attachments`）。贴纸部分以 `send_unsupported` 拒绝。`kind: "file"` 的原图永远不压缩，超限就是上面这些错误；`kind: "image"` 的生成图则先被压缩到这些限额内再校验：`policy.ts` 的 `photoBudget` 给每个文件 `DISCORD_MAX_UPLOAD_BYTES`，相册再按整个请求 `DISCORD_MAX_REQUEST_BYTES`（含基础信封与每文件信封）等分成每张的字节额度，超额图片用 `fitImage` 缩成 JPEG，有真实透明度的缩成 WebP（附件原样保存，所以保留 alpha），文件名与 MIME 改成新格式；相册的 `validateDiscordPart` 看的就是压缩之后真正会上传的字节，所以只有压不进去的图片才会被拒（`photo_*` 错误码，见 [telegram-agent-flow.md](telegram-agent-flow.md#send-tool)）。单条 `send` 里 host 的这类拒绝（`discord_upload_too_large`、`discord_request_too_large`、`discord_too_many_attachments`）在 `prepareSend` 里、`claimSend` 之前做出，与 `photo_*` 同形：只写 `tool_calls` 错误行，不写 `host_sends`、不增加 `sends_used`、不占号码。Discord 上照片与文件共用同一个字节限额，所以 `photo_*` 的字节类拒绝不会再建议 `kind:file`（`fileBudget` 量过原图放不下就不建议）。
- **号码与记录**：成功的出站消息由宿主分配号码（`recordedByHost: false`：落库由发送路径做），回执与出站记录保留 Discord 报的毫秒时间戳（同一秒内的回复不会排在父消息之前），发送结果措辞取 `deliveryRecord: 'sequence'` 的中性写法 `message_id=N`。发出的图片以与入站相同的坐标记录，之后可经同一个下载器读回。
- **失败分类**（`failures.ts`，只读 SDK 的错误类与关闭码，不解析文案）：429 带整秒重试，重试成功入账；5xx 与网络错误是结果未知；其余 4xx 是拒绝，稳定审计码 `discord_<状态码>` 并带 Discord 原因；没有连接是 `discord_unavailable`（发送在等待 429 时遇到换 token 或停止，醒来后不再经旧 REST 客户端发出）。
- **typing**：`activity.kind: 'typing'`，每 8 秒刷新一次（Discord 的 typing 持续 10 秒），单轮上限 50 秒；停止实例时清掉。

## 媒体与成员资料

- **读图**（`discord/media.ts`）：下载器按消息坐标**重新取一次那条消息**拿到有效的 CDN 地址（所以 Bot 需要 Read Message History），只请求 `https` 且主机在 `cdn.discordapp.com`/`media.discordapp.net` 内、无凭据无自定义端口的地址，`redirect: 'error'`，下载大小上限 20 MiB（`readBoundedBody` 是各宿主共用的有界读取，错误信息按平台命名）；Bot 令牌从不发给 CDN。过期的旧 URL 不影响读取。
- **成员资料**（`discord/profiles.ts`，`read_member_profile`）：`uid:<Snowflake>` 按 guild 成员接口读服务器昵称、用户名、是否 Bot 与加入时间；没有 bio、头衔、standing 与语言（为 `null`），头像作为附加图片返回。webhook 与应用发送者没有成员行，不能被指名。`profile.parseMemberToken` 的上限是 int64，不能照抄 Telegram 的 `2^53 − 1`。

## 插件、记忆与预算

- 五个内置插件在各自的 `hosts: [...]` 挂载声明里加了 `discord`（Alarm 的 `target_user_id` 必须是可见的 Discord 用户，应用与 webhook 账号不是 Alarm 能指名的人；辞典词条按宿主隔离，迁移 `073`，见 [dictionary.md](dictionary.md#作用域和信任边界)）；`hiddenSkills: ['sticker-search']`，贴纸能力不注册。
- 群聊记忆、Memo Pad 与循环闹钟按 Chat 工作，Discord 频道与 Telegram 群没有差别；`read_group_messages` 在频道连续序号上读区间，`search_member_messages` 的成员 token 是 `uid:<Snowflake>`，找不到另一个宿主上数值相同的发送者。Memo Pad 对已配置频道的写入按内部 Chat ID 落库，不被判成 Chat 已移除。
- 预算：`budgetScope: 'discord'`，`daily_usage.scope` 是无 CHECK 的自由文本，所以不需要迁移；Discord 与 Telegram、Playground 各自单独求和、互不消耗。`budgetBypass: true`，闹钟回执不受预算拦截。

## 提示词分层与快照

共享提示层（核心协议、能力说明、产品知识索引）是围绕 Telegram 写的，Telegram 与 Playground 逐字节读原文。Discord 通过 `platform/host-prompts.ts` 的 `VARIANTS` 与 `prompts/discord-variant.ts` 列出**精确的替换句**（每个 `find` 必须在共享文本里恰好出现一次，否则报错而不是静默不生效），涵盖核心协议、能力说明、System Skill 文档（`alarms`、`image-generation`、`image-inspection`、`user-manual`）与产品知识索引后面追加的 `## On Discord` 备注；Skill 索引里的一行描述与文档保持同一措辞。共享层变了而 Discord 的替换没跟着变，由 `test/prompts/host-variants.test.ts`、`test/prompts/host-skills.test.ts` 抓住。历史快照用自己的格式 `plasticwan.invocation-snapshot.discord.v1` 与 `<untrusted_discord_history>` 标签，不改 Telegram 的冻结快照键与文案。

## 运维与面板

- Discord 停用、Gateway 部署注意事项、特权 intent、Interactions Endpoint URL、`doctor` 探针与排障见 [operations.md](operations.md#discord-停用)。
- 面板的 Discord 页（`/api/discord`）、按宿主的 Chat 管理与 Bot 管理员白名单（`/api/admins?host=discord` 写 `discord.admins`）、审计列表、警告（`discord_network_error`、`discord_config_error`、`discord_send_max_text_length`）与前端的 `[Discord]` 前缀见 [admin-panel.md](admin-panel.md#api)。
- 测试清单与真实环境验收项见 [verification.md](verification.md)（`test/discord/` 与「真实 Discord 验收」）。

## 已知限制

第一版有意保留、尚未处理的差异：

- Bot 发出的相册只把第一张图记成 media 行，`read_image` 只能读回第一张。
- `senders` 行按宿主与用户 ID 共用，Discord 的显示名取最近一次发言所在服务器的昵称，所以历史快照头里的名字可能是该成员在另一个服务器里的昵称（成员资料的兜底已改用账号级名字）。
- 面板的「提示词」页只管 Telegram 群的提示词，Discord 频道没有按频道的提示词入口。
- Telegram 也有的几处既有行为原样保留：被新请求取代的停止流程之后的回执恢复、全局模型切换时固定模型继承的 effort、某个分片结果未知时父级 `send` 审计的措辞。
