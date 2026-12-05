# Surowan - 20261205 Discord Host Phase 1

## 背景

Surowan 原来只有两个 `HostKind`：`telegram` 与 `playground`。用户希望 Bot 也能待在 Discord 服务器的文字频道里监听发言、回应、使用 bot command，Bucket 时间设置与 Telegram 一致。2026-12-04 与用户讨论后写成实施计划 `agent-doc/design/archived/20261204 Discord Host Phase 1 实施计划.md`（本次落地后归档），其中「已确认」一节的 29 条决定由用户逐条确认，例如：一个 guild channel 对应一个 Chat；边缘为每个 Chat 分配连续序号作为 `message_no`，Snowflake 另存映射；Discord 没有 `/ask`，对应开关叫 `at_only`；配置里的 Discord ID 只收字符串；Discord 的每日预算独立记账；只与调用者有关的命令用 ephemeral 回复，拒绝提示一律仅调用者可见；Thread、DM、贴纸、离线补偿、`proactive_reply` 与入场闸门不进 Phase 1。

宿主边界此前已由 20261117 多 IM Host 铺路打好：身份与存储宿主中立、Host 特征表、配置投影、中立 intake 与边界测试。本次在其上补齐第三个 Host，约束是 Telegram 与 Playground 的行为、system prompt、工具 Schema、快照与审计输出逐字节不变（`test/im/pinned-surface.test.ts` 守住），宿主差异只出现在 Discord 自己的边界目录与配置投影层。

实施按计划拆成 9 个阶段，每阶段由一个 Claude Sonnet 5.5 worker 在同一 worktree 里顺序实现，完成后由 pi worker 用 open-code-review（ocr）对该阶段的提交做一轮审查并逐条核实，核实属实的意见再由 Sonnet worker 修复（修复提交不再复审）；文档阶段只有 Markdown，由协调会话人工审读。

## 主要变更

### 1. Host 骨架与配置（`d95a8d99`、`145a5352`）

- `HOST_KINDS` 加 `'discord'`，`src/platform/host-profile.ts` 的 `DISCORD_PROFILE` 逐项给值：独立的 `budgetScope: 'discord'`、自己的快照格式 `plasticwan.invocation-snapshot.discord.v1`、按 int64 上限解析的 `uid:<Snowflake>` 成员 token、`hiddenSkills: ['sticker-search']`、`deliveryRecord: 'sequence'`；会话策略的文本与说明上限都是 2000。
- 可选的 `discord` 配置段：Discord 自己的 `participation` Schema（有 `at_only`、没有 `ask_only`，Telegram Schema 反过来拒绝 `at_only`），所有 ID 是 `^[1-9][0-9]{16,19}$` 的十进制字符串并校验 int64 上限；共享配置类型放宽为 Telegram | Discord 联合，投影函数按宿主重载，`plaintextSecrets` 覆盖 `discord.token`。
- 边界测试 `test/im/host-literals.test.ts`、`test/config/host-projection-boundary.test.ts` 扩到 `discord`。

### 2. 编号、transport 与连接生命周期（`10c9230d`..`f868582d`）

- 迁移 `072_discord_message_numbers.sql`：`discord_chat_state`（每 Chat 一行的 `next_message_no` 计数器与 guild id）与 `discord_message_numbers`（Snowflake ↔ 连续序号），都是 `STRICT`、随 Chat 级联删除；分配器 `src/store/discord-numbering.ts` 在调用方事务里 `UPDATE … RETURNING`，按 Snowflake 幂等。用计数器而不是 `MAX + 1`，因为 Bot 自己发出的消息在稍后的另一个事务里落库。
- 精确锁定 `@discordjs/ws` 2.0.4、`@discordjs/rest` 2.6.3、`discord-api-types` 0.38.62，包在可注入的 `DiscordTransport`（REST）与 `DiscordGateway`（事件源）之后；REST 客户端 `retries: 0`、`rejectOnRateLimit`，让 5xx 不被静默重发、429 浮到现有重试策略。新增 `test/im/discord-sdk-imports.test.ts` 把 SDK import 限制在两个边界目录。
- `DiscordConnectionManager` 对齐 Telegram 连接管理器的 11 条规则（应用不等连接、坏 SecretRef 不让应用失败、按解析值判等、最新配置赢、切换期间就绪闸门关闭、启动只等第一次尝试、指数退避上限 60 秒、4004/4014 等配置错误不重试、清空即停用、保留旧身份、token 进脱敏名单）；按宿主限定的停止流程抽到 `src/store/host-stop.ts`，Telegram 的停止流程改为薄包装。
- 热重载：Discord 各字段的生命周期进 `diff-merge.ts`/`diff.ts`，Chat 增删、MCP 切换与全局模型切换的 thinking level 重置改为按宿主处理；启动守卫改为「面板关闭且两个 IM 都停用才拒绝启动」。

### 3. 入库、发送与主链路（`273c802e`、`9c883b99`）

- `src/ingress/discord-ingestion/`：一事务处理一条 Gateway 事件，丢弃 DM、未配置频道、自身回声与（未开 `process_bot_messages` 时的）其他 Bot，再分配序号；正文把 `<@id>` 换成 `@显示名`、自定义表情换成 `:name:`、贴纸只留文本占位；图片附件存成 `fileId = <channel>:<message>:<attachment>` 的 media 行，不存带签名的 CDN URL；只有 `edited_timestamp` 更新的完整载荷才算编辑。
- 快照写入器按 `intake === 'bucket'` 选宿主并显式写入各自的格式；Discord 用户名用 `^[a-z0-9_.]{2,32}$` 判定。Bot 身份改为按宿主解析（`src/platform/per-host.ts`）。
- Discord `ImHost`：每个出站请求带锁死的 `allowed_mentions`（`parse: []`，只放行完成提醒的那一个用户，回复时通知被回复者），REST 错误映射为 `rate_limited` / `transient` / `permanent` / `network` / `aborted`，typing 复用从 Telegram 抽出的 `createActivityRounds`。`send` 的有效上限取 `min(send_max_text_length, 宿主上限)`，Discord 的 Schema 没有 `parse_mode` 与贴纸，Telegram 与 Playground 的发送面用摘要钉住。

### 4. `at_only` 与 slash 命令（`af3c0aa4`..`b6069861`）

- `ParticipationRule.askOnly` 换成 `explicitTrigger: 'ask' | 'mention' | null`，Telegram 的 `ask_only` 行为不变，@Bot 不记成 `asksBot`。
- 命令目录条目带 `hosts` 与 `visibility`；`BotCommandService.refusal()` 作为公开预检；Discord 命令在 defer 之前完成拒绝判断，拒绝只回 ephemeral；配置写入接口带宿主，Discord 写 `['discord','chats',…]` 且保持字符串 ID；`/cut_topic` 取当前已分配的最大序号。

### 5. 媒体与成员资料（`79de572c`..`ed8a4375`）

- Discord 下载器按 `fileId` 重新取消息拿新的签名 URL，只允许 https 的 Discord CDN、禁止重定向，沿用 20 MB 上限与流式复核；Admin 的媒体读取改为按 `host_kind` 分派。
- 图片、相册、文件各是一条 Discord 消息、占一个序号；单文件 20 MiB、单条 10 个附件、整个请求 25 MiB 在调用 REST 之前拒绝。
- `ImMemberProfiles` 走 guild 成员接口；共用 prompt 层的宿主措辞经 `src/platform/host-prompts.ts` 生成，Telegram 与 Playground 的 prompt 字节不变。

### 6. 插件、群聊记忆与 Memo Pad（`d17e0dfd`..`29e05245`）

- 全部内置插件挂到 Discord；迁移 `073_dictionary_host.sql` 重建 `dictionary_entries`，加 `host_kind`（全局词条为 NULL、存量群级词条回填 `'telegram'`），辞典的读写、工具与注入器都带宿主。
- `search_member_messages` 按当前会话的宿主限定成员；群聊记忆、Memo Pad 与循环闹钟目标都有 Discord 分支。

### 7. Admin API、警告与 doctor（`6f451da2`..`0c8db87a`）

- 带群聊标题的接口都返回 `host_kind`，`?chat=` 在新增的 `?host=`（默认 `telegram`）下解析；冻结字段 `telegram_chat_id`、`telegram_message_id`、`room_seq`、`telegram_sends[]` 的名字与 Telegram 取值不变，Discord 行用 `host_chat_id`、`message_no`、`discord_message_id` 等中立字段。
- `/api/discord` 与 `PUT /api/discord/bucket-timing` 与 Telegram 共用 `src/ingress/admin/host-connection.ts`；Chat 增删改与各子路由带宿主；新增 standing 警告 `discord_send_max_text_length`；`doctor` 的 Discord 探针检查身份、Message Content intent 与 Interactions Endpoint URL。

### 8. Admin Panel 前端（`2ca7940a`..`de10cdf7`）

- 共用 `ChatLabel` 在约 25 处群聊名前加 `[Telegram]`/`[Discord]`/`[Playground]`；所有行按 `(host_kind, host_chat_id)` 做 key，ID 全程是字符串。
- 新增 `/discord` 页（连接状态与各配置错误的引导、Token 保存与清空、批次时间）；Discord 频道管理并入 `/chats` 的 Telegram | Discord 切换；四种语言的警告卡片与概览连接行。按 koi-design 规范实现，改前截图取自 `53381be2` 的 baseline worktree，交互流程由独立 QA subagent 录屏。

### 9. 审查修复

- 连接生命周期（`7d7e5462`）：放弃的 Gateway 启动与 SDK 自动恢复不会再用旧 token 连上；陈旧重试、迟到的致命关闭与同 token 快速路径不再覆盖新配置；删除整段 `discord` 能断开；command 型 SecretRef 的预期失败映射为 `token_unreadable`（同时修了 Telegram 的同一缺口）；关闭码 4010–4013 归为 `gateway_refused`；单 shard 运行；Gateway 与 REST 载荷在边界处用 TypeBox 校验。
- 入库与发送（`1f218a81`）：恢复 Telegram 未设置 `send_max_text_length` 时的原有行为（回归修复）；换 token 时栅栏住旧 REST 客户端；离线目标的回复只显示引用；拒绝陈旧编辑与重复创建；Discord 出站时间保留毫秒；只接收文字与公告频道，配置成 Thread ID 不生效。
- slash 命令（`da9da061`）：defer 之后重新校验实时准入，迟到的拒绝与执行失败改为删除占位后私下回复；ACK 与命令执行分开，慢命令不再拖住后续 interaction；Discord 命令回复不再暴露其他 Chat 的配置路径；恢复 Telegram 报错文案 `Invalid Telegram user ID` 的大小写（回归修复）。
- 媒体与插件（`58ae440f`、`424124e1`）：成员资料兜底不显示其他服务器的昵称；整个请求 25 MiB 上限与 `send_reply` 预检；被删除的附件不再让整批图片输入失败；Discord prompt 的 Bot 判定与剧透规则；共享下载 helper 的短写入与清理顺序。
- Admin API（`76afbef8`、`3dddf04d`）：`surowan-utils invocation list --host`、keychain 名 `__proto__`、悬空条目重存、MCP 工具拒绝数字形式的 ID；`src/ingress/admin/chat/` 与 `src/doctor/` 按「目录即子系统」归组。
- 前端（`c048e870`..`859dbe22`）：连接处于 `config_error` 时显式保存同一个 token 会强制重连一次（Telegram 走同一 handler）；列表筛选按 `(host, id)` 消歧；辞典切换范围不再显示上一个范围的行；侧栏 Discord 分组新增「频道」入口。

### 10. 文档（`88ff169c`..`e04dc1f1` 等）

`AGENTS.md`、新的 `agent-doc/discord-host.md` 与各主题文档、用户手册 zh/en 的 Discord 配置页与 Discord 命令页、配置生命周期矩阵，并重新烘焙产品知识索引。烘焙后的共享产品知识提到 Discord，因此 Telegram 的 system prompt 字节随之变化（这是手册更新的正常结果，钉住的测试比对的是同一常量，没有改动）；上线后各会话的下一次运行会因 prompt hash 变化重建 Context。

## 验证

各阶段的 worker 在提交前各自跑过受影响测试、`pnpm run check`、`pnpm run lint`、`git diff --check` 与完整 `pnpm test`；前端阶段另跑 `admin:build` 与 `admin:test:e2e`，文档阶段另跑两种 base 的 `docs:build`/`docs:verify`。rebase 到 `4212e896` 之后，在 Windows 上整体重跑一遍（Markdown 收尾提交 `6cf7f9d1` 之前）：

```bash
pnpm install --frozen-lockfile                    # 退出码 0，Lockfile is up to date
git diff --check origin/develop HEAD              # 无输出
pnpm run lint                                     # 退出码 0
pnpm run check                                    # 退出码 0
pnpm test                                         # 610 个文件：607 通过、2 失败、1 跳过；3371 个测试：3353 通过、9 失败、9 跳过
# 9 个失败全是 test/admin/live-invocations.test.ts（6）与 live-invocations-lifecycle.test.ts（3）的
# "Hook timed out in 10000ms"，没有断言失败；同一批失败在干净的 53381be2 上同样出现（Windows 临时目录清理超时）
pnpm run admin:build                              # 退出码 0
pnpm run admin:test:e2e                           # 49 passed
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify          # 154 页、两种语言、39 张截图全部通过（PowerShell 下设置变量）
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify  # 同上
git status --porcelain                            # 构建后无输出
```

审查：每个实现阶段用 open-code-review 跑一轮（R1–R6b，模型先后是 pi 的 `magpie/auto/gpt-6.2-sol` 与 `magpie/group/deepseek-v4.1-flash`），逐条核实后由修复提交处理；R2a 与 R2b 因 provider 503/429 中断过，用 `--resume` 补完同一轮，覆盖率均为 100%。文档阶段只有 Markdown，ocr 不支持，由协调会话人工审读（zh/en 结构对齐，回复文案逐条在源码里核对），修正了一处不实描述（`f65516e4`）。

面板截图与录屏在仓库外：`C:\Users\tcdw\AppData\Local\Temp\surowan-discord-ui\`（`before\`、`after-fix\`、`compare-fix\`、`recordings-fix\`），由 `apps/admin-next/docs-screenshots/discord-qa.mjs` 与 `discord-flows.mjs` 对 mock 后端生成；改前截图来自 `53381be2` 的 detached worktree。独立 QA subagent 走查了全部流程。

未执行（需要真实 Discord 应用与服务器，清单见 `agent-doc/verification.md` 的「真实 Discord 验收」）：Gateway 握手、resume 与关闭码在真实应用上的表现；`doctor` 对真实应用的探测；interaction 的 3 秒时限与「删除占位后 ephemeral follow-up」的私下回复路径；恰好 20 MiB 的上传与 25 MiB 的请求上限；guild 成员载荷里的 `user.bot`；用 Read Message History 重新取附件；同一 Token 开两个实例。

## 提交

```txt
d95a8d99 Add Discord host skeleton: host kind, profile, config section
145a5352 Test the Discord host skeleton and register it in agent-doc
10c9230d Add Discord message numbering tables and allocator
417fdc50 Add the Discord transport and connection lifecycle
a0cc0fce Wire the Discord connection into the runtime and hot reload
f868582d Fix Discord skeleton review findings
273c802e Add Discord ingestion, delivery and per-host send surface
9c883b99 Test the Discord main chain, ingestion, send surface and snapshot
af3c0aa4 Replace askOnly with an explicit trigger kind and compile at_only
08e96613 Gate bot commands by host and write chat config per host
d2273d94 Add Discord slash commands
b6069861 Answer a Discord command privately when screening fails
7d7e5462 Fix Discord connection lifecycle review findings
1f218a81 Fix Discord ingestion and delivery review findings
da9da061 Fix Discord slash command review findings
79de572c Name the platform in media size errors and share the bounded download
74385cf5 Add Discord media and member profiles
ed8a4375 Word the shared prompt layers per host for Discord
d17e0dfd Scope dictionary entries by host and mount the dictionary on Discord
f22f2f71 Mount alarm, image and web plugins on Discord
29e05245 Give group memory, the Memo Pad and recurring alarms a Discord path
58ae440f Fix Discord media review findings
424124e1 Fix Discord plugin review findings
6f451da2 Scope Admin audit lists and chat management by host
9f0ad8ba Add the Discord connection page to the Admin API
829114f6 Warn about the Discord text limit and probe Discord in doctor
df4a2e94 Document the Discord admin surface
e303f080 Read host configuration for warnings through the projection
752fb8be Describe the Discord standing warnings in the Admin Panel doc
0c8db87a Read a Telegram chat id in the alarm list as it always was
2ca7940a Add Discord admin screenshot scenarios
9477a8fd Name the host of every chat and add the Discord pages to the Admin Panel
d4482aff Add Discord rows to the mock backend and the Discord flow recorder
0c5550a0 Fix the QA findings on the Discord Admin Panel pages
de10cdf7 Add the QA flows for the Discord Admin Panel pages
76afbef8 Fix Discord admin API review findings
3dddf04d Group the admin chat and doctor modules into directories
c048e870 Reconnect a stopped IM connection on an explicit token save
0ff9d691 Fix Discord Admin Panel review findings
0cde3e06 Fix the Discord admin screenshot tooling
859dbe22 Describe the Discord Admin Panel review fixes in agent-doc
88ff169c Document the Discord host in the user manual and config reference
e652ed7a Rebake product knowledge for Discord and word the manual skill for it
74133b5f Document Discord in AGENTS.md and agent-doc
88a279e3 Mention Discord in the README
e04dc1f1 Fix the Discord page's retry advice and panel labels
f65516e4 Correct how Discord channels are added in the panel docs
57ee57df Archive the Discord host Phase 1 plan
6cf7f9d1 List the known Discord Phase 1 limitations
```
