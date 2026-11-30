# W5：从「承认失败」到 Replay / Eval 基建，再到 Decisions 入场闸门

调查范围：`tuuject/surowan`（develop 分支，`git log` 可见 1084 个 HEAD 提交、`--all` 共 1656 个）。所有时间默认 Asia/Shanghai（+08），UTC 来源另标。

## 一句话结论

2026-10 初确实有一轮「先建基建、不先改 prompt」的真实决策，且它的产物（CLI + Replay + 关键词/时间反查 + 提示词版本历史）在 git 里逐条可查；但这轮决策的直接动机是「prompt 改动需要可测量的反馈」，而不是某一次被记录下来的群友投诉——「承认失败」在全库只有一条二手记忆，没有投诉人、群名或原话。2026-11 的 Decisions 入场闸门是同一动机的第二步（把参与倾向从 prompt 里拿出来，交给 prompt 之外的最后一道阀门），离线评估数据真实、可复核；但线上效果只有作者一句「效果良好」，仓库里没有任何 shadow / enforce 的运行统计，上线时的 devlog 自己也把「影子一周 + enforce 验收」列在「未执行」。

## 时间线

| 日期（+08） | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-15 | 仓库首个提交「Add Telegram bot design documents」；作者回忆 MVP 8 月下旬开始运行 | 真实事件 | `git log --reverse` e92c1659；Nowledge `e90f95da-894c-4d63-a205-e69431be35a3`（2026-11-10 记忆，含「大概」限定） |
| 2026-09-19 | 提交 `0c5d2c3b` Remove participation bias from the system prompt：把「是否该发言」的倾向从系统提示词里拿掉 | 提交 | `0c5d2c3b` 2026-09-19 00:19 |
| 2026-09-22 下午 | 真实使用事件：同一群三次「一句话拆几条发，bot 逐条回」，审计库定位到 inv1153 / inv1155 / inv1156 | 真实事件 | `agent-doc/devlogs/20260922-send-barrier.md` |
| 2026-09-22 | 用 300 个真实 Bucket 离线回放 jev hold 闸门（AUC 0.516／0.559，p50 1.9 秒），放弃该方案，改做 send 屏障 | 设计/评估 | 同上；实现 `67d763ce` 2026-09-22 16:57，日志 `3c403bdb` |
| 2026-09-30 | 提交 `6abc03ac` 把模型请求/响应报文录制改成默认关闭的 `developer.record_model_payloads` | 提交 | `6abc03ac` 2026-09-30；devlog `20260930-model-payload-debugging.md` |
| 2026-10-05 18:04 | 用户定下路线：优先建 Invocation Replay / Eval 基建，顺序为「API Key + CLI + 查询」→「Replay」→「强模型自动 eval + 候选 prompt 对比」 | 用户思考 | Nowledge `21c67d2c-d76b-4521-87f8-2b5d6d94ec54`（source: ChatGPT conversation，`claim_status: planned`，`confidence: 0.5`） |
| 2026-10-05 20:52 | 提交 `aaebc8bd` 落地 API Key + `packages/cli` + 隔离式 Invocation Replay | 提交 | `aaebc8bd` |
| 2026-10-06 18:17 | 提交 `3762feb1` CLI 检查、分层重放、媒体导出 | 提交 | `3762feb1` |
| 2026-10-06 21:10 | 用户要求把 replay / 提示词调优与 `record_model_payloads` 解耦：数据库曾约 2GB，关闭完整快照后约 200MB；replay 语义 =「在当前配置下看见当时的公开聊天记录会怎么反应」 | 用户思考 | Nowledge `plasticwan-replay-independent-minimal-storage-20261006`（`claim_status: asserted`） |
| 2026-10-07 01:59 | 用户确认进入「真实失败数据驱动」阶段，承认群聊表现有「不会读空气、烦人、火上浇油」等失败 | 用户思考（二手记录） | Nowledge `0535492c-0474-4500-a463-653b0aeb394b`（`unit_type: plan`，`claim_status: planned`，`confidence: 0.5`，无 source_thread） |
| 2026-10-07 02:15 | 提交 `e532983a` 从「公开聊天场景」重建 replay，并加入按关键词/时间反查消息 | 提交 | `e532983a`（新增 `src/context/scene-context.ts`，删除 `replay-input` 与迁移 030） |
| 2026-10-07 17:43→17:48→17:59 | 记忆记录「提示词版本功能已实现（未提交）」→ 提交 `2b299b6f` → 提交 `7eea65c7` 修 CI 类型 | 提交 | Nowledge `plasticwan-prompt-history-implementation-20261007`；`git log` 时间戳 |
| 2026-10-07 21:53→21:56 | 记忆记录「临时 replay 模型/thinking 选择已本地验证」→ 提交 `d8843e00` | 提交 | 记忆 `plasticwan-replay-temporary-model-selection-20261007`；`d8843e00` |
| 2026-10-20 23:40 | 提交 `99a48e97` 主动回复概率调度（base 0.2 / 步进 0.1 / 硬保底 8），在「Invocation 之前」先降频 | 提交 | `99a48e97`；devlog `20261020-proactive-reply-scheduling.md` |
| 2026-10-23 | PRD「主动回复抽卡审计」标注 on hold：「概率回复是符合预期的：某个大型群聊可以稳定低频触发 Invocation」 | 用户思考 | `doc/design/on-hold/20261024-proactive-reply-audit.md` 抬头状态块 |
| 2026-10-28 07:26–08:07 | 第一次把 Replay 用在 prompt 上：草拟参与提示词 + 付费 replay 评估，再要求加 few-shot | 真实事件/用户思考 | 线程 `omp-01a18166-0c6a-72b8-b994-d4fc3dcbc023`（用户消息 index 26、53、57） |
| 2026-10-29 06:51 | 用户把评测计划订为 Eval Spec + Behavior Distillation（先跑、观察、留样本，再反向提炼行为准则并经人审） | 用户思考 | Nowledge `596a9b82-aeb6-42be-9f20-16a523f2ae00` |
| 2026-10-29 07:14–07:16 | 用户要求删掉核心协议里「什么时候该回复」的指示：「应该叫用户在全局提示词进行约束」 | 用户思考 | 线程 `claude-code-be491a13-23b2-468d-9646-53bbf92ffde0` index 0、4；PR #42 当天合并 |
| 2026-10-29 17:15 | 对 inv 7466 / 7471 / 7497 做基线 + 候选 prompt 各 3 次 replay（共 6 次），比较 responded / send | 真实事件 | 线程 `omp-01a188a8-01bb-74f7-bd81-c751261e2969` index 1、72、96 |
| 2026-11-10 12:54 | 「开始认真研究给塑料碗增加 decisions api」，初版是「送入 / 继续积攒 / 抛弃」三选一 | 用户思考 | 线程 `claude-code-5d39bdcb-44d3-4d85-89cf-fd10db12cc98` index 0、13 |
| 2026-11-10 | 用户给出三条「不该回」的口述规则；同日后半段明确「线上全局提示词已经写得很清楚了，我只是想用 jev 作为最后一道阀门」 | 用户思考 | 同线程 index 63、66、39（「让 bot 少插话」） |
| 2026-11-11 00:15 | 提交 `b2fc17a0` 写入离线评估报告（六轮，1599 个生产 Invocation + 1941 个范本 Invocation，累计约 $0.72） | 提交 | `b2fc17a0` 2026-11-11 00:15；报告 `agent-doc/investigations/2026-11-11-decisions-api-gate-eval.md` |
| 2026-11-11 17:19 | 用户提出范本：「线上环境使用 openrouter/deepseek-v4-flash-0731 的时候，体验很好，比较接近我喜欢的读空气」 | 用户思考 | 线程 `claude-code-5d39bdcb` index 78 |
| 2026-11-12 01:51 / 01:54 | 提交实施计划 `3e563595` 与「记录已确认的绕过情形」`df525e61` | 设计 | `3e563595`、`df525e61` |
| 2026-11-20 20:08 | 提交 `22d54a65` 对照 develop 复核计划（keychain、Host 投影、`/ask`、迁移改 066、面板表单入本期） | 设计 | `22d54a65` |
| 2026-11-20 21:13 → 11-21 13:04 | 五个实现提交 `b48efc3e` / `b7211c33` / `116ce9c3` / `8e334225` / `57429def` | 提交 | 见下表 |
| 2026-11-21 01:11 | devlog `20261121-decision-gate.md` | 文档 | `b6fa8ddf` |
| 2026-11-21 15:22 | PR #124 合并（squash `018bae37`） | 提交 | `gh pr view 124`；`018bae37` |
| 2026-11-23 10:33 | 作者复盘：AUC 0.93–0.95 是对范本行为、对人工标签约 0.8；「用户称线上效果良好」 | 反馈（作者陈述） | Nowledge `24a348d1-940c-4064-8c83-1c350d5f84f6`（同文重复 `a84481f1-…`） |
| 2026-11-23 10:33 | Feature Freeze：Decision Model 入场闸门是宣布的最后一个 feature | 用户思考 | Nowledge `b75f6c99-ac7a-45ed-8981-63c565d6f5d5` |

## 七个问题

### 1. 当时的产品状态及原有设计

- 2026-09-19 之前，系统提示词里写过「什么时候值得回复」这类参与倾向；`0c5d2c3b`（2026-09-19）把它删掉，改成「runtime 不规定参与倾向，性格与表达只由人格 Prompt 承担」——这条同时写进了 `AGENTS.md`。[已证实] `git show 0c5d2c3b`、`AGENTS.md` 现状。
- 到 2026-10 初，一个到期 Bucket 只会经过「暂停 / 配置 / Agent 三元组 / 睡眠 / 主动回复抽样」这几道确定性闸门，之后一定进 Invocation；是否发言完全由模型在 prompt 下决定。主动回复抽样（`99a48e97`）是 10-20 才有的，所以 10 月初连这层限频都没有。[已证实] `agent-doc/devlogs/20261121-decision-gate.md`「改动前」段；`99a48e97` 日期。
- 当时没有任何可回放、可比较的评估手段：`src/orchestration/replay.ts` 在 `aaebc8bd`（2026-10-05）才出现，`src/context/scene-context.ts` 在 `e532983a`（2026-10-07）才出现，`src/store/prompt-versions.ts` 在 `2b299b6f`（2026-10-07）才出现。[已证实] `git log --diff-filter=A --name-only`。
- 当时调试只能靠开发者报文：报文录制原本无条件写库，`6abc03ac`（2026-09-30）把 `developer.record_model_payloads` 改成默认 `false` 并带「清除历史报文」入口。作者自述数据库曾约 2GB、关掉后约 200MB。[已证实（提交）/ 用户自述（体积数字，仓库内不可复核）] `6abc03ac` + devlog `20260930-model-payload-debugging.md`；Nowledge `plasticwan-replay-independent-minimal-storage-20261006`。

### 2. 真实使用中发生的事件或暴露的问题

- **可核实的真实事件（有 invocation 编号与时间）**：2026-09-22 下午三次「一句话拆成几条发，bot 逐条回」，B3733/B3736/B3738 → inv1153/inv1155/inv1156，全部是后一条只比 deadline 晚 0.2–3 秒被切进下一个 Bucket。这是本次检索范围内唯一带审计数据的「bot 读空气失败」具体案例。[已证实] `agent-doc/devlogs/20260922-send-barrier.md`。
- **作者对群聊表现的自我判断（无第三方来源）**：2026-10-05 记忆列出「触发过于积极、情绪放大/安慰偏多、附和复述、reply 使用偏多、对未经验证前提过于顺从或无依据地自信」；2026-10-07 记忆加了「不会读空气、烦人、火上浇油」。[已证实（记录存在）/ 内容为作者判断] Nowledge `21c67d2c-…`、`0535492c-…`。
- **「承认失败」的投诉事件本身：无法还原**。全库（memory + thread，`nmem fs grep`）只有 `0535492c` 一条记录出现「不会读空气 / 火上浇油 / 投诉」，它没有投诉人、没有群名、没有原话、没有 `source_thread_id`，`claim_status` 是 `planned`、`confidence` 0.5。作者在同一记忆里把「投诉」写成未来要支持的场景（「用户可能只会怒气冲天地粘贴一段聊天记录」），而不是已发生的具体事件。[无法还原] `nmem fs grep 火上浇油 / 不会读空气 / 投诉`、`/memories/by-id/0535492c-….memory.md` 的 front matter。
- 同期唯一带「第三方口吻」的负面材料是单句群聊片段（例如对 bot 说「机器人闭嘴」一类），但检索到的记录无法定位到具体日期/群，且被我核实为 AI 归纳而非原文存储，不作为证据使用。[无法还原] 见下节「不成立或有出入」第 6 条。
- 另有可交叉印证的间接证据：作者 2026-11-10 明确说目标就是「让 bot 少插话」，并要求在线全局 prompt 之外再加一道阀门——说明到 11 月他仍认为「话多」是待解决问题。[已证实] 线程 `claude-code-5d39bdcb` index 39、66。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

按时间：

1. **jev hold 闸门（2026-09-22，被否决）**：Bucket 到期时让 jev 判断「他是不是说完了」，最多再等 X 秒。300 个真实 Bucket 回放：AUC 0.516 / 0.559 / 0.550，纯计时规则 0.659，p50 1.9 秒，$0.013。走向由另一个数字决定——43 次续话里 37 次（86%）在 bot 还没 `send` 时就到了，于是改做 send 屏障。[已证实] `agent-doc/devlogs/20260922-send-barrier.md`。
2. **先建 Replay / Eval 基建（2026-10-05，采纳）**：顺序「API Key + CLI + Invocation 查询 → Replay → 强模型自动 eval / 候选 prompt 对比」；CLI 作为 monorepo 独立 package、可 `bunx` 运行；API Key 只存单向摘要；replay 必须与生产隔离（mock `send`、记忆、alarm，不写 Context / usage / 审计）；eval 先建少量人工认可的 golden cases 校准 judge；理由原话是「该计划优先级高于继续做单纯吸睛的新 feature，因为它直接解决塑料碗群聊行为质量和可迭代性」。[已证实] Nowledge `21c67d2c-…`。
3. **replay 与报文录制解耦（2026-10-06，采纳）**：不能用「默认打开完整请求快照」来实现 replay；replay 只读当时群里可见的公开聊天（含 bot 发言、回复关系、可用媒体），不带旧思考、旧工具结果、旧 system prompt；临时 global/group prompt 只本次生效，runtime 核心不可覆盖。[已证实] Nowledge `plasticwan-replay-independent-minimal-storage-20261006`。
4. **投诉→回归用例的反查（2026-10-07，采纳）**：按关键词与发言时间反查，因为「投诉者通常只会粘贴聊天记录」，不该要求投诉者理解 invocation 边界。[已证实（计划）/ 提交] `0535492c` source_grounding；`e532983a` 实现。
5. **提示词版本历史（2026-10-07，采纳并当天提交）**：面板在线编辑、保存即应用、版本历史、diff、回滚；保存后只影响下一次运行的 Invocation；回滚追加新版本。[已证实] 记忆 `plasticwan-prompt-history-product-boundaries-20261007` + 提交 `2b299b6f`。
6. **把回复倾向从核心提示词里彻底删除（2026-10-29，采纳）**：用户原话（命令参数）「把这些限制全部删掉，不要在系统提示词的层面做。应该叫用户在全局提示词进行约束。」[已证实] 线程 `claude-code-be491a13` index 4；PR #42 当天合并。
7. **候选 prompt 用 replay 做付费对照（2026-10-28 / 10-29，采纳）**：先草拟参与提示词做付费 eval，再加 few-shot；10-29 对 7466/7471/7497 各跑基线与候选，结果里 7466 由「不回复」变「回复并 send」。这证明「先建基建再改 prompt」的闭环确实被用上了。[已证实] 线程 `omp-01a18166` index 26/57、`omp-01a188a8` index 96。
8. **三选一的闸门（2026-11-10 提出，被评估否决）**：初版是「送入 / 继续积攒 / 抛弃」。六轮评估里「继续积攒」对续话标签 AUC 0.50–0.59，四个模型选它都不到 4%，最终只留两档。[已证实] 线程 `claude-code-5d39bdcb` index 0；评估报告 §1.1、§7。
9. **人工标签为主口径（11-10 采用，11-11 退为次口径）**：150 条人工标注（该回 21 / 可回可不回 69 / 不该回 60），最好 0.816；作者自己口述的三条「不该回」规则只有 0.539，低于随机附近；「发送前看草稿」没有提升。[已证实] 评估报告 §4.4、§5.2–5.4。
10. **以范本模型行为为标签（11-11 采纳）**：原话「其实塑料碗线上环境使用 openrouter/deepseek-v4-flash-0731 的时候，体验很好，比较接近我喜欢的读空气。或许可以以使用那个模型的 Invocation 为范本。（注意只看模型输出到聊天群组的 send 内容，不要看它内部的实施过程」。[已证实] 线程 `claude-code-5d39bdcb` index 78。
11. **省钱作为理由（评估明确否掉）**：未受 nudge 污染的日子里 430 次沉默 Invocation 共 $0.70，平均 $0.0016/次；作者接受「省钱不是理由」。[已证实] 评估报告 §1.5。
12. **Eval Spec / Behavior Distillation（2026-10-29 提出）**：先跑、观察、留满意与不满意的样本，再由 Agent 反向提炼行为准则、经人审成为 Eval Spec，然后才生成可重复的 Eval Cases。[已证实（提出）] Nowledge `596a9b82-…`。是否真正落成 Eval Spec 文件：无法还原（仓库里找不到对应文档或代码，只有 `agent-doc/investigations/` 那份评估报告）。[无法还原]

### 4. 最终设计决策及理由

**第一阶段（10 月）：先建 replay / CLI / 反查 / 提示词版本，而不是直接改 prompt。**
- 理由一（作者原话）：「该计划优先级高于继续做单纯吸睛的新 feature，因为它直接解决塑料碗群聊行为质量和可迭代性」。[已证实] `21c67d2c`。
- 理由二（同记忆）：eval 的目标就是「据此持续微调 global/group system prompt」——即 prompt 仍是要改的，基建是让改动可验证的前置条件。[已证实] `0535492c`。
- 理由三：投诉以「粘贴一段聊天记录」的形式到达，必须先能把消息定位回 Invocation，才能固化成 regression set。[已证实] `0535492c` source_grounding。
- 理由四（结构性）：作者在 10-29 把「什么时候该回复」从核心提示词里删掉，明确要求约束放在用户可编辑的全局提示词；因此后续降频只能落在 prompt 之外（调度层）或 prompt 之下（模型判断）。[已证实] PR #42 body + 线程 `claude-code-be491a13`；`AGENTS.md` 现行原则同义。
- 注：直接改 prompt 并非「被否决」，10-28 与 10-29 都有真实的 prompt 付费 replay 对照实验。[已证实] 见问题 3 第 7 条。

**第二阶段（11 月）：加 Decisions 入场闸门。**
- 位置：Bucket 到期、创建或 attach Invocation 之前，与 `proactiveAllows` 同一处（`src/orchestration/invocation-queue/due.ts`）；是「人格 prompt 之后的最后一道阀门，不替代 prompt」。[已证实] 实施计划 §目标；`b7211c33`。
- 两档而非三档：「继续积攒」无信号。[已证实] 评估报告 §1.1。
- 模型与阈值：`typesafe/jev-1.14`，`threshold 0.57`，一问是非题；阈值按模型单独定，不可跨模型套用。[已证实] 评估报告 §5.6；`src/platform/decision-gate.ts` 的 `DECISION_GATE_DEFAULTS`。
- 默认关闭 + 默认 `shadow`：升级不得改变发言频率，开 `enforce` 需操作员显式选择。[已证实] 同文件注释与常量。
- 失败一律放行（超时、网络、非 2xx、拒答、密钥解析失败），直接触发（`/ask`、@、回复 bot、关键词）与私聊、追赶批次、任务回执、循环闹钟、面板恢复不经过闸门。[已证实] devlog `20261121-decision-gate.md`。
- 系「已确认」而非用户审过的 PRD：计划文档首行写「没有对应 PRD。本文是 AI 直出的实施契约……用户在讨论中确认的内容见[已确认]」。[已证实] `agent-doc/design/20261112 Decisions 入场闸门实施计划.md` 首段。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期（+08） | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `0c5d2c3b` | 2026-09-19 | Remove participation bias from the system prompt | 从提示词与文档里移除参与倾向规则（本案例的远端前提） |
| `67d763ce` | 2026-09-22 | Hold back a send when newer messages arrived mid-reply | send 屏障；jev hold 方案被弃后的替代物 |
| `6abc03ac` | 2026-09-30 | Add opt-in model payload debugging controls | 报文录制改默认关闭，为「不靠报文做 replay」埋下约束 |
| `aaebc8bd` | 2026-10-05 | Add debug CLI and isolated invocation replay | 新 `packages/cli`、`src/orchestration/replay.ts` + `replay-tools.ts`、Admin API Key（迁移 027）、`replay_input`（迁移 028）、测试 `invocation-cli` / `replay*`；50 文件 +5320/−129 |
| `3762feb1` | 2026-10-06 | Add CLI inspection, layered replay and media export | 分层重放、`config-inspection`、`invocation-media`、媒体导出、`agent-prompt` 拆分；46 文件 +6478/−458 |
| `e532983a` | 2026-10-07 | Rebuild replay from public scenes and add message search | 新增 `src/context/scene-context.ts`（公开场景重建）、`src/platform/message-time.ts`、审计按关键词/时间反查；迁移 030 删除 `replay_input`，删 `src/store/replay-input.ts`；新增 `invocation-search` / `scene-context` / `scene-slice` / `scene-retention` 测试；48 文件 +7355/−1949 |
| `2b299b6f` | 2026-10-07 | Implement prompt version history in the admin panel | 迁移 031 `prompt_versions`、`prompts-admin`、`prompt-diff`、`/prompts` 页面、e2e `15-prompts`；31 文件 +2688/−16 |
| `7eea65c7` | 2026-10-07 | Fix prompt test types for CI | 修上一提交的 CI 类型错误 |
| `d8843e00` | 2026-10-07 | Add temporary replay model selection and model catalog | replay 临时 model/thinking 覆盖、`GET /api/models` 只读目录 |
| `99a48e97` | 2026-10-20 | Add proactive reply probability scheduling | 概率抽样（0.2/0.1/8），Invocation 之前先降频 |
| `b2fc17a0` | 2026-11-11 | Document Decisions API gate offline evaluation | 新增 `agent-doc/investigations/2026-11-11-decisions-api-gate-eval.md`（192 行） |
| `3e563595` | 2026-11-12 | Add decision gate implementation plan and reference-model evaluation | 新增 `agent-doc/design/20261112 Decisions 入场闸门实施计划.md` +254 行，评估报告 +52/−8 |
| `df525e61` | 2026-11-12 | Record confirmed bypass cases in decision gate plan | 计划里补上四种直接触发绕过 |
| `22d54a65` | 2026-11-20 | Revise the decision gate plan against current develop | keychain / Host 投影 / `/ask` / 迁移改 066 / 面板表单入本期 |
| `b48efc3e` | 2026-11-20 | Add decision gate configuration, client and audit table | `src/platform/decision-gate.ts`、`src/platform/decisions.ts`、迁移 066 `bucket_decisions`、跨字段校验 |
| `b7211c33` | 2026-11-20 | Gate due buckets on a decision model | `src/orchestration/decision-gate/`（begin/settle）、`due.ts` 接入、`src/orchestration/direct-trigger.ts` |
| `116ce9c3` | 2026-11-20 | Add the decision gate Admin API | `GET/PUT /decision-gate`、`PUT /chats/:id/decision-gate`、`GET /decision-gate/decisions` |
| `8e334225` | 2026-11-21 | Add the entry gate page to the Admin Panel | `/decision-gate` 页、Chats 覆盖对话框、e2e 38/39 |
| `57429def` | 2026-11-21 | Add the entry gate to the product knowledge index | `2-product-knowledge.md` 加条目（8213 → 8916 字符） |
| `b6fa8ddf` | 2026-11-21 | docs: add decision gate devlog | `agent-doc/devlogs/20261121-decision-gate.md` |
| `018bae37` | 2026-11-21 | Add the Decisions entry gate (#124) | PR #124 squash 合并（15:22） |

PR：#124（title `Add the Decisions entry gate`，`feature/decision-gate`，merged 2026-11-21T07:22:08Z）。10 月的 replay / CLI / 反查工作全部是直接提交，没有对应 PR（`gh pr list --search replay/eval` 无命中）。[已证实]

### 6. 上线后的实际表现与反馈

- 代码层面已上线：`decision_gate` 在 `develop` 存在，默认 `enabled: false` / `mode: "shadow"`，因此「升级后行为不变」是设计保证，而不是运行观测。[已证实] `src/platform/decision-gate.ts` 常量与注释。
- **没有任何线上统计被写进仓库或记忆**：全库搜索 `bucket_decisions` / 闸门相关文档，没有 shadow 期概率分布、拦截率、误杀率，也没有 enforce 后的发言频率对比。[无法还原] `grep -rn "shadow" agent-doc doc/design apps/docs` 只命中机制说明；`agent-doc/devlogs/*` 中除 `20261121` 外只在「先 shadow 再 enforce」这类用户指引里出现。
- 上线时作者自己列出的「未执行」清单包括：「真实 Telegram 群里的验收：`shadow` 一周的影子数据对照，以及 `enforce` 的实际拦截效果」与「对真实 Decisions API 的请求」。[已证实] devlog `20261121-decision-gate.md`「未执行」段。
- 唯一的效果陈述是作者 2026-11-23 的复盘：「用户称线上效果良好；受限于经济型模型自身能力，闸门不能使其达到 SOTA 的全部社交能力」。同一记忆同时写清了 AUC 的口径差异（范本 0.93–0.95、人工标签约 0.8）。这属于作者陈述，仓库无可复核数据。[已证实（陈述存在）/ 无法还原（数据）] Nowledge `24a348d1-…`。
- 唯一可复核的「下游证据」是功能冻结：作者把闸门定为 Public Release 前最后一个 feature，之后只做 bug/安全/架构/UI/文档。[已证实] `b75f6c99-…`。
- 仓库里没有任何「上线后再调阈值 / 改默认值」的提交（`git log --since=2026-11-21 -- src/orchestration/decision-gate src/platform/decision-gate.ts` 为空），说明从 11-21 到 11-29 至少没有基于线上数据的参数调整。[已证实]

### 7. 后续调整与可总结的经验

后续调整（可查）：
- 11-20 计划复核把 keychain、Host 投影、`/ask`、迁移编号、面板表单纳入本期（`22d54a65`）。[已证实]
- 11-26 的 Chats 页改版把「入场闸门实际生效值 + 继承来源」显示到列表里（`chat-allowlist-responsive-layout`）。[已证实] `agent-doc/devlogs/20261126-chat-allowlist-responsive-layout.md`。
- 11-24 的精简提示词 PRD 明确闸门提问文本走独立的模板变量处理，不与新版 mustache 渲染混用。[已证实] `doc/design/20261124-slim-system-prompt.md` 第 42 行。
- 无阈值/默认值调整、无 shadow 数据回收、无 enforce 上线记录。[已证实/无法还原，见问题 6]

经验（只写来源里作者自己说过的，或明确标推断）：
- 作者自己的判断链：「先建可回放的基建 → 用真实失败数据做 judge → 再微调 prompt」，并且这条链在 10-28/10-29 真的跑过一次付费对照。[已证实] `21c67d2c`、`omp-01a18166`、`omp-01a188a8`。
- 作者自己承认模型能力的上限：「受限于经济型模型自身能力，闸门不能使其达到 SOTA 的全部社交能力」。[已证实] `24a348d1-…`。
- 作者自己否决的口径：人工标签、口述规则、看草稿、省钱动机、三选一中的「继续积攒」。[已证实] 评估报告 §1、§5.3–5.4。
- [推断] 「承认失败」在团队/用户沟通里被压缩成一句 `planned` 记忆，导致最有价值的一手材料（投诉原文）没有落到可检索的结构里——这与同一时期专门做「关键词/时间反查」与「提示词版本历史」的动机正好互补：基础设施能定位消息，但没有承接「投诉语料」本身的入口。依据：`0535492c` 是唯一含「投诉」的记录且无 thread；`nmem fs grep` 全库仅此一条。
- [推断] 闸门最终形态（两档 + 单是非题 + 按模型单独定阈值 + 默认 shadow）全部由离线评估的数字推出来，而不是由线上试错推出来；一旦线上分布与 11 月的抽样不同（例如 nudge 污染、群构成变化），0.57 这个阈值的有效性没有复核过。依据：评估报告 §8「未覆盖」自述、devlog「未执行」段、无调参提交。

## 证据等级汇总

- 已证实：
  - 10-05 至 10-07 的 replay/CLI/反查/提示词版本工作全部落到 develop，hash、日期、文件均可复核（`aaebc8bd`、`3762feb1`、`e532983a`、`2b299b6f`、`7eea65c7`、`d8843e00`）。
  - 作者在 2026-10-05 明确把「Replay / Eval 基建」排在新 feature 之前，理由原话见 `21c67d2c`。
  - 2026-09-22 的 jev hold 闸门评估与 2026-11-11 的六轮 Decisions 评估都是真实做过的离线评估，数字、样本、花费写明。
  - 闸门代码默认关闭、默认 `shadow`；PR #124 已合并；上线时「影子一周 + enforce 验收」未执行（devlog 自述）。
  - 10-28 / 10-29 确实用 replay 做过候选 prompt 的付费对照（inv 7466 由不回复变回复并发 send）。
  - 作者 11-10 主张「线上全局提示词已经写得很清楚，只想用 jev 当最后一道阀门」，并在 10-29 把回复倾向从核心提示词里删掉。
- 基于证据的推断：
  - 「先基建后改 prompt」的直接动因是「prompt 改动无法验证」，而不是某次具体投诉。依据：`0535492c` 把 prompt 微调写成 eval 的目的，`21c67d2c` 把基建写成可迭代性前置；没有任何投诉记录。
  - 10-05 计划早于 10-07「承认失败」两天，两者是同一次规划期的两段，而非「失败→应对」。依据：两个记忆的 `created_at`（10-05T10:04Z 与 10-06T17:59Z）。
  - 范本模型之所以被选，是因为作者对它的线上「读空气」手感满意，而不是因为它的指标更好。依据：线程 index 78 原话；评估报告 §5.6「用户指出……发言分寸最接近期望」。
  - 闸门没有在仓库留下线上数据，是因为它上线后没有被系统化观测，而非数据被清理。依据：devlog「未执行」、无后续调参提交、无 shadow 数据文档。
- 无法还原：
  - 「承认失败」的具体投诉：谁、哪个群、什么内容、什么时间点。（全库仅一条二手记忆，`claim_status: planned`，无 thread。）
  - 2026-10-07 之前是否存在过系统性的群友抱怨；以及作者当时是否把某条具体消息当作导火索。
  - 闸门（shadow 或 enforce）在生产环境的任何量化效果。
  - Eval Spec / Behavior Distillation 是否落成了文件或流程（仓库无对应产物）。
  - 数据库 2GB → 200MB 的体积数字（仓库内不可复核；按约束未读 `dev-data/`）。

## 协调者提供的线索中，核查后不成立或有出入的

1. **`3762feb1` 与「replay 与 `record_model_payloads` 解耦 / 迁移 030」的对应关系不成立。** `3762feb1`（2026-10-06 18:17）仍在修改 `src/store/replay-input.ts`（+140），没有删除它；真正的解耦发生在 `e532983a`（2026-10-07 02:15）：新增 `scene-context.ts`、新增迁移 `030_drop_replay_input.sql`、删除 `src/store/replay-input.ts`（−189）。记忆 `plasticwan-replay-independent-minimal-storage-20261006` 创建于 2026-10-06 21:10（+08），确实早于 `e532983a`、晚于 `3762feb1`，描述的是「当时未提交、次日凌晨提交」的那一版。[已证实] `git show --stat 3762feb1`、`git show --stat e532983a`、记忆 `created_at`。
2. **「2026-10 初作者承认失败之后，才选择先做 Replay / CLI」的时序有出入。** Replay/Eval 计划的记忆是 2026-10-05 18:04（+08），「承认失败」的记忆是 2026-10-07 01:59（+08）。是先有计划与提交，两天后才有那句「承认现阶段失败」的定性。[已证实] 两个记忆的 `created_at`。
3. **花费数字有两个版本。** 记忆 `97d0dbf5-…` 写「成本约 0.66 美元」，评估报告 §1 写「六轮累计约 $0.72（OpenRouter）」；协调者引用的 0.66 来自记忆，不是报告。[已证实] 两处原文。
4. **「提示词版本历史——是否有对应提交？」→ 有，而且当天就提交了。** 记忆 `plasticwan-prompt-history-implementation-20261007`（17:43）写「未提交」，5 分钟后 `2b299b6f`（17:48）落地，`7eea65c7`（17:59）修 CI 类型。记忆的「未提交」在它写下的时刻是真的，不能读成「没做」。[已证实] `git log` 精确时间 + 记忆 `created_at`。
5. **`0535492c` 里的「投诉」措辞需要降级。** 正文写的是「用户可能只会怒气冲天地粘贴一段聊天记录」（假设句），`source_grounding` 写的是「投诉者通常只会粘贴聊天记录」；`claim_status` 是 `planned`、`confidence` 0.5，没有来源线程。把它当成「已发生的投诉事件记录」是过度解读。[已证实] 记忆 front matter 与正文。
6. **「机器人闭嘴」这类群友原话不可用作证据。** 该说法来自我对 `nmem ask` 的一次提问回答，而 `nmem ask` 的答案是对记忆的再加工；随后全库 grep（`火上浇油` / `不会读空气` / `投诉`）只命中 `0535492c` 一条，`ca0c7b68`（被它引到的 roadmap 记忆）内容与机器人抱怨无关。故判定为不可采信。[已证实（不可采信）] `nmem --json ask` 输出 + `fs grep` 结果 + `ca0c7b68` 原文。
7. **PR #83 / #90 与本案例没有可证实的因果链。** #83（invocation review notes，2026-11-14 合并）是给「人肉批改 → 导出给 Agent 调教」用的，#90（resume failed invocation，2026-11-15）是生产续跑；11-10～11-12 的评估用的是仓库外脚本 + 仓库外标注页，报告 §1「约束」明说脚本与数据没有提交。#49（CLI 面板对齐，2026-11-02）与本案例共用同一条 CLI 线，但评估报告里用的命令是 `invocation list/get/replay/prompts/preflight`，属 10 月已有能力。#48（按 agent 模型过滤，2026-11-02）**确实在链上**：PR 描述写「用来给「某个模型在一段时间内的表现」建立基线」，正是 11-11 挑出 1941 个范本 Invocation 所需的能力。[已证实] 各 PR body；评估报告 §1。
8. **「AUC 0.93–0.95 是对范本行为、对人工标签约 0.8」正确，但需补一句：** 0.8 那组是「每一版提问都在同一批 150 条样本上挑最好」（报告 §6 自述过拟合），且「该回」只有 21 条。[已证实] 评估报告 §5.2、§6。
9. **PR 流程的时间线需要更正对「没有 PR 是正常」的理解。** 仓库最早的 PR 是 #2（2026-10-03），并非 2026-10 月底；但 10-05～10-07 的 replay 工作确实全部走直接提交，没有 PR。[已证实] `gh pr list --state all --limit 200`。

## 来源清单

Git（均在 develop / `--all` 可见）：
`e92c1659`、`0c5d2c3b`、`67d763ce`、`3c403bdb`、`6abc03ac`、`aaebc8bd`、`3762feb1`、`e532983a`、`2b299b6f`、`7eea65c7`、`d8843e00`、`99a48e97`、`1717a43d`、`b2fc17a0`、`3e563595`、`df525e61`、`22d54a65`、`b48efc3e`、`b7211c33`、`116ce9c3`、`8e334225`、`57429def`、`b6fa8ddf`、`018bae37`。

PR（`gh pr view`）：
#124（Add the Decisions entry gate，merged 2026-11-21）、#42（Remove reply gating from built-in prompts，merged 2026-10-29）、#48（Filter invocations by agent model，merged 2026-11-02）、#49（CLI panel parity，merged 2026-11-02）、#83、#90（与本案例仅弱相关）。

仓库文档 / 代码：
- `agent-doc/devlogs/20260922-send-barrier.md`（含 inv1153/1155/1156）
- `agent-doc/devlogs/20260930-model-payload-debugging.md`
- `agent-doc/devlogs/20261020-proactive-reply-scheduling.md`
- `agent-doc/devlogs/20261121-decision-gate.md`（含「未执行」清单与 5 个子提交）
- `agent-doc/devlogs/20261123-public-release-docs.md`（「入场闸门先 shadow 再 enforce」为用户指引）
- `agent-doc/devlogs/20261126-chat-allowlist-responsive-layout.md`（Chats 页显示闸门生效值）
- `agent-doc/investigations/2026-11-11-decisions-api-gate-eval.md`（六轮评估，1599 + 1941 样本）
- `agent-doc/design/20261112 Decisions 入场闸门实施计划.md`（首行「没有对应 PRD」；「已确认」6 条）
- `doc/design/on-hold/20261024-proactive-reply-audit.md`（概率抽卡审计 on hold）
- `doc/design/20261124-slim-system-prompt.md`（闸门提问文本变量独立处理）
- `src/platform/decision-gate.ts`（`enabled: false`、`mode: 'shadow'`、`threshold: 0.57`、`timeout_ms: 3000`）
- `src/store/migrations/030_drop_replay_input.sql`、`031_prompt_versions.sql`、`066_bucket_decisions.sql`

Nowledge Mem（只读）：
- `21c67d2c-d76b-4521-87f8-2b5d6d94ec54`（2026-10-05，plan，没有 high confidence：0.5）「优先级高于继续做单纯吸睛的新 feature……直接解决塑料碗群聊行为质量和可迭代性」
- `plasticwan-replay-independent-minimal-storage-20261006`（2026-10-06，asserted）「数据库曾约 2GB，关闭完整请求快照录制后约 200MB」
- `0535492c-0474-4500-a463-653b0aeb394b`（2026-10-07 01:59，plan，confidence 0.5，无 thread）「承认现阶段群聊表现存在不会读空气、烦人、火上浇油等失败」
- `plasticwan-prompt-history-product-boundaries-20261007` / `plasticwan-prompt-history-implementation-20261007`
- `plasticwan-replay-temporary-model-selection-20261007`
- `596a9b82-aeb6-42be-9f20-16a523f2ae00`（2026-10-29，Eval Spec / Behavior Distillation）
- `97d0dbf5-4c7d-4638-b478-eeef38b4cce9`（2026-11-20，1599 样本、约 $0.66、「未由该陈述确认已部署」）
- `24a348d1-940c-4064-8c83-1c350d5f84f6`（= `a84481f1-6617-4d88-b4a8-a8debb9352ff`，2026-11-23，AUC 口径 +「线上效果良好」）
- `b75f6c99-ac7a-45ed-8981-63c565d6f5d5`（2026-11-23，Feature Freeze）
- `e90f95da-894c-4d63-a205-e69431be35a3`（2026-11-10，项目时间线，含「大概」限定）
- `ca0c7b68-d4e2-4830-b650-1634e8d99cdd`（2026-10-04，被 `nmem ask` 误引为「机器人闭嘴」来源，实为角色管理器 roadmap）

线程：
- `claude-code-5d39bdcb-44d3-4d85-89cf-fd10db12cc98`（2026-11-10～11，113 条）index 0 / 13 / 39 / 63 / 66 / 78 / 88 / 95 / 104
- `omp-01a188a8-01bb-74f7-bd81-c751261e2969`（2026-10-29，99 条）index 1（inv 7497 吐槽）、72、74、96（6 次 replay 结果）
- `omp-01a18166-0c6a-72b8-b994-d4fc3dcbc023`（2026-10-28，150 条）index 26、53、57（首次 replay 评价 prompt）
- `claude-code-be491a13-23b2-468d-9646-53bbf92ffde0`（2026-10-29，40 条）index 0、4（删掉核心提示词里的回复限制）
- `omp-01a183d9-c179-7332-b17b-96e9cc1841c1`（2026-10-28，229 条）index 61（同意方向 1+2，付费 eval 对照）
