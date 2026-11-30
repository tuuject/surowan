# 案例 W1：消息分桶与调度节奏 —— 从「固定 15 秒窗口」到「轮末锚点 + 自适应窗口」的六代迭代

> 只读调查。时间一律换算为本地 +08:00（Nowledge Mem 里 `timestamp` 为 UTC 的会同时标出）。所有 hash 均为本次亲自在 `git log/show` 输出里看到的短 hash。
> 仓库 HEAD：`9cd9a729`（develop）。

## 一句话结论

Bucket 调度一共走到六代，但只有两次迭代能拿到**一手真实触发事件**：2026-08-18 的「话太多 / 每句话一个桶」和 2026-09-22 的「一句话被切两批、连回两条」。[已证实]（`ext-openai-ryuolc` msg0、`omp-01a012dd` msg28/117、`claude-code-acaea191` msg0）
中间最关键的一次模型重写（2026-08-19 固定节拍）有用户原话动机，但**没有留下任何真实群聊日志**；2026-09-14 的「轮末锚点」则完全由实施侧（AI agent）在分支内自行决定，动机只存在于 commit message 里，找不到用户观察到的事件。[已证实 / 无法还原]
另一个反直觉发现：08-18 那颗「消息数阈值」commit 上线后，用户当场判定「没有效果」，真正压住话痨的是一次 system prompt 重写。[已证实]

## 时间线

| 日期（+08:00） | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-16 | 初版：每 Conversation 固定 15 秒 Bucket，`deadline = 首条消息 + 15s`，不滑动；同 Conversation 最多 1 running Invocation；queued 超 3 个事务性合并 | 提交 | `6ee5a4e8` Implement Telegram agent bot；`omp-01a01a13` msg5 读出 `MAX_QUEUED_BEFORE_MERGE = 3` |
| 2026-08-18 10:44–10:58 | 真实群聊：低活跃群里塑料碗几乎逐条回（7 条 bot 消息 / 14 分钟） | 真实事件 | `ext-openai-ryuolc` msg0 粘贴的群聊原文 |
| 2026-08-18 10:59 | 用户原话：「塑料碗的话语感觉还是有点多。我会怀疑是不是这个群发言频率不高，导致每句话都会创建一个 bucket。」 | 用户思考 | `ext-openai-ryuolc` msg0（`timestamp` 02:59:25Z） |
| 2026-08-18 11:06 | `bucket_window_seconds` 变成全局可配置（1–300s） | 提交 | `49f4922a` Make bucket window configurable |
| 2026-08-18 11:18 | 用户原话：「我会考虑要不要把这个 bucket 的条件改成每 5 条消息才会触发……这个消息条数可以在配置文件改。」 | 用户思考 | `omp-01a012dd` msg28（`03:18:53Z`） |
| 2026-08-18 16:11 | 新增可选 `bucket_message_threshold`（1–100），达到消息数即提前关桶 | 提交 | `fd7bfff5` Add telegram.bucket_message_threshold… |
| 2026-08-18 14:43 | 用户原话：「我加上了，但是看起来没有效果，在 dev-data 里。」并贴出真实群聊 | 反馈 | `omp-01a012dd` msg117 |
| 2026-08-18 14:52 | 改为重写 `agent-prompt.md` 的「什么时候回复」段（强负指令 + 白名单） | 设计/实施 | `omp-01a012dd` msg128/131 |
| 2026-08-18 16:07 | 用户原话：「看起来塑料碗的话痨程度被压制了。」 | 反馈 | `omp-01a012dd` msg135 |
| 2026-08-18 16:10 | 用户原话：「我觉得目前插话的频率还可以。先 git commit」→ 16:11 提交 | 反馈/提交 | `omp-01a012dd` msg138 → `fd7bfff5` |
| 2026-08-19 20:59 | 用户写出新调度 prompt：按 Chat 串行 + 固定节拍 `next_start = max(prev_start+window, prev_end)` | 用户思考 | `ext-openai-7fdua0` msg0 / `omp-01a01a13` msg0（12:59Z） |
| 2026-08-19 21:00 | 用户原话：「因为之前的算法已经糊炸了，导致群友们对塑料碗出现了『跟不上群聊节奏』的负面反馈。调整间隔时间和 Message 触发数量也效果不佳。」 | 反馈 | `ext-openai-7fdua0` msg2（13:00:15Z） |
| 2026-08-19 21:47 | 固定节拍落地：删除 `bucket_message_threshold`、删除 queued 合并、按 Chat 串行 | 提交 | `030223ab` Serialize agent sessions per chat with fixed cadence |
| 2026-08-25 17:09–17:27 | 真实审计：三组「一次蹦两条」的原始消息间隔 6s / 3+5s / 9+5s；用户把 window 调到 10 秒 | 真实事件/用户思考 | `omp-01a0382f` msg0/58/68/74，assistant msg57/67/73 给出入库间隔 |
| 2026-09-13 18:21 | 用户原话：「塑料碗既有的 15 秒拉起机制还是不变，只是变成了注入一堆 15+ 秒 bucket 里面的消息到 context 里面。」 | 用户思考 | `claude-code-4581236c` msg50 |
| 2026-09-14 01:55 | 连续 Context + 长活 Invocation 落地；同一提交把「节拍」改为**每个桶从自己的第一条消息起算** | 提交 | `5b7b00ac` Implement continuous Context and long-lived Invocation |
| 2026-09-14 02:36 | 改为**轮末锚点**：`max(首条消息, 上一轮结束) + window`，且轮中途不交出到期批次 | 提交 | `b162e7a7` Anchor bucket windows at the end of the round |
| 2026-09-14 08:34 | 分支在**生产**试跑（启动追赶 430 条 update；随后两次 `context_gc`） | 真实事件 | `claude-code-4581236c` msg242（用户贴生产日志）、msg244（assistant 核对） |
| 2026-09-16 23:43 → 09-17 00:54 | 用户原话：「我配置了 `process_bot_messages: true`，但是 bot 看起来还是看不到群里其它 bot 发的消息」；用户提出「bot 的消息可以记录，但是不能直接进入 bucket」；00:54「提交吧」 | 反馈/用户思考 | `claude-code-a13aaf6e` msg0/35/42 → `f34d7143`（00:54:45） |
| 2026-09-22 14:36 | 群里当场：用户原话「想到了，塑料碗需要一个 hold 模式来解决有时候会连回两条消息的问题」「大概会试着使用一下 jev」 | 真实事件 | `claude-code-acaea191` msg0 粘贴的 14:36 群聊原文 |
| 2026-09-22 15:58 | 用户贴出（09:44–15:21）真实群聊并提出：「塑料碗经常会认真的一条一条的回复每一个群友的消息，而这仅仅是因为 bucket 的时间不太够……即使群友的多条消息间隔超过了 fixed 的 bucket 时间，也需要『再等一等』。」 | 用户思考 | `claude-code-acaea191` msg0 |
| 2026-09-22 16:12 | 用户设计 jev 三段式 wait/fire/ignore，「wait 最多只能多等 X 秒」 | 用户思考 | `claude-code-acaea191` msg35/39 |
| 2026-09-22 16:41 | 离线回放 300 个真实 realtime 桶：jev AUC 0.516–0.559，计时规则 0.659；**37/43（86%）续话发生在 bot send 之前** | 设计（实验数据） | `claude-code-acaea191` msg84；devlog `20260922-send-barrier.md` |
| 2026-09-22 16:43 | 用户原话：「数据这么差的吗？！那还是试试 send 屏障吧。」 | 用户思考 | `claude-code-acaea191` msg85 |
| 2026-09-22 16:57 | send 屏障落地（`agent.send_barrier_enabled`，默认关闭） | 提交 | `67d763ce` Hold back a send when newer messages arrived mid-reply |
| 2026-09-22 21:07 | send 屏障 devlog | 提交 | `3c403bdb` Add send barrier devlog |
| 2026-10-20 21:33 | 用户贴出「主动回复概率调度」spec，背景只写「塑料碗可能在群聊中频繁主动插话」 | 用户思考 | `omp-01a15984` msg1 |
| 2026-10-20 23:40 | `proactive_reply` 概率 + 硬保底落地（默认 `enabled: false`） | 提交 | `99a48e97` Add proactive reply probability scheduling |
| 2026-10-23 17:50 | 用户原话：「这个抽卡审计系统看起来做的性价比不高，而且似乎是符合预期的，某个大型群聊可以稳定低频触发 invocation。」 | 反馈 | `claude-code-db80699c` msg41 |
| 2026-10-24 | 抽卡审计 PRD 标为 on hold，**未实现** | 设计 | `doc/design/on-hold/20261024-proactive-reply-audit.md` |
| 2026-10-25～29 | 用户与朋友讨论「Telegram Typing 事件给调度器使用」；该构想**未落地** | 用户思考 | memory `6a253685-e341-4fcf-b7ae-4d7f22bfa9c8` |
| 2026-10-29 | PR #40：window 读取全部改走 host-aware resolver（行为不变） | 提交 | PR #40、`bd2c4733`/`9f7370b3` |
| 2026-11-11 18:31 | 用户贴出「三参数自适应窗口」spec（min/max/bump，默认 15/15/0） | 用户思考 | `claude-code-6785a7ba` msg0 |
| 2026-11-12 02:52 | 自适应窗口落地：`bucket_bump_seconds` / `bucket_max_seconds` | 提交 | `e2e0b3d1`；PR #69（07:42Z 合并） |
| 2026-11-13～14 | 面板可编辑 + 三字段热更新 + 按桶快照节拍（迁移 `057`） | 提交 | `673e094f`、PR #79；`11c09906`、PR #80（仅测试竞态） |

> 注：`omp-01a012dd` msg28 的 `timestamp` 是 `2026-08-18T03:18:53Z`，即 11:18 +08。msg117 为 `06:43:41Z` = 14:43 +08，msg135 为 `08:07:25Z` = 16:07 +08，msg138 为 `08:10:16Z` = 16:10 +08。

## 七个问题

### 1. 当时的产品状态及原有设计

- **Gen 0（2026-08-16 起）**：每 Conversation（Chat + Topic）一个固定 15 秒窗口 Bucket，`deadline = first_received_at + 15s`，后续消息只加入、不滑动、不重置；同 Conversation 最多一个 running Invocation，其余 FIFO；queued 超过 3 个时事务性合并成一次 Invocation。设计写在 `agent-doc/design/20260815 塑料碗 Telegram Bot 技术设计.md` §7。 [已证实]（`6ee5a4e8`；`omp-01a01a13` msg5 读出 `MAX_QUEUED_BEFORE_MERGE = 3`、`src/scheduler.ts`）
- **当时的产品定位**：群聊克制、私聊积极；「模型可以选择不回复」，Assistant 普通文本永不直接发布。 [已证实]（`49f4922a` 一并改的 `AGENTS.md`：`- 私聊积极、群聊克制；模型可以选择不回复。`）
- **已知盲点**：窗口固定 15 秒意味着「低活跃群 = 一条消息一个桶」。这一点在 08-18 之前没有文档记录为问题。 [推断]（依据：初版设计文档只写了「窗口全局固定 15 秒，不按 Chat 覆盖」，没有任何针对低活跃群的分析）

### 2. 真实使用中发生的事件或暴露的问题

**事件 A：低活跃群「每句话说一句」（2026-08-18 10:44–10:58）** [已证实]
用户把一段完整群聊（2026-08-18 10:44–10:58）贴进 `ext-openai-ryuolc`。这 14 分钟里塑料碗发了约 15 条消息，与真人发言几乎 1:1，其中包括对一个 Sticker、对群友一句随口附和的单独回复，以及对同一个人连续两次追问（「pass 的双关吗？」→「原来『pass』还有这种歧义呀」）。用户的诊断是配置层面的而非模型层面：「我会怀疑是不是这个群发言频率不高，导致每句话都会创建一个 bucket。」（同 msg0，逐条计数见该消息原文）

**事件 B：同一天阈值方案上线后无效果（2026-08-18 14:43）** [已证实]
用户原话：「我加上了，但是看起来没有效果，在 dev-data 里。」并再贴一段 12:37–13:56 的真实群聊。这段里塑料碗仍对 13:06 的校招讨论、以及 13:46 的 Electron/Linux 讨论各自插了一句（「Electron应用是跨平台的哦，Linux也能跑哒喵🥺」）。（`omp-01a012dd` msg117）

**事件 C：「跟不上群聊节奏」（2026-08-19 21:00）** [已证实，但只有用户转述]
用户原话：「因为之前的算法已经糊炸了，导致群友们对塑料碗出现了『跟不上群聊节奏』的负面反馈。调整间隔时间和 Message 触发数量也效果不佳。」（`ext-openai-7fdua0` msg2）
**证据缺口**：这份来源里**没有任何群聊原文或群友原话**，也没有具体时间、没有具体人。「负面反馈」是用户自己的转述。 [无法还原]

**事件 D：一次蹦两条（2026-08-25 17:09–17:27）** [已证实]
用户连查三组真实消息，assistant 从本地库给出入库间隔：

| 组 | 原始时间 | 间隔 |
| --- | --- | --- |
| 17:08:49 一条消息 → 17:08:55 同一人的补充 | 6.081 s |
| 17:20:47 链接 → 17:20:50 一句补充→ 17:20:52 Sticker | 3.453 s / 5.796 s |
| 17:24:08 → 17:24:13 → 17:24:17 三条连续的短消息 | 8.717 s / 5.272 s |

三组都跨过了 15 秒窗口而各自成批、各回一次。用户当场说：「我把 `bucket_window_seconds` 调到了 10 秒，看看会不会一次蹦俩消息显得很突兀」。（`omp-01a0382f` msg0/57/58/67/68/73/74）

**事件 E：另一 bot 的消息进不来（2026-09-16 23:43）** [已证实]
用户原话：「在 dev-data/config.jsonc 里面，我配置了 `process_bot_messages": true`，但是 bot 看起来还是看不到群里其它 bot 发的消息。」（`claude-code-a13aaf6e` msg0）——这是 Gen 4 的直接触发事件，属于 Bucket 边界而非节拍，但同一子系统。

**事件 F：一句话被窗口切成两批、连回两条（2026-09-22 13:00–15:21）** [已证实]
用户贴出近 6 小时完整群聊。典型片段：14:07 一位群友连发三条短消息，塑料碗对后两条各回一次；14:20 另一位群友发图 + 一句吐槽，塑料碗也各回一次；14:25–14:26 同样。用户自己的即时反应也被这段记录留下：14:36「想到了，塑料碗需要一个 hold 模式来解决有时候会连回两条消息的问题」、14:37「大概会试着使用一下 jev」。（`claude-code-acaea191` msg0）
约 6 小时后，devlog 用**审计库**把其中三次量化出来（表内时间 UTC）：B3733 deadline 06:07:47、下一条 06:07:50.5（晚 3 秒）；B3736 deadline 06:20:17.08、下一条 06:20:17.31（晚 0.2 秒）；B3738 deadline 06:25:52.04、下一条 06:25:52.42（晚 0.4 秒）。 [已证实]（`agent-doc/devlogs/20260922-send-barrier.md`「背景」节表格）

### 3. 用户的思考与考虑过的方案（含被否决的方案）

**3.1 先用配置参数解决（08-18 上半天）** —— 两个方案都试了 [已证实]
- 调窗口：`bucket_window_seconds` 从硬编码 15 变成全局可配（1–300s）。理由是低活跃群里 15 秒不够合并。
- 加消息数阈值：用户原话「改成每 5 条消息才会触发 bucket 创建和后续的 agent session。这个消息条数可以在配置文件改」（`omp-01a012dd` msg28）。实现成可选 `bucket_message_threshold`，达到条数就把 deadline 提前到当前（`fd7bfff5` commit message：`Time window (bucket_window_seconds) remains the maximum wait fallback.`）。
- **结局**：08-19 用户明确说「调整间隔时间和 Message 触发数量也效果不佳」，两者一起被 `030223ab` 删除。 [已证实]

**3.2 换成「会话节拍」模型（08-19 20:59）** [已证实]
用户直接写了一段「烧脑 prompt」给 codex，其核心约束（`ext-openai-7fdua0` msg0 用户原话）：
> 「在这个 agent 会话结束前，不要开启新的会话，先将期间的新消息放在下一个 bucket 里面……如果这个 agent 会话的时间超过 `bucket_window_seconds`，那就直接开始下一个会话。注意如果这个 agent 会话结束了以后群友没发新消息，不要开启新的 agent 会话。」

同一段还写死了目标不变量：「假如一个 agent 会话处理时间为 0 且总是 send 一条消息，那么每次 agent session 的时间间隔是固定 `bucket_window_seconds`」。
被否决的旧方案（同一 prompt 的对照项）：「积压任务队列 + 逐桶处理」。用户改口说「这个模式实际上没能用上，目前在线上只会开 1 并发」，于是决定「把『单群聊并发多 invocation』彻底删除」——这是**并发度**的决定，不是节拍决定，注意别混为一谈。 [已证实]（`claude-code-4581236c` msg65）

**3.3 保留 15 秒节拍不动，只换 Context 生命周期（09-13）** [已证实]
用户原话：「塑料碗既有的 15 秒拉起机制还是不变，只是变成了注入一堆 15+ 秒 bucket 里面的消息到 context 里面。以及 Agent 完成一轮任务时收集到的消息进下一个 Bucket 的设计依然不变。」（`claude-code-4581236c` msg50）
——这条很关键：**09-14 的锚点改动并不是用户要求的**，用户当时明确说「15 秒机制不变」。

**3.4 jev hold 闸门（09-22 被否决的方案）** [已证实]
用户的原始设计是三态 `wait / fire / ignore`，用 jev（System One 决策模型，OpenRouter `POST /api/alpha/decisions`）在桶到期时判断「fire 还是 hold 再等 x 秒」，并加「wait 最多只能多等 X 秒」防死循环。（`claude-code-acaea191` msg35/39）
离线回放 300 个最近 7 天的真实 realtime 桶（标签：这批关门后 10 秒内同一人又发消息；基线续话率 43/300 = 14%）：

| 判断方式 | AUC |
| --- | --- |
| jev「他说完了吗」 | 0.516 |
| jev「10 秒内还会发吗」 | 0.559 |
| jev 只给待处理消息 | 0.550 |
| 不用模型：最后一条离到期 ≤3 秒就 hold | 0.659 |

延迟 p50 1.9 s / p90 2.3 s，300 次调用 $0.013，且三个原始案例一个都抓不到（续话都在沉默 8–15 秒后才来）。用户看完数据说：「数据这么差的吗？！那还是试试 send 屏障吧。」（msg84/85）
**这条方案的所有代码（`telegram.hold_gate` schema、`src/platform/decisions.ts`、`src/orchestration/hold-gate.ts`、`scripts/hold-gate-eval.ts`、migration `018_bucket_hold_gate.sql`）都没有 commit，改方向时全部删除。** [已证实]（devlog「约束」节、msg84「工作区现状」）

**3.5 自适应窗口（11-11）** [已证实，但无真实触发事件]
用户贴出的 spec 要求三参数 `min_time / max_time / bump_time`，默认 15/15/0「与现有固定 15 秒 Bucket 的行为完全一致」，并写了 7 条不变量（不早于 min、不晚于 max、只能延后、不能无限 bump 等）。（`claude-code-6785a7ba` msg0）
**证据缺口**：这段 spec 与 thread 里没有任何一句真实群聊/事件作为动机。devlog 背景写的「群里有人连续发言时，一批常在话说到一半时被交给模型」是 agent 自己写的概述，找不到对应的用户原话或群聊记录。 [无法还原]

**3.6 被明确放弃的方向** [已证实]
- 「pending bucket 变成 pendingBuckets[] 队列」：ChatGPT 在 08-19 的回复里就警告过「不然代码写着写着，很容易重新长回原来的怪物」（`ext-openai-7fdua0` msg3）。**注意这是 assistant 的话，不是用户的判断。**
- 抽卡审计（proactive reply 的可观测性）：用户 10-23 判定「性价比不高」，PRD 标 on hold，**从未实现**。 [已证实]（`doc/design/on-hold/20261024-proactive-reply-audit.md` 顶部状态块；`claude-code-db80699c` msg41/45）

### 4. 最终设计决策及理由

**Gen 2（08-19）→ 固定节拍**：同一 Chat 串行；`下一次启动 = max(前一次 started_at + window, 前一次 finished_at)`；没有新消息不开空会话。理由（用户原话）：旧模型是「越来越长的历史任务队列」，新模型是「固定的反应节拍」。 [已证实]（`ext-openai-7fdua0` msg0/2；`030223ab` 同步改的 `agent-doc/telegram-agent-flow.md`「会话节拍与 Bucket」节）

**Gen 3a（09-14 01:55）→ 每个桶从自己的第一条消息起算**，理由是 attach 让「节拍网格」暴露了：commit message 写 `a run that outlived one window turned every message into its own zero-length bucket and its own injection (six messages in 1.4 s became six batches), and messages landing on the grid point collected for a few hundred milliseconds.` [已证实]（`5b7b00ac` commit message）

**Gen 3b（09-14 02:36）→ 轮末锚点**：`anchor = max(第一条消息时刻, 该 Conversation 上一轮结束时刻)`，`deadline = anchor + window`；运行时只往后推（`deferCollectingBucket`）；Scheduler 在轮中途遇到到期桶不 attach，重锚到 `now + max(window, 250ms)`。理由（commit message，AI 自述）：`A batch collects a full window of the agent's free time, not of wall-clock time that the agent spent working on something else.` 并明确承认代价：`accepted for long rounds, since the alternative is fragmenting the context mid-turn.`
**这一段没有用户原话支持**，且与用户 09-13 说的「15 秒拉起机制还是不变」方向相反。 [推断]（依据：commit 在分支内由实施侧产出，用户 09-13 18:39 才第一次拿到分支做 review；见 `claude-code-4581236c` msg88）

**Gen 4（09-17）→ 其他 Bot 的消息不能开桶**：用户原话「bot 的消息可以记录，但是不能直接进入 bucket。必须有其它人类消息发布，才能把之前的 bot 消息和人类消息送入 bucket」。理由：防两个 Bot 互相唤醒死循环。 [已证实]（`claude-code-a13aaf6e` msg20/35；`f34d7143`）

**Gen 5（09-22）→ send 屏障**：只在该轮「第一次真正发送之前」这一个点破例，把已到期的 collecting Bucket attach 进当前 Invocation，`send` 以 `send_barrier` 拒绝，新批次在下一个 turn 边界注入。约束（用户与 devlog 一致）：每轮至多拦一次、closing 优先放行、不丢回复、不复用第二套注入路径。 [已证实]（devlog `20260922-send-barrier.md`；`67d763ce`）

**Gen 6（10-20）→ 概率调度**：`base_probability 0.2 / increment 0.1 / hard_pity 8`，默认 `enabled: false`，抽样发生在创建/attach Invocation 之前；直接唤起（@、Reply Bot、关键词、Command）整批绕过且不动保底计数。 [已证实]（devlog `20261020-proactive-reply-scheduling.md`；`99a48e97`）

**Gen 7（11-12）→ 自适应窗口**：`bucket_window_seconds` 变成「最短」，`deadline = max(deadline, min(first + max, 到达 + bump))`；`maxSeconds` 缺省跟随 window 而不是常量 15，因此旧配置（如 30/–/–）仍是固定 30 秒。 [已证实]（`e2e0b3d1`、PR #69 body）

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `6ee5a4e8` | 2026-08-16 | Implement Telegram agent bot | Gen 0：固定 15 秒窗口、queued 超 3 合并 |
| `49f4922a` | 2026-08-18 | Make bucket window configurable | `telegram.bucket_window_seconds` 1–300s，`src/config.ts` + `src/telegram-ingestion.ts` |
| `fd7bfff5` | 2026-08-18 | Add telegram.bucket_message_threshold for early bucket closure | 可选 1–100 条阈值，入库时 `COUNT(*)` 后把 `deadline_at` 改成 now；`bucket_window_seconds` 退为最长等待 |
| `030223ab` | 2026-08-19 | Serialize agent sessions per chat with fixed cadence | **删除** `bucket_message_threshold`；**删除** queued 合并；改为按 Chat 串行 + `max(prev_started_at + window, prev_finished_at)`；`src/scheduler.ts` +122/−? |
| `5b7b00ac` | 2026-09-14 | Implement continuous Context and long-lived Invocation | 长活 Invocation + attach + canonical Context；同提交把节拍改为「每桶从自己第一条消息起算」，并首次写入「6 条消息变 6 批」的实测 |
| `b162e7a7` | 2026-09-14 | Anchor bucket windows at the end of the round | 轮末锚点 + `deferCollectingBucket`（只往后推）+ 轮中途不 attach（`deferBucket` 重锚到 `now + max(window, 250ms)`）；加两个钉死新节拍的测试 |
| `95ec39b1` | 2026-09-14 | Fix context estimate drift and un-injected batch handling | 修分支 review 发现的 attach/终止顺序缺陷（会让未注入批次被重复注入） |
| `f34d7143` | 2026-09-17 | Hold bot messages until a human opens the next bucket | `#adoptPendingBotMessages`：其他 Bot 消息只能随下一条真人消息入桶 |
| `67d763ce` | 2026-09-22 | Hold back a send when newer messages arrived mid-reply | `send_barrier_enabled` + `holdForNewMessages` + 抽出 `attachBucketToInvocation` |
| `3c403bdb` | 2026-09-22 | Add send barrier devlog | `agent-doc/devlogs/20260922-send-barrier.md`（含 300 桶回放数据、jev AUC 表） |
| `99a48e97` | 2026-10-20 | Add proactive reply probability scheduling | `proactive_reply` 配置、`src/orchestration/proactive-reply.ts`、迁移 `036`、Chats 页面板 |
| `bd2c4733` | 2026-10-29 | Resolve bucket window by host when deferring batches | `deferBucket` / `deferCollectingBucket` 改走 host-aware resolver（PR #40） |
| `9f7370b3` | 2026-10-29 | Validate idle grace against every host's bucket window | `idle_grace_seconds` 校验改为遍历 `HOST_KINDS`（PR #40） |
| `e18e54ea` | 2026-11-18 | Add /ask command and ask-only participation mode | 旁支：`/ask` 开**零长度**桶，`ask_only` 模式 |
| `e2e0b3d1` | 2026-11-12 | Add adaptive bucket timing with bump and max window | `bucket_bump_seconds` / `bucket_max_seconds`；`resolveBucketTiming`（PR #69） |
| `673e094f` | 2026-11-14 | Edit bucket timing in the admin panel and apply it hot | 三字段进热更新白名单；迁移 `057` 把节拍写进 bucket 行（PR #79） |
| `11c09906` | 2026-11-14 | Fix the bucket timing e2e read racing its write | 仅 e2e 竞态修复（PR #80） |
| `b7211c33` / `018bae37` | 2026-11-20/21 | Gate due buckets on a decision model / Add the Decisions entry gate | 旁支：桶到期前多一道决策闸门，与节拍正交 |

### 6. 上线后的实际表现与反馈

- **08-18 阈值：当场判定无效** [已证实] —— 14:43「我加上了，但是看起来没有效果」；真正压住话痨的是 14:52 那次 `agent-prompt.md`「什么时候回复」段重写，16:07「看起来塑料碗的话痨程度被压制了」。**不能把「08-18 变安静」归因给 `bucket_window_seconds` 或 `bucket_message_threshold`**。
- **08-19 固定节拍：无上线后数据** [无法还原] —— 08-20 到 09-13 之间没有任何用户对节拍的反馈记录；`030223ab` 之后到 `5b7b00ac` 之间的 git 历史里也没有再改节拍的提交。
- **08-25 调 window 到 10 秒：效果未记录** [无法还原] —— 用户只说「看看会不会」，assistant 答「大概率会自然很多」，没有结论回执。生产实际取值也查不到（`dev-data/` 不在本次读取范围）。 [无法还原]
- **09-14 Gen 3 生产试跑：跑通了** [已证实] —— 用户贴的生产日志（08:33:52 起）显示 `startup_catch_up_completed updates=430`，随后 assistant 核对出两次 `context_gc`（31 sends → 20），并从 attach 间隔反推 `bucket_window_seconds ≈ 15`、`idle_grace_seconds ≈ 60`、「attach 间隔稳定在 22–37 秒，正是『锚在轮末』该有的样子」。同一份日志也暴露了 `seq` 冻结 bug（后续 `6a7e3547` 修）。**这是本案例唯一一份真实生产运行日志。**
- **09-22 send 屏障：真实验收未做** [已证实] —— devlog 结尾明写「真实 Telegram 验收还没有做」，并把开关默认设为 `false`（`send_barrier_enabled` 现在仍是 `Type.Optional(Type.Boolean())`，代码里 `=== true` 才接线）。之后没有任何用户反馈说「屏障生效/没生效」。 [无法还原]
- **10-20 概率调度：被真实观察验证「符合预期」** [已证实] —— 用户 10-23 原话：「似乎是符合预期的，某个大型群聊可以稳定低频触发 invocation。」这句同时是他决定把**审计功能** on hold 的理由，不是节拍的。
- **11-12 自适应窗口：无上线后反馈** [无法还原] —— 之后的相关提交只有面板热更新（#79）与 e2e 竞态修复（#80），没有调参记录或用户评论。

### 7. 后续调整与可总结的经验

后续调整（只列 Bucket 节拍相关）：
1. `b162e7a7` 之后，锚点规则再没被推翻过，一直活到今天（`agent-doc/telegram-agent-flow.md`「会话节拍与 Bucket」与当前源码 `deferCollectingBucket` / `deferBucket` 一致）。 [已证实]
2. `bucket_bump_seconds` 的 `max` 只截断「消息带来的延长」，不动轮末锚点——PR #69 明确写了这是为了让 `deferCollectingBucket` 的「防秒回」语义不被破坏。 [已证实]（PR #69 body）
3. `idle_grace_seconds` 的校验从「不小于 window」改成「不小于 max」（PR #69），再到遍历所有 host（`9f7370b3`）。 [已证实]
4. `send_barrier_enabled` 是 `b162e7a7` 那条「轮中途不交出批次」规则的唯一例外，文档里也这么写。 [已证实]

经验（只记录来源里用户自己说过的）：
- **「调旋钮修不了模型错配」** ——「调整间隔时间和 Message 触发数量也效果不佳」，用户自己的判断是调度模型本身与群聊输入流不匹配。 [已证实]（`ext-openai-7fdua0` msg2）
- **「队列化是病灶」** ——同一句对话里用户选择「固定节拍」而非「更长的 pendingBuckets 队列」；但把它抽象成「队列 = 病灶」的规则是 assistant 的表述，不是用户的话。 [推断]（依据：`ext-openai-7fdua0` msg3 为 assistant 输出；用户的原始 prompt 只描述了节拍行为）
- **「话多不一定是模型的话多」** ——08-18 的真实成因既有「一桶一句」（配置），也有「prompt 允许它对情绪附和」（人格），用户是同时压两边的。 [已证实]（msg117 + msg128/131/135 的先后关系）
- **「抓不到案例的启发式就该放弃」** ——jev 的三个原始案例一个都没抓到，用户据此改方向。 [已证实]（msg84/85）

经验（标为推断的）：
- **「桶分裂与桶迟到是同一个根因的两种症状」** ——低活跃群里「每条消息一个桶」表现为话多，长轮期间「每句话一个零长桶」表现为秒回/跟不上节奏。 [推断]（依据：`5b7b00ac` commit message 把两者并列描述；但没有任何来源说过这是同一个根因）
- **「一代节拍 = 一个失败假设的墓碑」** ——Gen0→1a/1b 试图用参数解决，Gen2 换模型，Gen3 换锚点，Gen5 只开一个例外口子，Gen7 才把窗口做成可自适应。每一代都在修上一代的边界，而不是回到原设计。 [推断]（依据：本报告 5 号表格的改动分布）

## 证据等级汇总

### 已证实

1. 08-18 的真实触发是**低活跃群每句话一个桶**，有一手群聊原文 + 用户当天的诊断。 [来源：`ext-openai-ryuolc` msg0]
2. `bucket_message_threshold` 在 2026-08-19 的 `030223ab` 中被**删除**（存活约 1 天 5 小时），并且用户当天已判定它「没有效果」。 [来源：`git log -S"bucket_message_threshold"` + `omp-01a012dd` msg117 + `ext-openai-7fdua0` msg2]
3. 「86%」不是 86% 的**消息**，而是 **43 次续话里 37 次（37/43 = 86%）落在 bot 本轮 `send` 之前**；样本是最近 7 天的 **300 个真实 realtime Bucket**（本地审计库），基线续话率 43/300 = 14%。**是真实群聊审计数据的离线回放，不是实时线上指标，也不是全量统计。** [来源：`agent-doc/devlogs/20260922-send-barrier.md`；`claude-code-acaea191` msg84]
4. jev hold 闸门被数据否决，AUC 0.516–0.559，实现代码从未 commit。 [来源：同上]
5. `b162e7a7` 的「轮末锚点」与「轮中途不 attach」来自实施侧在分支内自行决定，用户 09-13 明确说过「15 秒拉起机制还是不变」。 [来源：`b162e7a7` commit message + `claude-code-4581236c` msg50/88]
6. 09-14 的分支在生产上跑过（真实日志、430 条追赶 update、两次真实 `context_gc`）。 [来源：`claude-code-4581236c` msg242/244]
7. `f34d7143` 的触发是「`process_bot_messages: true` 但看不到其他 bot 消息」；修法是「bot 消息不能开桶」。 [来源：`claude-code-a13aaf6e` msg0/20/35]
8. 自适应窗口（`bucket_bump_seconds` / `bucket_max_seconds`）**没有**一手真实事件动机，只有用户贴的 spec。 [来源：`claude-code-6785a7ba` msg0]
9. 「Telegram Typing 事件给调度器使用」**未落地**：`ALLOWED_UPDATES = ['message', 'edited_message', 'my_chat_member']`，代码里没有任何入站 typing 处理；已落地的两个 typing 功能（PR #5、PR #6）都是**出站** `sendChatAction`。 [来源：`src/adapters/local-monolith/runtime/support.ts:31`；PR #5/#6 body]
10. 抽卡审计 PRD 处于 on hold 且未实现。 [来源：`doc/design/on-hold/20261024-proactive-reply-audit.md`；`claude-code-db80699c` msg41/45]

### 基于证据的推断

1. **08-18 的两颗 commit 是对当天 10:59 那次抱怨的直接响应**。依据：抱怨 10:59:25（+08），`49f4922a` 11:06:28（+08），相隔 7 分钟；`fd7bfff5` 发表于 11:18 用户提出「每 5 条消息」之后。**但两个 commit message 都没有写动机，所以这仍是时间巧合 + 语义吻合，不是自述因果。**（`ext-openai-ryuolc`、`omp-01a012dd` msg28）
2. **08-18 变安静主要是 prompt 的功劳**。依据：14:43 用户判定阈值无效；14:52 替换 `agent-prompt.md`；16:07 用户观察到「话痨程度被压制」。时间序列干净，但没有 A/B。
3. **`030223ab` 是对用户 08-19 20:59 那段 prompt 的直接实现**。依据：prompt 与实现的设计一模一样（串行 + `max(prev_start+window, prev_end)` + 无消息不开会话）；用户 21:00 补充动机；commit 21:47。相隔 47 分钟。
4. **`f34d7143` 是对用户 09-16 23:43 报告的响应**。依据：用户 00:54 说「提交吧」，commit 时间 00:54:45。
5. **`67d763ce` 是对用户 09-22 15:58 抱怨 + 16:43「那还是试试 send 屏障吧」的响应**。依据：commit 19:22 之后的 devlog 直接引用了同一批真实案例（B3733/B3736/B3738 = 14:07/14:20/14:25 那三组）。
6. **`5b7b00ac` 里「1.4 秒 6 条消息变 6 批」与「805 ms」是在本地/测试环境测出来的**。依据：两个数字首次出现在该分支提交里，而该分支当天的生产试跑在 08:33 才开始（晚 6 小时），且 devlog 体系当时还不存在（`agent-doc/devlogs/` 从 09-21 才有）。**真实环境来源无法确认。**
7. **`b162e7a7` 的直接动因是 attach（长活 Invocation）破坏了原节拍假设**。依据：commit message 自述 `Attach broke that assumption`，且时间上与 `5b7b00ac` 同日、紧邻。
8. **`e2e0b3d1` 的动机是 09-22 那类「话没说完就被交出去」的累积体验**。依据：devlog 背景与 09-22 用户原话（「即使群友的多条消息间隔超过了 fixed 的 bucket 时间，也需要『再等一等』」）语义重合；但 devlog 没有引用该原话，也没有新的真实事件。

### 无法还原

1. **「群友们说跟不上群聊节奏」的原始出处**：没有群友原话、没有截图、没有具体日期与人。 [仅有用户转述]
2. **`5b7b00ac` / `b162e7a7` 里「实测 805 ms」「1.4 秒 6 条消息 → 6 次注入」的测量环境**（真实群 / 本地 fixture / 生产？）。commit message 只写「实测」。
3. **`bucket_window_seconds` 的生产实际取值与每一次调整的时间点**。08-25 用户说调到 10 秒，09-14 日志反推 ≈15 秒，之后无记录；`dev-data/` 不在读取范围。
4. **`bucket_message_threshold` 是否曾经在生产上开过**（用户只说「在 dev-data 里」加上了）。
5. **send 屏障上线后的实际拦截频率与效果**。devlog 明说真实验收未做；之后没有任何来源跟进。
6. **自适应窗口上线后管理员实际设了多少**。没有任何调参记录。
7. **Gen 2 固定节拍（08-19～09-13）的实际表现**。这一段既无 devlog（体系尚未建立），也无用户反馈。

## 协调者提供的线索中，核查后不成立或有出入的

| 线索 | 核查结果 |
| --- | --- |
| `49f4922a` Make bucket window configurable（2026-08-18） | **成立**，日期/标题/作者都对。补充：commit message 只有一行标题，没有任何动机。 |
| `fd7bfff5` Add telegram.bucket_message_threshold（2026-08-18） | **成立**，但**不是 11 点那一批**：它在 16:11，且是在用户「插话频率还可以，先 commit」之后提交的，即**先验证、后提交**。 |
| 线程 `ext-openai-ryuolc`「分析群聊分桶问题」 | **成立**，且是全案最强的一手证据（用户原话 + 50 分钟真实群聊）。但注意：该 thread 的 `created_at` 2026-09-12 是**导入时间**，事件本身在 2026-08-18 10:59。 |
| 线程 `omp-01a012dd`「Reduced Telegram bot chatter and committed bucket batching」 | **成立**，但它是**同一段内容的另一份导入**（首条 msg0 与 ryuolc msg0 逐字相同），真正有价值的是它后面的 144 条消息（msg28/117/135/138）。**别当成两条独立来源。** |
| 线程 `ext-openai-7fdua0`「重构Agent调度逻辑」 | **成立**，用户原话「……跟不上群聊节奏……调整间隔时间和 Message 触发数量也效果不佳」在 **msg index 2**，不是首条。 |
| 「08-19～08-21 对应的调度重构提交」 | **成立但只有一颗**：`030223ab`（2026-08-19 21:47）。08-20～08-21 没有任何调度节拍提交（那两天是短时记忆、命令、nudge、资源清理）。 |
| `bucket_message_threshold` 后来是否被移除、何时移除 | **成立**：被 `030223ab`（2026-08-19）**整段删除**，`git log -S` 只有「加入」和「移除」两次命中。存活 1 天 5 小时 36 分。 |
| `b162e7a7` Anchor bucket windows at the end of the round（2026-09-14） | **成立**。补充两点：①它只在 `5b7b00ac` 之后 41 分钟，是**同一条分支上的自我修正**；②它的动机记录**只存在于 commit message**，没有用户原话支撑，且与用户 09-13「15 秒机制不变」的表述相左。 |
| `f34d7143` Hold bot messages until a human opens the next bucket（2026-09-17） | **成立**，但**它不是节拍迭代，是 bot 消息的桶准入规则**。真实触发是 `process_bot_messages: true` 看不到其他 bot 的消息。把它算作「调度节奏的一代」会夸大。 |
| send barrier 提交「`3c403bdb` 附近」 | **有出入**：`3c403bdb`（21:07:15）只是 devlog 提交。**代码提交是 `67d763ce`（2026-09-22 16:57:47）**，devlog 末尾写的缩写「`67d763c`」也少了最后一位。 |
| 记忆 `ee4eb340…` 提到的 86% | **成立，但需要限定**：它是 **43 次续话中 37 次（86%）在 bot 本轮 send 之前到达**，样本为最近 7 天 **300 个真实 realtime Bucket** 的离线回放（本地审计库），不是线上实时率、不是消息占比、样本只有 43。 |
| typing PR #5、#6（beiwater） | **成立**。PR #5「让模型按需开启输入状态」合并 2026-10-06T08:28Z；PR #6「被艾特时直接开始显示 typing」合并 2026-10-10T15:34Z。两者都是**出站** typing，代码里 `024dfed8` / `62e94cab` 对得上。 |
| 记忆 `6a253685…`「2026-10-25 与朋友讨论 Telegram Typing 事件给调度器使用」 | **有出入**：该记忆（2026-10-29，preference 类）**不是**在讲这个构想，它讲的是「用户希望 AI 系统性改善自己的表达能力」；typing 只作为**起因**被一句话提及（「讨论 Telegram Typing 事件给 Surowan 群聊调度器使用时，一位朋友反馈其前后逻辑陈述漂移」）。**该构想是否落地**：没有。仓库无任何入站 typing 处理。 |
| `99a48e97` Add proactive reply probability scheduling（2026-10-20）+ `doc/design/on-hold/20261024-proactive-reply-audit.md` | **成立**。补充：审计 PRD 是 on hold，**未实现**；概率调度本身默认 `enabled: false`，10-23 用户用真实观察确认「符合预期」。 |
| PR #69（`e2e0b3d1`）、#79、#80 | **全部成立**。细节：#69 合并 2026-11-12T07:42Z；#79 合并 2026-11-13T17:13Z（admin 面板 + 热更新 + 迁移 057）；#80 合并 2026-11-14，**只改 e2e**。 |
| PR #40（host-aware bucket window）被列在 2026-11-12～14 | **日期不成立**：PR #40 合并于 **2026-10-29T07:55Z**，比 #69 早两周。内容成立（window 读取改走 host-aware resolver，行为不变）。 |

另外补充两条线索里没有、但与本案例直接相关的事实：
- 2026-09-14 那次「轮末锚点」是在**分支的 review 之前**就写进 commit 的，用户当天的 review 抓的是别的缺陷（`estimatedInputTokens` 双计、未注入批次重复排队），**没有对锚点提出异议**。 [已证实]（`claude-code-4581236c` msg138 的 review 清单）
- 2026-08-18 的 `bucket_message_threshold` 与 2026-11-12 的 `bucket_bump_seconds` 在语义上是**同一类尝试的两端**：前者按条数提前关桶，后者按消息到达推迟关桶。前者被删，后者保留。 [推断]（依据：两者的实现位置相同，都在 `appendToBucket` 之后改 `deadline_at`；没有来源把两者联系起来）

## 来源清单

**Git（全部亲自核对）**
- `6ee5a4e8` 2026-08-16 Implement Telegram agent bot
- `49f4922a` 2026-08-18 Make bucket window configurable
- `fd7bfff5` 2026-08-18 Add telegram.bucket_message_threshold for early bucket closure
- `030223ab` 2026-08-19 Serialize agent sessions per chat with fixed cadence
- `5b7b00ac` 2026-09-14 Implement continuous Context and long-lived Invocation
- `b162e7a7` 2026-09-14 Anchor bucket windows at the end of the round
- `95ec39b1` 2026-09-14 Fix context estimate drift and un-injected batch handling
- `f34d7143` 2026-09-17 Hold bot messages until a human opens the next bucket
- `67d763ce` 2026-09-22 Hold back a send when newer messages arrived mid-reply
- `3c403bdb` 2026-09-22 Add send barrier devlog
- `99a48e97` 2026-10-20 Add proactive reply probability scheduling
- `bd2c4733` / `9f7370b3` 2026-10-29（PR #40）
- `e2e0b3d1` 2026-11-12 Add adaptive bucket timing with bump and max window
- `673e094f` 2026-11-14 Edit bucket timing in the admin panel and apply it hot
- `11c09906` 2026-11-14 Fix the bucket timing e2e read racing its write
- `e18e54ea` 2026-11-18 Add /ask command and ask-only participation mode
- `62e94cab` 2026-10-09 被艾特时直接开始显示 typing；`024dfed8` 2026-10-06 Add model-requested typing with throttled refreshes
- `git log -S"bucket_message_threshold"`、`-S"priorPaceAt"`、`-S"MAX_QUEUED_BEFORE_MERGE"`、`-S"1.4 秒"`、`-S"805"`

**PR**
- #5 让模型按需开启输入状态（beiwater，2026-10-06 合并）
- #6 被艾特时直接开始显示 typing（beiwater，2026-10-10 合并）
- #40 Resolve bucket window per host（2026-10-29 合并）
- #69 Add adaptive bucket timing with bump and max window（2026-11-12 合并）
- #79 Edit bucket timing in the admin panel and apply it hot（2026-11-13 合并）
- #80 Fix the bucket timing e2e read racing its write（2026-11-14 合并）

**仓库文档**
- `agent-doc/devlogs/20260922-send-barrier.md`（86%/jev AUC 的全部数据）
- `agent-doc/devlogs/20261020-proactive-reply-scheduling.md`
- `agent-doc/devlogs/20261112-adaptive-bucket-timing.md`
- `doc/design/on-hold/20261024-proactive-reply-audit.md`（状态块：on hold）
- `agent-doc/telegram-agent-flow.md`「会话节拍与 Bucket」「自适应延长」「send 屏障」（当前行为）
- `agent-doc/configuration.md`（`bucket_window_seconds` / `bucket_bump_seconds` / `bucket_max_seconds` / `send_barrier_enabled` / `proactive_reply`）
- `agent-doc/design/archived/20260815 塑料碗 Telegram Bot 技术设计.md` §7（Gen 0 原始设计，经 `git show 030223ab:…` 前后对照）
- `agent-doc/design/archived/20260913 连续 Context 与长活 Invocation 设计计划.md` §4.6 及其实施注记（`b162e7a7` 引入的「与原文偏离」三条）
- `src/adapters/local-monolith/runtime/support.ts:31`（`ALLOWED_UPDATES`）

**Nowledge Mem（只读）**
- thread `ext-openai-ryuolc` msg0（2026-08-18 02:59Z）—— 用户原话 + 50 分钟真实群聊
- thread `ext-openai-7fdua0` msg0 / msg1 / msg2 / msg3（2026-08-19 12:59–13:00Z）—— 节拍 prompt、用户原话动机
- thread `omp-01a012dd-9a57-7000-a0aa-afc38eec864d` msg28 / 117 / 135 / 138（2026-08-18）—— 阈值提案、无效反馈、prompt 重写与「插话频率还可以」
- thread `omp-01a01a13-f9be-7000-b43a-980488ddba17` msg0 / msg5（2026-08-19）—— 同一条 prompt 的 codex 侧导入、Gen 0 源码快照
- thread `omp-01a0382f-3e6f-7465-9c49-a2d917efeb06` msg0 / 57 / 58 / 67 / 68 / 73 / 74（2026-08-25）—— 三组真实间隔与 window=10 的尝试
- thread `claude-code-4581236c-a8e4-4d74-98ae-af76a54cb9fa` msg50 / 65 / 88 / 138 / 222 / 237 / 242 / 244 / 246（2026-09-13–14）—— 「15 秒机制不变」、删并发、review 清单、生产日志与 GC 核对
- thread `claude-code-a13aaf6e-6734-4daa-9daf-227514e5c52e` msg0 / 20 / 35 / 42（2026-09-16–17）—— `process_bot_messages` 失效与「bot 消息不能开桶」
- thread `claude-code-acaea191-5530-4400-a0af-96bf151fe07e` msg0 / 35 / 39 / 84 / 85（2026-09-22）—— 真实群聊、wait/fire/ignore 设计、300 桶回放、改方向
- thread `omp-01a15984-83e8-7598-a9a9-b9b8cca5c740` msg1（2026-10-20）—— 概率调度 spec
- thread `claude-code-db80699c-3409-4867-8903-4b3d370b36da` msg0 / 41 / 45（2026-10-23）—— 抽卡审计与 on hold
- thread `claude-code-6785a7ba-31df-4511-96dc-8d95e93bc729` msg0 / 111（2026-11-11）—— 自适应窗口 spec
- thread `claude-code-f6f54072-7d43-4da1-a81f-2cfa3d71c18c` msg0（2026-11-13）—— 面板热更新的需求
- memory `ee4eb340-e4b6-4587-9229-9cc561496b0a`（send barrier 设计，86%）
- memory `8a169154-85a8-426e-ab81-cbb7a377c02b`（send barrier 配置与热更新）
- memory `e0a9ec6c-df22-4eb2-9b90-b76139c56b22`（2026-10-01，hold-gate 回放的 AUC 与延迟）
- memory `ab29a3f6-dabc-456d-a16f-0f63b018cd67`（2026-09-14，window 调大「未验证」且不保证只回一条）
- memory `da3d1e26-5cb3-450d-91a5-e91afda3333b`（2026-11-20，2026-11-11 的窗口参数决定）
- memory `6a253685-e341-4fcf-b7ae-4d7f22bfa9c8`（2026-10-29，typing 讨论仅作为表达训练的起因）
- memory `a5ca4b7b-7666-433b-a03b-f7d1aaef9355` / `9d772064-7f0b-4066-bf16-072531d71705` / `f3d0daa9-8975-4081-bc6a-8fe77052e90f`（2026-09-14 的阶段总结）

**没能查到的**
- 「跟不上群聊节奏」的群友原话或截图
- 「805 ms」「1.4 秒 6 条消息」的测量环境
- `bucket_window_seconds` 的生产取值变更史（`dev-data/` 未读取）
- send 屏障、自适应窗口上线后的任何效果反馈
