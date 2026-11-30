# 案例 W2：存在感过载与参与控制 —— 从「默认沉默」prompt 到 /pause、活跃时段、/ignoreme、/ask

> 调查范围：`tuuject/surowan`，develop 分支 head `9cd9a729`（2026-11-29）。只读核查，未修改仓库、未跑测试、未启动服务。
> 全文 `[已证实]` = 来源里明确写出；`[推断]` = 时间或机制相邻但来源未写动机；`[无法还原]` = 查不到。
> 只读声明：本次未写入仓库任何文件。核查前后 `git status --porcelain` 只显示一个未跟踪目录 `apps/docs/content/docs/`，其 mtime 为 2026-11-28 14:58（早于本次会话），非本次产生。

## 一句话结论

这个案例里真正被反复推翻重来的不是「怎么让 Bot 少说话」，而是**「参与倾向该由哪一层负责」**：2026-08 到 09 作者把「默认沉默」写进内置 prompt，2026-09-19 又明确把它撤出（`0c5d2c3b`，原则落进 AGENTS.md），此后所有参与控制都做成 runtime 准入（`/pause`、活跃时段、`ignored_user_ids`、概率调度）或归给运营者人格（PR #42），到 2026-11 干脆加了「完全不被群友消息触发」的 `/ask` 模式 —— 而作者自己承认这一步与「读群里的空气」的产品理念**相悖**。[已证实]（`0c5d2c3b` commit body；`doc/design/done/20261117-ask-command.md`「为什么要做？」）

## 时间线

| 日期 | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-07-31 | 仓库外：用户贴出含 Q1–Q4 伪代码的群聊回复判定 prompt（`keep_slient` 拼写错误、提到旧名「雪乃碗」） | 用户思考 | 线程 `ext-openai-nx25s48` msg 0、2（`role: user`） |
| 2026-08-15 | 仓库首个提交：Telegram Bot 设计文档 | 提交 | `e92c1659` 2026-08-15 Add Telegram bot design documents |
| 2026-08-16 | 首个实现提交，系统提示里有「私聊积极参与 / 群聊默认沉默」两句 | 提交 | `6ee5a4e8` 2026-08-16 Implement Telegram agent bot（`src/context-builder.ts:95-97`） |
| 2026-08-18 02:59Z | 用户：「塑料碗的话语感觉还是有点多」，怀疑是低频群导致每句话各开一个 Bucket，附 10:44–10:58 聊天记录 | 真实事件 | 线程 `ext-openai-ryuolc` msg 0；同文另发一份见 `omp-01a012dd-9a57-7000-a0aa-afc38eec864d` msg 0 |
| 2026-08-18 11:06+08 | Bucket 窗口改为可配置 | 提交 | `49f4922a` 2026-08-18 Make bucket window configurable |
| 2026-08-18 03:18Z | 用户提出「每 5 条消息才触发 bucket 创建」，条数可配置 | 用户思考 | 线程 `omp-01a012dd` msg 28 |
| 2026-08-18 16:11+08 | 落地为 `bucket_message_threshold`（装满 N 条提前关闭 Bucket） | 提交 | `fd7bfff5` 2026-08-18 Add telegram.bucket_message_threshold for early bucket closure |
| 2026-08-19 13:00Z | 用户口述固定节拍设计：会话期间新消息进下一 Bucket，下次启动 = max(上次启动+window, 上次结束) | 用户思考 | 线程 `omp-01a01a13-f9be-7000-b43a-980488ddba17` msg 0 |
| 2026-08-19 21:47+08 | 按该设计实现「按 Chat 串行 + 固定节拍」 | 提交 | `030223ab` 2026-08-19 Serialize agent sessions per chat with fixed cadence |
| 2026-08-20 07:10Z | 用户要 pause / resume / status 三个命令：「暂停在本群的互动」 | 用户思考 | 线程 `omp-01a01d96-1fb2-7000-8487-11832a949fe4` msg 0 |
| 2026-08-20 15:42+08 | 落地 `/pause`、`/resume`、`/status`，管理员门控 | 提交 | `aa7eac68` 2026-08-20 Add pause, resume and status commands with admin gating |
| 2026-08-23/24 | 睡眠系统设计（按全局 token budget 触发 `zzz`）→ 实现 | 设计 + 提交 | `agent-doc/design/archived/20260823 睡眠系统.md`；`ba279111` 2026-08-24 Implement bot sleep system |
| 2026-08-25 09:10Z | 用户让排查两条 Bot 消息的原始间隔（审计显示 09:09:06 与 09:09:18，两次独立 Invocation） | 真实事件 | 线程 `omp-01a0382f-3e6f-7465-9c49-a2d917efeb06` msg 0 及 msg 20/28 工具输出 |
| 2026-08-26 14:47+08 | Sticker 触发开关，默认关闭 | 提交 | `9fca3087` 2026-08-26 Add sticker invocation trigger switch |
| 2026-08-26 07:37Z | 用户贴 15:20–15:37（17 分钟）聊天记录：Bot 几乎对每个话头都接 | 真实事件 | 线程 `ext-openai-n5b61m5` msg 2（`role: user`） |
| 2026-08-26 07:38Z | 用户：「所以我确实在采取一些缓解措施，比如把塑料碗的节拍调低。」 | 用户思考 | 线程 `ext-openai-n5b61m5` msg 4 |
| 2026-08-26 07:39Z | 用户通报：加了 MarkdownV2、「现在群友单纯发 sticker 不会触发 Invocation 了」、修好 Bot 专属 sticker | 用户思考 | 线程 `ext-openai-n5b61m5` msg 6 |
| 2026-08-26 07:46Z | 用户：「所以我的敏感词过滤计划实际上没有实装。」 | 用户思考 | 线程 `ext-openai-n5b61m5` msg 10 |
| 2026-08-27 21:16+08 | 真实群里出现「叙事惯性」式脑补，用户当场发 `/pause@TcdwLobsterBot` | 真实事件 | 线程 `ext-openai-nqyrq1g` msg 4（用户粘贴的聊天记录） |
| 2026-08-27 13:25Z | 用户：「塑料碗的 pause 功能是在几次翻车以后加上的，算是惨痛的经验」 | 用户思考 | 线程 `ext-openai-nqyrq1g` msg 6 |
| 2026-08-31 | 抽成 `src/agent-protocol.ts`，把「群聊默认沉默」升级为 Core Protocol 规则 | 提交 | `8ddd9543` 2026-08-31 Refine agent protocol and tool guidance |
| 2026-09-02 17:23Z | 用户：「确实是被有意设计为非必要不发长回复」 | 用户思考 | 线程 `ext-openai-n52jpqs` msg 0 |
| 2026-09-04 | 新增 `ignored_user_ids`（管理员按人屏蔽） | 提交 | `d4d3018a` 2026-09-04 Ignore configured Telegram users |
| 2026-09-11 | 定时活跃模式设计（含用户需求原文）→ 同日实现 | 设计 + 提交 | `3053230f`；`a30d931d` 2026-09-11 Implement scheduled participation with attention windows；`agent-doc/design/archived/20260911 定时活跃模式设计计划.md` |
| 2026-09-19 | 从内置 prompt 删除参与倾向；AGENTS.md 写入「runtime 不规定参与倾向」 | 提交 | `0c5d2c3b` 2026-09-19 Remove participation bias from the system prompt |
| 2026-10-05 | 自助忽略命令 `/ignoreme` `/unignoreme` | 提交 | `937010fc` 2026-10-05 Add self-service ignore commands |
| 2026-10-07 | 记忆：承认群聊表现失败，转入 replay/eval 驱动调优 | 用户思考 | 记忆 `0535492c-0474-4500-a463-653b0aeb394b`；配套代码 `3762feb1` 2026-10-06、`e532983a` 2026-10-07 |
| 2026-10-14 | 群友发 `/unignoreme` 后 Bot 不回话，排查结论：unignoreme 正常，模型没调 `send` | 真实事件 + 反馈 | 线程 `claude-code-8a57627b-56d9-4de6-b227-5d6c0632a6fb` msg 0 与末条诊断 |
| 2026-10-17 | PR #12：面板可编辑每群活跃时段，participation 改为热更新 | 提交 | PR #12（merged 2026-10-17T10:17:41Z） |
| 2026-10-20 | 主动回复概率调度（含硬保底） | 提交 | `99a48e97` 2026-10-20 Add proactive reply probability scheduling |
| 2026-10-24 | PRD（on hold）：「概率回复是符合预期的：某个大型群聊可以稳定低频触发 Invocation」 | 用户思考 | `doc/design/on-hold/20261024-proactive-reply-audit.md` 状态段 |
| 2026-10-28 07:30Z | 审计 43 次 Invocation，只有 2 次发消息（4.7%），41 次零工具调用；38/41 决策文本以「没被直接问」为由 | 真实事件 + 反馈 | 线程 `omp-01a18166-0c6a-72b8-b994-d4fc3dcbc023` msg 24、25 |
| 2026-10-29 07:14Z | 用户：「有没有对模型什么时候回复做出明确的指示？如果有，我会希望予以删除，给模型和用户自主调节的余地。」 | 用户思考 | 线程 `claude-code-be491a13-23b2-468d-9646-53bbf92ffde0` msg 0；记忆 `30a474a4-0a42-4027-9827-899a62bbe1aa` |
| 2026-10-29 | PR #42 删除内置 prompt 与工具描述里的回复闸门 | 提交 | `ca749baa` 2026-10-29；PR #42（merged 2026-10-29T07:41:10Z，merge `7eaa4f78`） |
| 2026-11-02 | Chat 可允许成员自己 `/pause`（`pause_by_members`），`/resume` 仍限管理员 | 提交 | `92cbe4a9` 2026-11-02 Let a Chat open /pause to its members |
| 2026-11-16 | PRD（on hold）：`/ignoreme` 连带排除回复者，用户自评「误伤看起来过于严重」 | 用户思考 | `doc/design/on-hold/20261116-ignoreme-reply-exclusion.md`；`91f22c21` 2026-11-16；线程 `claude-code-1e61e8bb-9b29-4e2d-91ba-adc3fdf3a770` msg 0、12 |
| 2026-11-17 | 用户 PSA 推文 + PRD 提交 | 用户思考 + 提交 | 线程 `claude-code-1321a8a5-c290-403f-b3a1-010f5f420047` msg 0；`a4fa653e` 2026-11-17 Add PRD for explicit /ask invocation |
| 2026-11-18 | `/ask` + `ask_only` 实现 | 提交 | `e18e54ea` 2026-11-18；PR #103（merged 2026-11-17T17:45:05Z，merge `f891bc27`）；devlog `agent-doc/devlogs/20261118-ask-command.md` |
| 2026-11-20 | PRD 归档进 `doc/design/done/` | 提交 | `a02ba230` 2026-11-20 Archive previous design doc |
| 2026-11-21 | Decisions 入场闸门 PR #124（属别的案例，此处不展开） | 提交 | `018bae37` 2026-11-21 Add the Decisions entry gate (#124) |

## 七个问题

### 1. 当时的产品状态及原有设计

- 仓库前的原型阶段就已经有一套显式判定：用户在 2026-07-31 贴出的 prompt 用 Q1–Q4 判断「是否直接互动 / 是否已回应过 / 不回复是否尴尬 / 是否明确要求回复」，伪代码只有 `reply` 与 `keep_silent` 两个出口，且「消息来自 bot」另有单独分支。[已证实]（线程 `ext-openai-nx25s48` msg 0、2，`role: user`）
- 仓库首个实现把「默认沉默」写成两句常量：私聊 `Participate actively when useful`，群聊 `Remain silent unless contributing clear value`。[已证实]（`6ee5a4e8` 2026-08-16，`src/context-builder.ts:95-97`）
- 2026-08-31 这两句升级为 `CORE_AGENT_PROTOCOL` 的一条硬规则，并额外加入「不要重复 `sent_by_bot` 历史里已有的回应」，同时 conversation mode 行变成「群聊：除非新消息值得有用回应，否则优先沉默」。[已证实]（`8ddd9543` 2026-08-31，`src/agent-protocol.ts` 新增 + `src/context-builder.ts`）
- 触发侧的设计：任何合规人类消息都会开 Bucket 并触发 Invocation，是否发言交给模型 —— 这是 2026-09-11 设计文档对「今日行为」的自述。[已证实]（`agent-doc/design/archived/20260911 定时活跃模式设计计划.md` §1「今日行为是…」）
- 私聊与群聊的默认差异、以及「私聊不受参与闸门影响」被写进设计与代码。[已证实]（同上 §3 第 8 条；`src/platform/participation.ts`）

### 2. 真实使用中发生的事件或暴露的问题

- **2026-08-18 逐条接话**：用户贴出的 10:44–10:58 记录里，Bot 对几乎每条群友消息各回一条，包括 sticker 与「pass」双关被连续回答两次。[已证实]（线程 `ext-openai-ryuolc` msg 0 的聊天记录原文；同文 `omp-01a012dd` msg 0）
- **2026-08-25 12 秒内两条**：用户要求排查两条 Bot 消息的原始间隔，审计显示两次独立 Invocation 的 send 分别在 09:09:06 与 09:09:18 UTC。[已证实]（线程 `omp-01a0382f` msg 0、msg 20、msg 28 的工具输出）
- **2026-08-26 17 分钟刷屏**：15:20–15:37 的日志里 Bot 密集接梗（用户原话只是把日志贴出来，判断词是 AI 说的，见「不成立或有出入」一节）。[已证实]（线程 `ext-openai-n5b61m5` msg 2）
- **2026-08-27 叙事惯性 + 现场急停**：Bot 把群友说自己被两边拉黑的一句话改写成「因为中立被两边封杀」，又把「两派互相 block 签名者」脑补成「中立路人被双倍拉黑」；用户随即在群里发 `/pause@TcdwLobsterBot`，Bot 回「已暂停本群互动，发送 /resume 可恢复。」[已证实]（线程 `ext-openai-nqyrq1g` msg 4 的聊天记录、msg 0）
- **反向失败：过度沉默**。2026-10-14 群友问塑料碗是否看得到消息、是不是 token 不够了（转述），排查结论是 `unignoreme` 正常、模型连续多轮 `sends_used=0`。[已证实]（线程 `claude-code-8a57627b` 末条诊断：`5417` 到 `5425` 全部 `sends_used=0`）
- **反向失败：4.7%**。2026-10-28 审计 Invocation 7117–7159 共 43 次，仅 7118、7129 发过消息（4.7%），两次都是被点名；41 次零工具调用，38 次决策文本以「未被直接询问」为由。[已证实]（线程 `omp-01a18166` msg 24、25 的审计输出）
- 同一份审计里的现场记录：有群友说群里冷清，有人问它怎么不回消息、是不是出了故障（转述）。[已证实]（同上 msg 15）

### 3. 用户的思考与考虑过的方案（含被否决的方案）

**被采用的方向**

- **调低节拍**：用户自己给出的诊断是「这个群发言频率不高，导致每句话都会创建一个 bucket」，随后明确说「把塑料碗的节拍调低」。[已证实]（`ext-openai-ryuolc` msg 0；`ext-openai-n5b61m5` msg 4）
- **固定节拍（cadence）**：用户口述了完整设计 —— 会话未结束不开新会话、期间新消息进下一个 Bucket、下次启动时间 = max(上次启动 + `bucket_window_seconds`, 上次结束)、会话结束但没新消息就不开新会话。[已证实]（`omp-01a01a13` msg 0，2026-08-19；次日 `030223ab` 实现）
- **按条数提前收桶**：用户提出「每 5 条消息才会触发 bucket 创建」，条数可配置。[已证实]（`omp-01a012dd` msg 28，2026-08-18 03:18Z）
  - 落地形态与用户原话不完全一致：`fd7bfff5` 实现的是「装满 N 条就提前关闭正在收集的 Bucket」，时间窗口仍是最长等待，而不是「攒够 5 条才开 Bucket」。这一差异来源未写明。[推断]（依据：`fd7bfff5` commit body「closes a collecting bucket once it contains enough messages」与用户原话「每 5 条消息才会触发 bucket 创建」语义不同；同日提交，时间相邻）
- **硬开关优先于 prompt 雕琢**：用户在 2026-08-20 直接要 `/pause`「暂停在本群的互动」。[已证实]（`omp-01a01d96` msg 0）事后自述「pause 功能是在几次翻车以后加上的，算是惨痛的经验」。[已证实]（`ext-openai-nqyrq1g` msg 6）
- **按人屏蔽**：管理员侧先有 `ignored_user_ids`（2026-09-04），再补自助 `/ignoreme`（2026-10-05）。[已证实]（`d4d3018a`、`937010fc`）
- **显式唤起**：`/ask` + `ask_only`，让管理员把群设成「完全不被群友消息触发」。[已证实]（`doc/design/done/20261117-ask-command.md`「希望实现什么？」）

**被否决 / 暂缓的方案**

- **敏感词前置过滤**：做过计划，最终没实装。用户原话「所以我的敏感词过滤计划实际上没有实装。」[已证实]（`ext-openai-n5b61m5` msg 10）
- **`/ignoreme` 连带排除回复者**：用户自评「这个的误伤看起来过于严重，会考虑暂缓」，PRD 落成 on-hold。[已证实]（`doc/design/on-hold/20261116-ignoreme-reply-exclusion.md` 状态段；线程 `claude-code-1e61e8bb` msg 0、12）
- **主动回复抽卡审计**：on-hold，理由是「这个功能性价比不高。实际观察下来，概率回复是符合预期的」。[已证实]（`doc/design/on-hold/20261024-proactive-reply-audit.md` 状态段）
- **在内置 prompt 里规定回复倾向**：2026-10-29 被明确否决 ——「把这些限制全部删掉，不要在系统提示词的层面做。应该叫用户在全局提示词进行约束。」[已证实]（`claude-code-be491a13` msg 4）
- **AI 提出的「总原则：默认保持沉默」**（2026-07-31 线程最后一条 assistant 建议）是否被用户采纳，线程里没有用户回应。[无法还原]

### 4. 最终设计决策及理由

1. **参与倾向退出内置 prompt，成为人格与运营者的责任**。2026-09-19 的 commit body 写明：「the stable prompt no longer tells the model when to speak. Participation stays a runtime concern (allowlist and participation gates), personality stays in the persona prompt.」同提交把 AGENTS.md 的「私聊积极、群聊克制；模型可以选择不回复」换成「是否发言由模型自行决定；runtime 不规定参与倾向，性格与表达只由人格 Prompt 承担」。[已证实]（`0c5d2c3b` 2026-09-19）
2. **2026-10-29 把同一条原则推进到工具描述层**。用户的原话是「给模型和用户自主调节的余地」，PR #42 的 body 列出删除项（core protocol 的「decide whether acting or speaking adds value」、「warranted」要求、`send`/`send_reply`/`typing` 描述里的克制措辞），并明确保留循环与重复守卫。[已证实]（线程 `claude-code-be491a13` msg 0、4；PR #42 body；`ca749baa`）
3. **准入控制做成 runtime 闸门，且默认关闭**。活跃时段/关键词/注意力窗口的设计自述是「产物是一个『管理员可控的互动活跃度』开关，不改变模型的表达自由：静默期只是不给模型开会话」，且「无 participation 配置时行为与今日完全一致」。[已证实]（`agent-doc/design/archived/20260911 定时活跃模式设计计划.md` §1、§3 第 13 条）
4. **`/pause` 是管理员级硬停，`/resume` 始终管理员专属**。2026-11-02 才允许 Chat 自行开启「成员可 pause」（`pause_by_members`），commit body 的理由是「a Chat whose members may silence the bot still needs an admin to bring it back」。[已证实]（`92cbe4a9` 2026-11-02）
5. **`/ask` 的动机是扩大接纳面，明知与核心理念相悖**。用户 PSA 推文原话：「虽然这样的塑料碗表现完全跟我的『塑料碗会自己读群里的空气判断是否回答』相悖……就是了。但是我觉得，要让更多的人能够接纳基于 LLM 的群宠，可以从显式互动的方式开始。」PRD「为什么要做？」一节复述了同一理由。[已证实]（线程 `claude-code-1321a8a5` msg 0；`doc/design/done/20261117-ask-command.md`）
6. **ask-only 下「一条 `/ask` 换一次回应」是用户裁决的**：用户原话「在完全不开启主动回复的群聊，内部抽象可以这样做，就是发起一个 0 秒的 bucket，里面只有这一条消息」，并否决「@ / 回复 / 关键词还能唤起」。[已证实]（线程 `claude-code-1321a8a5` msg 17、19）
7. **产品哲学上的定位是「群宠」，不是应答机器人**：2026-10-14 记忆记录用户明确反对人机恋式 Companion 定位，要求「让真人之间的互动仍是中心」；2026-10-20 概率调度规格复述「产品定位是『赛博群友』，而不是对每条群消息都作出响应的自动应答机器人」。[已证实]（记忆 `1ff69d76-a917-4ca4-8789-e0a777e7aa05`；`agent-doc/devlogs/20261020-proactive-reply-scheduling.md` §背景）

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `6ee5a4e8` | 2026-08-16 | Implement Telegram agent bot | 首版 prompt 里私聊/群聊两句参与倾向（`src/context-builder.ts`） |
| `49f4922a` | 2026-08-18 | Make bucket window configurable | `bucket_window_seconds` 可配 |
| `fd7bfff5` | 2026-08-18 | Add telegram.bucket_message_threshold for early bucket closure | 新增可选 1–100 条阈值，装满提前收桶；时间窗口降级为兜底 |
| `030223ab` | 2026-08-19 | Serialize agent sessions per chat with fixed cadence | 按 Chat 串行，下一会话启动 = max(上次启动+window, 上次结束)；Bucket 状态机改写 |
| `aa7eac68` | 2026-08-20 | Add pause, resume and status commands with admin gating | 新增 `chat_pause` 表（迁移 007/008）、`src/bot-commands.ts`、管理员门控；pause 会把收集中的 Bucket 置 `expired`/`chat_paused`、运行中的 Invocation 置 `aborted`/`chat_paused` |
| `ba279111` | 2026-08-24 | Implement bot sleep system | 按全局 token budget 暴露 `zzz`、持久化 sleeping、阻止新会话 |
| `9fca3087` | 2026-08-26 | Add sticker invocation trigger switch | `telegram.sticker_trigger_enabled`，默认关闭：人类 Sticker 只能作为已有 Bucket 的 companion |
| `8ddd9543` | 2026-08-31 | Refine agent protocol and tool guidance | 新增 `src/agent-protocol.ts`，把「群聊优先沉默」升级为 Core Protocol，conversation mode 加「Silence is preferred…」 |
| `d4d3018a` | 2026-09-04 | Ignore configured Telegram users | 每 Chat `ignored_user_ids`，命中者消息在入库前丢弃 |
| `3053230f` | 2026-09-11 | Design scheduled participation with attention windows | 设计文档（含用户需求原文） |
| `a30d931d` | 2026-09-11 | Implement scheduled participation with attention windows | `src/platform/participation.ts`、`src/store/participation.ts`、迁移 `016_participation.sql`、`conversation_attention` |
| `0c5d2c3b` | 2026-09-19 | Remove participation bias from the system prompt | 删 Core Protocol 的「private-active / group-silence」句与 conversation mode 的群聊沉默子句；`AGENT_PROMPT_VERSION` 5→6；AGENTS.md 写入手则 |
| `937010fc` | 2026-10-05 | Add self-service ignore commands | `/ignoreme` `/unignoreme` 写 `ignored_user_ids`，`ignored_user_ids` 转为热更新字段；被忽略成员的命令只有这两条放行 |
| `99a48e97` | 2026-10-20 | Add proactive reply probability scheduling | `src/platform/proactive-reply.ts`，默认 `enabled=false`、base 0.2 / +0.1 / hard_pity 8；只拦非直接唤起 |
| `ca749baa` | 2026-10-29 | Remove reply gating from built-in prompts | `1-core-protocol.md`、`send`/`send_reply`/`typing` 描述、`allow_reply_message_multiple_times` 文案、`personality.md`；`AGENT_PROMPT_VERSION` 11→12 |
| `92cbe4a9` | 2026-11-02 | Let a Chat open /pause to its members | `pause_by_members` 热字段、Chats 页开关、私聊拒绝 |
| `e18e54ea` | 2026-11-18 | Add /ask command and ask-only participation mode | `participation.ask_only`、`trigger_kind='ask'`（迁移 `063_ask_participation.sql`）、0/0/0 节拍 Bucket、`/ignoreme` 成员放行 `/ask`、面板第四种参与模式 |
| `a4fa653e` | 2026-11-17 | Add PRD for explicit /ask invocation | PRD 原文提交到 `doc/design/` |
| `a02ba230` | 2026-11-20 | Archive previous design doc | PRD 移入 `doc/design/done/` |

PR：**#12**（2026-10-17，chat active-hours editing）、**#42**（2026-10-29，remove reply gating；merge `7eaa4f78`，`ca749baa` 是 PR 内提交，已用 `git merge-base --is-ancestor` 验证）、**#103**（2026-11-17，`/ask` + ask-only；merge `f891bc27`）、**#79**（2026-11-13，bucket timing 面板可编辑并热应用）、**#120**（2026-11-20，`/help` 让命令可见性按权限收敛）。[已证实]（`gh pr view` / `gh pr list` 输出）

### 6. 上线后的实际表现与反馈

- **Sticker 开关生效**：上线当天用户就通报「现在群友单纯发 sticker 不会触发 Invocation 了」。[已证实]（`ext-openai-n5b61m5` msg 6，2026-08-26T07:39Z，晚于 `9fca3087` 的 14:47+08:00）
- **`/pause` 被真实使用**：2026-08-27 在群里被用来切断叙事惯性刷屏。[已证实]（`ext-openai-nqyrq1g` msg 4）
- **回复长度得到认可（但这是长度不是频次）**：用户 2026-09-02 说「确实是被有意设计为非必要不发长回复……甚至不如目前塑料碗的那种设计，就是群友发一条它回一条简短的」。[已证实]（`ext-openai-n52jpqs` msg 0）
- **自我评估是失败**：2026-10-07 记忆记录用户承认「不会读空气、烦人、火上浇油」等失败，不再扩散到更多群，转做 replay/eval；「该闭嘴却说话」应视为高权重 failure。[已证实]（记忆 `0535492c`；同期 `3762feb1`/`e532983a` 提供 replay 能力）
- **`/ignoreme` 制造了「静默 vs 被忽略」的歧义**：2026-10-14 群友确认 `/unignoreme` 成功但仍收不到回应，排查结论是模型没调 `send`；用户自己也说「ignoreme 这个功能，我当时的实现非常力大砖飞」。[已证实]（`claude-code-8a57627b` msg 0 与末条诊断）
- **删除参与倾向之后，沉默过了头**：2026-10-28 审计 43 次 Invocation 仅 2 次发言（4.7%），41 次零工具调用；AI 的诊断是「它把『没有叫我』当成了接话的否决条件」。[已证实]（`omp-01a18166` msg 24、25）
- **概率调度被评价为符合预期**：2026-10-24 的 on-hold PRD 写「某个大型群聊可以稳定低频触发 Invocation」。[已证实]（`doc/design/on-hold/20261024-proactive-reply-audit.md`）
- **`/ask` 上线后的真实反馈：仓库内没有**。2026-11-18 之后的提交只有文档、`/help`、多 IM 铺路与 Decisions 闸门，没有针对 `/ask` 的行为修正提交。[已证实]（`git log --since=2026-11-17 --grep` 结果）PR #103 自己写明「未执行：真实 Telegram 群里的人工验收（菜单注册、匿名管理员 `/ask`、ask-only 群的实际唤起）」。[已证实]（PR #103 body「验证」末段）

### 7. 后续调整与可总结的经验

**后续调整（按时间）**

- 2026-11-02 允许 Chat 自助开启「成员可 pause」，`/resume` 仍限管理员。[已证实]（`92cbe4a9`）
- 2026-11-13 把 Bucket 节拍搬进面板并热应用（PR #79）—— 也就是把「调低节拍」从改配置文件变成可在线操作。[已证实]（PR #79 merged 2026-11-13T17:13:11Z）
- 2026-11-20 `/help` 让被忽略成员只看到自己还能用的命令，并附恢复提示。[已证实]（`5dd9168a`；`src/orchestration/bot-commands/help.ts` 的 `IGNORED_HELP_HINT`）
- 2026-11-21 Decisions 入场闸门（PR #124）与 send nudge 属于别的案例，此处只记存在。[已证实]（`018bae37`；`doc/design/on-hold/20261024-proactive-reply-audit.md` 无关）

**经验（只收录来源里用户自己说过的）**

- 「塑料碗的 pause 功能是在几次翻车以后加上的，算是惨痛的经验」——硬停开关是跑起来之后才需要的。[已证实]（`ext-openai-nqyrq1g` msg 6）
- 「塑料碗确实是被有意设计为非必要不发长回复」——克制是产品设计而不是模型偶然。[已证实]（`ext-openai-n52jpqs` msg 0）
- 「要让更多的人能够接纳基于 LLM 的群宠，可以从显式互动的方式开始。当大家发现其实塑料碗的表现没有那么烦人的时候，或许大家的信心就能上来吧」——`/ask` 是降低接纳门槛的手段，明知与核心理念冲突。[已证实]（`claude-code-1321a8a5` msg 0）
- 「把这些限制全部删掉，不要在系统提示词的层面做。应该叫用户在全局提示词进行约束。」——回复阈值属于人格配置，不属于内置 prompt。[已证实]（`claude-code-be491a13` msg 4）

**经验（推断，需标注）**

- 同一条「让 Bot 少说」的目标，作者从 prompt 层退到 runtime 层，是因为 prompt 层反复失效：08 月两次写死「群聊优先沉默」，到 10 月审计仍出现 4.7% 的极端沉默与叙事惯性脑补。[推断]（依据：`8ddd9543` 加码 → `0c5d2c3b` 撤销 → `omp-01a18166` 的 4.7% 审计；来源没有一句话把三者串成因果）
- 「存在感过载」在本项目里的解决路径是「先加机制、再按真实数据回收」，与 2026-10-07 记忆里的 eval 化转向一致。[推断]（依据：`0535492c` 记忆 + 2026-10-24 on-hold 与 2026-11-16 on-hold 两份 PRD 的回收决定）

## 证据等级汇总

**已证实**

- 内置 prompt 的「默认沉默」存在区间：`6ee5a4e8`（2026-08-16）→ `8ddd9543`（2026-08-31）加码 → `0c5d2c3b`（2026-09-19）删除。[已证实]（三次 `git show`）
- 「runtime 不规定参与倾向」这条原则由 `0c5d2c3b` 引入 AGENTS.md，且 `git log -S` 显示该句在 2026-09-19 之前不存在。[已证实]（`git log -S"runtime 不规定参与倾向"` 只命中 `0c5d2c3b`）
- `/pause` 是用户 2026-08-20 主动要求的，同日 32 分钟后落地；动机自述是「几次翻车以后」。[已证实]（`omp-01a01d96` msg 0；`aa7eac68`；`ext-openai-nqyrq1g` msg 6）
- 2026-10-29 的回复闸门删除是用户明确要求的「给模型和用户自主调节的余地」。[已证实]（`claude-code-be491a13` msg 0、4；PR #42）
- `/ask` 与 ask-only 已合并上线（PR #103，2026-11-17）。[已证实]（`gh pr view 103`、`e18e54ea`、`f891bc27`）
- `ignored_user_ids`（管理员侧，2026-09-04）与 `/ignoreme`（自助侧，2026-10-05）是两步，不是一次改动。[已证实]（`d4d3018a`、`937010fc`）
- 睡眠系统的动机是 token 预算而不是存在感。[已证实]（`agent-doc/design/archived/20260823 睡眠系统.md`「睡眠的主要目的，是避免在当日 budget 即将耗尽时继续产生新的昂贵 session」）

**基于证据的推断**

- 「每 5 条消息才开 Bucket」被实现成「装满 N 条提前收桶」。[推断]（依据：`omp-01a012dd` msg 28 原话 vs `fd7bfff5` commit body；同日，无 commit 说明改动理由）
- `030223ab`（固定节拍）是对 2026-08-18「逐条接话」的直接回应。[推断]（依据：用户在 08-18 提出节拍/条数两条思路，08-19 口述 cadence 设计并次日实现；commit body 未提动机）
- 4.7% 的过度沉默是 `0c5d2c3b` 移除参与倾向的副作用。[推断]（依据：移除前 08-31 的 prompt 明确写「群聊优先沉默」，移除后只剩模型自行判断；但 10-28 的配置快照里全局 `participation.active_windows` 仍是 `00:00-24:00`、该群 `proactive_reply` 为 enabled，多因素叠加，来源未做归因）
- `/ignoreme` 的引入动机包含「被忽略成员连命令都被丢弃、无法自救」。[推断]（依据：`937010fc` 对文档的改动写明「命令同样被丢弃，只有实时新消息中的 `/ignoreme`、`/unignoreme` 放行，供成员自行加入或取消忽略」；commit body 为空）

**无法还原**

- 2026-08-18 那天用户是否真的「收紧了默认沉默 prompt」。仓库里没有对应提交，线程里也没有用户表态。[无法还原]
- `/pause` 的第一次「翻车」具体是什么事件、发生在 2026-08-16 到 08-20 之间的哪一天。[无法还原]
- `/ask` 上线后（2026-11-18 之后）在真实群里的表现与群友反馈。[无法还原]（仓库 head 2026-11-29 前无相关提交；PR #103 自述未做真实 Telegram 验收）
- ask-only 模式实际被哪些群启用、启用后的回复率。[无法还原]（配置在 `dev-data/`，按约束未读取）

## 协调者提供的线索中，核查后不成立或有出入的

1. **「2026-08-18 收紧『默认沉默』prompt」不成立。** 仓库 prompt 里 `Remain silent unless` 只出现在 `6ee5a4e8`（2026-08-16）和 `8ddd9543`（2026-08-31）两个提交，08-18 没有任何 prompt 提交；当天的提交是 `49f4922a`（窗口可配）与 `fd7bfff5`（条数阈值）。线程里「加固 Prompt」是 **AI 的建议**（`omp-01a012dd` msg 27），用户当天没有采纳。[已证实]（`git log -S"Remain silent unless"`；`git log --since=2026-08-18 --until=2026-08-19`）
2. **「存在感过载」「调低节拍」不是用户原话。** 这两个词出自 `ext-openai-n5b61m5` 的 **assistant** 消息（msg 5、msg 11）。用户自己的表述是「塑料碗的话语感觉还是有点多」（msg 0/2 的日志）与「所以我确实在采取一些缓解措施，比如把塑料碗的节拍调低」（msg 4）。[已证实]（同一线程 `role` 字段）
3. **`/pause` 被称为「emergency stop / circuit breaker」是 AI 的评论，不是用户原话。** 该说法在 `ext-openai-nqyrq1g` msg 5、msg 7（`role: assistant`）。用户自己的说法只有 msg 6 的「几次翻车以后加上的，算是惨痛的经验」。[已证实]
4. **`/pause` 与 2026-08-26 的 17 分钟事故没有因果关系。** `aa7eac68` 是 2026-08-20，早于 08-26 的日志，也早于 08-27 的叙事惯性事件。线索把「8-20 加 pause」和「8-26 存在感过载」并列，容易被读成后者的产物。[已证实]（`git log -1 aa7eac68` 日期）
5. **`9fca3087` 与用户原话的方向要反过来。** 用户那句「现在群友单纯发 sticker 不会触发 Invocation 了」发于 2026-08-26T07:39Z（= 15:39+08:00），而提交是 14:47+08:00 —— 是**上线后的通报**，不是需求来源。[已证实]（提交时间 vs 线程 msg 6 timestamp）
6. **睡眠系统不是存在感控制。** `ba279111` 与归档设计明确把动机写成 token budget 与成本。[已证实]（`agent-doc/design/archived/20260823 睡眠系统.md`）
7. **`/ignoreme` 的引入提交不是那份 on-hold PRD。** 实装是 `937010fc` 2026-10-05；`doc/design/on-hold/20261116-ignoreme-reply-exclusion.md`（`91f22c21` 2026-11-16）讲的是**另一件事** —— 把「回复被忽略成员的人」也一并排除，且状态是 on hold、未实装。[已证实]（两份 git 记录 + PRD 状态段）
8. **记忆 `657743b9-d8c1-4b5d-9945-c8bb84a5a189` 已过期。** 它写 `/ask`「记录为已提出/推进，未获发布完成证明」，但 PR #103 已于 2026-11-17T17:45:05Z 合并，`e18e54ea` 在 develop 上。[已证实]（`gh pr view 103`；`git log`）
9. **`3053230f` / `a30d931d` / `0c5d2c3b` / `aa7eac68` / `ba279111` / `9fca3087` 六个 hash 与日期均核对无误。** [已证实]
10. **`ext-openai-nqyrq1g` 的日期（2026-08-27）正确，但线程标题是「群聊叙事惯性分析」，与「/pause 动机」只有间接关系。** [已证实]

## 来源清单

**Git（develop，head `9cd9a729` 2026-11-29）**

- `e92c1659` 2026-08-15 Add Telegram bot design documents
- `6ee5a4e8` 2026-08-16 Implement Telegram agent bot
- `49f4922a` 2026-08-18 Make bucket window configurable
- `fd7bfff5` 2026-08-18 Add telegram.bucket_message_threshold for early bucket closure
- `030223ab` 2026-08-19 Serialize agent sessions per chat with fixed cadence
- `aa7eac68` 2026-08-20 Add pause, resume and status commands with admin gating
- `ba279111` 2026-08-24 Implement bot sleep system
- `9fca3087` 2026-08-26 Add sticker invocation trigger switch
- `8ddd9543` 2026-08-31 Refine agent protocol and tool guidance
- `d4d3018a` 2026-09-04 Ignore configured Telegram users
- `3053230f` 2026-09-11 Design scheduled participation with attention windows
- `a30d931d` 2026-09-11 Implement scheduled participation with attention windows
- `0c5d2c3b` 2026-09-19 Remove participation bias from the system prompt
- `937010fc` 2026-10-05 Add self-service ignore commands
- `99a48e97` 2026-10-20 Add proactive reply probability scheduling
- `ca749baa` 2026-10-29 Remove reply gating from built-in prompts
- `7eaa4f78` 2026-10-29 Merge pull request #42
- `92cbe4a9` 2026-11-02 Let a Chat open /pause to its members
- `a4fa653e` 2026-11-17 Add PRD for explicit /ask invocation
- `e18e54ea` 2026-11-18 Add /ask command and ask-only participation mode
- `87a6163b` 2026-11-18 docs: add /ask command devlog
- `f891bc27` 2026-11-18 Merge pull request #103
- `a02ba230` 2026-11-20 Archive previous design doc
- `91f22c21` 2026-11-16 Add on-hold PRD for ignoreme reply exclusion
- `5dd9168a` 2026-11-20 Add a permission-aware /help bot command
- `018bae37` 2026-11-21 Add the Decisions entry gate (#124)
- `3762feb1` 2026-10-06 Add CLI inspection, layered replay and media export
- `e532983a` 2026-10-07 Rebuild replay from public scenes and add message search

**PR**

- #12（2026-10-17）Add chat active-hours editing to the admin panel
- #42（2026-10-29）Remove reply gating from built-in prompts
- #79（2026-11-13）Edit bucket timing in the admin panel and apply it hot
- #103（2026-11-17）Add /ask command and ask-only participation mode
- #120（2026-11-20）Add a permission-aware /help bot command

**仓库内文档**

- `agent-doc/design/archived/20260823 睡眠系统.md`
- `agent-doc/design/archived/20260911 定时活跃模式设计计划.md`（含用户需求原文）
- `agent-doc/design/20260815 塑料碗 Telegram Bot 技术设计.md`（`9fca3087`/`030223ab` 的 diff 对象）
- `doc/design/done/20261117-ask-command.md`（原 `doc/design/20261117-ask-command.md`）
- `doc/design/on-hold/20261116-ignoreme-reply-exclusion.md`
- `doc/design/on-hold/20261024-proactive-reply-audit.md`
- `doc/design/done/20261027-system-prompt-organization.md`
- `agent-doc/devlogs/20261118-ask-command.md`
- `agent-doc/devlogs/20261020-proactive-reply-scheduling.md`
- `agent-doc/devlogs/20260926-attach-sleep-gate.md`
- `agent-doc/telegram-agent-flow.md`、`agent-doc/configuration.md`（各提交的 diff）
- `AGENTS.md`（`0c5d2c3b` 的 diff）

**Nowledge Mem（只读）**

- 线程 `ext-openai-nx25s48`（2026-07-31）Telegram Bot 回复优化，msg 0 / 2
- 线程 `ext-openai-ryuolc`（2026-08-18）分析群聊分桶问题，msg 0
- 线程 `omp-01a012dd-9a57-7000-a0aa-afc38eec864d`（2026-08-18）msg 0、27、28
- 线程 `omp-01a01a13-f9be-7000-b43a-980488ddba17`（2026-08-19）msg 0
- 线程 `omp-01a01d96-1fb2-7000-8487-11832a949fe4`（2026-08-20）msg 0
- 线程 `omp-01a0382f-3e6f-7465-9c49-a2d917efeb06`（2026-08-25）msg 0、20、28
- 线程 `ext-openai-n5b61m5`（2026-08-26）msg 2、4、5、6、10、11
- 线程 `ext-openai-nqyrq1g`（2026-08-27）msg 4、5、6、7
- 线程 `ext-openai-n52jpqs`（2026-09-02）msg 0
- 线程 `claude-code-8a57627b-56d9-4de6-b227-5d6c0632a6fb`（2026-10-14）msg 0 + 末条诊断
- 线程 `omp-01a18166-0c6a-72b8-b994-d4fc3dcbc023`（2026-10-28）msg 15、24、25、26
- 线程 `claude-code-be491a13-23b2-468d-9646-53bbf92ffde0`（2026-10-29）msg 0、4、36
- 线程 `claude-code-1e61e8bb-9b29-4e2d-91ba-adc3fdf3a770`（2026-11-16）msg 0、12
- 线程 `claude-code-1321a8a5-c290-403f-b3a1-010f5f420047`（2026-11-17）msg 0、14、17、19、22
- 记忆 `1ff69d76-a917-4ca4-8789-e0a777e7aa05`（2026-10-14 群宠产品哲学）
- 记忆 `0535492c-0474-4500-a463-653b0aeb394b`（2026-10-07 承认失败 / eval 转向）
- 记忆 `657743b9-d8c1-4b5d-9945-c8bb84a5a189`（2026-11-17 `/ask` 计划；发布状态已过期）
- 记忆 `30a474a4-0a42-4027-9827-899a62bbe1aa`（2026-10-29 删除回复时机指令）
