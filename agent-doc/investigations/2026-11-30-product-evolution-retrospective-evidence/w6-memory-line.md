# W6 记忆线：短期记忆 → 记忆系统 → Memo Pad → 群聊记忆（sleeping）及其积压事故

## 一句话结论

塑料碗的记忆走过三代可运行实现（2026-08-20 会话级短期记忆 `memories` → 2026-10-30 Chat 级 Memo Pad → 2026-11-01 可选群聊记忆 sleeping 整理），2026-10-05 的 dreaming 构想只以极薄的形态落地——保留「事后整理 + 事件 + message-id 区间」，丢掉话题聚类、memory candidates 与可替换 backend；上线次日生产库就因「启用即从水位 0 回填全史 + tool model 74% 输出不合格 + 30 分钟退避 + 最旧优先」积压到群聊 A 停在 10-10（2.09 万条）、群聊 B 停在 09-16（13.58 万条），2026-11-12 的 PR #71 用「开启不回填 / live+backfill 分流 / 放宽重叠校验 / 一次修复重试 / 进度面板」修掉，随后 11-13 补关键词零命中提示、11-19 补可选 30 小时制，而 11-28 的跨日续作事故暴露的「摘要措辞漏检相邻事件 + 回放拿不到图片引用」三项里只有生图上限那一项被修。

## 时间线

| 日期（CST） | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-19 22:07 | 用户提出「naive memory」：`add_memory` 工具、默认 TTL 1 天、prompt 限 100 字、大列表塞 system prompt 末尾 | 用户思考 | Nowledge 线程 `ext-openai-8lj9` 消息 0（用户原话：「我在考虑给塑料碗加个 naive 的 memory 系统」） |
| 2026-08-19 22:09 | 用户补充：每条有 id 以便 `delete_memory`，`add_memory` 内部 150 字 hard limit | 用户思考 | 同线程消息 2、4 |
| 2026-08-19 23:16 | 用户要求按 prefix cache 排序 system prompt：固定提示 → 记忆 → 会话开始时间 | 用户思考 | 同线程消息 6（用户原话：「为了发挥模型提供商 cache 价格的优惠……」） |
| 2026-08-20 00:04 | 实现落库：`028d761b` Add agent short-term memory with tool visibility audit（`src/memory.ts`、迁移 005 `memories`、Admin memories 页） | 提交 | git |
| 2026-08-25 12:39 | 用户粘贴当时的 Bot prompt，末尾写「使用 `add_memory` 工具进行记录」 | 真实事件 | Nowledge 线程 `ext-openai-ntq6wxk` 消息 16（用户原话） |
| 2026-09-14 | 用户决定：若接外挂长期记忆（Nowledge Mem 一类）必须按群硬隔离，namespace 至少 `bot_instance + chat_id` | 用户思考 | 记忆 `449e2099`（created_at 2026-09-14） |
| 2026-10-01 | 项目中心记忆把「长期记忆 backend / dreaming 编排」列为 planned/explored，不得当作已实现 | 用户思考 | 记忆 `04b0c5a8`（「planned、explored、proposed…不得当作已完成事实」） |
| 2026-10-05 01:49 | 用户明确 dreaming：offline episodic reconstruction + memory consolidation，先做 topic/episode 聚类，再逐 episode 重建原文总结，交给可替换 backend；`/cut_topic` 不影响 dreaming | 用户思考 | 记忆 `ebeffc3f` |
| 2026-10-05（正文日期） | 对齐：可替换 Memory Backend 仅为 proposed，Nowledge Mem 不符合按群隔离要求，不算已选定方案 | 用户思考 | 记忆 `d0122828`（created_at 2026-09-18，与正文日期不一致） |
| 2026-10-16 02:12 | `ed7d99e5` Archive inactive design docs：`20260819 记忆系统.md` 移入 `archived/` | 提交 | git |
| 2026-10-30 11:01 | PRD《记忆系统》（`90e300cf` 创建 `20261030-memory-system-phase-1.md`）：三种记忆，群聊记忆「通过定期……Dreaming 实现」；Phase 1 明确「不做 Dreaming」 | 设计 | `doc/design/done/20261030-memory-system-phase-1.md` |
| 2026-10-30 17:32 | `52ed8067` Settle memory system phase 1 PRD review decisions | 提交 | git |
| 2026-10-30 18:33 | PRD《群聊记忆》（`7c58b960`）：按 Chat 可选、按日期组织、两层披露；「使用 EverOS…还是自研」列为暂不决定 | 设计 | `doc/design/done/20261030-group-memory.md` |
| 2026-10-30 23:32 | `b6be594d` Implement Memo Pad memory system phase 1（迁移 046 把 `memories` 迁进 `memo_pad_entries` 并删表） | 提交 | git + `src/store/migrations/046_memo_pad.sql` |
| 2026-10-31 00:56 / 01:21 | `2787d5c6`、`d9ceba2e`（PR #45 合并前 review 修复） | 提交 | git |
| 2026-10-31 14:40 | PR #45 合并（merge `0abc9624`） | 提交 | `gh pr view 45` |
| 2026-11-01 17:02 | `56ada82c` Add sleeping group memory with message ranges（迁移 048） | 提交 | git |
| 2026-11-01 21:24 | `a580f92a` Add admin group memory controls and retain chat history：删除「messages/revisions/media 按 `online_days` 清理」全部路径 | 提交 | git |
| 2026-11-01 23:08–23:18 | `8a64179c`、`351cde06`、`aed5ce5d`、`0f85db63`（PR #47 合并前 review 修复，含关键词搜索只扫最新 5000 行） | 提交 | git |
| 2026-11-02 00:01 | PR #47 合并（merge `2f393f28`） | 提交 | `gh pr view 47` |
| 2026-11-02 04:52Z | 生产库应用迁移 048，首次 tool model 调用 04:54Z；水位默认 0 → 从各 Chat 最早一条已存消息开始回填 | 真实事件 | `agent-doc/investigations/2026-11-12-group-memory-backlog.md` §4.1 |
| 2026-11-12 16:00–17:00 | 积压事故调查：群聊 A（chat 2）水位 10-10、待整理 20,889；群聊 B（chat 1）水位 09-16、待整理 135,824；止血＝关闭群聊 B | 真实事件 | 同上 §2–§5 |
| 2026-11-12 16:57 / 17:16 | `23eb0228` Add group memory backlog incident report、`1a65989c` Update…with review findings | 提交 | git |
| 2026-11-12 17:51 | `fc518e2e` Unblock group memory consolidation and add a progress panel（+7 个后续提交） | 提交 | git |
| 2026-11-12 23:07 | PR #71 合并（merge `e4a58e08`） | 提交 | `gh pr view 71` |
| 2026-11-13 20:08 | `7ffa7973` Nudge a broader search when group memory keywords match nothing | 提交 | git |
| 2026-11-13 20:13 | PR #75 合并（merge `ddac24d8`） | 提交 | `gh pr view 75` |
| 2026-11-19 01:45 | 用户提出 30 小时制需求（三档语义 + Admin tooltip） | 用户思考 | Nowledge 线程 `claude-code-9f0bef52` 消息 0（用户原话：「给塑料碗的群聊记忆搜索增加可选的 30 小时制模式（默认关闭）」） |
| 2026-11-19 02:25 / 15:39 | `385c98ff` 实现、`b8cecfe6` review 修复（改为只按首条消息时间归属） | 提交 | git |
| 2026-11-19 16:07 | PR #110 合并（merge `866e2a64`） | 提交 | `gh pr view 110` |
| 2026-11-20 16:11 | ChatGPT 事后记忆 `7f7d9ff1` 记下 30 小时制，并注「具体发布版本和生产部署未核实」 | 反馈 | 记忆 `7f7d9ff1` |
| 2026-11-27 09:37–11-28 17:13 | 群聊 A 生图续作事故：31 小时后主动续作、不回忆、两次回忆才找回文字设定、拿不到参考图，用户放弃 | 真实事件 | `agent-doc/investigations/2026-11-28-image-cap-and-cross-day-recall.md` §3 |
| 2026-11-28 | 事故报告落库 `32b7b4a9`；A1（生图上限只算未完成）由 `c3fa209b` 修复，PR #133 合并（`60661438`）；A2/A3/A4 未见实现 | 提交 | git + `agent-doc/devlogs/20261128-image-cap-outstanding-only.md` |

## 七个问题

### 1. 当时的产品状态及原有设计

**第一代（2026-08-20 起）：会话级短期记忆。**

- 设计完全来自 2026-08-19 的用户方案：不做 embedding、RAG、importance scoring 或自动总结，「模型自己判断什么值得记，所有当前有效的记忆直接作为一个列表注入 system prompt」[已证实｜`agent-doc/design/archived/20260819 记忆系统.md`，内容与该线程的 AI 总结一致，但用户原话在 `ext-openai-8lj9` 消息 0/2/4/6]。
- 工具只有 `add_memory(content, ttl?)` 与 `delete_memory(id)`，没有 `update_memory`（改＝删＋加）；默认 TTL 24h，prompt 要求 100 字、工具层 150 字硬上限，TTL 上限约 5 年 [已证实｜`git show 028d761b:src/memory.ts` 的 `DEFAULT_MEMORY_TTL_SECONDS = 86_400`、`MEMORY_MAX_CONTENT_LENGTH = 150`、`MEMORY_TTL_MAX_SECONDS = 157_680_000`]。
- 存储是 **Conversation 级**（论坛 Topic 各自一份），不是 Chat 级：`memories.conversation_id REFERENCES conversations(id) ON DELETE CASCADE`，`expires_at TEXT NOT NULL`（必须有期限，无「永久」）[已证实｜`git show 028d761b:src/migrations/005_memory.sql`]。
- 注入在 system prompt **末尾**，按 `created_at` 升序，用 `<memory_list>` 包裹，并附一句「keep each note under 100 characters; the hard limit is 150…」[已证实｜`git show 028d761b:src/context-builder.ts:229`]。
- 长期记忆的治理是「模型提名、人类固化」：超长 TTL（默认阈值 30 天）在控制台产生 warning，管理员决定保留/删除/提升进 `agents.md` [已证实｜`028d761b:src/memory.ts` 的 `DEFAULT_MEMORY_TTL_WARNING_DAYS = 30`；设计文档同一段；用户原话见 `ext-openai-8lj9` 消息 4]。

**第二代（2026-10-30 起）：Chat 级 Memo Pad。**（详见第 4 节）

**第三代（2026-11-01 起）：按 Chat 可选的群聊记忆（sleeping）。**（详见第 4 节）

### 2. 真实使用中发生的事件或暴露的问题

**A. 记忆本身没有留下「真实使用失败」记录。** 关于第一代短期记忆，在 git、仓库文档与 Nowledge Mem 中都没有找到「记错了 / 忘光了 / 记忆串群」这一类线上故障记录 [无法还原｜检索 `agent-doc/`、`doc/design/`、`nmem m search 短期记忆/记忆` 未出现对应事故]。第一代被替换的动机写在已审核 PRD 里，是能力不足而非故障：跨 Invocation 保存长程讨论资料、保存图片（香烟价格表例子），以及「群友档案记忆 / 群聊记忆 / Memo Pad」三种需求 [已证实｜`doc/design/done/20261030-memory-system-phase-1.md`「为什么要做？」]。

**B. 群聊记忆上线即积压（2026-11-12 调查，本次复盘最硬的一手数据）。**

- 迁移 048 于 2026-11-02T04:52Z 应用到生产，`claim()` 首次认领时把水位写死 0，`#batchFor` 取最旧 pending 日期，于是**启用即回填全部已存历史** [已证实｜调查 §4.1]。
- 群聊 A（内部 chat 2）：水位停在 message id 34313 / 2026-10-10，待整理 **20,889** 条，最新消息 11-12；`group_memories.max(day)` = 10-10，最新一行写于 11-12 07:43Z（worker 在跑，但整理的是旧日期）[已证实｜调查 §2、§3.2]。
- 群聊 B（内部 chat 1）：水位 09-16，待整理 **135,824** 条，`max(day)` = 09-16；已按操作员指令关闭群聊记忆止血 [已证实｜调查 §2、§5]。
- 失败画像（11-02 04:54Z–11-12 08:22Z，`model_calls role='tool'`）：总 1,235 次、失败 912（73.8%），其中 `group_memory_invalid_output` 907；按原因分「范围重叠 491 / 坏 JSON 213 / summary 超 150 字 149 / 其它 54 / Provider 500-503 5」；总成本 $0.3372 [已证实｜调查 §3.3]。
- 叠加结构：单批最多 120 条、任何失败退避 30 分钟、单 tick 最多 3 次调用，26% 成功率下单 Chat 约 2,000 条/天；群聊 A 每天新增 500–800 条，需 11–14 天才能追平 [已证实｜调查 §4.2–§4.3]。
- 影响：近期事件无法被 `search_group_memory` 检索；`read_group_messages` 仍可读原文，但模型不知道区间，实际不可发现 [已证实｜调查 §2]。

**C. 关键词自造过滤导致「搜不到」（2026-11-11 的一次真实调用，仅 devlog 记录）。** `search_group_memory` 收到 `{"date":"2026-11-11","keywords":["吃","饭","麻辣香锅"]}` 返回 `matches=0`，Agent 据此认定那天没有记录；用户要求不带关键词按整天查时又找到了 [已证实（开发者叙述，未在审计数据复核）｜`agent-doc/devlogs/20261113-group-memory-search-nudge.md`「背景」]。

**D. 跨天续作事故（2026-11-27/28，群聊 A，15 条 Invocation）。** 生图上限把 5 次修改中的第 4、5 次拒掉并说成「额度用完」，用户等了 31 小时；次日 Bot 主动续作时没有调用任何回忆工具，直接无参考图生成；随后两次回忆（11958 命中 2 条只得「承诺补图」事件；11959 三次调用命中 0/17/2），`read_group_messages` 读回 18 / 43 条，文字设定找回但图片只显示媒体标记，最终请用户重发，用户放弃 [已证实｜`agent-doc/investigations/2026-11-28-image-cap-and-cross-day-recall.md` §3]。
- 其中与记忆线相关的三条：模型口头承诺「记下了」但**没有任何 Memo Pad 写入**（11795–11800 的工具调用只有 `send` 与 `image_generate`；两次 `search_memory` 均 0 命中）[已证实｜同报告 §4.4 + 记忆 `f9fd3ca8`、`21215e7b`]；检索入口按摘要措辞命中，「前一个事件的摘要用词不同，一个关键词都没有命中」[已证实｜§4.6]；回放原文不带 `img_` 引用，`image_generate` 无法复用在 72h TTL 内的图片 [已证实｜§4.7]。

**E. 深夜群聊的日界线问题。** 现有设计按 Chat 本地自然日归档与检索，跨零点话题被切成两半 [已证实（作为设计背景陈述）｜`agent-doc/devlogs/20261119-group-memory-30-hour-day.md`「背景」]；但**没有找到**对应的真实检索失败记录，用户提出需求时直接给出了完整规格，没有描述事故 [已证实｜线程 `claude-code-9f0bef52` 消息 0]。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

- **刻意 naive（2026-08-19）。** 明确不做 embedding、RAG、importance scoring、自动总结 [已证实｜`archived/20260819 记忆系统.md`；用户原话 `ext-openai-8lj9` 消息 0「naive 的 memory 系统」]。理由是行为可预测、能观察 Agent 自己的「记忆习惯」——后者是当时 AI 的评论，不是用户原话 [已证实：文档中的定位语句；`[推断]`：以「可观察性」为动机，依据是 AI 回复，用户未复述]。
- **「模型有提名权，人类有固化权」（2026-08-19）。** 长 TTL 不禁止，只在控制台警告，由管理员决定是否提升进 `agents.md` [已证实｜用户原话 `ext-openai-8lj9` 消息 4：「如果模型自己设置了时间超长的 memory，那么要在控制台显示警告，由管理员判断要删除还是要加入 agents.md」]。
- **prefix cache 优先的排序（2026-08-19）。** 用户自己的方案是「固定系统提示词、一串记忆、会话开始时间」，AI 建议改成「固定提示 → 会话开始时间 → 记忆」，用户接受并按创建时间排序 [已证实｜同线程消息 6、8；最终代码 `028d761b:src/context-builder.ts` 注释「The memory block sits last in the system prompt, ordered by creation time, so that add_memory appends at the tail」]。**被否决的方案**：按剩余 TTL / importance / 相关度排序，以及为删改引入 tombstone [已证实｜设计文档「不会因为 relevance、importance、剩余 TTL 等因素导致已有 memory 重排…不为此额外引入 tombstone」]。
- **群聊硬隔离（2026-09-14）。** 若接外挂长期记忆，必须按群硬隔离；跨群个人记忆/全局记忆作为独立 scope，默认不混入群聊上下文；理由是语境污染 + 隐私（「A 群的内容不应让机器人在 B 群表现出『知道』」）[已证实｜记忆 `449e2099`]。
- **dreaming（2026-10-05，未实现）。** 要点：封盘窗口先做 topic/episode segmentation（「把交错、暂停后复活的话题重新聚类」，第一阶段只分组不压缩）；再逐 episode 重建原文并总结，产出 memory candidates；交给**可替换的长期 memory backend**；消息与 episode 可多对多；碎片/贴纸可归 noise；`/cut_topic` 只是 context control，dreaming 仍看得到 cut 前后全文 [已证实｜记忆 `ebeffc3f`]。
- **被明确降级的方案。** 「可替换 Memory Backend」仅为 proposed，Nowledge Mem 因隔离要求不符**不算已选定方案**，后续可评估自研内置 backend [已证实｜记忆 `d0122828`]。EverOS 一类第三方记忆服务在群聊记忆 PRD 里只作为可能性列出，最终未采用 [已证实｜PRD「暂不决定」；`git grep -i everos` 只在 PRD 出现，`src/` 无引用]。
- **PRD 阶段的分层（2026-10-30）。** 三种记忆（群友档案 / 群聊记忆 / Memo Pad）不必共用同一数据结构；Memo Pad 严格按 Chat 隔离、Topic 共用、**Phase 1 完全不考虑全局记忆**；群友档案默认局部，跨群需管理员手动提升；读取记忆的工具做成原语（高频），增删改走 `execute`；Phase 1「不做 Dreaming」「不做群聊记忆，也不改变现有的数据清除规则」[已证实｜`doc/design/done/20261030-memory-system-phase-1.md`]。
- **把「聊天记录保留/清理」挂起。** PRD 把「做群聊记忆时，是否取消丢弃 30 天前的聊天记录、只丢弃 30 天前的 Invocation 记录」列为尚未确定的问题；群聊记忆 PRD 同样把「如何存储、保留和清理原始聊天记录」列为暂不决定 [已证实｜两份 PRD 的「尚未确定 / 暂不决定」]。
- **积压事故后的三个决定（2026-11-12，操作员）。** ① 放宽「事件范围不得重叠」；② summary 上限提到 200 字（prompt 仍 150）；③ 重新启用时边界取 `max(原水位, 重新启用时刻)`，跳过关闭期间 [已证实｜调查 §6 A0/A3「操作员已决定」；devlog `20261112-group-memory-throughput.md`「背景」复述为「用户对报告的 action items 做了三个决定」]。
- **30 小时制（2026-11-18/19）。** 用户自己给出三档语义（关闭 0–24；不重叠 6–24+次日 0–6；重叠 0–24+次日 0–6）并要求 Admin tooltip 解释「来自日本的放送业」[已证实｜线程 `claude-code-9f0bef52` 消息 0]。**被自动排除的方案**：改归档本身（「改归档会牵动 sleeping 的批次切分、lane 游标和已有数据，用户的需求也只针对搜索」）[已证实｜devlog 30-hour「背景」]。

### 4. 最终设计决策及理由

**Memo Pad（2026-10-30 PRD + PR #45）。**

- 从 Conversation 级改为 **Chat 级、Topic 共用**：`memo_pad_entries.chat_id`，迁移 046 按 `conversations.chat_id` 聚合旧 `memories`、`summary = detail = content`、保留原过期时间，然后 `DROP TABLE memories` [已证实｜`046_memo_pad.sql`]。
- `summary`（≤150）与 Markdown `detail`（≤32768）分离；`expires_at` 可空＝永久，**默认永久**；短期条目才注入，长期条目不注入、只能查询 [已证实｜上述 PRD；`046_memo_pad.sql` 的 CHECK]。
- 注入预算改为模型窗口 10%（每字 1 token），超限隐藏最早条目并在末尾提示未展示条数；变化只以 `<memo_updates>` 增量追加在末尾，避免动前缀缓存 [已证实｜PRD「短期记忆的注入总量上限…」；`agent-doc/design/20261030 记忆系统 Phase 1 实施计划.md`「注入」]。
- 读是原语（`search_memory` / `read_memory`），写经 `execute`（`add_memo` / `update_memo` / `delete_memo` / `save_memo_image`）；`update_memo` 要求本轮先 `read_memory`，Admin 改动会让「已读」失效 [已证实｜实施计划「Tool」；PR #45 body]。
- **原设计的长期记忆治理被取消**：「Admin Panel 不再警告期限过长的记忆」，`memory_ttl_warning_days` 保留为兼容配置但不再使用 [已证实｜PRD；实施计划「Admin」]。该字段的生命周期后来还有一次反复：2026-11-17 `dc53b16e`（13:10）把它从 Schema 删掉，同日 `ef69c368`（18:23）因用户审 PR 时改主意（「升级不应该让实例起不来」）又以 `deprecated: true` 的无效字段放回，只发加载警告与面板常态警告，永远不再产生 TTL 警告 [已证实｜`ef69c368` commit body；`agent-doc/devlogs/20261117-deprecated-config-fields.md`「背景」]
- 理由（PRD 原话）：跨 Invocation 保存讨论成果与资料、把图片复制为 Blob 供日后重新读取、三种记忆需要有机结合但不必同构 [已证实｜PRD「为什么要做？」]。

**群聊记忆（2026-11-01，PRD 留给实现阶段的四件事由实现决定）。**

- 整理时机：Chat 安静 `idle_minutes`（默认 30）后整理当天；本地日期已结束则不等空闲；一次只整理一个本地日期 [已证实｜`20261101-group-memory-sleeping.md`「背景」；`GROUP_MEMORY_DEFAULT_IDLE_MINUTES = 30`]。
- 模型：系统级 `tool_model`，不占聊天 Agent 的 Invocation，不计入每日 Agent Token 预算 [已证实｜同 devlog §2；`model_calls role='tool'`]。
- 存储：只存摘要（1–150，后放宽到 200）＋闭区间 Telegram message id，不复制原文；第二层直接回放 `messages`/`message_revisions` [已证实｜迁移 048；工具实现]。
- 检索：摘要关键词（多个关键词至少一半命中）+ 日期，**不做 RAG/embedding**；两个读工具是原语，按 `internalChatId` 隔离 [已证实｜devlog §3「已知限制」；当前代码 `src/context/group-memory/tools/read.ts`]。
- 保留策略变化：`purgeExpiredData` 不再删除聊天记录，`messages`、`message_revisions`、`media`、`telegram_updates`、`conversation_contexts`、`context_messages` 都活到 Chat 删除为止；`retention.online_days` 只约束审计与调度行 [已证实｜`a580f92a` diff（把整段 messages/revisions/media 清理删除，留下注释「Chat records are never pruned by the online-retention window」）；PR #47 body「Retention」节]。理由只有两层记录：PR #47 body 写「plus the admin controls and retention changes **requested on top of it**」（用户要求，无更细理由）[已证实]；既要能 `read_group_messages` 回溯现场又不愿只保留被摘要覆盖的区间，最终改为整体不清理，代价是磁盘随 Chat 历史增长 [推断｜依据：`56ada82c` 原实现是「跳过被 `group_memories` 覆盖的行」，同一 PR 的 `a580f92a` 改为一刀切不删；devlog「被记忆覆盖的原文不再按 `retention.online_days` 清理；这是回溯能力的代价」]。
- 事故后（PR #71 / `fc518e2e`）的五项结构改动：① 允许重叠与乱序，落库前按起点排序，摘要上限 200（prompt 仍 150）；② 输出不合格时带具体原因再请求一次（`attempt = 2`），Provider 故障不退避重试；③ **开启即建 live lane、起点是当时最新已存消息，不回填历史；关闭删 lane，重开跳过关闭期间**；④ live / backfill 双 lane，各自认领与退避，忙碌闸门只挡 live；最多 4 lane 并行、每 tick 最多 8 批；⑤ 进度面板 + `group_memory_runs` 审计 + `GET /api/group-memories/progress|runs` [已证实｜`fc518e2e` diff + devlog `20261112-group-memory-throughput.md`「主要变更」；当前 `GROUP_MEMORY_MAX_IN_FLIGHT = 4`、`GROUP_MEMORY_MAX_BATCHES_PER_TICK = 8`、迁移 054]。
- 30 小时制只改**搜索窗口**，不改归档；只按事件首条消息的 `sent_at` 归属，首条原文已不在则退回归档日期 [已证实｜`385c98ff`、`b8cecfe6`；`src/context/group-memory/index.ts` 注释「Consolidation always files events under their calendar date; only the search window changes」]。

**dreaming 构想与 sleeping 实现的差异（核心对照）。**

| dreaming 构想（2026-10-05） | sleeping 实现（2026-11-01 起） | 状态 |
| --- | --- | --- |
| topic/episode segmentation，把交错、暂停后复活的话题重新聚类 | 按 Chat 本地自然日切批，批内按 message id 顺序，模型直接输出事件区间；跨天不聚类 | 未实现 [已证实｜`ebeffc3f` vs `consolidate.ts`/`sleeping.ts`] |
| 第一阶段只分组、不压缩；再逐 episode 重建原文并总结 | 一次模型调用同时划分事件并写摘要，无独立分组阶段 | 未实现 [已证实｜`consolidateDay` 单次 JSON 输出] |
| 产出 memory candidates，再交给 backend 保存/更新 | 校验通过即直接写 `group_memories`，无候选与复核 | 未实现 [已证实｜同上] |
| 可替换的长期 memory backend（EverOS 等第三方） | 自建 SQLite `group_memories` + `group_memory_lanes` | 被否决/未采用 [已证实｜PRD「暂不决定」+ 代码] |
| 消息与 episode 多对多；碎片/贴纸归 noise | 每条记忆一个闭区间；11-12 后允许事件区间重叠（最接近多对多的部分）；没有 noise 分类，service 与媒体都照常进批次 | 部分实现 / noise 未实现 [已证实｜`fc518e2e`；`messages.ts` 只按 `visible = 1` 取消息，service 消息加 `service` 标记、媒体输出类型标记] |
| `/cut_topic` 不影响 dreaming，dreaming 看全文 | 整理只读 `messages`，不按 cutoff 过滤，事实上看到 cut 前后全文 | 效果一致 [推断｜依据：11-28 报告 §5 A3「现有 `loadMessagesInRange` 不过滤 cutoff」与 `store.ts` 直接查 `messages`] |
| 按群硬隔离 | 工具按 `internalChatId` 隔离、每次调用重新确认 `group_memory.enabled` | 一致 [已证实｜devlog §3；`telegram-agent-flow.md` §两层披露] |

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `028d761b` | 2026-08-20 | Add agent short-term memory with tool visibility audit | `src/memory.ts`、迁移 005 `memories`、Context 注入、Admin memories 页、`model_calls.tools_json` 审计 |
| `b6be594d` | 2026-10-30 | Implement Memo Pad memory system phase 1 | 迁移 046：`memo_pad_entries`/`memo_blobs`、Context 三个 memo 字段、迁旧数据并 `DROP TABLE memories`；`search_memory`/`read_memory` 原语；Admin CRUD 与 blob 端点 |
| `2787d5c6` | 2026-10-31 | Fix high-severity Memo Pad lifecycle races | PR #45 合并前 review 修复（生命周期竞态） |
| `d9ceba2e` | 2026-10-31 | Fix medium-severity Memo Pad contract and replay bugs | PR #45 合并前 review 修复（契约与 replay） |
| `56ada82c` | 2026-11-01 | Add sleeping group memory with message ranges | 迁移 048 `group_memories`/`group_memory_state`、`SleepingService`、`search_group_memory`/`read_group_messages`、保留清理跳过被覆盖区间 |
| `a580f92a` | 2026-11-01 | Add admin group memory controls and retain chat history | Chats 页开关与热切换/切面重建；删除聊天记录的 `online_days` 清理路径 |
| `8a64179c` | 2026-11-01 | Fence group memory cutover until stale runs settle | 切换时按 Conversation 加启动栅栏，等 handler 全部 settle 再重建 Context |
| `351cde06` | 2026-11-01 | Break group memory cursor ties by row id | 跨 Chat 同 day/同 first id 的分页游标加 id 破平 |
| `aed5ce5d` | 2026-11-01 | Recheck sleeping gates per batch and cap model attempts | 每批 claim 前重读配置与时钟；tick 上限计入失败调用 |
| `0f85db63` | 2026-11-01 | Scan group memory keyword search past the newest 5000 rows | 关键词搜索不在最新 5000 行处截断（否则老条目永远搜不到） |
| `23eb0228` / `1a65989c` | 2026-11-12 | Add group memory backlog incident report / Update… | 积压事故报告与 review 修订 |
| `fc518e2e` | 2026-11-12 | Unblock group memory consolidation and add a progress panel | 迁移 054（summary 200、`group_memory_lanes`、`group_memory_runs`）；放宽重叠/乱序；一次修复重试；开启不回填、关闭删 lane；live/backfill 分流；4 并行 / 8 批；进度面板与两个只读端点 |
| `7ffa7973` | 2026-11-13 | Nudge a broader search when group memory keywords match nothing | 零命中且带关键词时在 tool result 追加放宽检索建议（不改算法/API/prompt） |
| `385c98ff` | 2026-11-19 | Add an optional 30-hour clock to group memory date search | `group_memory.thirty_hour_clock` 三档；`searchDayWindow`；Admin 单选与 tooltip；四 locale |
| `b8cecfe6` | 2026-11-19 | Place 30-hour search events by time and edit group memory per field | review 修复：归属只看首条消息时间（修时区变更漏检）；Admin 逐字段写配置保注释 |
| `c3fa209b` | 2026-11-28 | Count only in-progress image generations against the invocation cap | 11-28 事故的 A1（与记忆线相邻：事故里只有这一项被修） |
| `dc53b16e` | 2026-11-17 | Run retention cleanup in serve and drop legacy config fields | `serve` 每天跑 `purgeExpiredData`（不再只靠 `backup`）；删 `memory_ttl_warning_days` 等三个兼容字段 |
| `5005ff45` | 2026-11-20 | Keep the group-memory read tools out of execute | 把两个读工具列入 `EXECUTE_PRIMITIVES`，堵住经 `execute` 注册同名副本绕过 `enabled` |

**PR**：#45（Memo Pad，merged 2026-10-31T06:40Z，`0abc9624`）、#47（群聊记忆 + 保留策略，merged 2026-11-01T16:01Z，`2f393f28`）、#71（积压与吞吐，merged 2026-11-12T15:07Z，`e4a58e08`）、#75（零命中提示，merged 2026-11-13T12:13Z，`ddac24d8`）、#110（30 小时制，merged 2026-11-19T08:07Z，`866e2a64`）、#133（生图上限，merged 2026-11-28T15:56Z，`60661438`）。全部由 tcdw 本人开、本人合并 [已证实｜`gh pr view`]。

### 6. 上线后的实际表现与反馈

- **生产确有多群开启**：11-12 时四个 Chat 有 `group_memory_state`（chat 2/1/8/10），其中 C/D 已整理到当天 [已证实｜调查 §3.2]。群聊 B 在此后处于关闭状态，重新开启只会整理开启之后的消息（PR #71 语义）[已证实｜`fc518e2e` diff + PR #71 body「升级后对现有部署的影响」]。
- **启用即回填的第一版在生产上就是失败案例**（见第 2 节 B）[已证实｜调查报告]。
- **修复后的正面迹象**：11-28 事故报告里，11958 的一次 `search_group_memory` 命中 2 条（「承诺补图」事件），11959 的三次调用分别命中 0 / 17 / 2 条，`read_group_messages` 读回 18 / 43 条原文——说明前一天的事件在次日已经被整理并可检索，live 通道在真实生产上工作 [推断｜依据：11-28 报告 §3 的 Invocation 11958/11959 审计记录；报告未把它当作「修复有效」的证据来论证]。**没有任何回复直接证实积压被追平**：PR #71 的 devlog 明写「未执行：真实 Telegram 与生产库上的升级验收……群聊 A 的积压能否实际分流并追平」，此后再无吞吐复核记录 [已证实｜devlog `20261112-group-memory-throughput.md`「验证」；`git log --grep=backlog` 只有 11-12/11-13 的文档与实现提交]。
- **错误弹回用户的两次事故**：一是「额度用完」被模型说成事实（生图上限，非记忆系统，但同一 Invocation 里伴随 0 次 Memo 写入）[已证实｜11-28 报告 §4.1、§4.4]；二是「以为它有记忆、会调取之前的图片，其实没有」——这是用户在 11-28 明确表达的失望 [已证实｜同报告 §2「信任影响」]。用户最终放弃该任务，请它重发图片也没有继续 [已证实｜§3]。
- **模型行为层面的 Memo Pad 缺口**：Bot 多次口头承诺「记下了 / 攒着」，11795–11800 的工具调用只有 `send` 与 `image_generate`，`search_memory` 两次 0 命中，Memo Pad 中两条条目与事件无关 [已证实｜11-28 §4.4 + 记忆 `f9fd3ca8`、`21215e7b`]。
- **30 小时制上线后无反馈记录**：只在 2026-11-20 有一条 ChatGPT 事后提炼记忆，且它自己标注「具体发布版本和生产部署未核实」；git 显示 PR #110 已于 2026-11-19 合并 [已证实｜记忆 `7f7d9ff1`；`gh pr view 110`]。是否在生产配置里开启 `thirty_hour_clock` 无法从仓库判断 [无法还原]。
- **人工验收缺失（反复出现）**：11-01 sleeping devlog「未执行：真实 Telegram 群聊的人工 sleeping 验收、真实 `tool_model` 提供商调用与磁盘占用观察」；11-13 nudge devlog「未执行……真实 Telegram 群聊中的模型行为验收」；11-19 30 小时制 devlog「真实 Telegram 群里的回忆效果也没有人工验收」[已证实｜三份 devlog 的「未执行 / 已知限制」]。

### 7. 后续调整与可总结的经验

后续调整（按时间）：

1. 2026-11-12 PR #71：放宽重叠/乱序 + 摘要 200 + 一次修复重试 + 开启不回填 + live/backfill 分流 + 并行 + 进度面板（A0–A4 全做，「管理员显式回填更早日期」没做）[已证实｜PR #71 body]。
2. 2026-11-13 PR #75：零命中时提示放宽检索，把「关键词过滤 ≠ 没有记录」写进 tool result [已证实｜`7ffa7973`]。
3. 2026-11-17 `dc53b16e`：`serve` 自己每天跑保留清理（此前只有 `backup` 会清）；同日先删掉 `memory_ttl_warning_days`，再按用户审 PR 的新决定用 `ef69c368` 以「软废弃、零效果」的形式放回——第一代「长 TTL 警告」的残留只剩字段名 [已证实｜`git show dc53b16e`、`ef69c368`；两份 devlog]。
4. 2026-11-19 PR #110：可选 30 小时制（搜索层），review 阶段修掉「按归档日期归属会在换时区后漏检」[已证实｜`b8cecfe6` commit body]。
5. 2026-11-20 `5005ff45`：把两个读工具列为原语，堵住经 `execute` 绕过 `group_memory.enabled` 的副本 [已证实｜commit + devlog 补记]。
6. 2026-11-28 PR #133：只做了 11-28 报告的 A1（生图上限）；A2（回放签发图片引用）、A3（按成员精确回忆原文）、A4（提示词引导先回忆）在 develop 头部 `9cd9a729` 上**都没有实现**——`src/context/group-memory/messages.ts` 仍只输出媒体类型标记，`src/` 里也没有按成员查历史的工具 [已证实｜`grep -rn "search_chat_history\|img_" src/context/group-memory/` 无结果；`git log --since=2026-11-28` 只有 PR #133/#134]。

经验：

- 用户自己写下的判断：「不认可『事件范围不得重叠』的设计（群聊里多个话题经常交错，强制不重叠等于要求模型把交错讨论硬切成首尾相接的区段）」是报告作者的分析；用户的决定只被记录为「放宽这条限制」[已证实｜调查 §4.2 + §6 A0「已决定（操作员，2026-11-12）」]。**把「为什么」写进来源的只有这一条与 30 小时制的「只改搜索、不改归档」**；其余（为什么取消 30 天清理、为什么用 sleeping 而不是 dreaming）只能标为推断。
- 可复核的用户结论只有两条：①「用工具模型做严格 JSON 摘要 + 任何失败退避 30 分钟」在生产上不可用（73.8% 失败，912/1235）——由数据支撑，用户据此批准 A0–A4 [已证实｜调查 §3.3、§6]；②「按自然日查『昨晚聊了什么』会被切成两半」需要可选 30 小时制 [已证实｜devlog 背景 + 用户需求原话]。
- `[推断]`「dreaming 之所以退化成 sleeping，是因为 PRD 把『何时生成摘要 / 如何划分事件』留给实现，而实现阶段选了最省事的按日切批」——依据：PRD「暂不决定」清单明确包含「如何将聊天记录划分为事件，以及何时生成摘要」，devlog 也只把 sleeping 描述成实现阶段的选择，没有引用 dreaming 的聚类要求。没有找到任何来源说「放弃 topic 聚类」这个决定本身。
- `[推断]`「retention 一刀切是群聊记忆的副作用而不是独立产品需求」——依据：PRD 把它列为未决问题，PR #47 body 把它写成「requested on top of it」而不是单独条目，devlog 把它放在「已知限制」并称「这是回溯能力的代价」。

## 证据等级汇总

**已证实**

- 三代实现的代码与迁移：`028d761b`（005 `memories`，Conversation 级，`expires_at NOT NULL`）、`b6be594d`（046 迁移到 Chat 级 `memo_pad_entries` 并删表）、`56ada82c`（048 `group_memories`/`group_memory_state`）+ `fc518e2e`（054 lanes / 200 字 / runs）。
- 积压事故的量化事实：群聊 A 20,889 条停在 10-10、群聊 B 135,824 条停在 09-16、tool model 73.8% 失败（重叠 491 / 坏 JSON 213 / 超长 149）、启用从水位 0 回填、30 分钟退避 + 120 条/批 + 最旧优先。
- 六个 PR 的合并与日期（#45/#47/#71/#75/#110/#133），以及 11-12 之后的三次调整（nudge、30 小时制、execute 原语守卫）。
- 11-28 事故的审计事实：31 小时、0 次回忆直接生成、2/17 命中、18/43 条原文、图片只有类型标记、0 次 Memo 写入。
- 2026-08-19 22:07 CST 起，用户对 naive memory 的全部关键约束与「long TTL 警告 → 管理员提升进 agents.md」的治理设计。
- 2026-10-05 dreaming 的六条具体设计，以及它与实现形态的六项差异。

**基于证据的推断**

- 「dreaming 被 PRD 的『暂不决定』清单消解，落地成按日切批的 sleeping 整理」——依据：PRD 把「如何划分事件、何时生成摘要」列为暂不决定；devlog 把 sleeping 描述为实现阶段的选择，未再提聚类。
- 「retention 一刀切是群聊记忆回溯能力的副作用」——依据：`56ada82c` 原本只跳过被摘要覆盖的区间，`a580f92a` 在同一 PR 里改成整体不清理；devlog「这是回溯能力的代价」；PRD 把保留规则列为未决。
- 「PR #71 之后 live 通道在生产可用」——依据：11-28 审计里次日能检索到 11-27 事件；但这只是单点，不是吞吐验证。
- 「『夜猫子群』是事后叙述而非用户原始动机」——依据：用户需求原话只给三档语义与 tooltip 要求，未提群的性质；「便于夜猫子群聊连续总结」出自 2026-11-20 的 ChatGPT 提炼记忆 `7f7d9ff1`。

**无法还原**

- 积压事故里「群聊 A / 群聊 B」的真实群名与群 id——报告全程脱敏（`[prod-host]`、`[chat-b-id]`）。
- 第一代短期记忆在真实群里的使用效果与任何故障记录（无事故、无反馈来源）。
- PR #71 之后群聊 A 的积压是否真的追平、用多久——devlog 明确未做生产验收，此后无吞吐复核。
- 30 小时制是否在任何生产配置里开启、模型实际回忆质量是否改善。
- 2026-11-13 那次「keywords 吃/饭/麻辣香锅 → matches=0」的审计原文（`tool_calls` 行），只能依赖 devlog 转述。
- 「取消 30 天聊天记录清理」的用户原始理由（PR #47 body 只写 requested，无更细记录）。
- 11-28 报告 A2/A3/A4 是否有后续设计文档或计划（仓库内未见）。
- 群聊 B 在 11-04–11-10 停摆约 8 天、11-06–11-08 两群同时无新记忆的原因——调查自己列为「未排查 / 未确认」。

## 协调者提供的线索中，核查后不成立或有出入的

1. **「2026-11-01 PR #47 ……『原始消息不随在线保留窗口删除』这一保留策略变化的理由」——devlog 与最终代码不一致。** `agent-doc/devlogs/20261101-group-memory-sleeping.md` 写的是「被记忆覆盖的原文跳过在线保留清理」，那是 `56ada82c`（17:02）的状态；同一 PR 的 `a580f92a`（21:24）已把 messages/revisions/media 的清理整段删掉，变为「聊天记录永不按 `online_days` 清理」。devlog 未同步最终形态。另外 PR #47 按提交日是 2026-11-01，按合并日是 2026-11-02 00:01 CST。
2. **「2787d5c6、d9ceba2e 修复」不是上线后修复。** 两者时间为 2026-10-31 00:56 / 01:21，而 PR #45 在 2026-10-31 14:40 CST 才合并，属合并前 review 修复。
3. **`ext-openai-ntq6wxk` 不是记忆设计线程。** 它是 2026-08-25 的「Peer pressure调适」对话，只在消息 16 里被用户粘贴了一段旧 prompt，末尾一句是「使用 `add_memory` 工具进行记录」。真正的记忆设计对话是 `ext-openai-8lj9`（2026-08-19，12 条消息，标题「塑料碗记忆系统设计」）。「`add_memory` 工具」本身属实（`028d761b:src/memory.ts:195`）。
4. **「记忆 `d0122828`（2026-10-05）」日期对不上元数据。** 该记忆 `created_at` 是 2026-09-18T10:23:09Z，正文却写「2026-10-05 对齐」。内容（backend 仅 proposed、Nowledge Mem 不符隔离要求）核实无误，但日期只能按正文记，不能按 `created_at` 记。
5. **「记忆 `7f7d9ff1`（夜猫子群）」两处出入。** ①「便于夜猫子群聊连续总结」不是用户原话（该记忆 source 为 ChatGPT，属事后提炼）；用户原话只有三档语义与 tooltip 要求（线程 `claude-code-9f0bef52` 消息 0）。②该记忆自注「具体发布版本和生产部署未核实」，而 git 显示 2026-11-19 PR #110 已合并（`866e2a64`）——「是否上线」这一半是可核实的，未核实的是「生产是否开启」。
6. **「PR #75 由什么真实检索失败触发」只有开发者叙述。** devlog 给出了具体参数（`date: 2026-11-11`、`keywords: ["吃","饭","麻辣香锅"]`、`matches=0`，随后用户要求不带关键词才找到），但该调用没有可复核的审计行，仓库里也没有对应的 Invocation 记录。
7. **「2026-11-12 积压事故的真实数据（哪个群）」——群不可还原。** 报告把两个群脱敏成「群聊 A（chat 2）」「群聊 B（chat 1）」，所有主机、endpoint、chat id 都是占位符。
8. **「2026-11-19 PR #110」的时间点要分开：** 用户提出需求是 2026-11-18T17:45Z（CST 11-19 01:45），首个实现 `385c98ff` 是 CST 11-19 02:25，review 修复 `b8cecfe6` 是 CST 15:39，合并是 CST 16:07。把它写成「11-19 的一条 PR」没错，但「一天内从需求到合并」的叙述会掩盖 01:45 这个提出时刻。
9. **线索没有提到、但影响本案例结论的一点：** 11-28 跨日续作事故的 A2/A3/A4 至今未实现，所以「跨天回忆」这条线上的真实问题只解决了 A1（生图上限），记忆检索侧的三个缺口仍开放。
10. **线索把「跨天」与「夜猫子群的日界线」并列，实际是两个不同问题：** 前者是「31 小时后续作时找不到上一次的设定与图片」（11-28，未完全修）；后者是「按自然日搜索把跨零点话题切两半」（11-19，已提供可选 30 小时制，仅影响搜索）。

## 来源清单

**Git（develop，HEAD `9cd9a729` 2026-11-29）**

- `028d761b` 2026-08-20 Add agent short-term memory with tool visibility audit；`git show 028d761b:src/memory.ts`、`:src/migrations/005_memory.sql`、`:src/context-builder.ts`
- `b6be594d` 2026-10-30 Implement Memo Pad memory system phase 1；`2787d5c6` 2026-10-31；`d9ceba2e` 2026-10-31；`0abc9624`（merge #45）
- `56ada82c` 2026-11-01；`a580f92a` 2026-11-01；`8a64179c` 2026-11-01；`351cde06` 2026-11-01；`aed5ce5d` 2026-11-01；`0f85db63` 2026-11-01；`2f393f28`（merge #47）
- `23eb0228` / `1a65989c` 2026-11-12；`fc518e2e` 2026-11-12 + `8b91d57c`、`d3ca09f0`、`969fea3f`、`8c9705d3`、`64fdec57`、`493aad23`；`e4a58e08`（merge #71）
- `7ffa7973` 2026-11-13；`ddac24d8`（merge #75）
- `dc53b16e` 2026-11-17；`ef69c368` 2026-11-17
- `385c98ff` / `b8cecfe6` 2026-11-19；`866e2a64`（merge #110）
- `5005ff45` / `5f62ad1e` 2026-11-20
- `c3fa209b` 2026-11-28；`60661438`（merge #133）
- 当前代码：`src/context/group-memory/{index,consolidate,store,sleeping,messages,day}.ts`、`src/context/group-memory/tools/read.ts`、`src/store/migrations/{046_memo_pad,048_group_memory,054_group_memory_lanes}.sql`、`src/store/store.ts`（`purgeExpiredData`）

**PR**

- #45 Implement Memo Pad memory system phase 1（merged 2026-10-31T06:40Z）
- #47 Add group memory with admin controls and retained chat history（merged 2026-11-01T16:01Z）
- #71 Unblock group memory consolidation and add a progress panel（merged 2026-11-12T15:07Z）
- #75 Nudge a broader search when group memory keywords match nothing（merged 2026-11-13T12:13Z）
- #110（30 小时制，merged 2026-11-19T08:07Z）
- #133 Count only in-progress image generations against the invocation cap（merged 2026-11-28T15:56Z）
- #55 Add read_member_profile primitive（merged 2026-11-04T09:02Z，`019288fb`）

**仓库文档**

- `agent-doc/design/archived/20260819 记忆系统.md`
- `doc/design/done/20261030-memory-system-phase-1.md`（`90e300cf`）
- `doc/design/done/20261030-group-memory.md`（`7c58b960`）
- `agent-doc/design/20261030 记忆系统 Phase 1 实施计划.md`（`b6be594d`）
- `agent-doc/devlogs/20261101-group-memory-sleeping.md`
- `agent-doc/investigations/2026-11-12-group-memory-backlog.md`
- `agent-doc/devlogs/20261112-group-memory-throughput.md`
- `agent-doc/devlogs/20261113-group-memory-search-nudge.md`
- `agent-doc/devlogs/20261117-serve-retention-config-cleanup.md`
- `agent-doc/devlogs/20261119-group-memory-30-hour-day.md`
- `agent-doc/devlogs/20261119-mcp-progressive-exposure.md`（末尾补记 group-memory 原语守卫）
- `agent-doc/investigations/2026-11-28-image-cap-and-cross-day-recall.md`
- `agent-doc/devlogs/20261128-image-cap-outstanding-only.md`
- `agent-doc/data-layer.md`「群聊记忆（迁移 048、054）」、`agent-doc/telegram-agent-flow.md` §两层披露 / §原语

**Nowledge Mem（只读）**

- `449e2099-02ab-4a06-868f-d15cc172607d`｜2026-09-14｜「必须按群聊做硬隔离……A 群的内容不应让机器人在 B 群表现出『知道』」
- `d0122828-0b24-41fd-bf93-b1d26c14e1f9`｜created_at 2026-09-18，正文 2026-10-05｜「『可替换长期 Memory Backend』目前仅为 proposed，而不是已确定 roadmap」
- `ebeffc3f-5176-45be-b227-be1e0f43e8c1`｜2026-10-05 01:49 CST｜「dreaming 不是简单的群聊 summary job，而应是 offline episodic reconstruction + memory consolidation」
- `04b0c5a8-2216-4a16-ae6c-45923cc13583`｜2026-10-01｜「长期记忆 backend、dreaming/记忆整理编排……属于计划、探索或 classified design」
- `7f7d9ff1-3dd9-4d75-acf8-3999f2e6afa9`｜2026-11-20｜「可将日界线按凌晨6点调整，便于夜猫子群聊连续总结……具体发布版本和生产部署未核实」
- `465c3153-d35a-4c21-82be-0b6fff5202cf`、`90929d01-2d1a-4ee1-b7b2-63d2684569df`｜2026-11-13｜PR #71 之后的 backfill lane / 校验·重试·并行·进度面板事实（agent 提炼，与代码一致）
- `f9fd3ca8-d6b9-4f2a-b71e-25741091fc87`、`21215e7b-e913-47a1-ad6d-51ec60aa07bc`｜2026-11-28｜11-27 Invocation 无 Memo 写入；「记在笔记本里」的说法未反映在 Memo Pad 状态
- 线程 `ext-openai-8lj9`「塑料碗记忆系统设计」｜2026-08-19｜消息 0/2/4/6/8 为用户原话（naive memory、id + delete_memory、150 字 hard limit、长 TTL 警告、cache 排序）
- 线程 `ext-openai-ntq6wxk`「Peer pressure调适」｜2026-08-25｜消息 16 为用户粘贴的旧 prompt（含「使用 `add_memory` 工具进行记录」）
- 线程 `claude-code-9f0bef52`「Surowan group memory search adds optional 30-hour clock mode, default off」｜2026-11-18T17:45Z｜消息 0 为用户原话（三档语义 + tooltip 要求）
- 线程 `omp-01a1ceda-0a49-72f7-a54a-df1e34326006`「Plastic Wan Group Memory Backlog Incident Investigation」、`claude-code-33054664-…`「Group memory backlog review and throughput implementation with PR #71」（仅作佐证，正文已优先引用仓库报告与 devlog）
