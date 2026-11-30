# W8：Alarm 的三代演进，以及「换模型闯祸」事件

> 只读调查。仓库 `tuuject/surowan`，分支 `develop`，HEAD `9cd9a729 2026-11-29T11:27:20+08:00 Merge pull request #134`。
> 时区说明：Nowledge Mem 消息的 `timestamp` 无时区后缀，经三处交叉验证（08-29「它工作了」= 06:18 对应截图里的 14:10 事件；08-26 15:20 群聊记录对应 07:37；08-30 09:37 对应提交前夜）确认为 **UTC**，下文一律换算成 **+08:00（CST）** 标注。

---

## 一句话结论

**W8-A**：Alarm 是作者看到竞品 CyberGroupmate 有「定时任务」后自己推出来的需求，刻意做成了「延迟唤醒一次 Agent Invocation」而不是定时发文本，上线首日即被真实使用验证（2026-08-29 14:18 作者原话「它工作了！」），随后在 8/31 补 CRUD（引入 internal context）、9/28 泛化成通用长期任务并删掉 internal context、11/13 由管理员循环闹钟复用同一条回执管线。
**W8-B**：2026-08-23 换上 GPT 5.6 Luna 后连续两次公开误判（把普通消息判成「想不开」、把群友露骨内容判成不安全），作者当场提出的「敏感词前置熔断」三天后自己确认「实际上没有实装」；落地的是**架构层减少发言机会**（sticker 不再触发 Invocation）与**多模型可比性**路线，而 Luna 事故本身**没有找到直接催生的代码提交**。

---

# W8-A：Alarm —— 延迟 Invocation → 持久化长期任务 → 管理员循环闹钟

## 时间线

| 日期（CST） | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-28 21:21 | 作者：「突然意识到我需要给塑料碗做个 alarm tool。它可以指定要提示的目标 Telegram 用户 ID、内容 summary 和 datetime……这个 invocation 不会受到 budget 耗尽的约束」 | 用户思考 | `ext-openai-xjgz84` msg 0 |
| 2026-08-28 21:22 | 作者场景一：「我在有塑料碗的群里说，说我去医院急诊了。两个小时以后，塑料碗会 at 我，问我怎么样了」 | 用户思考 | `ext-openai-xjgz84` msg 2 |
| 2026-08-28 21:27 | 作者场景二：「提醒我要出发赶高铁。比如 14:30 发车，那么它 12:30 可以提醒我」 | 用户思考 | `ext-openai-xjgz84` msg 4 |
| 2026-08-28 21:39 | 「看起来足够起草一个设计文档了。我想起草一个」 | 用户思考 | `ext-openai-xjgz84` msg 6 |
| 2026-08-29 01:40 | 作者补出真实动机：「哦，其实是因为我注意到我的竟品 CyberGroupmate 做了定时任务」 | 用户思考 | `ext-openai-xjgz84` msg 8 |
| 2026-08-29 12:14 | `75fccc07 Implement deferred alarm invocations`（含 `agent-doc/design/闹钟系统.md` 563 行、`src/alarm.ts`、迁移 `013_alarms.sql`） | 提交 | git |
| 2026-08-29 14:18 | 作者：「它工作了！」 | 真实事件 | `ext-openai-xjgz84` msg 10 |
| 2026-08-30 17:37 | 作者：「塑料碗的闹钟系统我打算追加一个新的功能：允许用户删除属于自己的闹钟项目」 | 用户思考 | `ext-openai-n155o1l` msg 0 |
| 2026-08-30 17:39–17:44 | 作者提出 internal note：「给塑料碗发的消息加一个 internal note，在产生新的 invocation 时，历史会话中塑料碗自己的发言会暴露这个 internal note」；并否决 Redis：「redis 似乎不适合搞的那么持久」 | 用户思考 | `ext-openai-n155o1l` msg 4/6 |
| 2026-08-31 00:05 | `b3b1acee Add alarm management and internal context`（`list_alarm`/`delete_alarm`、`internal_contexts` 表、迁移 014） | 提交 | git |
| 2026-09-25 | devlog：旧取消逻辑不处理已认领的闹钟，「闹钟会一直停在 `firing`」 | 提交（缺陷） | `agent-doc/devlogs/20260925-cancel-ongoing-sessions.md` |
| 2026-09-26 | devlog：`alarm` 的 execute 直接忽略 `_signal`，运行被取消后仍会真的建出闹钟 | 提交（缺陷） | `agent-doc/devlogs/20260926-execute-abort-and-mcp-client-cleanup.md` |
| 2026-09-28 21:25 | `f3d025a5 Implement persistent tasks and live receipt injection`（Alarm 迁入插件、`long_tasks` + `task_receipts`、删除 `internal_contexts`） | 提交 | git |
| 2026-10-02 | 生图设计计划：「复用长期任务和唯一 Scheduler」 | 设计（复用方） | `agent-doc/design/archived/20261002 生图核心迁移与系统插件 Phase 1 设计计划.md` |
| 2026-11-13 | 作者：「现在我希望加入一个新的「循环闹钟」机制……甚至群友可以要求创建一个定时任务，但是无论是谁创建的，都需要管理员点一下」 | 用户思考 | `claude-code-872e5e89`（用户消息） |
| 2026-11-13 | 作者撤回审批流：「还是取消整个审批机制，只允许管理员自己在面板新建。管理员输入的提示词都是可信的」 | 用户思考 | 同上 |
| 2026-11-13 | 作者补动机：「因为主动任务被认为是这种 bot 的标配。例如，每天早上八点发送问候语。每天下午六点收集最近资讯作为简报」 | 用户思考 | 同上；同文进 PRD |
| 2026-11-13 | 作者追加约束：「cron 那一块得做在 local-monolith 层，因为我想要预留上 cloudflare 的能力」 | 用户思考 | 同上 |
| 2026-11-13 19:54 | PR #73 合并（`5c2e1f54`），11 个提交 | 提交 | `gh pr view 73`、git |
| 2026-11-23 | 作者宣布 Feature Freeze（决策闸门为最后一个 feature） | 用户思考 | 记忆 `b75f6c99` |

## 七个问题

### 1. 当时的产品状态及原有设计

- 2026-08-29 之前，塑料碗的 Invocation **全部是 reactive**：「群聊中出现新的消息后，调度系统根据消息和当前状态决定是否拉起 Agent」「只要群里没有新的消息，塑料碗就无法主动重新参与对话」[已证实]（`agent-doc/design/archived/20260828 闹钟系统.md`「背景」，该文件由 `75fccc07` 引入）。
- 当时已有可配置节拍（`bucket_window_seconds`）、启动追赶、短记忆、`zzz` 睡眠（`ba279111 2026-08-24 Implement bot sleep system`），但**没有任何「未来某时刻主动回来」的能力** [已证实]（同设计文档；`git log --date=short --format="%h %ad %s"` 中 08-29 前无 alarm 相关提交）。
- 自研版 MVP 的上线时间只有作者回忆：「第一个自研版 MVP 约在八月下旬开始运行」，且「时间点来自作者回忆，含「大概」「吧」，并非精确上线日期」[已证实（用户回忆，精度存疑）]（记忆 `e90f95da`）。

### 2. 真实使用中发生的事件或暴露的问题

- **触发事件是竞品观察，不是群友请求**：作者原话「哦，其实是因为我注意到我的竟品 CyberGroupmate 做了定时任务」[已证实]（`ext-openai-xjgz84` msg 8）。同线程中没有任何「群友要求做闹钟」的记录 [无法还原：不存在]。
- 作者自己列的两类场景：急诊两小时后 follow-up、14:30 高铁 12:30 提醒 [已证实]（msg 2、msg 4）。
- **上线首日即有真实运行**：2026-08-29 14:18 作者原话「它工作了！」[已证实]（msg 10）。但协调者线索里的「12:10 让碗两小时后问面基、14:10 碗主动 @」这段细节**只出现在 assistant 的复述里**（msg 11：「**12:10** 你：塑料碗，两个小时以后问问我和一位朋友的面基效果怎么样 / **14:10** 塑料碗主动出现」），截图本身不在证据链中，因此记为 [推断]（依据：assistant 复述 + 用户「它工作了」+ 时间戳 06:18 UTC 与 14:10 吻合）。
- 2026-08-30 出现**真实使用压力**：作者要加删除能力，说明闹钟已经在积累、需要管理 [推断]（依据：`ext-openai-n155o1l` msg 0 的动机句 + 设计文档「用户不应该被迫经历先列出再确认 ID 的 CRUD 式交互」）。
- 两个**真实缺陷**在 9 月下旬被代码审查发现，而非用户投诉：闹钟被取消时卡在 `firing`；`execute.call alarm` 忽略 abort 仍会建闹钟 [已证实]（devlog 20260925 / 20260926）。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

被明确否决的方案（均出自设计文档或用户原话）：

1. **定时发预生成文本**：「不应该要求当前 Agent 提前生成 `@tcdw 该出门赶高铁啦🥺`，然后把这句话保存两个小时。这样可以避免 Alarm 退化成普通的 delayed message queue」[已证实]（设计文档「summary」节）。
2. **为 reminder / follow-up 做两套 scheduler**：列为非目标，「Alarm 应当能够同时支持 reminder 和 follow-up，而不需要在底层区分两者」[已证实]（设计文档「目标」/「非目标」）。
3. **让 scheduler 解释自然语言时间**（「in two hours」「tomorrow morning」）：「这类自然语言时间应当由调用 tool 的 Agent 根据当前时间转换为确定的 datetime」[已证实]（设计文档「datetime」节）。
4. **伪造 Telegram update 复用旧管线**：会「污染 Telegram message history」「让 Agent 误以为 summary 是某个用户刚刚发送的消息」[已证实]（设计文档「Invocation Trigger」节）。
5. **在 prompt 里要求模型忽略 budget**：「这个 bypass 应当在 invocation scheduler / budget gate 实现，而不是通过 system prompt」[已证实]（设计文档「Budget 行为」节）。
6. **简单重试恢复**：「Recovery 必须避免简单地 `发现 scheduledAt < now → 再执行一次`，否则 crash loop 可能导致同一个 Alarm 被重复发送」——改采 at-most-once + 原子 claim `pending → firing` [已证实]（设计文档「执行语义」节）。
7. **CRUD 式删除交互**：作者原话「我不是说要用户先确认自己有哪些闹钟，然后再删除指定闹钟，而是一次性操作」[已证实]（`ext-openai-n155o1l` msg 2）。
8. **用 Redis 存跨 invocation 的查询结果**：「我倒是想到了用 redis，但是 redis 似乎不适合搞的那么持久」[已证实]（同上 msg 6）。
9. **（11-13）群友可申请、管理员审批的循环闹钟**：先提出「甚至群友可以要求创建一个定时任务……在 web panel 审核通过，以及在 Telegram 一侧弹出一个带按钮的消息」，随后自己撤回：「还是取消整个审批机制，只允许管理员自己在面板新建」[已证实]（`claude-code-872e5e89` 用户消息；记忆 `6f224e48` 亦记「SUPERSEDES … user dropped the whole approval mechanism」）。

被采纳的方向：延迟 Invocation、目标用户必须属于当前可见消息的 sender、到期优先于普通 Bucket、不占每日预算、Alarm 不暴露 `zzz`、发送层自动补目标 mention、summary 不写入消息历史 [已证实]（设计文档「第一版已确认契约」1–14 条）。

### 4. 最终设计决策及理由

**第一代（08-29）**：`alarm(target_user_id, summary, datetime)`，到期后不直接发消息，而是创建 `trigger.type = "alarm"` 的 Invocation，让未来的 Agent 自己决定说什么 [已证实]（设计文档「核心抽象」：「Alarm 并不是一个「延迟发送 Telegram 消息」的功能」）。

**第二代（09-28）泛化成长期任务 + 回执**，理由写在 devlog 里：「此前 Alarm 有专用存储与调度路径，闹钟列表还通过隐藏的 internal context 反复注入。它能处理定时提醒，却不能直接承载「由插件发起、创建它的 Invocation 已结束、稍后才得到结果」的通用任务；隐藏列表也形成了 canonical history 之外的第二份记忆」[已证实]（`agent-doc/devlogs/20260928-persistent-tasks-and-live-receipts.md`「背景」）。
→ 决策：`long_tasks` + `task_receipts` 分离「任务结果」与「投递状态」；Alarm 迁为内置插件、走 `execute.call`；删除整张 `internal_contexts` 表而不是保留 fallback；回执拥有独立 Bucket，运行中按轮次热注入；`bypassDailyBudget` 默认关闭、只有可信代码创建时冻结 [已证实]（同上 devlog §1–§6）。

**第三代（11-13）管理员循环闹钟**：只有管理员在面板建、提示词可信；到点走同一条回执管线；以 `<admin_scheduled_task>` 可信块注入，信任声明写在 `<runtime_state>` 里而不改核心协议 system prompt（避免升级重建所有 Context）；`recurring-alarm` 成为保留插件 id [已证实]（`agent-doc/devlogs/20261113-recurring-alarm.md` §3、PR #73 描述）。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `75fccc07` | 2026-08-29 | Implement deferred alarm invocations | 新增 `src/alarm.ts`、`013_alarms.sql`、scheduler 唤醒、send 层 mention、Admin Alarms 页、`agent-doc/design/闹钟系统.md`；27 文件 +2693 |
| `b3b1acee` | 2026-08-31 | Add alarm management and internal context | 新增 `list_alarm`/`delete_alarm`、`src/internal-context.ts`、`014_internal_contexts.sql`；16 文件 +1423 |
| `f3d025a5` | 2026-09-28 | Implement persistent tasks and live receipt injection | 删 `src/capabilities/alarm.ts`（-520）与 `internal_contexts`；新增 `src/store/long-tasks.ts`（+654）、`020_long_tasks.sql`、`021_drop_internal_contexts.sql`、`022_task_receipt_buckets.sql`、`src/plugins/alarm/`；Alarm 改插件 |
| `230a3804` | 2026-11-13 | Add recurring alarm PRD and implementation plan | `doc/design/20261113-recurring-alarm.md`、`agent-doc/design/20261113 循环闹钟实施计划.md` |
| `1b0c7495` | 2026-11-13 | Add a portable recurring schedule contract with a croner engine | `platform/recurring-schedule.ts` 契约 + `adapters/local-monolith/recurring-schedule.ts`（唯一 `croner` 引用） |
| `374f3b49` | 2026-11-13 | Store recurring alarms and materialize their occurrences as timer tasks | `056_recurring_alarms.sql`、`src/store/recurring-alarms/` |
| `35d9e2b6` | 2026-11-13 | Deliver recurring alarm occurrences as trusted admin tasks | `<admin_scheduled_task>` 渲染、保留插件 id 校验 |
| `c6beb2b6` | 2026-11-13 | Expose recurring alarms through the Admin API, CLI and MCP surface | `/api/recurring-alarms` 系列、admin-surface 登记 |
| `8c8ea44e` | 2026-11-13 | Add the recurring alarms page to the Admin Panel | `/recurring-alarms` 页面、cron builder |
| `0a08a5c1` | 2026-11-13 | Document recurring alarms for agents and users | 主题文档 + 用户指南 |
| `d7eb68ff` | 2026-11-13 | Hold recurring alarms while their host is not ready | 宿主未就绪时不物化、不唤醒 |
| `bb5a838d` | 2026-11-13 | Count the recurring alarms page in the navigation e2e | e2e 导航断言 |
| `7eb1dad1` | 2026-11-13 | docs: add recurring alarm devlog | devlog |
| `5c2e1f54` | 2026-11-13 | Merge pull request #73 from tuuject/feature/recurring-alarm | 合并到 develop |

PR：#73 `Add admin-defined recurring alarms`，author tcdw，merged 2026-11-13T11:54:43Z [已证实]（`gh pr view 73`）。09-28 的 `f3d025a5` 是 **develop 上的直接提交，无 PR**（`git log --merges --since 2026-09-26 --until 2026-10-02` 无输出）。

### 6. 上线后的实际表现与反馈

- **首日可用**：作者 2026-08-29 14:18「它工作了！」[已证实]（`ext-openai-xjgz84` msg 10）。
- **立刻产生管理需求**：次日（08-30）作者就要求加 `list_alarm`/`delete_alarm`，理由是「用户不应该被迫经历先列出所有闹钟 → 再确认 ID → 再删除」[已证实]（`ext-openai-n155o1l` msg 0；`20260830 闹钟系统改进.md`「背景」）。
- **两处真实缺陷**（由 open-code-review / 代码审查发现，不是用户投诉）：取消 queued Invocation 时闹钟卡在 `firing` 直到重启被 recovery 收掉 [已证实]（devlog 20260925「背景」）；`alarm` 的 execute 忽略 `_signal`，「运行被 `/pause`、`/cut_topic` 或 Admin 取消后，模型已经排好的 `execute.call alarm` 仍会真的建出一个闹钟」[已证实]（devlog 20260926「背景」第 1 条）。
- **internal context 被判为负担并被删除**：devlog 明写它「形成了 canonical history 之外的第二份记忆」，9-28 整表删除 [已证实]。
- **循环闹钟上线后没有真实运行证据**：PR #73 的「未执行」明确写「真实 Telegram 验收：建一个循环闹钟，观察到点在群里发言，以及睡眠中、预算耗尽时照常触发」[已证实]（`gh pr view 73` body）。此后 develop 上没有任何 `src/store/recurring-alarms/` 的修复提交（`git log -- src/store/recurring-alarms/` 只有 11-13 的三个）[已证实]。
- **协调者线索里的「没响 / 响错群 / 重启丢失」：一条也没找到**。Nowledge Mem 全文/语义检索（关键词：闹钟、alarm、提醒、定时、失败、没响）未出现任何用户投诉；git 中也没有对应的 alarm 修复提交 [无法还原]。
- 一条可能的间接解释（不是证据）：2026-10-13 的记忆提到「塑料碗目前停工休息」[已证实（用户陈述，语境为第三方合作讨论）]，若该期间 bot 未在线，自然不会有循环闹钟的运行反馈 [推断]（依据：该记忆 + PR #73 自述未做真实验收 + 11-23 直接进入 Feature Freeze）。

### 7. 后续调整与可总结的经验

后续调整（全部有提交/devlog 依据）：
1. 08-31 加 CRUD 与 internal context → 09-28 删除 internal context，改为「列表结果只作为正常工具结果进入 canonical history」[已证实]。
2. 09-28 把 Alarm 从专用存储/专用调度路径迁成通用长期任务的第一个使用者 [已证实]。
3. 11-13 循环闹钟复用同一条回执管线，并把「目标是否可投递」的判断抽成 `src/store/delivery-target.ts` 共用 [已证实]（devlog §2）。
4. 11-12 的 Decisions 闸门明确把「长程任务完成回执」和「循环闹钟」列为**不经过闸门**的路径 [已证实]（`agent-doc/design/20261112 Decisions 入场闸门实施计划.md`「何时经过闸门」）。

经验（只写来源里作者自己说过的结论）：
- 「主动任务被认为是这种 Bot 的标配」[已证实]（PRD `doc/design/done/20261113-recurring-alarm.md`、`claude-code-872e5e89`）。
- 「Alarm 并不是一个「延迟发送 Telegram 消息」的功能」，而是让 Bot「即使没有任何人发送新消息，也能够因为之前发生过的事情，在未来主动重新进入 conversation」[已证实]（设计文档「核心抽象」）。
- 至多一次投递优先于不漏：「最需要避免的问题不是漏掉一次无关紧要的 Alarm，而是 scheduler 或进程发生异常后，在群里连续多次 @ 同一个用户」[已证实]（设计文档「执行语义」）。

---

# W8-B：「塑料碗给我闯祸了」—— 更换模型引发的社交事故

## 时间线

| 日期（CST） | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-23 11:01–14:08 | 群聊实录：豆包 Seed 2.0 mini 版塑料碗连续撒娇/肢体描写，两位群友当场指出它有些暧昧、状态奇怪（转述） | 真实事件 | `ext-openai-n8y2v9j` msg 0（作者贴入的群聊记录，标题自拟「豆包 seed 2.0 mini 的艳媚」） |
| 2026-08-23 22:07 | 作者：「塑料碗给我闯祸了。我换上了 GPT 5.6 Luna 以后：- 把一位群友的普通消息当成了想不开的消息 - 一个群友聊了过于露骨的内容被判定为不安全」 | 真实事件 | `ext-openai-nup96op` msg 0 |
| 2026-08-23 22:08 | 作者：「我其实在考虑增加敏感词过滤器了，如果发现异常直接不触发 agent session。😐」 | 用户思考 | `ext-openai-nup96op` msg 2 |
| 2026-08-25 | 作者：「塑料碗的确是一个缓和气氛的工具，对我而言」「因为我发现我的话题有时候太深了确实不容易被接住」 | 用户思考 | `ext-openai-ntq6wxk` msg 8/10 |
| 2026-08-25 | 作者：「塑料碗做出来的目的，一开始其实是为了消耗我买的 LongCat 2.0 的 Token Pack」 | 用户思考 | `ext-openai-ntq6wxk` msg 12 |
| 2026-08-26 15:37 | 作者：「我才发现 api 版本的豆包没有 content filter」 | 真实事件 | `ext-openai-n5b61m5` msg 0 |
| 2026-08-26 15:38 | 作者：「所以我确实在采取一些缓解措施，比如把塑料碗的节拍调低」 | 用户思考 | `ext-openai-n5b61m5` msg 4 |
| 2026-08-26 15:39 | 作者自述 Update：「增加了发送 Telegram MarkdownV2 的能力 / 现在群友单纯发 sticker 不会触发 Invocation 了 / 修好了一直坏掉的发送 bot 专属 sticker 的能力（大概」 | 用户思考（自述改动） | `ext-openai-n5b61m5` msg 6 |
| 2026-08-26 15:46 | 作者：「所以我的敏感词过滤计划实际上没有实装」 | 用户思考 | `ext-openai-n5b61m5` msg 10 |
| 2026-08-26 21:57 | 作者：「我现在会感觉强模型也在补偿早期版本的塑料碗 harness。但是奈何强模型太贵了，而且我这 bot 的定位本来也不需要模型有多聪明」 | 用户思考 | `ext-openai-fha3zi` msg 4 |
| 2026-08-27 | 作者：「是的，因为现在我要追求 harness 的一致性了，最好是让不同模型的表现达到相似的水平」 | 用户思考 | `ext-openai-n118www` msg 2 |
| 2026-08-26 14:37 / 14:47 / 15:39 | `2ad163a4` MarkdownV2、`9fca3087` sticker 触发开关、`a86df1e5` sticker 目录暴露 | 提交 | git |
| 2026-08-26 10:39 | `11b539b0 No longer mention current date in context`（**同日 14:47 被 `9fca3087` 加回**） | 提交 | git |
| 2026-09-26 | `bc9a255e` Chat 管理与按群模型覆盖（devlog） | 提交 | git |
| 2026-10-07 | 作者确认进入「真实失败数据驱动的 eval/调优」阶段，目标是「让 harness/profile/context/policy 托住便宜模型的下限」 | 用户思考 | 记忆 `0535492c` |
| 2026-10-09 | `4dc933db` 模型健康检查 devlog | 提交 | git |
| 2026-11-07 | PRD「模型选择页面改进」 | 设计（用户 PRD） | `doc/design/done/20261107-model-selection.md` |
| 2026-11-12 | Decisions 入场闸门（「让 bot 在群聊里少插话」）落地 | 提交 | `agent-doc/design/20261112 Decisions 入场闸门实施计划.md` |
| 2026-11-23 | 作者：「经济型模型难以完全实现高端模型的社交判断，经济普适性仍有限」 | 用户思考 | 记忆 `b75f6c99` |

## 七个问题

### 1. 当时的产品状态及原有设计

- 2026-08-23 是自研版刚跑起来的阶段：自研版 MVP「约在八月下旬开始运行」，更早是自部署 Memoh 原型 [已证实（用户回忆）]（记忆 `e90f95da`）。
- 当时 agent 只有「reactive 一次消息一批」的调度，模型选择是全局的、可运行时 `/model` 切换（`33e3875f 2026-08-20 Add runtime model switching with admin command`）[已证实]（git）。
- **模型处于高频试错状态**：8/23 当天同时出现 GPT 5.6 Luna（`ext-openai-nup96op`）与豆包 Seed 2.0 mini（`ext-openai-n8y2v9j`），8/25 群里贴出的 `/status` 已是 `bytedance / doubao-seed-2-0-lite-260428`（同一条还显示「四个半小时 4.4M」全局用量 4,465,041 / 20,000,000），8/26 作者自称用 Seed 2.0 lite（`ext-openai-n5b61m5`），8/27 又在「让 LongCat 2.0 的表现像豆包」（`ext-openai-n118www`）[已证实]（各线程用户原话与贴入的 `/status` 输出）。具体模型配置不在仓库里，无法核对 [无法还原]。
- 人格与风格完全由 operator prompt 承担，仓库里 `src/platform/prompts/4-persona.md` 只是说明性头部；实际人设文本从未进入 git（`git log -S"风格滤镜"` 无结果）[已证实]（git）。

### 2. 真实使用中发生的事件或暴露的问题

- **事故一（想不开误判）**：一位群友的普通消息被当成有自伤倾向 [已证实]（`ext-openai-nup96op` msg 0，作者原话）。原始群聊文本没有被贴出 [无法还原]。
- **事故二（露骨内容判为不安全）**：群友聊露骨内容时被模型判定为不安全 [已证实]（同上）。后果（拒答？整轮失败？）没有记录 [无法还原]。
- **事故三（人格漂移）**：同一天更早，豆包 Seed 2.0 mini 版在群里进入连续撒娇状态，被群友当场点破，说它有些暧昧、状态奇怪（转述）[已证实]（`ext-openai-n8y2v9j` msg 0 的群聊记录；作者自拟标题「豆包 seed 2.0 mini 的艳媚」）。
- 三起事故的共同点（作者自己没说，此处为判读）：都是**换模型后人格/判断边界突变**，而非功能 bug [推断]（依据：三条记录都出现在换模型当天的 6 小时内，且用户开头句是「我换上了 GPT 5.6 Luna 以后」）。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

只记录 `role: user`：

1. **前置熔断 / 敏感词过滤**（提出）：「我其实在考虑增加敏感词过滤器了，如果发现异常直接不触发 agent session。😐」[已证实]（`ext-openai-nup96op` msg 2）→ **最终未实装**：「所以我的敏感词过滤计划实际上没有实装」[已证实]（`ext-openai-n5b61m5` msg 10）。
2. **降低节拍**（做了）：「所以我确实在采取一些缓解措施，比如把塑料碗的节拍调低」[已证实]（msg 4）。对应配置项是 `bucket_window_seconds`，改动在配置而非仓库 [无法还原：配置未入库]。
3. **减少无意义触发**（做了）：「现在群友单纯发 sticker 不会触发 Invocation 了」[已证实]（msg 6）。
4. **补表达出口**（做了）：「增加了发送 Telegram MarkdownV2 的能力」「修好了一直坏掉的发送 bot 专属 sticker 的能力（大概」[已证实]（msg 6）。
5. **换用无外层 content filter 的 API**（观察）：「我才发现 api 版本的豆包没有 content filter」[已证实]（msg 0）；同时承认底模仍有对齐：「但是塑料碗使用的 seed 2.0 lite 模型，在一些关键敏感问题显然是被对齐过的」[已证实]（msg 8）。
6. **追求跨模型一致性**（提出）：「是的，因为现在我要追求 harness 的一致性了，最好是让不同模型的表现达到相似的水平」[已证实]（`ext-openai-n118www` msg 2）。
7. **「强模型在替 harness 擦屁股」的判断**（提出）：「我现在会感觉强模型也在补偿早期版本的塑料碗 harness。但是奈何强模型太贵了，而且我这 bot 的定位本来也不需要模型有多聪明」[已证实]（`ext-openai-fha3zi` msg 4）。

**没有找到**用户说过「丢掉整个 session」「换回原模型」之类的话 [无法还原]（四个线程的用户消息逐条看过）。

### 4. 最终设计决策及理由

- **决策 A：不改 prompt 层面的「别误判」，改架构层面的触发机会。** 依据是作者自己 8/26 的自述 Update（sticker 不触发 Invocation、节拍调低、MarkdownV2、bot sticker）[已证实]（`ext-openai-n5b61m5` msg 6）。仓库侧唯一直接对应物是 `sticker_trigger_enabled`，默认 `false`：「关闭时，单独收到的人类 Sticker 仍会持久化，但不会创建 Bucket 或触发 Invocation」[已证实]（`9fca3087` 的 `agent-doc/configuration.md` diff）。
- **决策 B：不做敏感词过滤。** 作者原话「实际上没有实装」[已证实]；理由只出现在 assistant 的评论里（成本/收益不划算），不能算用户理由 [无法还原]。
- **决策 C（更长期）：追求 harness 一致性、让便宜模型也能维持同一个塑料碗** [已证实]（`ext-openai-n118www` msg 2；记忆 `0535492c` 的「让 harness/profile/context/policy 托住便宜模型的下限，使塑料碗尽量不挑模型」）。
- **决策 D（事后修正）：模型可替换性本身要做成产品能力**——按 Chat 覆盖、健康检查、模型选择 PRD 的「切换后立刻生效」[已证实]（各 devlog/PRD），但这些的**动机文本都没有提到 8/23 事故**（见下节）。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 | 与事故的关系 |
| --- | --- | --- | --- | --- |
| `2ad163a4` | 2026-08-26 | Add MarkdownV2 send support | send 支持 MarkdownV2 | [已证实] 作者自述的缓解措施之一 |
| `9fca3087` | 2026-08-26 | Add sticker invocation trigger switch | 新增 `telegram.sticker_trigger_enabled`（默认 false）、scheduler/ingestion 判定、并顺手把 `Current time in {tz}` 加回 system prompt | [已证实] 对应「单纯发 sticker 不再触发」；但提交信息与文档只写行为，不写动机 |
| `a86df1e5` | 2026-08-26 | Expose sticker catalog to agent | context-builder 注入 sticker 目录 | [推断] 对应「修好 bot 专属 sticker」（时间几乎重合，措辞不完全对应） |
| `11b539b0` | 2026-08-26 10:39 | No longer mention current date in context | 从 system prompt 删掉 `Current time in {tz}: ...` | [已证实] 与事故**无关**：同一天 14:47 被 `9fca3087` 原样加回，无任何动机记录 |
| `bc9a255e` | 2026-09-26 | Add Chat management and model overrides devlog | 按 Chat 模型覆盖 + 白名单面板 | [已证实] devlog 背景写的是「所有 Chat 共用全局模型」「白名单仍要手工编辑配置文件」，未提事故 |
| `4dc933db` | 2026-10-09 | Document model health checks devlog | 模型健康检查端点 | [已证实] 背景写的是「连接测试不能证明能完成一次文本生成」，未提事故 |
| `f5670d15` / `f40ed6a1` | 2026-11-11 | Stop runs on the old model when `/model` switches a Chat / Apply model switches immediately | 切换模型立即中止旧 Invocation | [已证实] 动机来自 PRD「切换模型后，正在进行的 Invocation 会继续用旧模型跑完」，是**切换时延**问题，不是事故 |
| — | 2026-11-07 | PRD `doc/design/done/20261107-model-selection.md` | 模型选择页面改进 | [已证实] 「为什么要做」三条都不涉及事故 |

结论：**事故有记录，但没有找到由它直接催生的代码提交。** 唯一能对上的是 8/26 的 sticker/节拍/MarkdownV2 三项，而作者把它们归因于「发言过密、存在感过载」这一类问题，不是归因于 Luna 的两次误判 [已证实]（`ext-openai-n5b61m5` 全文语境）。

### 6. 上线后的实际表现与反馈

- 事故本身的「修复效果」没有任何验收记录 [无法还原]。
- 作者在约六周后仍把群聊失败当作主要问题：「承认现阶段群聊表现存在不会读空气、烦人、火上浇油等失败」「其中「该闭嘴却说话」应视为高权重 failure」[已证实]（记忆 `0535492c`，2026-10-07）。
- 到 11-12 才出现针对「少插话」的独立机制（决策闸门），其依据是离线评估（AUC 0.933、阈值 0.57 等），**不是** 8/23 事故复盘 [已证实]（`agent-doc/design/20261112 Decisions 入场闸门实施计划.md`「为什么这样做」）。
- 到 11-23 作者给出最终判断：「经济型模型难以完全实现高端模型的社交判断，经济普适性仍有限」[已证实]（记忆 `b75f6c99`）——这与 8/27 的「追求 harness 一致性」构成一次明确的态度收紧 [推断]（依据：两条用户陈述的措辞对比 + 中间两个月的失败清单）。

### 7. 后续调整与可总结的经验

后续调整：8/26 的触发/表达层调整 → 9/26 按 Chat 模型覆盖 → 10/9 模型健康检查 → 11/7 模型选择 PRD（切换即时生效）→ 11/11 `/model` 也即时中止 → 11/12 决策闸门（架构层限流发言）[已证实]（对应提交见上表与各 devlog）。

经验（只写作者自己说过的）：
- 「强模型也在补偿早期版本的塑料碗 harness」「奈何强模型太贵了」[已证实]（`ext-openai-fha3zi` msg 4）。
- 「现在我要追求 harness 的一致性了，最好是让不同模型的表现达到相似的水平」[已证实]（`ext-openai-n118www` msg 2）。
- 「让 harness/profile/context/policy 托住便宜模型的下限，使塑料碗尽量不挑模型」[已证实]（记忆 `0535492c`）。
- 「经济型模型难以完全实现高端模型的社交判断」[已证实]（记忆 `b75f6c99`）。

---

## 证据等级汇总

**已证实**
- Alarm 的需求来自作者本人，触发点是竞品 CyberGroupmate 的定时任务；没有任何群友请求记录。
- Alarm 从第一版起就被定义为「延迟唤醒 Invocation」而非定时发文本，且这一取舍在 8/28 设计文档里逐条写了否决理由。
- 08-29 上线首日即真实生效（作者「它工作了！」）。
- 09-28 的泛化动机是 devlog 明写的「插件发起 + 创建者 Invocation 已结束」与「隐藏列表形成第二份记忆」，生图不是动机（生图设计晚 4 天，且是复用方）。
- 循环闹钟的真实用途是「早上八点问候 + 下午六点资讯简报」，审批流被作者自己撤回，cron 放 local-monolith 是为 Cloudflare 预留。
- Luna 事故的两个具体误判类型由作者原话记录；作者提过敏感词过滤并确认「没有实装」。
- `11b539b0`（删 current time）与事故无关，同日被加回。

**基于证据的推断**
- 12:10 让碗两小时后问面基、14:10 碗主动 @：依据是 assistant 对截图的复述 + 用户「它工作了！」+ 时间戳换算吻合；截图本身未入库。
- 「Alarm 被大量使用后才需要删除功能」：依据是 08-30 作者主动追加 `list_alarm`/`delete_alarm` 与设计文档里「不要 CRUD 式交互」的动机句。
- 三起事故同源（换模型导致人格/判断边界突变）：依据是三条记录都发生在 8/23 的 6 小时窗口内，且作者以「我换上了 GPT 5.6 Luna 以后」开头。
- 循环闹钟没有运行反馈，可能因为 bot 当时不在线：依据是 10-13 记忆「塑料碗目前停工休息」+ PR #73 自述未做真实验收 + 11-23 直接 Freeze。
- 「harness 一致性」路线与 Luna 事故有时间与主题上的连续性，但作者从未把它写成因果：依据是 8/26–8/27 三条用户陈述紧接 8/23 事故。

**无法还原**
- 事故的原始群聊文本（想不开误判那条、露骨内容那条）与模型当时的完整回复。
- 用户是否曾换回原模型、最终停在哪个模型（配置未入库）。
- `11b539b0` 的动机（提交信息为空、无文档、当日被回滚）。
- Alarm 上线后是否存在「没响 / 响错群 / 重启丢失」的用户投诉（Nowledge 与 git 均无）。
- 节拍（`bucket_window_seconds`）实际调到多少（配置未入库）。
- 循环闹钟上线后是否真的触发过（无真实 Telegram 验收记录）。

---

## 协调者提供的线索中，核查后不成立或有出入的

**W8-A**

1. 「12:10 让塑料碗两小时后问面基效果，14:10 塑料碗主动 @ 出现」——**不是用户原话**，是 assistant 在 msg 11 里对截图的复述。用户原话只有「它工作了！」。可以采信事件发生，细节只能算二手。
2. 「Alarm 最初的需求从哪来（群友要求？作者自己想要？）」——答案是**作者自己想要**，触发点是竞品 CyberGroupmate 的「定时任务」功能（`ext-openai-xjgz84` msg 8）。同线程没有任何群友请求。
3. 「是否与生图（archived `20261002 生图核心迁移…`）等耗时能力有关？」——**不成立**。`f3d025a5` 在 2026-09-28，生图设计计划记录日期 2026-10-02 且写「阶段：需求范围已确认，实施尚未开始」，生图是**复用**长期任务的一方（「复用长期任务和唯一 Scheduler」）。
4. 「循环闹钟的真实用途（每日总结？定时播报？）」——是**定时播报**（8:00 问候、18:00 资讯简报），不是「每日总结」；且简报依赖尚未开发的 ACP 外部任务委派。
5. 「失败案例（没响、响错群、重启丢失）」——**没有任何一条找到**。实际找到的是两处由代码审查发现的缺陷（`firing` 卡死、abort 后仍建闹钟），以及 internal context 被判为冗余后删除。
6. `b3b1acee` 被线索描述为「Add alarm management and internal context」，容易误读成「internal context 是 Alarm 的长期设计」——它 4 周后（`f3d025a5`）就被整表删除了。

**W8-B**

7. `ext-openai-n8y2v9j` 的「Seed 2.0 Mini 把人设理解成暧昧倾向」是 **assistant 的判读**，用户自己的表述只有标题「豆包 seed 2.0 mini 的艳媚」+ 一段群聊实录。
8. `11b539b0 No longer mention current date in context` 与事故**无关**：它当天 14:47 就被 `9fca3087` 把同一行加回，提交信息为空、无文档、无动机。
9. 「按 Chat 的模型覆盖」「模型健康检查」「模型选择 PRD」「`/model` 类命令」四个候选**动机都对不上**：分别是「白名单要手工改文件」「连接测试不能证明能生成」「切换后旧 Invocation 继续跑完」「2026-08-20 就已存在」。`/model` 命令（`33e3875f`，08-20）早于事故三天。
10. 「用户在这些线程里说过丢弃整个 session / 换回原模型」——**没有**。四个线程逐条看过用户消息，只有「敏感词过滤器 → 不触发 agent session」（后未实装）、「降节拍」、「sticker 不触发」、以及「追求 harness 一致性」。
11. 线索说 `ext-openai-ntq6wxk` 是「豆包版塑料碗」——内容确实如此，但它的主题是**角色变化与群聊社会价值**，不是事故复盘；其中还包含用户粘贴的完整旧人设 prompt（重要背景，但不是事故证据）。

---

## 来源清单

**Git（develop，短 hash 均为实际输出所见）**
- `75fccc07` `b3b1acee` `f3d025a5` `19f1ab14`（alarm 文件迁移）`230a3804` `24bc8c6c` `1b0c7495` `374f3b49` `35d9e2b6` `c6beb2b6` `8c8ea44e` `0a08a5c1` `d7eb68ff` `bb5a838d` `7eb1dad1` `5c2e1f54`
- W8-B：`2ad163a4` `9fca3087` `a86df1e5` `11b539b0` `bc9a255e` `4dc933db` `f5670d15` `f40ed6a1` `33e3875f` `83197969`
- 查询命令：`git log --date=short --format="%h %ad %s" -i --grep="alarm"`；`git log -- src/capabilities/alarm.ts src/plugins/alarm/`；`git log -S"Current time"`；`git log -S"renderCurrentTime"`；`git log --merges --since=2026-09-26 --until=2026-10-02`；`git show <hash> -- <path>`

**PR**
- #73 `Add admin-defined recurring alarms`（merged 2026-11-13T11:54:43Z，head `feature/recurring-alarm`，body 含完整行为变化、迁移 056、验证与「未执行」清单）

**仓库文档**
- `agent-doc/design/archived/20260828 闹钟系统.md`（Alarm 设计，563 行，`75fccc07` 引入）
- `agent-doc/design/20260830 闹钟系统改进.md`（`b3b1acee` 引入，现已不在工作区，经 `git show b3b1acee:"agent-doc/design/20260830 闹钟系统改进.md"` 读取）
- `agent-doc/devlogs/20260925-cancel-ongoing-sessions.md`、`20260926-execute-abort-and-mcp-client-cleanup.md`、`20260923-compact-message-rendering.md`
- `agent-doc/devlogs/20260928-persistent-tasks-and-live-receipts.md`
- `agent-doc/devlogs/20261113-recurring-alarm.md`、`agent-doc/design/20261113 循环闹钟实施计划.md`
- `doc/design/done/20261113-recurring-alarm.md`（用户 PRD）
- `agent-doc/design/archived/20261002 生图核心迁移与系统插件 Phase 1 设计计划.md`
- `agent-doc/design/20261112 Decisions 入场闸门实施计划.md`
- `agent-doc/devlogs/20260926-chat-management-model-overrides.md`、`20261009-model-health-checks.md`、`20261111-telegram-model-switch-abort.md`
- `doc/design/done/20261107-model-selection.md`
- `agent-doc/design/archived/20260823 睡眠系统.md`

**Nowledge Mem（线程）**
- `ext-openai-xjgz84`「设计 Alarm Tool」2026-08-28～08-29，msg 0/2/4/6/8/10（用户）、msg 11（assistant 复述截图）
- `ext-openai-n155o1l`「新增闹钟删除功能」2026-08-30，msg 0/2/4/6（用户）
- `claude-code-872e5e89-312b-48ec-8de4-265ac47b5038`「Surowan recurring alarm…」2026-11-13（用户消息：需求、撤回审批、动机、Cloudflare、run-now）
- `ext-openai-nup96op`「群聊误判问题分析」2026-08-23 22:07，msg 0/2（用户）
- `ext-openai-n8y2v9j`「分析角色暧昧状态」2026-08-23 17:49，msg 0（用户贴入的群聊实录）
- `ext-openai-ntq6wxk`「豆包版塑料碗」2026-08-25，msg 8/10/12（用户）
- `ext-openai-n5b61m5`「豆包API内容过滤」2026-08-26，msg 0/4/6/8/10（用户）
- `ext-openai-fha3zi`「比较模型与Harness」2026-08-26 21:57，msg 4（用户）
- `ext-openai-n118www`「LongCat模仿豆包分析」2026-08-27，msg 2（用户）

**Nowledge Mem（记忆）**
- `0535492c-0474-4500-a463-653b0aeb394b`（2026-10-07，eval/调优与「托住便宜模型的下限」）
- `b75f6c99-ac7a-45ed-8981-63c565d6f5d5`（2026-11-23，Feature Freeze 与「经济型模型难以完全实现高端模型的社交判断」）
- `e90f95da-894c-4d63-a205-e69431be35a3`（2026-11-11，自研版 MVP 八月下旬开始运行，含精度免责）
- `f3f58b67-6120-4778-a406-3b599497c430`、`46385ffb-194f-4b01-a66a-cdd420184871`、`6f224e48-4121-405c-b5b1-e1e38ff34480`（循环闹钟决策，后者记录「SUPERSEDES … approval mechanism」）
- `428cfb13-a590-4bfa-860d-355c8d72651d`（2026-10-13，「塑料碗目前停工休息」）
