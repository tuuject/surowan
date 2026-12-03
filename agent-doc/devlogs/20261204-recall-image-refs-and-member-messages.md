# Surowan - 20261204 回忆原文带图片引用、按成员回忆与续做前回忆引导

## 背景

事故报告 `agent-doc/investigations/2026-11-28-image-cap-and-cross-day-recall.md` 的 A2、A3 与 A4。A1（生图上限只计未完成任务）已在 `20261128-image-cap-outstanding-only.md` 落地。

事故第二天，Bot 想续做前一天的改图请求，连续失败了三次：

1. 动手前没有回忆，只凭保留上下文里一句「承诺补图」就提交了没有参考图的生图。
2. 第一次回忆时，摘要关键词只命中了「承诺补图」那个事件；前一个「提供参考图并反复调整」的事件措辞不同，没有命中，模型读完命中的那段就停了。
3. 第二次回忆把文字设定全部找回来了，但 `read_group_messages` 对图片只输出类型标记，拿不到 `img_` 引用，`image_generate` 无从引用参考图。

另外，Bot 在前一天多次说「记下了」，但一次 Memo Pad 都没写。

由用户确认的决定：

- `read_group_messages` 与新工具 `search_member_messages` 在所有 Chat 暴露，与 `group_memory.enabled` 解耦；只有依赖摘要的 `search_group_memory` 仍受开关控制。
- 按成员查询时，`ignored_user_ids` 里的成员一律拒查；`/cut_topic` 不过滤，与现有原文回放一致（cutoff 只管 Agent Context，不删除记录）。

由协调者决定、实施时沿用的取舍：

- 图片窗口跟随 `agent.context.ref_ttl_hours`，不新增配置。
- Bot 自己发出的图片也签发引用。
- 单次调用最多签发 20 个引用。
- 新工具作为原语直接暴露，关键词按 OR 匹配，支持 Chat 本地日期范围。

先列出可能的失败方式：

1. 回忆返回的 `img_` 无法解析：旧引用被复用，但它的来源消息已被 GC，`source_seq < head_seq`。
2. 跨 Chat 签发引用，或读到他 Chat 的消息。
3. 一次宽区间回放写入大量 `context_refs`。
4. 成员 token 越界或属于其他 Host，导致内部错误或跨 Host 解析。
5. 关键词里的 LIKE 通配符没有转义，或者两侧大小写折叠规则不一致。
6. 成员查询在 Invocation 热路径上扫描整个 Chat，或者把该成员的全部消息拿出来排序。
7. 回忆正文或显示名闭合 `<untrusted_*>` 信封，伪造可信内容。
8. 被忽略的成员能被按成员查出来。

## 主要变更

### 1. 媒体引用的签发与续期

`ContextRefStore.mediaRef`（`src/context/refs.ts`）以前遇到未过期的旧引用就直接返回，`source_seq` 不推进，也不续期。旧批次被 GC 后，这个 token 就再也解析不了，这正是失败方式 1。现在复用旧引用时 token 不变，但 `source_seq` 取新旧两者的较大值，`expires_at` 至少续到「现在 + TTL」。token 不变，前缀缓存就不受影响。注入路径用的也是同一个函数。

`CapabilityRefResolver` 新增 `registerMediaRef(mediaId)`。它与 `search_stickers` 签发 `stk_` 的先例一样，挂在 `newestWrittenSeq(header)` 上，也就是发起这次工具调用的 assistant 行。GC 只在 checkpoint（user 注入行）处切，tool call 与 tool result 落在同一段，所以引用的寿命恰好覆盖展示它的那条工具结果。

### 2. 回忆结果的渲染

`renderGroupTranscript`（`src/context/group-memory/messages.ts`）的消息头与注入 Context 的格式对齐，依次带上：

- 消息 id；
- Chat 本地时间，复用 `formatMessageTime`；
- `you` / `service` / `topic:` 标记；
- 发送者的成员 token，由 Host 特征表的 `memberToken` 渲染：Telegram 是 `uid:<id>`，房间是 `member:member_<n>`；
- 媒体：在窗口内且未超过上限的显示为 `[photo img_…]`，其余仍只显示类型标记。

两个回忆工具用 `escapeXml` 转义显示名、username 与正文（失败方式 7）。整理（consolidation）提示和面板「查看原文」没有信封，保持原文不转义，否则实体会被抄进摘要。

### 3. `search_member_messages`

实现位于 `src/context/group-memory/tools/member.ts`：

- **成员解析**：`hostExecutionProfile().parseMemberToken` 解析成员 token，越界即判为不是有效 token。Telegram uid 不得超过安全整数范围，房间号不得超过 SQLite 有符号 64 位上限，与两个资料读取器的口径一致。解析结果再按当前 `hostKind` 查 `senders`；Telegram 一侧另经 `telegramHostScope` 限定 Host（失败方式 4）。
- **忽略名单**：`ignored_user_ids` 是 Chat 级配置，名单上的成员直接拒查，并说明原因（失败方式 8）。
- **关键词**：最多 5 个，任一命中即可。按字面子串匹配，`%`、`_`、`\` 都转义，值一律绑定。大小写只折叠 ASCII A–Z，JS 侧与 SQLite 的 `lower()` 规则一致，同大小写的非 ASCII 关键词一定能命中（失败方式 5）。
- **日期**：`since`/`until` 是 Chat 本地日期，闭区间，经 `localDayWindow` 换算成 UTC 边界。
- **排序与上限**：最新在前，默认 20 条、最多 50 条，另受 20000 字符预算约束。

迁移 `071_member_message_index.sql` 新增索引 `message_revisions(sender_id, message_id)`。查询用 `CROSS JOIN` 固定连接顺序：先走发送者索引，再按主键取 `messages`，结果按 `r.message_id DESC` 排序。这样索引本身就给出了顺序，`LIMIT` 可以提前停止，没有临时排序（失败方式 6）。`messages.id` 的分配顺序在 live 入库、catch-up 积压归并、Playground 与 Bot 发送记录这几条路径上都与本 Chat 的发送顺序一致；唯一的理论偏差是运行中 catch-up 把更旧的积压消息插在已入库的新消息之后，目前没有观察到。

### 4. 暴露范围与稳定段

- 工具暴露的入口是 `createGroupMemoryReadTools`（`src/context/group-memory/tools/index.ts`）。`read_group_messages` 与 `search_member_messages` 常驻，`search_group_memory` 仍按开关暴露。注册预检总是按三个工具计数。
- `search_member_messages` 加入了 `EXECUTE_PRIMITIVES`。
- 签发引用只针对当前 `internalChatId` 的消息；区间若指向其他 Chat，什么也读不到，也签不出引用（失败方式 2）。
- 单次调用最多签发 20 个引用，超出的图片只显示标记，并提示缩小范围（失败方式 3）。
- `3-capabilities.md` 原来的「Group memory」段改写为「Chat history」段，按事实描述三个工具。
- `AGENT_PROMPT_VERSION` 从 14 推进到 15。

`AGENTS.md` 的两条安全不变量随之补充：Chat 级回忆工具可以为本 Chat 窗口内的媒体在当前 Conversation Context 授权；群聊记忆与成员回忆工具只按 `internalChatId` 返回数据，且签发引用有单次上限。

### 5. 拆分 `tools/read.ts`

加入新工具后，`src/context/group-memory/tools/read.ts` 和两个测试文件超过了 pre-commit 的 5,000 token 上限。按职责搬移，代码原样移动：

- `index.ts`：工具入口。
- `shared.ts`：读取环境、图片授权、字符预算与提示文案。
- `recall.ts`：摘要搜索与区间回放。
- `member.ts`：成员回忆。

测试拆成 `tools-{search,search-timezone,read}.test.ts` 和 `member-messages-{query,tokens,exposure}.test.ts`，共享 setup 收进 `test/group-memory/fixtures.ts`。拆分前后 `test/group-memory` 都是 83 个测试。

### 6. 续做前回忆的引导（A4）

`3-capabilities.md` 新增 239 个英文词，约 376 tokens，分别接在 Memo Pad 段和 Chat history 段后面：

- **Memo Pad 段**：依赖之前的承诺、约定、设定或材料时，先写 Memo，再告诉用户会记住。Memo 里记下具体内容或参数、提出请求的成员 token，以及相关原始消息的 id。`img_` 会过期，不能当作长期凭据；之后要用 `read_group_messages` 在窗口内重新取得引用，超出窗口就请用户重发。没有真的写入成功，不得说「记下了」。
- **Chat history 段**：续做或引用之前的工作时，先找回原始讨论，不要凭残留片段动手。命中一个事件或消息后，要查看相邻的事件或消息。关键词没命中不等于没有记录。

memory Skill 补充了承诺前先写 Memo、该记什么，并说明 `image_generate` 只接受 `img_`、不接受 `pwblob://`。image-generation Skill 补充了续做前先找回原始请求与参考图。`AGENT_PROMPT_VERSION` 保持 15，与 A2+A3 一起发布。

稳定段变长以后，`test/context/hot-inject-long-lived-steering.test.ts` 的 31 次 faux 调用会在断言之前撞上默认 300k 的每日预算。这个测试验证的是上下文估算不随调用次数增长，与花费无关，所以把它 fixture 的 `daily_budget.max_tokens` 调到 1M，断言不变。

### 7. 媒体保留方式的核对

事故报告第 7 节的未验证项。Telegram 媒体行只存 `file_id`，每次使用都经 `MediaDownloader` 重新下载，写进 `paths.media_cache` 下的临时目录，用完即删，本地没有会过期的持久缓存。`messages`、`message_revisions` 与 `media` 都不随 `retention.online_days` 清理，所以 31 小时前的图片仍可取得。如果 Telegram 侧文件已经不可取，引用照样签发、照样能解析，但下游会以通用的媒体失败结束，不会假装成功。

## 测试

新增：

- `test/group-memory/recall-images.test.ts`：复现事故场景。一张 31 小时前发送、来源消息从未进入当前 Context 的图片，回放后得到可解析的 `img_`，经真实 `resolveMedia` 交给 `image_generate.input_image_refs` 被接受。另外覆盖：窗口外只显示标记；Bot 自己的图片也签发；20 个上限与超出提示；他 Chat 的区间什么也读不到；`context_refs` 的 `kind`/`media_id`/`source_seq`/`expires_at` 落盘断言。
- `test/group-memory/member-messages-query.test.ts`：只返回本 Chat 该成员的可见消息，且最新在前；关键词 OR 与字面通配符；Chat 时区跨日的日期区间；截断提示；信封转义；ASCII 大小写折叠（`Ärger` 命中、`ärger` 不命中、`needle` 命中 `NEEDLE`）；图片上限提示的措辞。
- `test/group-memory/member-messages-tokens.test.ts`：忽略名单拒查、房间 token 解析、uid 与房间号越界、其他 Host 的发送者行。
- `test/group-memory/member-messages-exposure.test.ts`：开关关闭时两个原文工具仍在；`EXPLAIN QUERY PLAN` 走 `message_revisions_sender_idx`，既没有 `SCAN m`，也没有 `USE TEMP B-TREE FOR ORDER BY`。
- `test/schema/migrations-member-message-index.test.ts`：从 070 升级。
- `test/context/store-refs.test.ts`：重新签发媒体引用时 token 不变，生命周期前移。

更新：`tools-read.test.ts`（信封转义；开关关闭时只剩两个原文工具）、`consolidate.test.ts`（整理提示保持原文），以及受工具列表、版本号与 room fixture 影响的既有测试。

## 验证

```bash
pnpm test test/group-memory                            # 拆分后 21 files, 83 passed（拆分前 17 files, 83 passed）
pnpm test test/group-memory test/agent test/alarm test/sleep.test.ts test/skills.test.ts   # 43 files, 160 passed
git diff --check                                       # 通过
pnpm run lint                                          # exit 0
pnpm run check                                         # exit 0（tsc、cli、admin-next、docs）
pnpm test                                              # 2755 tests: 2737 passed, 9 failed, 9 skipped（A4 之后、拆分之前）
DOCS_BASE_PATH=/ pnpm run docs:build && DOCS_BASE_PATH=/ pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && DOCS_BASE_PATH=/surowan/ pnpm run docs:verify
# 两遍都 Verified 148 pages / 538 HTTP 资源（PowerShell 下运行，避免 Git Bash 改写 /）；构建后工作区没有多出文件
```

完整 `pnpm test` 的 9 个失败都在 `test/admin/live-invocations.test.ts`（6 个）与 `test/admin/live-invocations-lifecycle.test.ts`（3 个），全是 `afterThisTest` 清理临时目录时的 `Hook timed out in 10000ms`。在未改动的基线上复跑 lifecycle 测试，同样 3 个失败，属于本机既有问题。拆分只是搬移代码，之后跑了上面两组受影响测试，没有再跑完整套件。

Open Code Review（workspace 模式，Markdown 不在审阅范围内）只做了一轮，审的是第一版实现。配置里的默认模型已在本机网关下线，这一轮按用户选择改用 `auto/gpt-6.1-sol`，用的是一次性的临时配置。共 4 条：

- high：回忆正文可闭合信封。
- medium：越界成员 id 触发内部错误（两条，分别指向两个 token 解析器）。
- medium：关键词大小写折叠前后不一致。

都已修正。协调者读 diff 时另外发现四处问题，同轮一起修正：

- 成员查询要对全部消息做临时排序；
- `AGENTS.md` 工具分层段的表述过时；
- 发送者解析没有按当前 Host 限定；
- 图片上限提示对成员工具用错了措辞。

修复轮之后没有再跑 OCR。

未运行：

- 部署实例上的真实验收：31 小时前的参考图经回忆交给 `read_image` 与 `image_generate`；Bot 自己发出的成品图；72 小时边界；Telegram 已删除文件或超过 20 MiB 时的错误文案；Playground 房间的本地资产图片。
- A4 引导的实际效果：模型是否先写 Memo 再承诺；跨日续做前是否先调用 `search_member_messages` 或 `read_group_messages`；关键词只命中后一个事件时，是否会去查同一天的其他事件。

## 提交

```txt
8aa03250 Recall chat images and member messages from raw history
e5afea05 Guide the agent to recall before resuming earlier work
```

两个提交已变基到 develop `40762410`（PR #153 加入 `end_invocation` 原语之后）。`AGENTS.md` 工具分层段和 `agent-doc/telegram-agent-flow.md` 原语清单两处冲突，都按「两边的原语都列出」合并；`EXECUTE_PRIMITIVES` 与 `agent-runtime/support.ts` 自动合并。develop 上的 `AGENT_PROMPT_VERSION` 仍是 14，本分支推进到 15。变基后重跑 `pnpm run check`、`pnpm run lint`（都通过）和完整 `pnpm test`：526 files、2760 tests，2743 passed、8 failed、9 skipped。8 个失败都是 `test/admin/live-invocations*.test.ts` 的 `Hook timed out in 10000ms`，没有断言失败。
