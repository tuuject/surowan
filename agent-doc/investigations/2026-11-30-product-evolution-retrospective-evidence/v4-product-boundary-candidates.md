# 产品边界类候选线索核验（CD-05 / 06 / 07 / 09 / 10）

核验日期：本次会话。仓库基线：`tuuject/surowan`（只读）。
方法：Nowledge Mem 线程原文（`nmem t search/show`、`nmem fs grep`）+ Git/GitHub + 仓库文档。全部时间为 **+08:00**，由线程消息的 UTC `timestamp` 换算。

## 0. 先说一个影响全部条目的硬事实：ChatGPT 导入线程的时间上限

我扫了 `nmem t list --source ChatGPT` 前 3000 条（共 7 页 × 100 × 30），**`created_at` 最大只到 2026-09-15**；`nmem stats` 显示库内共 5,862 条线程。
后续用 `nmem fs grep` 在 `/threads/{ChatGPT,omp,claude-code,claude,codex,opencode,AI Now}` 七个根上逐一检索：

| 检索串（固定串匹配） | 命中 |
| --- | --- |
| 朋友的产品名 | 0（全部七个源） |
| `密胺` | 0（全部七个源） |
| `素人` | 0（全部七个源） |
| `可逆可审计` | 0（全部七个源） |
| `llms.txt` | 仅 omp 里与「文档站 / PR #17 实施」相关的源码与文档片段，**没有**任何「考虑读 surowan.com 的 llms.txt」这种策划对话 |
| `/quest` | 仅命中 `https://stackoverflow.com/questions/...` 之类子串，**没有任何** `/quest` 命令讨论 |

**结论：任何一条线索如果其证据只可能存在于 2026-09-15 之后的 ChatGPT 对话里，就一律无法在本地一手来源中核验。** 这不是「没发生」，是「没进库」。下面每一条的「未核验」都受此约束。

---

## CD-05 群客服需求与轻量知识库

**结论**：**未核验** —— 只有两条同日、由 MCP 写入的 AI 摘要记忆证明「10-13 有一场相关讨论」，但没有任何线程原文，因此这位朋友的话、「让用户感觉舒服」的措辞、以及这轮讨论与产品知识烘焙之间的因果都无法核验。

| 维度 | 结果 | 依据 |
| --- | --- | --- |
| 事件存在 | 推断 | 线程：**无**。记忆 `428cfb13-a590-4bfa-860d-355c8d72651d`（`created_at` 2026-10-13T08:05:44Z = 16:05:44，`source: mcp`，`source_thread_id: null`）：「一位朋友的产品用户群存在真实的此类需求……属于潜在方向，尚未决定实施或合作」；记忆 `e8b2d4b6-a3e1-455b-ba47-9295bb76e4f2`（2026-10-13T08:38:01Z = 16:38:01，`source: mcp`，`source_thread_id: null`）：「2026-10-13 与两位朋友讨论形成重要认知……后期可考虑用户自导入知识库，推广到朋友的产品等群聊客服」。两条都**不是**作者原话，是 AI 写的摘要。 |
| 作者动机 | 未核验 | 记忆只写「用户将其视作值得考虑的具体应用场景」「属于潜在方向，尚未决定实施」——是第三人称转述，不是作者原话。 |
| 实现关联 | 推断，且**动机文本里没有客服场景** | PR **#17**（merged 2026-10-18T09:29:18Z）正文「背景」只有一句：「用户手册已经随 monorepo 发布，但 Agent 无法读取自己的文档：`read` 只服务 `system:///` 的 System Skills，system prompt 也不该塞进整本手册。」PR **#20**（merged 2026-10-18T13:38:55Z）正文动机是另一件事：「用户问『怎么才能让塑料碗不理我』时，模型虽然能读取手册，却没有把自然语言意图关联到已有的 `/ignoreme`」。两篇都没有「客服」「群聊对外服务」。`agent-doc/product-knowledge.md` 全文无「客服」；按产品名在仓库里检索只命中一条无关的群聊记忆示例。 |
| 上线反馈 | 未找到 | 没有任何 commit / PR / 文档提到部署到该用户群或任何第三方客服群。`gh repo view` 与 `apps/docs` 也没有「托管客服」这种用法。 |

**线索里与一手来源不符的地方**
- 时间：线索给 16:03–16:29，两条记忆的写入时间是 16:05:44 与 16:38:01（都 +08），**「16:29 结束」与第二条记忆冲突**。
- 「作者关注让用户感觉舒服、何时说话」：本地无任何来源支持这句具体措辞；唯一近似的是 09-03 的 ChatGPT 线程 `ext-openai-nm19722`（「群宠Bot理念总结」），但那是 **assistant** 的话，不是作者。
- 「知识库先由 skill 读取索引 Markdown，再读主题子文档，不先使用向量 RAG」：这一条**在仓库里是成立的**（`src/system-resources/skills/user-manual/SKILL.md` + `list_documents`/`read_document`，PR #20 明写「没有加入通用知识库、向量检索、自动烘焙服务」），但它与客服场景没有成文因果。

**对复盘正文的影响**
- **不应纳入**为案例。缺的两环是：①「真实事件」的一手原文（只有 AI 摘要记忆）；②「作者写下的因果」（PR #17/#20 的动机文本明确指向另外两个问题：Agent 读不到自己的文档、Agent 认不出 `/ignoreme`）。
- 建议放入「主要缺口清单」：注明「10-13 有一轮关于『把知识库索引做轻、不做向量 RAG』的讨论，同日由 MCP 写入两条记忆，但原始对话未进本地库」。

**试过的检索词**
朋友的产品名与昵称（t search 与 fs grep）、`客服`、`群客服`、`客服群`、`用户群 客服 bot`、`知识库 skill 索引 Markdown`、`知识库`、`索引`、`RAG`、`Virtual Chat Group`、`产品用户手册 Skill`、`Oh My Pi`、`Self-Documenting`、`system:///`、`让用户感觉舒服`、`2026/10/13`。

---

## CD-06 Bot Playground 与真实 IM 解耦

**结论**：**部分成立** —— Playground「管理员扮演多个群友、构造群聊历史、控制 Invocation 触发、本次不做第二个真实 IM」这条主线**有一手原文且已上线**；但「进行 eval 的 Playground」「09-29 06:42」两处与一手来源不符，四态与 401/409 则来自 10-24 的另一条作者 PRD，不是 10-15 的对话。

| 维度 | 结果 | 依据 |
| --- | --- | --- |
| 事件存在 | 已证实 | 线程 `omp-01a1408c-a425-723c-a8e4-ae633b491058`，消息 index **0**，`role: user`，timestamp 2026-10-15T17:12:34Z = **2026-10-16 01:12:34**，内容是一条粘进来的 `local://paste-1.md`（标题「Codex Task: Bot Playground 工程调查与 Epic 规划」）：「计划新增 Bot Playground，作为 Admin Panel 内置的虚拟聊天环境，允许管理员模拟多个群友、构造群聊历史、控制 Invocation 触发，并为后续自动化 Eval 提供基础设施。」「长期目标是支持 QQ、Discord、飞书、Messenger、WhatsApp 等多个 IM 平台，但本次不要求实现第二个真实 IM Adapter。」**注意**：这是 `role: user` 消息里**粘贴的文件**，粘贴文件的作者无法确认，因此不能当「作者原话」直引。 |
| 作者动机 | 已证实（写在同一份任务书里） | 同上线程 index 0：「希望借助 Playground 的实现，逐步消除 Agent Runtime 对 Telegram 的直接依赖。」另一条更硬的作者 PRD 动机来自 `doc/design/done/20261024-make-telegram-config-optional.md`「为什么要做？」：「塑料碗目前必须配置 Telegram Provider 才能运行。只想在虚拟群聊（Playground 房间）里试用的用户，也得先申请 Telegram bot 并填好凭据，才能把塑料碗跑起来。」——**这是「为了让 Playground 能独立试用」，不是「为了 eval」。** |
| 实现关联 | 已证实（多次提交 + 3 个 PR） | `doc/design/archived/20260928 Plaswan Core 与 Telegram Adapter 分离 Epic.md`：「不在本 Epic 中实施：Discord、QQ、Matrix、Slack 或第二种正式 Adapter。」；`agent-doc/design/20261016 Bot Playground 架构方案.md` §1：「只抽取两个实现已经需要的身份、输入投影、发送、activity、媒体来源和执行策略。不做通用平台协议、插件市场、任意 transport 注册、分布式 Scheduler、第二个真实 IM。」；同文件「不纳入 MVP」列了「**批量 Eval、自动评分、自动造数据**」。Git：`314550db` 2026-10-14「Decouple core runtime from the local monolith host」、`3efb1f90` 2026-10-15「Merge pull request #9 from tuuject/refactor/runtime-host」、`c760e2e3`/`a0230a16` 2026-10-16「Document Bot Playground architecture and epic plan」、PR **#23**（merged 2026-10-21T07:25:34Z，Add the Bot Playground MVP）。 |
| 上线反馈 | 四态 / 401 / 409 已落地 | PRD `doc/design/done/20261024-make-telegram-config-optional.md` 由作者逐条写定：「Telegram 的连接状态分四种：停用 / 正常 / 网络异常 / 配置异常（Telegram 返回 401 或 409，或 token 来源取不到）」「网络错误一律无限重试」「停用不发警告」「网络异常与配置异常用常态警告」。实现 PR **#37**（created 2026-10-25T07:26:55Z，merged 12:47:15Z）正文：「Telegram 连接状态分四态：停用 / 正常 / 网络异常 / 配置异常（`unauthorized`、`conflict`、`token_unreadable`），按 namespace 通用化」。源码 `src/adapters/local-monolith/telegram/host-failures.ts:81` `export type TelegramConfigFailure = 'unauthorized' \| 'conflict';`、`connection-support.ts:102` `reason: 'token_unreadable'`。 |

**线索里与一手来源不符的地方**
1. **时间**：线索给「10-15 23:07–23:09」，一手来源是 **10-16 01:12:34**（同一晚，差约 2 小时）。「10-15 23:07」那个更早的对话本身没有进本地库，无法确认。
2. **「进行 eval 的 Playground」**：MVP 明确**排除**批量 Eval / 自动评分 / 自动造数据；任务书只说「为后续自动化 Eval 提供**基础设施**」。真正跑起来的 eval 基建是 **ReplayRunner**（重放真实 Invocation，案例五），不是 Playground 房间。没有任何 commit 或调查文档显示 Playground 被用于 eval。
3. **「09-29 06:42」**：本地 09-28/09-29 的相关线程是 `codex-01a0e882-72b4-7c20-8b37-9a6949606585`（「Plaswan architecture feasibility: separating Core from Telegram Adapter」，首条消息 2026-09-28T14:55Z = 22:55）与 `claude-code-00b4dd9c-204a-4685-a2f3-47245e4b2a70`（用户消息 2026-09-28T16:17:56Z = **09-29 00:17:56**，原话「@\"agent-doc/design/20260928 Plaswan Core 与 Telegram Adapter 分离 Epic.md\" 这个计划，我敢交给 DeepSeek 做吗？」）。**没有 09-29 06:42 的线程**。
4. **「四态 Provider」的来源**：不是 10-15 那句，而是 10-24 的作者 PRD。作者在同日线程 `omp-01a16cfd-7305-706a-a594-34699c8563e1` 里连发原话纠正 AI 草稿：「🤯跟我讲解一下这个 playground only 是怎么工作的。我实际上没有认可过这些莫名其妙的设计，一开始我想的就是只有 admin 可以用这些功能。」（index 13，2026-10-24T08:42:35Z = 16:42:35）、「admin 居然是 optional 的？我震惊了。我的意图是，admin 是必须配置的……」（index 23，16:47:03）、「其实我想象的是：有效的 bot token a -> 有效的 bot token b：立刻重启……注意这里的启动和重启指的是 grammy instance，不是塑料碗服务。」（index 58，17:18:58）。
5. **哪些是助手建议**：「最小 Host Interface（B 方案）」的 A/B/C 对比与推荐写在 `agent-doc/design/20261016 Bot Playground 架构方案.md`（agent-doc = AI 直出，未经用户审核），作者是通过合并 PR #9 / #23 采纳的，**没有**找到作者独立写下的「我选 B」。任务书里的目标（模拟群友、构造历史、不做第二 IM）才是作者侧文字。

**对复盘正文的影响**
- 现有 8 个案例**完全没有这条产品线**，而它是真实上线、跨 3 个 PR、有清晰作者动机的一条架构决策。建议**新增一个候选案例**（「Bot Playground 与 Host 抽象：先给 Harness 一个不需要 Telegram 的试验场」），但要写清它**不是运行事故催生**的，属于「构想 → 规划 → 上线」型决策，因果强度天然弱于案例一/四/六。
- 若只允许保留 8 例，则把它挂在**案例五**开头当「前置背景」，并明确区分：Playground 提供了「可复现输入」的场地，但 10-28 之后的评估实际走的是 Replay 重放，两者不是同一条线。

**试过的检索词**
`Playground`、`扮演`、`虚拟群聊`、`eval`、`第二 IM`、`四态`、`网络异常`、`配置异常`、`Codument Playground`、`20261016 Bot Playground`、`Bot Playground 工程调查`、`构造群聊历史`、`Plaswan Core`、`Adapter`、`createCoreRuntime`、`2026/10/15`。

---

## CD-07 开源 Harness 与人格资产分离

**结论**：**未核验**（事件面）—— 10-27 的群聊原文不在本地库；但有一条 10-29 由「用户要求保存」的 AI 记忆逐点记下了同一场对话的要点，且仓库侧的「代码 Apache-2.0、人格不在仓库」是**已证实的现状**，「明确品牌资产边界的文档」则**没有落地**。

| 维度 | 结果 | 依据 |
| --- | --- | --- |
| 事件存在 | 推断 | 线程：**无**（`fs grep 密胺` / `素人` / `Melamine` 全 0）。记忆 `a193307a-4897-439a-bff4-4f36a29c00c4`（`created_at` 2026-10-29T06:50:29Z = 14:50，`source`：「2026-10-27 Telegram 群聊记录，由用户于 2026-10-29 要求保存」，`source_thread_id: null`）：「一位群友问『可以 fork 吗』……先解释代码 Apache-2.0、塑料碗名称及资产不在该授权内……当天另一位群友提出 fork 为衍生项目『密胺 Melamine』，作者表示可以；计划在项目文档明确代码许可证与名称、图片、人设等品牌资产的使用边界，以及 Harness 不包含塑料碗人格。」这是 AI 摘要，**不是原话**。 |
| 作者动机 | 未核验（只有二手转述） | 同上记忆：「公开 GitHub 仓库仅是可配置的通用 Harness，不含其个人塑料碗的人设、提示词、辞典等个性化内容，这些当前保存在 Obsidian，部署后开箱只是普通聊天 Agent」。这解释了「为什么拆」，但记录者是 AI，时间是 10-29，不是 10-27 当时。 |
| 实现关联 | 部分：许可证在 10-27 **之前**已存在；品牌边界文档**未落地** | `LICENSE` 是 Apache 2.0，由 `12287aeb` **2026-10-03**「Add Apache License 2.0 to the project」加入——早于 10-27。README 的「许可证」段最早由 `901c78d6` **2026-10-09**「Restructure README around reader funnel」写入：「项目采用 Apache License 2.0（LICENSE），管理面板单独采用 MIT License（apps/admin-next/LICENSE）。本页使用的 Logo、主题插画与心得截图均由我提供。」——**只有「图片由我提供」一句，没有名称 / 人格 / 商标条款**。`git log --all --diff-filter=A -- NOTICE NOTICE.md TRADEMARK.md` 空；仓内不存在 NOTICE / TRADEMARK / 版权说明文件；`apps/docs/content/**` 里 `Apache` 只出现在反向代理 `Apache httpd` 的语境。10-27 之后的 README 改动只有 `ecd0ed54`（10-31，无关）与 `93c53e52`（11-08「Remove LICENSE for admin panel since the original template is abandoned」）。 |
| 上线反馈 | 无 | `gh api repos/tuuject/surowan/forks`：4 个 fork（`OnslaughtSnail/surowan`、`yayoinoyume/surowan`、`Jaciezyt/plastic-wan` 2026-10-03、`mitang-tal/plastic-wan` 2026-09-08），**没有一个叫 密胺 / Melamine**。`gh search repos "melamine plastic bowl"` 无相关结果。 |
| 人格资产是否在仓库 | 不在（已证实） | 仓库只有内置提示词分区 `src/platform/prompts/`（`1-core-protocol.md`、`2-product-knowledge.md`、`3-capabilities.md`、`4-persona.md` 中的**结构性** persona 头，见 `src/platform/agent-protocol.ts:15`），作者的个人人格在 gitignore 的 `dev-data/` 或 Obsidian。 |
| 人设导入导出功能 | **没有**（已证实） | `git grep -i persona -- src` 只有提示词拼接（`src/platform/agent-prompt.ts`、`agent-protocol.ts`）与一处 `read` 工具的文档字符串示例（`src/capabilities/read-tool.ts:35` 举例 `system:///skills/persona/SKILL.md`，但 `src/system-resources/skills/` 里实际只有 `image-inspection`、`memory`、`sticker-search`、`user-manual`，**没有 persona skill**）。无 import/export 端点、无 Admin 页、无迁移。 |

**线索里与一手来源不符的地方**
- 「bot 表达不想被量产」：本地**没有任何**来源。`fs grep 量产` / `素人` 全 0；10-29 那条记忆里也没有这句。不能采信。
- 「考虑人设导入导出与文档」：「文档」侧有记忆支持（「计划在项目文档明确……」），但**仓库里没有这份文档**；「人设导入导出」在记忆和仓库里**都没有**，属无中生有或至少无据。
- 时间：10-27 的两个时点（17:54、23:54）无法在本地核对，只能确认 10-27 当天有一场群聊，以及 10-29 14:50 有人（用户要求）把它写成记忆。

**对复盘正文的影响**
- **不应纳入**为案例：唯一载体是 AI 摘要记忆 + 一句 README 图片归属，缺「作者原话」和「设计变化」。而且核心动作（Apache 2.0）发生在 10-03，早于这场对话，不能写成「因为开源讨论才有了许可证」。
- 若要保留价值，建议写成「**主要缺口清单**」的一条：「开源边界（代码 Apache-2.0 / 名称 · 图片 · 人格资产不在授权内）目前只在 README 一句『图片由我提供』和一条 10-29 记忆里，没有 NOTICE / TRADEMARK」。这对产品本身是个**未闭环项**，值得作者自己确认。

**试过的检索词**
`密胺`、`Melamine`、`Apache`、`开源`、`开源 提示词 人格`、`素人`、`量产`、`fork 衍生 开源`、`公开 仓库 提示词 不给`、`品牌资产`、`商标`、`persona`、`gh api forks`、`gh search repos "melamine plastic bowl"`。

---

## CD-09 特权任务与普通群聊的安全隔离

**结论**：**不成立**（作为「实现 + 事故」的线索）—— `/quest` 在 177 个本地分支里**一次都没出现过**；两个 PRD 停在 `doc/design/` 根目录、都没进 `done/`、也没有对应实现；「11-27 作者强调……安全优先」的那句话在本地无任何来源。**唯一成立的部分是「设计原则」本身**，而它比这条线索早得多、也有更硬的一手 PRD 文字。

| 维度 | 结果 | 依据 |
| --- | --- | --- |
| 事件存在 | **未核验**（11-09 与 11-27 两场对话都不在库） | 11-09 18:49–19:26 对应 UTC 10:49–11:26；我把 `t list` 全量扫过 `created_at = 2026-11-09` 的 17 条线程，没有一条落在这个窗口（最近的是 `omp-01a1bf21` 11-09 07:20Z、`omp-01a1c035` 17:05Z）。11-27 的《调研项目优劣》也无匹配（`t search 调研项目优劣` / `项目优劣` 无命中）。 |
| 作者动机 | 有**另一处**一手文字，但不是这条线索的 | `doc/design/20261023-file-system.md`（用户逐条审核的 PRD）「为什么要做」：「因为塑料碗要面对的不可信输入来自若干群友，所以塑料碗从 day 1 就选择了不提供 bash tool。」——这是「设计原则」，不是「11-09 某个事故」。`doc/design/20261121-suroscript-code-mode.md` 作者段落：「立场还是不给模型提供 Bash 或者 Shell Access。」「长期底线：SuroScript 不提供宿主 Shell Access，任何一期都不提供。」「Code Mode 这玩意本来就是可选功能：用户可以选择开启或关闭，开关默认关闭。」 |
| 实现关联 | **未找到** | `git log --all -S"/quest"` 空；对 `git branch -a` 的 **177** 个分支逐个 `git grep -F "/quest"` → **0**；`git grep -n -F "/quest" -- src doc agent-doc` 只命中 `https://stackoverflow.com/questions/...` 这类子串。两份 PRD 都在 `doc/design/` 根目录（`git log` 显示 SuroScript 由 `9688793e` 2026-11-21 起、file-system 由 `0ad4acd9` 2026-10-23 起），`doc/design/done/` 的 14 篇里**没有**它们，`doc/design/on-hold/` 也没有。file-system 的核心机制未实现：`git grep fakepath -- src` → 0。 |
| 上线反馈 | 无（也没有事故） | 没有找到任何 bash / read / CLI send 被滥用、注入或造成损失的记录。`AGENTS.md` 现行不变量仍是「不向模型暴露 Bash、任意代码执行或不受限文件系统能力」，与上述 PRD 一致，说明这条边界**从未放宽**。 |
| 「11-18 的 bash/read + CLI send 探索」 | 未核验 | 唯一相邻的一手记录是记忆 `5edf21ab-c4df-4386-88f3-1fe824238e0d`（`created_at` 2026-09-17T09:37:51Z，「远期目标……通过 ACP 等协议操纵外部通用 Agent……Phase 1 可实验性加入 bash tool，让塑料碗 SSH 到固定的低权限/可丢弃 host 执行命令」）。这条比 11-18 早两个月，且是「远期 / 可实验性」，与「撤回」的关系无法确定。 |
| Feature Freeze 状态 | 已证实（记忆） | `b75f6c99-ac7a-45ed-8981-63c565d6f5d5`（2026-11-23T10:33Z）：「SuroScript、Code Mode 是否进入 v1.0 尚不确定，其他脑洞只作简短记录、不立即开发；backlog 不等于承诺。」 |

**线索里与一手来源不符的地方**
- **`/quest` 命令不存在**。线索把它当作 11-09 的设计，但 177 个分支 + 全历史 `-S` 都找不到。
- **C 段引文无法核验**：「作为 Surowan 的作者，我的想法是，尽可能减少群友消息对塑料碗表现的污染，确保所有的外部变化可逆可审计。」——`fs grep 可逆可审计` 在七个源上全 0，`t search` 也无命中。这句话若是 11-27 ChatGPT 对话，则未进库。**不得当作作者原话引用。**
- 「正文不得进入普通 invocation，只可信注入『任务已开始』」：本地没有任何形式化设计文本；这更像 ChatGPT 对某段讨论的提炼。
- 「自研完整 Coding Agent 属于 scope creep」：无一手来源。相邻的只有 `b75f6c99` 里「不要演变成低劣的通用 Agent/Raft 仿制品」——但那是 AI 摘要，且语境是 Feature Freeze，不是「/quest」。

**对复盘正文的影响**
- **不应纳入**。线索要求的三环全部缺位：没有实现（`/quest` 不存在）、没有设计变化（两份 PRD 停在构想）、没有事故（无滥用记录）。
- 唯一值得写进正文的是**已有事实的重新表述**：「安全边界是 day-1 原则，不是事故产物」。这条可以直接用 `doc/design/20261023-file-system.md` 的作者原文支撑，**不需要 CD-09 提供任何东西**。若正文要提「远期可能放宽」，只能用 `5edf21ab` 那句「Phase 1 可实验性加入 bash tool」，并注明「未实施」。

**试过的检索词**
`/quest`（`-S`、全分支 `git grep -F`、`t search`、`fs grep`）、`quest`、`quest 命令`、`特权`、`白名单`、`白名单用户`、`白名单 写代码 任务`、`独立 Invocation`、`scope creep`、`bash tool`、`PDF Word`、`小群`、`SuroScript`、`Code Mode`、`可逆可审计`、`任务已开始`、`群友消息 污染`、`注入 污染 群友`、`调研项目优劣`、`项目优劣`、`2026/11/9 18`。

---

## CD-10 让 Agent 阅读产品自身文档

**结论**：**部分成立** —— 「让 Agent 通过 `system://` 读自己的文档 / 源码」这条线有**完整的一手作者原话**，而且它落地了（PR #17 + #20，10-18 合并入 develop），还伴随一次**真实的回答失败**记录；但线索给的 10-12 11:30「读 surowan.com 的 llms.txt、随后考虑随应用打包」这一场对话**不在库**，无法核验。

| 维度 | 结果 | 依据 |
| --- | --- | --- |
| 事件存在 | 已证实（09-08 那一场）；10-12 那一场未核验 | 线程 `ext-openai-mxytrv`（「只读系统自省」，ChatGPT，14 条），`role: user` 四条原话：<br>index 0，2026-09-08T12:58:08Z = **20:58:08**：「我有一个巨大的脑洞：让塑料碗可以通过 system:// 阅读自己的源代码。但是注意是只读。」<br>index 6，13:08:44Z = **21:08:44**：「为什么我会有这个想法：因为希望它理解自己，这样可以对群友说，啊很抱歉，我没办法你说闭嘴我就闭嘴」<br>index 10，13:11:00Z = **21:11:00**：「我会调整一下策略：写一个 skill，叫 how-myself-work，里面有塑料碗运作原理的文字描述，给塑料碗自己用。」<br>index 12，13:12:07Z = **21:12:07**：「我 phase 1 的计划就是，不要实现「必要时可以通过 system:///source/** 阅读受限的自身源码」，只提供文字描述关键设计细节。」<br>index 2，12:59:15Z：「对，以及 system:// 会屏蔽 .env 和 .env.* 的读取，来防止塑料碗被诱骗，泄露 token」 |
| 作者动机 | **已证实（作者原话）** | 同上 index 6：「因为希望它理解自己，这样可以对群友说，啊很抱歉，我没办法你说闭嘴我就闭嘴」——即「让 Bot 能解释自己的能力边界」，不是「让 Bot 会读文档」。 |
| 实现关联 | 已上线（10-18 入 develop） | `7f0f4ca6` 2026-10-18「Add agent document spaces for the user manual」、`b75cf956` 2026-10-18「Resolve manual link fragments and public download links」、`43aa014d` 2026-10-18「Read indexed manual pages directly」、`81bb150f` 2026-10-18「Merge pull request #17 from tuuject/feature/agent-manual-access」；PR **#17** merged 2026-10-18T09:29:18Z；PR **#20** merged 2026-10-18T13:38:55Z，merge commit `911428dc` 2026-10-18「Merge pull request #20 from tuuject/feature/product-knowledge-baking」。产物：`src/manual/`（gitignored，`scripts/manual-prepare.ts` 生成）、`src/system-resources/skills/user-manual/`、`src/platform/product-knowledge.ts`、`agent-doc/product-knowledge.md`。 |
| 上线反馈 | 有：一次被写进 PR 与 devlog 的真实失败 | PR #20 正文：「用户问『怎么才能让塑料碗不理我』时，模型虽然能读取手册，却没有把自然语言意图关联到已有的 `/ignoreme`。」`agent-doc/devlogs/20261018-product-knowledge-baking.md`「背景」更具体：「用户问『怎么才能让塑料碗不理我』时，Agent 没有把它识别为产品功能问题，而是继续角色扮演；用户进一步提示 Bot Command 后，仍未查手册，反而编造 Telegram 操作。实际已有 `/ignoreme`，说明仅提供文档读取工具不足以让模型发现自己的产品能力。」**注意**：这是作者侧仓库文档的记述，不是群聊原文，不能当「用户原话」。 |

**线索里与一手来源不符的地方**
- **时间与内容都换了线**：线索的 10-12 11:30（llms.txt → 随应用打包）在本地**没有任何痕迹**（`llms.txt` 在全部线程里只出现在 PR #17 实施过程中）。真正可核验的是 **09-08 20:58–21:12** 那一场，而且是 `system://` 读源码 → 改成 `how-myself-work` Skill 的「降级路径」，不是「读 surowan.com 的 Markdown」。
- **A 段**：「助手把背景归纳为 Memoh 功能存在但难发现，Agent 应能指导用户操作」——我在 `ext-openai-mxytrv` 里没有读到这句；该线程的 assistant 发言讲的是 `system://` 作为「源码的受控只读投影」与 allowlist 安全模型。**这条 A 不可采信**。
- **「随后考虑随应用打包」**：真实的决策依据写在 PR #17 正文，而且理由是「system prompt 也不该塞进整本手册」「runtime 随 `src/` 携带手册，不依赖 monorepo 源码目录、不联网、不构建 Rspress」——是**打包形态**的理由，不是「不想读线上文档」。
- **PR #17 / #20 的动机文本**：都没有提到「群友问 bot 怎么用」。两者的动机分别是「Agent 读不到自己的文档」和「Agent 认不出 `/ignoreme`」。

**对复盘正文的影响**
- **建议新增一个短案例（或并入案例七的并列）**：「让 Agent 认识自己的产品」。它的证据结构很像案例七（一句作者原话起步 → 一个月后落地 → 一次真实 Invocation 打回来），而且**有可直接引用的作者原话**。
- 具体补法：在「真实事件」用 `ext-openai-mxytrv` index 6 那句讲动机；在「决策与理由」用 index 12「phase 1 只提供文字描述关键设计细节」；在「上线后表现」用 PR #20 的 `/ignoreme` 失败。不要把「读 surowan.com 的 llms.txt」写进正文，它无法核验。
- 「有没有真实的『群友问 bot 怎么用、bot 答不上来或答错』」：**有，但是间接证据**——PR #20 与 devlog 明确写下「用户问怎么才能让塑料碗不理我 → 模型继续角色扮演 → 编造 Telegram 操作」。写正文时标「仓库文档记录的失败」，不要标「用户原话」。

**试过的检索词**
`llms.txt`、`随应用打包`、`说明书`、`Self-Documenting`、`手册`、`how-myself-work`、`Oh My Pi`、`system:///`、`只读系统自省`、`surowan.com`、`不理我`、`ignoreme 怎么`、`知识库`、`索引`、`2026/10/12 11`。

---

## 可以直接并入复盘的增量

只列「事件存在已证实 + 有一手原文」的条目。

### 1. `ext-openai-mxytrv`（作者原话，09-08）
- index 0（2026-09-08 20:58:08）：「我有一个巨大的脑洞：让塑料碗可以通过 system:// 阅读自己的源代码。但是注意是只读。」
- index 6（21:08:44）：「为什么我会有这个想法：因为希望它理解自己，这样可以对群友说，啊很抱歉，我没办法你说闭嘴我就闭嘴」
- index 10（21:11:00）：「我会调整一下策略：写一个 skill，叫 how-myself-work，里面有塑料碗运作原理的文字描述，给塑料碗自己用。」
- index 12（21:12:07）：「我 phase 1 的计划就是，不要实现「必要时可以通过 system:///source/** 阅读受限的自身源码」，只提供文字描述关键设计细节。」
- index 2（20:59:15）：「对，以及 system:// 会屏蔽 .env 和 .env.* 的读取，来防止塑料碗被诱骗，泄露 token」
- 出处：线程 `ext-openai-mxytrv`「只读系统自省」；拿去复核用 `nmem t show ext-openai-mxytrv -n 14`。

### 2. Playground 任务书（`role: user` 消息，10-16 01:12:34；**粘贴文件，作者归属待确认**）
- 「计划新增 Bot Playground，作为 Admin Panel 内置的虚拟聊天环境，允许管理员模拟多个群友、构造群聊历史、控制 Invocation 触发，并为后续自动化 Eval 提供基础设施。」
- 「长期目标是支持 QQ、Discord、飞书、Messenger、WhatsApp 等多个 IM 平台，但本次不要求实现第二个真实 IM Adapter。」
- 「希望借助 Playground 的实现，逐步消除 Agent Runtime 对 Telegram 的直接依赖。」
- 出处：线程 `omp-01a1408c-a425-723c-a8e4-ae633b491058` index 0，内容为 `local://paste-1.md`。

### 3. 作者在 10-24 纠正 AI 草稿的原话（`omp-01a16cfd`）
- index 13（16:42:35）：「🤯跟我讲解一下这个 playground only 是怎么工作的。我实际上没有认可过这些莫名其妙的设计，一开始我想的就是只有 admin 可以用这些功能。」
- index 23（16:47:03）：「admin 居然是 optional 的？我震惊了。我的意图是，admin 是必须配置的，这个配置面板是塑料碗非常重要的一部分。」
- index 58（17:18:58）：「其实我想象的是：有效的 bot token a -> 有效的 bot token b：立刻重启，使用 bot token b……注意这里的启动和重启指的是 grammy instance，不是塑料碗服务。塑料碗服务在过程需要保证启动状态，且不能要求用户手动重启塑料碗服务。」

### 4. 作者 PRD 原文（`doc/design/`，用户逐条审核）
- `doc/design/done/20261024-make-telegram-config-optional.md`：「塑料碗目前必须配置 Telegram Provider 才能运行。只想在虚拟群聊（Playground 房间）里试用的用户，也得先申请 Telegram bot 并填好凭据，才能把塑料碗跑起来。」
- 同文件四态与重试：「Telegram 的连接状态分四种：停用……正常……网络异常……配置异常：Telegram 返回 401（token 被拒）或 409（同一个 token 正在别处收消息），或者 token 来源取不到」「网络错误一律无限重试」「停用不发警告」。
- `doc/design/20261023-file-system.md`：「因为塑料碗要面对的不可信输入来自若干群友，所以塑料碗从 day 1 就选择了不提供 bash tool。」
- `doc/design/20261121-suroscript-code-mode.md`：「立场还是不给模型提供 Bash 或者 Shell Access。」「长期底线：SuroScript 不提供宿主 Shell Access，任何一期都不提供。」「Code Mode 这玩意本来就是可选功能……开关默认关闭。」

### 5. 仓库侧的「已上线」锚点（供正文引用）
- `911428dc` 2026-10-18 Merge pull request #20 / `81bb150f` 2026-10-18 Merge pull request #17 / `43aa014d` 2026-10-18 Read indexed manual pages directly。
- `3efb1f90` 2026-10-15 Merge pull request #9（core / host 解耦）。
- PR #23 merged 2026-10-21T07:25:34Z（Playground MVP）；PR #37 merged 2026-10-25T12:47:15Z（telegram 四态）。
- `src/adapters/local-monolith/telegram/host-failures.ts:81`：`export type TelegramConfigFailure = 'unauthorized' | 'conflict';`

---

## 仍未核验

| 条目 | 具体缺什么 | 原因 |
| --- | --- | --- |
| CD-05 的 10-13 16:03–16:29 对话 | 这位朋友的原话、作者对「让用户感觉舒服 / 何时说话」的表述 | 该场对话不在库（两条同日记忆 `source_thread_id: null`）；产品名在全部线程里 grep 为 0 |
| CD-05「已部署到客服群」的证据 | 任何部署 / 使用记录 | 仓库、PR、文档、线程里都没有；按产品名检索只有一条无关的群聊记忆示例 |
| CD-06 的 10-15 23:07–23:09 | 那个更早的对话（若存在） | 一手来源是 10-16 01:12:34；`fs grep` 只在这一个线程命中任务书原文 |
| CD-06 的 09-29 06:42 | 对应线程 | 09-28/09-29 的相关线程时间是 22:55–00:17（+08），没有 06:42 |
| CD-07 的 10-27 群聊原文 | 「可以 fork 吗」「密胺 Melamine」「bot 不想被量产」三段对话的逐字文本 | `密胺` / `Melamine` / `素人` / `量产` 在七个源上全 0；只有 10-29 的一条 AI 摘要记忆 |
| CD-07 的「品牌资产边界文档」 | 落地物 | `NOTICE` / `TRADEMARK` 全历史为空；README 仅「本页使用的 Logo、主题插画与心得截图均由我提供」 |
| CD-09 的 11-09 18:49–19:26 | 那场关于「小群读 PDF/Word、`/quest` 白名单、特权 Invocation」的对话 | 11-09 创建的 17 条线程都不在 10:49–11:26（UTC）窗口内 |
| CD-09 的 11-27《调研项目优劣》与那句「可逆可审计」 | 作者原话的出处 | `可逆可审计` 在七个源上全 0；`调研项目优劣` / `项目优劣` 无命中 |
| CD-09 的「11-18 bash/read + CLI send 探索」 | 具体线程与结论 | 未找到；唯一相邻的一手记录是 2026-09-17 的远期记忆 `5edf21ab`（未实施） |
| CD-10 的 10-12 11:30（读 surowan.com 的 llms.txt → 随应用打包） | 那场对话的原文 | `llms.txt` 在全部线程里只出现在 PR #17 的实施过程与文档站内容中，没有策划对话 |
| 「A：助手把背景归纳为 Memoh 功能存在但难发现」 | 出处 | `ext-openai-mxytrv` 的 assistant 发言讲的是 `system://` 的安全模型，不是这句 |

### 一处需要作者本人确认的元问题
CD-05 / CD-07 / CD-09 三条都指向同一个结构性缺口：**2026-09-15 之后的 ChatGPT 对话没有导入 Nowledge Mem**，而上述关键讨论恰好都发生在那里。若作者希望这些线索能被追，需要补导入（本次任务禁止改动 Mem，所以只记录，不执行）。
