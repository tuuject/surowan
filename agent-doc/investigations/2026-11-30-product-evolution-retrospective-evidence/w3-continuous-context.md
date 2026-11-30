# W3：连续 Context 与长活 Invocation —— 从「一批消息一次问答」到「每个会话一份连续上下文」

## 一句话结论

重构前跨 Invocation 的连续性**主要**来自「把 SQLite 冻结快照重新渲染成一大段 userPrompt」，辅以两条外挂通道（system prompt 里的短期记忆、`internal_contexts` 的隐藏 tool 观察）；8/27 的真实群聊事故（炸鸡 attractor、叙事惯性自我补剧情）只确证产生了 `/pause` 与 `/cut_topic`，**没有**任何来源把它写成 9/13 连续 Context 的动机；连续 Context 的动机在来源中只有用户自己写的范式需求与架构整洁（agent_messages 不可回放、三份历史会分叉），成本/缓存只是设计推导；上线当天就出现四个真实缺陷（估算漂移、cut_topic 被运行中的 header 覆盖、header 双对象冻结引用、节拍退化），后续半年则在 GC 预算、token 估算口径上反复。

## 时间线

| 日期 | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-16 | 初版 Bot：每条消息按 15s Bucket 聚合，一 Bucket 一 Invocation，新 Agent、一次 `prompt()`、`reset()` | 提交 | `6ee5a4e8`；设计文档 §1 |
| 2026-08-20 | 加 `/pause` `/resume` `/status`（管理员闸门） | 提交 | `aa7eac68` |
| 2026-08-20 | 加短期记忆：`add_memory`/`delete_memory`，150 字上限，TTL 默认 1 天，全部有效记忆作为 `<memory_list>` 注入 **system prompt** | 提交 | `028d761b`；`git show 5b7b00ac~1:src/context/context-builder.ts` 的 `#memoryPrompt` |
| 2026-08-27 19:21–19:46 | 真实群聊事故：塑料碗陷入「炸鸡语义团」，把「掏电脑」解释成「物理改脆皮炸鸡底层代码」，群友当场指出上下文被污染了 | 真实事件 | Nowledge 线程 `ext-openai-ngywxir` 消息 0（用户粘贴群聊原文） |
| 2026-08-27 19:23–19:55 | 用户连发约 20 条 `Q` 把窗口冲洗掉，炸鸡消失；用户自述这是「试图治理塑料碗反复回旧消息的问题」 | 真实事件 / 用户思考 | 同上，消息 0、2 |
| 2026-08-27 19:55 | 用户原话：「还会给塑料碗加一个 cut context 的 bot command，这样就不用像我一样发 20 条垃圾消息冲洗 context 了」 | 用户思考（决策） | 同上，消息 2 |
| 2026-08-27 21:07–21:23 | 同晚第二起：模型把群友说自己被两边拉黑的一句话抽象成「中立者被两边封杀」，又把 Stallman 事件脑补成「中立路人被双倍拉黑」；用户 `/pause` 止损 | 真实事件 | 线程 `ext-openai-nqyrq1g` 消息 0/4；消息 6 用户原话：「pause 功能是在几次翻车以后加上的，算是惨痛的经验」 |
| 2026-08-28 | 实现 `/cut_topic`：把命令消息 ID 写进 `chat_context_cutoffs`，之后新建 Invocation 的 history 快照排除 `<= 切点` 的消息 | 提交 | `ddfc5d72`；文档同步：`agent-doc/telegram-agent-flow.md`「用于在群聊上下文被旧话题污染时手动切断历史」 |
| 2026-08-31 | 加 `internal_contexts`：把 `list_alarms` 之类工具结果作为「隐藏历史观察」持久化，并注入 system prompt 的 `<internal_context_history>` | 提交 | `b3b1acee`；`git show 5b7b00ac~1:src/store/internal-context.ts` |
| 2026-09-13 14:07 | 用户在 claude-code 线程写下一整段范式需求（每群连续 Context、invocation≠问答、不摘要只丢弃、7 条 GC 规则） | 用户思考 | 线程 `claude-code-4581236c-a8e4-4d74-98ae-af76a54cb9fa` 消息 0 |
| 2026-09-13 14:25 | 用户确认四项：媒体/Sticker 引用可持久化；删掉 per-invocation limit；去掉 system prompt 里的时间；可改数据结构、可不做迁移 | 用户思考 | 同线程消息 40 |
| 2026-09-13 18:21 | 用户原话：「塑料碗既有的 15 秒拉起机制还是不变，只是变成了注入一堆 15+ 秒 bucket 里面的消息到 context 里面」 | 用户思考 | 同线程消息 50 |
| 2026-09-13 20:03 | 用户决定删掉「单群聊并发多 invocation」：「这个模式实际上没能用上，目前在线上只会开 1 并发」 | 用户思考 | 同线程消息 65 |
| 2026-09-13 20:30 | 用户决定不做 mode 共存：「不在技术上保留「两种模式」，使用 Level 3 的方案」 | 用户思考 | 同线程消息 70 |
| 2026-09-13 20:41 | 提交设计文档（530 行，含 Pi 0.84.2 实测结论） | 提交 | `4f64f56b`；`agent-doc/design/20260913 连续 Context 与长活 Invocation 设计计划.md` |
| 2026-09-14 01:55 | 实现：`conversation_contexts` / `context_messages` / `context_refs` / `invocation_buckets`，canonical history 归 runtime，Pi transcript 降级为可丢弃缓存，GC 只删不摘要，`steer()` 热注入 | 提交 | `5b7b00ac`（64 文件 +6256/−761） |
| 2026-09-14 02:36 | 实施中发现节拍退化：长活运行消费到期 Bucket 后，「运行期间到达的消息立即到期」，实测 1.4 秒 6 条消息 → 6 次注入；改为「从本轮结束起算窗口」 | 提交 | `b162e7a7`；设计文档「实施注记」第 1、3 条 |
| 2026-09-14 03:07 | 修估算漂移（每轮把 tool registry 估算再加一次，长活运行靠轮数就撞 `hard_token_ratio`，GC 丢掉活历史后以 `context_limit` 结束） | 提交 | `95ec39b1` |
| 2026-09-14 08:33 起 | 线上试运行（invocation 138/139 起） | 真实事件 | 用户 09-14 贴的生产日志，线程 `claude-code-4581236c` 消息 242 |
| 2026-09-14 09:25 | 用户提问：「为什么同一个群聊依然会陆续出现多个 invocation，而且好像从来都是「未 GC」？」 | 真实反馈 | 同线程消息 235 |
| 2026-09-14 10:09 | 用户查出 `/cut_topic` 没清 Context：`conversation_id = 3` 仍 `3|1|37` | 真实事件 | 同线程消息 267 |
| 2026-09-14 16:16 | 修「被中断的运行把切掉的历史读回来 / 把更旧 head 写回去」；播种只从 turn 边界开始（`context_realigned`） | 提交 | `ec77405c` |
| 2026-09-14 18:06 | 修「一份 Context 两个 header 对象」：缓存复用运行的后续批次把开场 `next_seq` 写成引用 `source_seq`，引用早一轮被撤销；生产日志 invocation 138/139 之后所有批次一个冻结序号 | 提交 | `4052e570` |
| 2026-09-14 20:18 | 修收尾模式从未生效、GC 用构造时模型、每批重复附 Sticker 目录、发送窗口不计失败发送 | 提交 | `6a7e3547` |
| 2026-09-14 20:32 | 记忆记录决策：「Context GC 应保留系统提示，并直接丢弃 checkpoint 之前的旧历史，而不是依赖 summarization 或 compaction」 | 设计（事后提炼） | memory `68e214de-406c-4c67-875f-f3a3d9d8ab4d` |
| 2026-09-22 | 审计发现 invocation 1216 显示 598,752 tokens（74% 是缓存读取）→ 把缓存读写移出计量口径 | 真实事件 → 提交 | devlog `20260922-token-usage-excludes-cache.md`；`93469dcd` |
| 2026-09-25 | 撤销上一条：日预算是安全熔断不是成本预算，缓存重新计入 | 提交 | devlog `20260925-token-budget-counts-cache.md`；`fa231a29` |
| 2026-09-26 | open-code-review 报出：token 压力下 GC 仍按 send 挑候选（等于没缓解）、GC 后估算不回落→刚被缓解就以 `context_limit` 收尾 | 反馈（AI review） | devlog `20260926-gc-token-pressure.md`；`94e73d8c` |
| 2026-09-26 | review 报出：`steer` 后立刻标记已注入会丢批；异常退出不驱逐缓存 | 反馈（AI review） | devlog `20260926-injection-ack-and-cache-eviction.md`；`fa56c090` |
| 2026-09-26 | `/cut_topic` 与启动追赶按 Conversation 作用（forum topic 各自独立） | 提交 | `19935ee1` |
| 2026-09-28 | 删除 `internal_contexts`：它「形成了 canonical history 之外的第二份记忆」；工具结果只作普通 toolResult 留在 canonical history | 提交 | `f3d025a5`；devlog `20260928-persistent-tasks-and-live-receipts.md` |
| 2026-10-03 | 外部贡献者 beiwater 提 issue #3「群里同时聊几个话题时 回复有点串味」，附截图，**至今 OPEN、无维护者回复** | 反馈 | `gh issue view 3`：createdAt 2026-10-03T10:40:18Z，唯一评论是作者自己的截图 |
| 2026-10-19 | `agent` 段可整体省略；`idle_grace_seconds` 缺省取 0（理由：只有它对任意 `bucket_max_seconds` 都合法），不是「关闭长活」的产品决定 | 提交 | `82eae7a9`；`src/platform/config/resolve.ts:46-63` |
| 2026-10-30 | Memo Pad 取代短期记忆，`src/context/memory.ts`（`add_memory`）被删 | 提交 | `b6be594d` |
| 2026-11-04 | 生产把 `deepseek-v4-flash` 的 window 从 1048576 下调到 262144，旧 Context 超预算只能 `/cut_topic`（会连带截断聊天历史）→ 加预算指纹、`generation` 写栅栏、`/rebuild_context` | 真实事件 → 提交 | devlog `20261104-context-budget-rebuild.md`；`9199055a` |
| 2026-11-17 | 全站 Token 估算从 `length/4` 改为 CJK 感知（一个汉字≈1 token，旧口径把中文历史估成 1/4，GC 反应过慢） | 提交 / PR | `41737adc`，PR #102（合并 `a17df3fa`，2026-11-18） |

## 七个问题

### 1. 当时的产品状态及原有设计

- 调度是「一个 Bucket → 一个 Invocation → 一个全新 Agent → 一次 `prompt()` → `reset()` 丢弃全部 Context」[已证实] 设计文档 §1；代码侧 `git show 5b7b00ac~1:src/orchestration/agent-runtime.ts` 有 `new Agent(` / `agent.prompt(context.userPrompt, ...)` / `agent.reset()`。
- 跨 Invocation 的连续性当时有四条通道，强度差别很大 [已证实]（代码 + 文档）：
  1. **主通道：冻结快照重渲染。** 每个 Invocation 把 `invocation_messages` 里 `section = 'history'` 与 `section = 'new'` 的快照渲染进同一条 userPrompt 的 `<untrusted_telegram_history>` / `<untrusted_new_messages>` 区块，history 从新到旧按字符预算回填（`git show 5b7b00ac~1:src/context/context-builder.ts` 的 `selectedHistory` 循环）。设计文档的原话是「连续性来自 SQLite 中冻结的消息快照被重新渲染成一大段 `userPrompt`，而不是来自 Agent 自身的 transcript」[已证实]。
  2. **短期记忆**（2026-08-20 起）：`add_memory` / `delete_memory`，150 字硬上限、默认 TTL 1 天，所有有效条目作为 `<memory_list>` 进 **system prompt**，并刻意放在末尾以保住前缀缓存 [已证实] `028d761b`、`#memoryPrompt` 注释。
  3. **`internal_contexts`**（2026-08-31 起，即真正的「外挂上下文」）：把 `list_alarms` 之类的隐藏历史观察按 Conversation 落库，注入 system prompt 的 `<internal_context_history>`，提示语明说是为了「the second one 这种指代」[已证实] `b3b1acee`、`src/store/internal-context.ts` 的 `renderInternalContextsPrompt`。
  4. **主题切点** `chat_context_cutoffs`（2026-08-28 起）：只做减法，让之后的 history 快照排除旧消息 [已证实] `ddfc5d72`、迁移 `012_chat_context_cutoffs.sql`。
- 审计表 `agent_messages` 只存摊平文本（有 `thinking_text = ''` 的 CHECK），**不可回放**，这是后来必须新建 `context_messages` 的直接理由 [已证实] 设计文档 §4.2.3；`4f64f56b` 提交说明同句。
- 模型看不见自己上一次真正说过什么、调用过什么工具，只能从重新渲染的文本里推断 [已证实] 设计文档 §1 末段「产物是连续对话感……而不是每次从一段被重新渲染的历史文本里推断」。

### 2. 真实使用中发生的事件或暴露的问题

**A. 2026-08-27 19:21–19:46 炸鸡 attractor（真实群聊）** [已证实，群聊原文由用户本人贴出]
- 现象：塑料碗把每条新输入都塞回「炸鸡」语义团——「掏电脑」被解释成「物理改脆皮炸鸡的底层代码」；群友直接指出上下文被污染了[已证实] 线程 `ext-openai-ngywxir` 消息 0。
- 用户当时的处置：连发约 20 条 `Q` 把最近窗口冲掉，炸鸡立刻消失，塑料碗对随后一位群友的消息恢复正常接话 [已证实] 同上消息 0、1。
- 用户自述这是「试图治理塑料碗反复回旧消息的问题」（群聊原文，2026-08-27 19:23）[已证实] 同上消息 0。**该短语的具体机制来源里没有进一步解释，无法还原它指的是「把历史消息当新消息回」还是「重复回复已答过的消息」** [无法还原]。

**B. 2026-08-27 21:07–21:23 叙事惯性 / 自我补剧情** [已证实]
- 模型把群友说自己被两边拉黑的一句话抽象成「中立者被两边封杀」，又把 Stallman 签名事件续写成「中立路人被双倍拉黑」——后者是模型自己造的因果 [已证实] 线程 `ext-openai-nqyrq1g` 消息 0/1。
- 用户用 `/pause@TcdwLobsterBot` 当场切断，随后说「pause 功能是在几次翻车以后加上的，算是惨痛的经验」[已证实] 同上消息 4、6。注意 `/pause` 早在 2026-08-20 就存在（`aa7eac68`），所以这句是回顾而非该晚新增 [已证实]。

**C. 上线（2026-09-14）当天暴露的问题** [已证实，均为提交说明 + 生产日志]
- 节拍退化：长活运行消费到期 Bucket 后，运行期间每条消息都变成零长度 Bucket 各自注入，「1.4 秒内 6 条消息 → 6 次注入」，且落在节拍网格上的消息只收集几百毫秒 [已证实] `b162e7a7`。
- 估算漂移：`input_tokens` 里每轮再加一次 tool registry 估算，长活运行「靠轮数」就撞 `hard_token_ratio`，GC 丢掉活历史、再撞 `context_stop_ratio`，以 `context_limit` 结束 [已证实] `95ec39b1`；同日 `6a7e3547` 又修「收尾模式从未真正跑过」。
- `/cut_topic` 失效：运行中的 Invocation 持有开场 header 快照，`head_seq` 比库里旧，纯区间读把切掉的历史读回来，后续 GC 又把更低 head 写回去——「模型继续回答管理员刚切掉的话题」[已证实] `ec77405c`；用户现场 SQL 证据 `3|1|37` [已证实] 线程 `claude-code-4581236c` 消息 267。
- 一份 Context 两个 header：缓存复用的运行里，第一批之后的每批都用开场 `next_seq` 作引用 `source_seq`，引用比应有的早一轮被撤销；生产日志「invocation 138/139 之后所有批次一个冻结序号，三段运行里七个」[已证实] `4052e570`。
- Sticker 目录每批带一份且进 canonical history，长活运行按批累积 [已证实] `6a7e3547`。

**D. 上线后（跨月）的真实反馈**
- 用户对 `/status` 的困惑：「为什么同一个群聊依然会陆续出现多个 invocation，而且好像从来都是「未 GC」？」——按设计，GC 由「send 次数」驱动，人类消息间隔大就不断换 Invocation，永远撞不到阈值 [已证实] 线程 `claude-code-4581236c` 消息 235/238。
- issue #3「串味」：外部贡献者 beiwater 描述「群里有两拨人在聊不同的事情时 塑料碗有时会把两个话题混到一起」，建议先判断接哪个话题、并在系统内部标注本次话题 [已证实] `gh issue view 3`，2026-10-03。**没有维护者回复，至今 OPEN，仓库里也没有对应实现** [已证实]。它是否由「一份连续 transcript 承载全部话题」引起，来源里没有依据 [无法还原]。
- 2026-11-04 生产窗口下调（1048576→262144）后旧 Context 不合预算，只能用会连带截断聊天历史的 `/cut_topic` 兜底 [已证实] devlog `20261104-context-budget-rebuild.md`。
- 2026-11-17 中文群估算偏低：`length/4` 让中文历史只有真实大小约 1/4，GC、收尾阈值、工具注册表上限全部反应过慢 [已证实] devlog `20261117-cjk-aware-token-estimate.md`、PR #102 描述。

### 3. 用户的思考与考虑过的方案（含被否决的）

用户自己写的（均为 `claude-code-4581236c` 里 role=user 的消息）[已证实]：

1. **范式需求**（消息 0，2026-09-13）：「context 不做 summarization / compaction。对旧历史的处理原则仍然是：直接丢弃。」并给出 7 条 GC 规则（system prompt 永留、checkpoint 在语义安全边界、只删 checkpoint 之前、不生成摘要消息、保留最近约 10–30 次 `send`、`send` 为主指标但偏好大步滑动）。
2. **四项放行**（消息 40）：「可以接受将 image 和 sticker 的应用在一定时间持久化」「可以去除这些 limit，因为需要这些 limit 的假设不存在了」「可以去除反应系统时间的部分」「可以调整和创建新的数据结构，甚至可以考虑不处理 migration」。
3. **不改 Bucket 节拍**（消息 50）：「塑料碗既有的 15 秒拉起机制还是不变，只是变成了注入一堆 15+ 秒 bucket 里面的消息到 context 里面。」
4. **否决「保留单群聊并发多 invocation」**（消息 65）：「这个模式实际上没能用上，目前在线上只会开 1 并发。」
5. **否决「两套模式共存」**（消息 70）：「我会计划不在技术上保留「两种模式」，使用 Level 3 的方案。如果试运行出现问题就会直接回滚数据。」对应设计文档第 3 节决策表最后一行（也否决了「mode 开关代码量小」的折中，理由：测试矩阵翻倍、违反 `AGENTS.md` 的清理式切换规则）[已证实] 设计文档。
6. 速率保护的去留：用户 2026-09-14 反问「这个配置是不是没有实质意义了，因为既然一个 invocation 现在可能会进行很久很久」，把 `sends_per_window` 等填成 9999… 示意 [已证实] 消息 351。设计文档自己把 §5.3 标注为「本设计的建议，非用户硬需求」[已证实]。

设计方（AI）推导、后来被写进约束的（**不是用户原话**）：
- **禁止「消息一到就注入」**：「不要试图用「消息一到就注入」来消除前者」——为了让既有 15 秒节拍与「运行期间的消息进下一个 Bucket」不变 [已证实为文档约束；动机是设计推导] 设计文档 §12.9。
- **GC 大步跳跃而非逐条修剪**：因为 Anthropic 只在 system prompt、最后一个 tool 定义和最后一条 user 消息打 `cache_control`，每次改前缀整段缓存失效一次，「大步跳跃远比逐条修剪便宜」[已证实为文档推导] 设计文档 §2.4.4。这是**唯一**与「不做摘要」相邻的成本/缓存论证，但它论证的是**裁剪粒度**，不是「不摘要」本身 [推断]。
- **system prompt 稳定化**（把时间、记忆、internal context、sleep state 移出稳定段）理由同样是前缀缓存 [已证实] 设计文档 §4.4。

被否决/未采纳的方案：
- 「单群聊并发多 invocation」删除（用户已决）[已证实]。
- mode 开关共存（用户已决否决）[已证实]。
- 把「一份 Context 两个 header」靠「一直走 `open()` 句柄」绕过：没被当成方案讨论，直接按「缓存命中时把运行开始读到的 header 赋给缓存条目」实施 [已证实] `4052e570` 与当前文档同段规则。
- 速率保护 §5.3「若确认不需要，实施时删掉本小节对应实现即可」——实际保留了（`agent.rate_limits` 仍在，`src/platform/config/resolve.ts`）[已证实]。

### 4. 最终设计决策及理由

逐条对应设计文档第 3 节决策表（表内标注「用户已决」的即用户拍板）[已证实] `4f64f56b` + `5b7b00ac`：

| 决策 | 取值 | 来源里的理由 |
| --- | --- | --- |
| canonical history 归属 | 我们持有，落 SQLite；Pi 的 `_state.messages` 视为可丢弃缓存 | 实测证明 loop context 与 Agent state 必然分叉，只有单写者能保证一致 |
| Context 粒度 | Conversation（chat + Forum Topic） | 与 Bucket / 记忆 / 注意力窗口 / 预算的既有隔离单位一致 |
| checkpoint 形态 | metadata（`context_messages.is_checkpoint`） | 需求禁止摘要消息；插入标记消息会污染 prompt |
| checkpoint 位置 | 每批注入的 `user` 消息之前 | 唯一天然满足「头部不是 toolResult」的位置 |
| GC 挂点 | `prepareNextTurnWithContext` | 唯一在流式之后、Tool 批次闭合之后的安全点 |
| GC 指标 | 主：保留 `send` 次数；兜底：估算 token | 需求第 6、7 条 |
| 热注入 | `agent.steer()`，粒度是到期的 Bucket | 实测 `steer()` 可在同一 run 内进入下一次模型调用 |
| 生命周期 | 空闲超时结束（一个 Invocation 可吃多个 Bucket） | 需求「invocation 最终会结束」 |
| 引用 | `context_refs` 按 Context 隔离 + TTL（用户已决） | 旧实现每次 Invocation 现造 `img_`，历史里全是失效引用 |
| per-invocation 限额 | 删除 `max_turns` / `max_sends` / `timeout_seconds`（用户已决） | 「一次 Invocation 只跑几轮」的假设已不存在 |
| system prompt 稳定化（用户已决） | 时间/记忆/internal context/sleep state 移入注入块 | 需求第 1 条要求 system prompt「永远保留」 |
| 迁移 | 只新增表，破坏性集中在配置（用户已授权） | 重新核对后几乎不需要破坏数据库 |
| 范式共存 | 不做 mode 开关，只留 `idle_grace_seconds = 0` | 两套 Context 组装会贯穿五个模块 |
| 试运行失败 | 回滚数据、不回滚代码（用户已决） | 迁移只新增表，双向安全 |
| 命名 | Conversation Context，不叫 Session | 既有日志里的 `session_id` 实际是 Invocation ID |

「不做摘要、只按 checkpoint 丢弃」的**理由**：来源里只有规则本身（用户需求第 5 条 + memory `68e214de` 的重述），**没有任何来源写出用户为什么选丢弃而不是摘要** [无法还原]。可查到的相邻论证只有设计文档 §2.4.4 的缓存成本推导（推论对象是裁剪粒度）与「插入标记消息会污染 prompt」[推断：若需要给这条决策安一个理由，缓存/前缀成本是最接近的证据，但它是 AI 推导而非用户陈述]。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `b3b1acee` | 2026-08-31 | Add alarm management and internal context | 新增 `internal_contexts` 表 + 渲染进 system prompt（「外挂上下文」本体） |
| `ddfc5d72` | 2026-08-28 | Add cut_topic admin command | `chat_context_cutoffs` 迁移、`/cut_topic` 解析与命令回复、history 快照排除切点 |
| `028d761b` | 2026-08-20 | Add agent short-term memory with tool visibility audit | `src/memory.ts`、迁移 005/006、Admin memories 页；`add_memory`/`delete_memory` 进 system prompt |
| `4f64f56b` | 2026-09-13 | Design continuous Context and long-lived Invocation | 只加设计文档 530 行 + README 索引 |
| `5b7b00ac` | 2026-09-14 | Implement continuous Context and long-lived Invocation | 新表 `conversation_contexts`/`context_messages`/`context_refs`/`invocation_buckets`；`ContextBuilder` 拆稳定 prompt 与注入段；`CapabilityRefResolver`；GC `planContextGc`；attach + steer；删三个 per-invocation 限额；64 文件 |
| `b162e7a7` | 2026-09-14 | Anchor bucket windows at the end of the round | Bucket 窗口改从「本轮结束」起算，删 `remainsOnPriorPace`；设计文档补三条实施注记 |
| `95ec39b1` | 2026-09-14 | Fix context estimate drift and un-injected batch handling | 不再每轮叠加 tool registry 估算；先释放未注入批次再关 Bucket；自然结束时关掉注入队列 |
| `ec77405c` | 2026-09-14 | Keep evicted context rows out of every retained window | 保留窗口加 `evicted_at IS NULL`；清空前先中断运行；播种对齐到 turn 边界（`context_realigned`） |
| `4052e570` | 2026-09-14 | Bind a cache-reusing run to one context header | 缓存命中时把 `open()` 的新 header 赋给缓存条目；`context_gc` 补 `previous_head_seq` |
| `6a7e3547` | 2026-09-14 | Grant the closing turn and fix GC model, catalog, and send window | 收尾模式真的给一轮；GC 用运行时模型；Sticker 目录去重；发送窗口计入失败发送 |
| `93469dcd` | 2026-09-22 | Exclude cache tokens from metered token usage | `meteredTokens` 改成 `input + output` |
| `fa231a29` | 2026-09-25 | Count cache tokens toward the daily token budget | 撤销上条：四项之和 |
| `94e73d8c` | 2026-09-26 | Keep GC token pressure relief from ending runs early | token 压力下按 send 选出的候选也必须放得下；GC 后重新估算 |
| `fa56c090` | 2026-09-26 | Acknowledge injected batches only once they are persisted | `injected_at` 改在 `message_end` 落库后写；异常退出驱逐 Agent 缓存 |
| `f3d025a5` | 2026-09-28 | Implement persistent tasks and live receipt injection | 迁移 `021_drop_internal_contexts.sql`，删隐藏 internal context 渲染链路 |
| `19935ee1` | 2026-09-26 | Scope cut_topic, startup catch-up, and migrations per conversation | `/cut_topic` 按 Conversation 作用（forum topic 独立） |
| `b6be594d` | 2026-10-30 | Implement Memo Pad memory system phase 1 | 删 `src/context/memory.ts`，`add_memory` 退场 |
| `9199055a` | 2026-11-04 | Rebuild oversized contexts on model budget changes | 迁移 052 加 `generation`/`context_window`/`max_output_tokens`；`/rebuild_context` |
| `82eae7a9` | 2026-10-19 | Make the agent config section fully optional | `idle_grace_seconds` 缺省 0 的取舍（配置段可省略） |
| `41737adc` | 2026-11-17 | Make token estimates CJK-aware | 新增 `src/platform/token-estimate.ts`，所有估算迁过去（PR #102，合并 `a17df3fa`） |

代码落点（当前 HEAD）：`src/context/store/index.ts`（唯一写者）、`src/context/gc`/`context-gc`（`planContextGc`）、`src/orchestration/agent-runtime/*`（`prepareNextTurnWithContext`、`#maybeCollect`）、`src/orchestration/conversation-runtime.ts`（Agent LRU 缓存）、`src/platform/token-estimate.ts`。测试资产：`test/context/gc.test.ts`、`test/context/hot-inject-*.test.ts`（含 `hot-inject-long-lived-attach/steering/pause/rounds`）[已证实] `git show --stat 5b7b00ac` 与目录列表。

### 6. 上线后的实际表现与反馈

- **当天（9/14）三连修**：估算漂移、`cut_topic` 被运行中 header 覆盖、header 双对象。三者都有生产痕迹（用户贴的日志、SQL `3|1|37`、`context_injected` 冻结序号）[已证实]。
- **体感落差**：用户以为「移除旧 context 就算 GC」，实际 `send` 次数不到阈值就不 GC，安静群聊会一直换 Invocation 而不是裁剪 [已证实] `claude-code-4581236c` 消息 235–239；这是设计意图（`send` 为主指标）与日常运营直觉的第一处摩擦。
- **token 口径三天内反转**：9/22「缓存不算用量」→ 9/25「缓存必须算」，理由写得很清楚：日预算是失控熔断，旧口径恰好漏掉「上下文很长、每轮只生成几个 token、把整段 prompt 从缓存再读一遍」的循环（生产 09-24 那个群按旧口径 94 万、含缓存 4063 万，97% 是缓存读取）[已证实] devlog `20260925`。
- **AI review 抓到的两条都会让长会话提前结束**：token 压力下 GC 仍按 send 挑候选（等于没缓解）、GC 后估算不回落（刚被缓解就以 `context_limit` 收尾）[已证实] devlog `20260926-gc-token-pressure.md`（含反向验证：stash 掉修复后两条用例红）。
- **一批批的「注入可靠性」问题**：`steer` 后立刻标记已注入会丢批；异常退出不驱逐缓存会让 transcript 与 `transcriptSeqs` 分叉 [已证实] devlog `20260926-injection-ack-and-cache-eviction.md`。
- **串味仍是未结项**：issue #3 提出「两拨人聊不同事时把话题混到一起」，建议内部标注本次话题，无实现、无回复、OPEN [已证实]。
- **模型预算成为新的失效源**：窗口下调导致旧 Context 全不合规，且旧兜底命令会连带截断聊天历史 [已证实] `9199055a`。
- **中文群估算偏差**：`length/4` 让中文历史被低估到 1/4，GC/收尾/工具上限全部「反应过慢」；修复后同一阈值在中文群会更早生效 [已证实] PR #102 与 devlog。

### 7. 后续调整与可总结的经验

后续调整（事实）[已证实]：
1. `/cut_topic` 从「改 history 切点」升级为「同时清空 Conversation Context」，并在 `19935ee1` 按 Conversation（forum topic）收窄 [已证实] 设计文档 §8.5 + `ec77405c` + `19935ee1`。
2. 预算变化（context_window / max_output_tokens）成为 Context 重建的第二种触发条件，并引入 `generation` 写栅栏与 `/rebuild_context` [已证实] `9199055a`。
3. internal context 的最终结局是删除，而非继续旁路注入：工具结果只作为普通 toolResult 留在 canonical history [已证实] `f3d025a5`。
4. 短期记忆（`add_memory`）被 Memo Pad 整体取代 [已证实] `b6be594d`。
5. 所有 token 估算收敛到唯一函数并改为 CJK 感知 [已证实] `41737adc`。
6. `agent` 配置段可整体省略，`idle_grace_seconds` 缺省 0 [已证实] `82eae7a9`。**生产实际用的取值无法还原**（`dev-data/` 禁读，且没有其他来源记录线上配置）[无法还原]。

经验（只写来源里用户自己说过的结论，其余标推断）：
- 用户原话：「这个模式实际上没能用上，目前在线上只会开 1 并发」——不以「配置里支持」判断「线上在用」[已证实] 消息 65。
- 用户原话：「不在技术上保留「两种模式」……如果试运行出现问题就会直接回滚数据」——破坏式切换 + 数据回滚被当作降低维护成本的手段 [已证实] 消息 70。
- 用户原话：「pause 功能是在几次翻车以后加上的，算是惨痛的经验」——急停/切历史这类硬控制来自事故，而不是设计阶段 [已证实] 线程 `ext-openai-nqyrq1g` 消息 6。
- [推断] 「连续性」的收益与「话题串味」的成本是同一枚硬币：一份 transcript 承载同一 Conversation 的全部话题，issue #3 提的正是这个话题（依据：issue #3 描述 + 当前文档「Context 粒度 = Conversation」；无任何来源把二者因果连接）。
- [推断] 这类重构的主要风险不在算法，而在**多处状态的同步**：三份历史（canonical / `Agent.state.messages` / loop context）+ 一份 header + 引用 `source_seq`，9/14 当天四个缺陷里有三个属于此（依据：`95ec39b1`、`ec77405c`、`4052e570` 的提交说明）。
- [推断] token 估算/预算是这套设计的长期维护负担：口径（是/否含缓存）3 天内反转一次，估算口径（ASCII / CJK）两个月后再改一次，且每次改都会改变 GC 的触发时机（依据：`93469dcd`/`fa231a29`/`41737adc`）。

## 证据等级汇总

- **已证实：**
  - 重构前主通道是「冻结快照重渲染成 userPrompt」+ 每次 `reset()`（设计文档 §1、`5b7b00ac~1` 代码）。
  - 「外挂上下文」= `internal_contexts`（`b3b1acee` 2026-08-31 引入，`f3d025a5` 2026-09-28 删除）。
  - 8/27 两起真实群聊事故有用户本人贴出的原文，且 `/cut_topic` 的动机被用户当晚原话点名，次日提交。
  - 9/13 的范式需求（含「不摘要、只丢弃」）出自用户本人消息。
  - 9/14 上线的实现与当天四项修复的 hash、日期、标题、症状。
  - 后续 GC 预算修复、internal context 删除、Memo Pad 取代短期记忆、预算重建、CJK 估算。
  - issue #3 的存在、提出者、时间、状态（OPEN、无维护者回复）。
- **基于证据的推断：**
  - 「不做摘要」的理由是缓存/前缀成本：依据是设计文档 §2.4.4 的 `cache_control` 论证 + §4.4 的 system prompt 稳定化动机；但这两处论证的是**裁剪粒度**与**prefix 稳定**，没有一处把「不摘要」与成本直接连起来。
  - 8/27 事故 → 9/13 重构的因果：依据是同一作者、同一群、两周内、且事故方向（历史污染、自我强化）与重构目标（连续 transcript）表面吻合；但**没有任何来源写动机**，且当天事故的直接产出是 `/cut_topic`（8/28）与既有的 `/pause`，不是连续 Context。
  - issue #3「串味」与连续 Context 的关系：依据是 Context 粒度为 Conversation、全部话题在同一 transcript；但 issue 未提架构，也无人回应。
  - 「多处状态同步」是主要风险：依据是当天三个缺陷的提交说明。
- **无法还原：**
  - 用户选择「丢弃而非摘要」的原始理由（无原话、无记录）。
  - 「反复回旧消息」这一说法的具体机制（群聊原文只有这句，没有复现记录）。
  - issue #3「串味」的触发频率、影响面与是否被后续改动缓解。
  - 线上 `agent.context.idle_grace_seconds`、`retained_sends_*` 的实际取值与长活 Invocation 是否真的在跑（`dev-data/` 不在授权范围）。
  - `0fdd8637` 记忆所说的「已移除」在 2026-09-17 当时对应哪一步操作（见下节）。

## 协调者提供的线索中，核查后不成立或有出入的

1. **`028d761b` 不是「外挂上下文」的前身** —— 它是**短期记忆**（`add_memory` / `delete_memory`，150 字上限、TTL 默认 1 天），作为 `<memory_list>` 进 system prompt [已证实] `git show 028d761b`、`#memoryPrompt`。真正被称为「外挂上下文」的是 2026-08-31 的 `internal_contexts`（`b3b1acee`）。短期记忆的寿命也不一样：它一直到 2026-10-30 `b6be594d` 才被 Memo Pad 取代。
2. **`0fdd8637`（2026-09-17「外挂上下文机制已移除」）与 git 时间线对不上**：`internal_contexts` 移出 **system prompt** 是 2026-09-14 `5b7b00ac`（memory 里「旧 invocation 的 tool call 可由后续继承」正是指这次），**整表删除**是 2026-09-28 `f3d025a5`（迁移 `021`）。2026-09-17 当天没有任何与它相关的提交；这条记忆更像对 9/14 变更的事后总结，「已完成移除」在 9/17 时并不成立（表还在，仍按批注入）。
3. **「跨 invocation 状态靠外挂上下文 / 短期记忆传递」这个提法漏掉了主通道**：连续性主要来自 SQLite 冻结快照的重新渲染（`<untrusted_telegram_history>`），外挂上下文与短期记忆只是补充。把前者写成「外挂上下文机制」会让「移除」的对象看起来是历史重渲染，而历史重渲染恰恰**没有**被删除——它至今仍在，只用于冷启动与「从未进入 transcript 的消息」[已证实] 当前 `agent-doc/telegram-agent-flow.md`「历史不再被重新渲染成 `<untrusted_telegram_history>`；它由 transcript 本身承载。只有两种情况例外……」。
4. **`ddfc5d72` 的动机不是「为连续 Context 铺垫」**，而是 8/27 炸鸡事故的直接产物（用户 19:55 原话 → 次日提交）。它在后续设计里的角色是反过来的：设计文档 §8.5 要求 `/cut_topic` **扩展**语义去清空 Context，理由是「既有命令的正确性」，属于配套修补而非动机 [已证实] 设计文档 §8.5。
5. **`4f64f56b` / `5b7b00ac` 及三条修复的 hash、日期、标题全部核实无误**，但线索漏了同日另外三条：`b162e7a7`（节拍锚点，02:36）、`56480cd5`（命令的 Conversation 解析，18:17）、`6a7e3547`（收尾轮 + Sticker 目录 + 发送窗口，20:18）。其中 `b162e7a7` 是「1.4 秒 6 条消息 → 6 次注入」这次**设计级偏差**的修复，比三条列出的修复更贴近案例主题。
6. **`ext-openai-nqyrq1g` 确实是「群聊叙事惯性分析」**（8 个消息），事件日期 2026-08-27、导入日期 2026-09-12 [已证实]。但同晚更直接的「上下文污染治理」原文在另一条线索未提及的线程 `ext-openai-ngywxir`（炸鸡事故 + `Q` 冲洗 + `cut context` 决定），本案例的主要真实事件证据在那条里。
7. **issue #3 与「与本案例是否相关」**：确实是「多话题串味」，但提出者不是用户本人（`beiwater`，外部贡献者），2026-10-03 提出、至今 OPEN、无任何维护者回复，仓库里也没有对应实现 [已证实]。把它写成「连续 Context 的副作用」不成立（无来源），写成「与连续 Context 相关的未解决反馈」成立。
8. **「不做摘要只按 checkpoint 丢弃」的「prompt cache 成本」理由没有原文支撑**：用户只给了规则（需求第 5 条）；缓存成本论证在设计文档里针对的是「GC 大步跳跃」与「system prompt 稳定化」。若要写「因为缓存成本所以不摘要」，必须标为推断。

## 来源清单

**Git（均在 `develop`，`git log` 实读）**
`6ee5a4e8` 2026-08-16 · `aa7eac68` 2026-08-20 · `028d761b` 2026-08-20 · `ddfc5d72` 2026-08-28 · `b3b1acee` 2026-08-31 · `4f64f56b` 2026-09-13 · `5b7b00ac` 2026-09-14 · `b162e7a7` 2026-09-14 · `95ec39b1` 2026-09-14 · `ec77405c` 2026-09-14 · `56480cd5` 2026-09-14 · `4052e570` 2026-09-14 · `6a7e3547` 2026-09-14 · `b80a9275` 2026-09-14 · `93469dcd` 2026-09-22 · `fa231a29` 2026-09-25 · `94e73d8c` 2026-09-26 · `fa56c090` 2026-09-26 · `19935ee1` 2026-09-26 · `f3d025a5` 2026-09-28 · `82eae7a9` 2026-10-19 · `b6be594d` 2026-10-30 · `9199055a` 2026-11-04 · `41737adc` 2026-11-17（PR #102，合并 `a17df3fa` 2026-11-18）

**PR / Issue**
- PR #102 Make token estimates CJK-aware（MERGED 2026-11-17T16:16:50Z，author tcdw）
- Issue #3「群里同时聊几个话题时 回复有点串味」（OPEN，author beiwater，2026-10-03T10:40:18Z，仅作者自己一条截图评论）

**仓库内文档**
- `agent-doc/design/archived/20260913 连续 Context 与长活 Invocation 设计计划.md`（2026-10-16 由 `ed7d99e5` 移入 archived；`4f64f56b` 建立，`b162e7a7` 补实施注记）
- `agent-doc/design/archived/20260819 记忆系统.md`
- `agent-doc/devlogs/20260922-token-usage-excludes-cache.md`、`20260925-token-budget-counts-cache.md`、`20260926-gc-token-pressure.md`、`20260926-injection-ack-and-cache-eviction.md`、`20260928-persistent-tasks-and-live-receipts.md`、`20261104-context-budget-rebuild.md`、`20261117-cjk-aware-token-estimate.md`
- `agent-doc/telegram-agent-flow.md`「Context 生命周期」「Context GC」「Bot Commands」段（当前行为）
- `src/platform/config/resolve.ts`（`AGENT_DEFAULTS.context`）

**Nowledge Mem（只读）**
- 线程 `claude-code-4581236c-a8e4-4d74-98ae-af76a54cb9fa`「Agent Context 生命周期与跨 invocation 引用修复」（387 条；用户消息 index 0/40/50/65/70/235/238/267/351）
- 线程 `ext-openai-ngywxir`「上下文污染治理分析」（事件 2026-08-27，导入 2026-09-12；消息 0–4）
- 线程 `ext-openai-nqyrq1g`「群聊叙事惯性分析」（事件 2026-08-27，导入 2026-09-12；消息 0/1/4/6/7）
- memory `0fdd8637-bca5-4a79-b760-c4bd67c2fbb1`「外挂上下文机制已移除」（2026-09-17）
- memory `68e214de-406c-4c67-875f-f3a3d9d8ab4d`「Context GC 应保留系统提示，并依据当前模型在安全边界丢弃旧历史」（2026-09-14）
- memory `f3d0daa9-8975-4081-bc6a-8fe77052e90f`（2026-09-14，产品需求仍在调研）
- memory `9d772064-7f0b-4066-bf16-072531d71705`（2026-09-14，明确标注「Context 持久化与 checkpoint/GC 属于拟议设计」）
- memory `crystal_54b5c21fd76e`（2026-09-15）、`crystal_01cfdd89642a`（2026-11-02）、`b4cf3b9d-969a-48a0-af1c-4d0351f971a0`（2026-10-28）
