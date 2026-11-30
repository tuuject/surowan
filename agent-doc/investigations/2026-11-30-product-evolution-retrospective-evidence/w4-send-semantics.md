# W4：send 语义的反复拉锯 —— send nudge、空文本 send、「碗突然不说话了」与重复发送防护

## 一句话结论

「普通文本永不发布、只能显式 `send`」这条从第一版就存在的不变量（`6ee5a4e8`，2026-08-16）制造了一个稳定的失败面：模型写好了给群友的话却不调 `send`。作者围绕它打了四种补丁——**发送催促（nudge，默认关）**、**空文本 send 的兜底/三态策略**、**重复发送与绕行守卫**、**send_reply 连发**——但只有「重复发送」这一支有真实 Invocation 编号与用户原话驱动；nudge 一支从头到尾是**用户自己提出的安全网**，且被生产审计反复推翻：开 nudge 会把「决定不接」的括号备注催成发言（3/29，2026-11-09 审计），关 nudge 则让草稿彻底静默（8690–8709 十二次零发送）。**「修 A 引出 B」在 nudge 上真实发生了三轮，但「关 nudge 直接导致 8690 沉默」这一环连当时的审计者自己都只写成「暴露而非禁止」，属推断而非已证实。** [已证实，依据见下]

---

## 时间线

| 日期 | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-16 | 首版实现即确立「Assistant 普通文本永不直接发布」不变量 | 提交 | `6ee5a4e8` Implement Telegram agent bot（`git log -S"never published"` 最早命中） |
| 2026-08-20 | 用户报告 LongCat 稳定性不足：明明像要发给群友的话却不调 `send`；自己提出「私文本够长 + 从未 send → 注入一条 user 提醒（只一次）」，并担心「这是不是过度工程」 | 用户思考 | thread `omp-01a01e3e-7fa8-7000-a4e4-3a3400aae170` msg#0，2026-08-20T08:17Z（用户原话） |
| 2026-08-20 | 用户追加：判断放 stop 边界；「这个处理需要进审计」 | 用户思考 | 同 thread msg#32，08:22Z（用户原话） |
| 2026-08-20 | 用户追加：做成 `config` 开关，「默认关」 | 用户思考 | 同 thread msg#164，08:37Z（用户原话） |
| 2026-08-20 | `e9d81fc6` 落地 opt-in send nudge（门槛 40 字、每 Invocation 至多一次、`harness_nudge` 进审计） | 提交 | `e9d81fc6` 2026-08-20 Add opt-in send nudge for agents that forget to publish |
| 2026-09-09 | `b8323a26` 去掉 40 字门槛，改为「trim 后非空即催」 | 提交 | `b8323a26` Nudge send for any non-empty private draft；测试注释自称「regression: a 40-char threshold used to swallow them」 |
| 2026-09-14 | 连续 Context / 长活 Invocation 改造：nudge 从「每 Invocation 一次」改为「每注入批次一次」，并**必须排在注入下一批与空闲 grace 之前**，否则本批草稿被吞 | 提交（设计） | `5b7b00ac` Implement continuous Context and long-lived Invocation（`git log -S"Safety net first, before anything that can extend the run"`） |
| 2026-09-22 | send 屏障：从本地审计库查到 3 次「一句话分几条发→分别回复」（inv1153/1155/1156），改为发送前先读完新消息 | 真实事件→设计 | devlog `20260922-send-barrier.md`；`67d763c` Hold back a send when newer messages arrived mid-reply |
| 2026-10-08 | `e5487fb6` 显式 Reply 去重（`allow_reply_message_multiple_times`）。devlog 背景**未引用任何 Invocation**，只写「仅靠工具描述提醒，不足以保证重启或 Context 重建后仍遵守」 | 设计 | `e5487fb6`；devlog `20261008-configurable-reply-deduplication.md` |
| 2026-10-09～10 | 外部贡献者 `beiwater` 提 PR #7 新增 `send_reply`（每 part 仍走 send 管线）；动机之一是屏障会把一次回复切成两半 | 提交/PR | `66a77d5c`+`c218193f`（author `beiwater`）；merge `2fcecac6`；PR #7 body |
| 2026-10-17 | PR #14 Harness tuning 页上线，`send_nudge_enabled` 变成面板可热改字段（后来用户 11-09 就是用它一键关掉） | 提交/PR | `08908e16` Add Harness tuning page for hot-reloadable agent settings；PR #14 merged 2026-10-17T13:45Z |
| 2026-10-17 | `e2e03434` 把 agent CoT 记录挪到 developer switch 后面（影响审计里「推理 vs 草稿」的可分辨性） | 提交 | `e2e03434` Gate agent CoT recording behind developer switch；devlog `20261017-agent-message-cot.md` |
| 2026-10-18 | `890bed6b` 修「send 输入校验死循环」：点名缺失字段、忽略异种 kind 的占位字段、连续三次同签名失败即熔断 | 提交 | `890bed6b` Fix send input validation loop |
| 2026-10-18 | **Invocation 5943**：同一段文本对同一张无文字图片连发 24 次全成功；用户要求「拦截重复的成功发送 + 被拒超 3 次强制停 + 默认开启的开关」 | 真实事件+用户思考 | thread `claude-code-90b1ef2f-ec9b-4a0b-8d6d-5ac9d38585a0` msg#0/#21/#24/#27，2026-10-18T03:08–03:19Z（用户原话）；devlog `20261018-duplicate-send-guard.md` |
| 2026-10-18 | `f5824407` 同 Invocation 逐字重复发送 → `send_duplicate`（PR #15，merge `f3d9c7e5`） | 提交/PR | `f5824407` Reject duplicate sends within an invocation |
| 2026-10-18 | **Invocation 5962**：Reply 被拒后换 `reply_to_message_id` 重发同一文本成功，8 轮里 5 轮白费 → PR #16 内容烧毁 `send_bypass` | 真实事件→设计 | devlog `20261018-send-bypass-guard.md`；`e3ad4ed`+`ee3f29a8`；merge `124b5847` |
| 2026-10-19 | **Invocation 6035**：同一句先回 39162 再回 39161，两条一模一样 → PR #22「只和上一条成功发送比内容」 | 真实事件→设计 | devlog `20261019-consecutive-content-duplicate-guard.md`；`38fc917`；merge `5883880b` |
| 2026-10-19 | **Invocation 6052**：`parse_mode: MarkdownV2` 未转义 → 400，模型只看到 `telegram_400` 就空结束 → PR #24 回传 Telegram description | 真实事件→设计 | `39e9335`；merge `2f5d3711`；PR #24 body |
| 2026-10-30 | 7497 重放 eval：thinking 通道为空 → 斟酌漏进 assistant 正文 → nudge 每批都触发 → 「只有要发才催」的提醒把沉默锁死，正文退化成重复噪声 | 反馈（assistant 汇报） | thread `omp-01a188a8-01bb-74f7-bd81-c751261e2969`；memory `d11f1ac1-928a-49aa-9f0a-e0c0872d1782`（2026-10-30） |
| 2026-10-31 | **Invocation 7729**：两次只给 `reply_to_message_id`，报错文案没说要写什么 → PR #46 改写为可操作提示 | 真实事件→设计 | PR #46 body；`da4514f2`；merge `2c79f313` |
| 2026-11-03 | 用户原话提需求：「调用 send tool 参数没有 text 的话，就发送一个『……』」，可多条随机 | 用户思考 | thread `claude-code-6be495fd-eb84-49fb-9cae-9eb0b40a9cfe` msg#0，2026-11-03T10:04Z（用户原话） |
| 2026-11-03 | PR #54 `31ddedab` 可选空文本兜底（`send_empty_text_fallback_enabled`，默认关） | 提交/PR | `31ddedab`；merge `9cde6d39` |
| 2026-11-04 | 生产只读调查：2026-10-28～11-04 共 583 个 Invocation 中 5,388 次文本发送有 **2,031 次缺正文（37.7%）**；强相关项是「单响应内 send 数 ≥2」 | 反馈（审计） | `agent-doc/investigations/2026-11-04-send-missing-text.md`（`7d275fed`） |
| 2026-11-04 | `82444bb4` 三态 `send_empty_text_strategy`（reject / silent_success / random_text）+ 连续三次静默以 `silent_send` 结束（PR #56，merge `fb5c2576`） | 提交/PR | `82444bb4`；devlog `20261104-empty-text-send-strategies.md` |
| 2026-11-05 | `6ca8d102` 修 silent_success 引出的 send_reply part 编号错位与熔断按 part 计数 | 提交 | `6ca8d102` Fix send_reply part numbering and silent breaker counting |
| 2026-11-06 | 用户原话：「自 Invocation 8690 开始，塑料碗几乎不说话了。我只是把 harness nudge 给关掉了。」 | 真实事件+用户思考 | thread `opencode-ses_e4f3c74c1ffewNLxilrOLV1dWK` msg#0，2026-11-06T12:09Z（用户原话） |
| 2026-11-06 | 审计：8690–8709 该群 12 次已完成 Invocation、50 个 agent turn **全部零发送**，且**没有任何 send/send_reply 工具审计行**；nudge-off 的 config_hash 早在 8670（09:58Z）就已生效 | 反馈（审计） | 同 thread msg#11/#21；memory `4f53141c-c670-4c9b-a5ac-8afb5ff94489`（2026-11-06） |
| 2026-11-06 | 用户补充线索：「我把 send 工具调用失败改成了静默成功。我会怀疑 LLM 没有得到充分警告。我甚至没有在 invocation log 里面看见 send 调用。」 | 用户思考 | 同 thread msg#12，12:17Z（用户原话） |
| 2026-11-06 | 审计修正：8679/8681/8684/8686 共 17 次缺 text 的 send 记为 `state=success, side_effect=false` 零投递，三次以 `silent_send` 结束；且任何 `send` 执行结束都会置 `sendUsed=true`，**即使开启 nudge 本批也不会补提醒** | 反馈（审计） | 同 thread msg#16/#18/#21；memory `4f53141c` |
| 2026-11-06 | 该轮结论：建议先恢复 `send_nudge_enabled: true` 止血；「开关没有直接禁止发言，而是让后来出现的发送遗漏持续暴露」；并注明「8669 就出现过提醒后仍未发送」 | 反馈 | 同 thread msg#11 |
| 2026-11-09 | 3 小时审计：改稿**没有**降低发言频率（改前 20 inv/30 send，改后 19 inv/40 send，0 沉默）；**29 次里 3 次触发 `harness_nudge`，3 次都把沉默改成发送（9273、9299、9284）** | 反馈（审计） | thread `omp-01a1c035-5a8e-7030-8df2-c9f2694c79d3` msg#150/#153，2026-11-09T16:07Z |
| 2026-11-09 | 用户原话：「你帮我关掉」→ `send_nudge_enabled` true→false，generation 21，无需重启 | 真实事件+用户决策 | 同 thread msg#154（用户原话）+ msg#156/#158（`PUT /api/harness` 结果） |
| 2026-11-10/11 | 记忆固化：诊断顺序应为「先数 send 审计行 → 再看 side_effect → 最后才看 prompt/runtime 交互」；nudge 是闸门 | 事后提炼 | memory `crystal_57ae5b04dc0f`（2026-11-11）、`d7851d97-3272-4774-a821-c861834fdb7c`（2026-11-10）、`267a0aaa-e635-4736-a876-866540af39f2` |
| 2026-11-17 | 旧布尔 `send_empty_text_fallback_enabled` 变 deprecated no-op（只保留 `send_empty_text_strategy`） | 提交 | `ef69c368` Keep the three legacy config fields as deprecated no-ops |
| 现在 | `send_nudge_enabled` 默认 `false`；`send_empty_text_strategy` 默认 `reject` | 代码现状 | `src/platform/config/schema-sections.ts:198`、`src/platform/config/resolve.ts:56`、`src/ingress/admin/harness.ts:54` |

---

## 七个问题

### 1. 当时的产品状态及原有设计

**不变量先于事故存在。** 首版实现（`6ee5a4e8`，2026-08-16）就写死了「普通 Assistant 文本永不直接发布，只有 `send` 产生 Telegram 副作用」。现存的 core protocol 第 16 条仍是同一句：`Ordinary assistant text is private and never reaches Telegram; only send and send_reply publish user-visible messages.` [已证实，`src/platform/prompts/1-core-protocol.md:16`]

这条设计的直接后果是：**「模型写了话但没调 `send`」和「模型决定不说话」在系统层面完全同形**，runtime 无法区分。nudge、空文本三态策略、`silent_send` 熔断，本质上都是在给这个不可区分性打补丁。 [推断，依据：`agent-doc/telegram-agent-flow.md:418` 明确写「模型不调用 `send` 或 `send_reply` 即表示保持沉默，这是正常成功结果」，与 `SEND_NUDGE_TEXT` 的假设「你可能只是忘了发」直接冲突]

发送侧最早只有 `send` 一个原语；`send_reply`（2026-10-10）、发送屏障（2026-09-22）、重复守卫（2026-10-18 起）都是后来叠加的。 [已证实，各提交]

### 2. 真实使用中发生的事件或暴露的问题

按「哪一类失败」分，四类都有真实记录，但证据强度差别很大：

**(a) 模型忘了 send（nudge 的起因）——有用户原话，无 Invocation 编号。**
2026-08-20 用户原话：「我发现 LongCat 这种模型稳定性不够高，有时候明明看起来是要发给群友的话，却不会使用 send 工具发送。」 [已证实，thread `omp-01a01e3e-...` msg#0，用户原话] 这是 nudge 唯一的直接证据来源；**没有任何 Invocation 编号、没有审计行、没有失败样本被引用**。 [无法还原：具体是哪几次 Invocation]

**(b) 同一内容连发——有 Invocation 编号。**
- 5943（2026-10-18）：`openai/gpt-6-luna`（thinking off）对一张无文字图片用完全相同文本连发 24 次，每次 Telegram 都接受，直到 `turns_per_injection = 24` 才停；`allow_reply_message_multiple_times: true` 让 Reply 去重整个被跳过，`repeated_tool_failure` 只看失败调用所以永不触发。 [已证实，devlog `20261018-duplicate-send-guard.md` + PR #15 body + 用户原话 thread `claude-code-90b1ef2f-...` msg#0]
- 5962：回复 38907 成功后把同一话题的第二种说法再发给 38907 被 `reply_already_sent` 拒，下一回合把同一段文本改投 38908 成功（38910）。 [已证实，devlog `20261018-send-bypass-guard.md`]
- 6035：同一句「窝可不是土木人……」先回 39162（39163）再原样回 39161（39164），群里出现两条一模一样的消息。 [已证实，devlog `20261019-consecutive-content-duplicate-guard.md` + PR #22 body]

**(c) send 不带 text——有大规模审计数据。**
- 7729（10-31）：两次只给 `reply_to_message_id`，报错只说 `kind:text needs text`，模型原样重试到第三次才对，期间本想发的话落进了永不发布的普通文本。 [已证实，PR #46 body]
- 11-04 生产调查：5,388 次文本发送里 2,031 次缺正文（37.7%）；请求级 26.5%，首次发送级 22.2%；**最强相关项不是上下文长度，而是「单次响应内 send 数」**（单发 21.4%，≥2 发 91%–100%）。报告自己明确写「调用级 37.7% 不能直接当作模型错误率」，两个 Invocation（8183、7912）贡献了 70.7% 的缺失调用。 [已证实，`agent-doc/investigations/2026-11-04-send-missing-text.md`]

**(d) 彻底沉默（「碗突然不说话了」）——两次，性质完全不同。**
- 8690–8709（2026-11-06）：该群 12 次已完成 Invocation、50 个成功 agent turn，**零 `telegram_sends`、零 `send`/`send_reply` 工具审计行**，`send` 在每次模型调用里都可用。 [已证实，thread `opencode-ses_e4f3c74c...` msg#11/#21 + memory `4f53141c`]
- 8690 之前的相邻阶段：8679/8681/8684/8686 共 17 次缺 text 的 send 全部记为 `success` + `side_effect=false`，零投递，其中三次以 `completion_reason=silent_send` 结束。 [已证实，同上 msg#21]
- 2026-11-09 审计：nudge 在 29 次 Invocation 里触发 3 次，**3 次都把「决定不接」翻成了真实发送**（9273、9299、9284，顺序为 备注 → 催促 → send）。 [已证实（审计汇报），thread `omp-01a1c035-...` msg#153；我未重跑该审计]

### 3. 用户的思考与考虑过的方案（含被否决的方案）

**nudge 是用户自己提的方案，连实现细节都是用户先说的。**
用户 2026-08-20 原话：「如果模型的 Assistant private text 符合一定字数，而且模型之前没有调用过 send 工具，那么就注入一条 user message，提醒应该使用 send……（只会进行一次，第二次就不会管了）。我虽然会担心这是不是过度工程。」 [已证实，thread `omp-01a01e3e-...` msg#0，用户原话]
随后两条决策也是用户下的：判断位置放 stop 边界 + 「这个处理需要进审计」；「这个 steering 功能还是在 config.toml 里面加个开关吧。默认关。」 [已证实，同 thread msg#32、msg#164，均为用户原话]

**被否决 / 主动收窄的方案：**
- 「过度工程」的自我怀疑被当时的 AI 驳回（理由是 pi-agent-core 原生有 `agent.steer`、once-only + 一个 boolean 成本低）。[已证实，同 thread msg#31，assistant 原话「不算过度工程喵」——注意这是 assistant 判断，不是用户结论]
- PR #15 明确**不改**线上 `allow_reply_message_multiple_times: true`：「线上的 `allow_reply_message_multiple_times: true` 没有改动，新守卫不依赖这个开关。」 [已证实，devlog `20261018-duplicate-send-guard.md`]
- PR #16 明确把「交错式死磕的提前收口（拒绝预算）」列为 out of scope，留作后续。 [已证实，PR #16 body「Deliberately out of scope」]
- PR #22 明确**否决**了「全程只按内容判重」：会误伤合理的短句复现（隔一会儿再说一句「好」），所以只比「本次运行上一条成功发送」。 [已证实，devlog `20261019-consecutive-content-duplicate-guard.md`]
- PR #46 主动放弃改 Schema/配置，只改错误文案：「Tool error text only. `error_code` stays `send_input_invalid`」。 [已证实，PR #46 body]
- 三态策略里 `reject` 被定为默认，`silent_success` 被定位成「确实想保持沉默时」用；后续 11-06 的审计反过来建议「恢复 `reject`，`silent_success` 只留给真正想沉默的场景」。 [已证实，devlog `20261104-empty-text-send-strategies.md` + thread `opencode-ses_e4f3c74c...` msg#21]

**用户对「关掉 nudge」的代价是明确知情的。** 关之前 assistant 写明「代价是真正的半截草稿也会静默丢掉」，用户回「你帮我关掉」。 [已证实，thread `omp-01a1c035-...` msg#153（assistant 陈述）→ msg#154（用户原话）]

### 4. 最终设计决策及理由

四条决策线，各自有不同的理由强度：

1. **nudge 保持 opt-in、默认 `false`，且判定单位是「注入批次」而不是「Invocation」。**
   默认关来自用户 2026-08-20 的明确指示（「默认关」）[已证实]；每批一次的语义来自 `5b7b00ac`，理由写在代码注释里：`The check has to run before the inject and idle-grace paths: both extend the run, and a draft is only recoverable while its batch is still the newest one.` [已证实，`5b7b00ac` + 现 `src/orchestration/agent-runtime/run-turns.ts:143-160`]

2. **空文本 send：从「一律拒绝」→「可选随机兜底」→「三态策略（默认 reject）」。**
   理由链：缺参真实且量大（2,031/5,388）[已证实] → 用户要兜底（「没有 text 的话，就发送一个『……』」，可多条随机）[已证实，用户原话] → 兜底会「额外制造群聊内容，也可能引来模型对自己兜底消息的解释」，因此扩成三态 [已证实，devlog 背景原文，**但未引用任何 Invocation**]。

3. **重复发送防护分三层，每层都对准一个具体失败形状。**
   逐字重复（`send_duplicate`，同 Invocation 内完全一致的收窄输入）→ 内容烧毁（`send_bypass`，被 Reply 策略拒过的内容换目标也发不出去）→ 上一条内容改投（`send_duplicate`，只比上一条成功发送）。三层都**只比内容、不判断语义**，作者明确写「runtime 不推断它是否在语义上重复回答」。 [已证实，三份 devlog + PR body]
   停止条件：同因被拒 **> 3 次** 在 turn 边界以 `duplicate_send` 结束（按字面「超过 3 次」取 `> 3`）。 [已证实，`src/orchestration/agent-runtime/run-turns.ts:127`]

4. **`send_reply` 不是第二条发送通道。** 每一条都调 `deliver`、都写自己的 `send` 审计行与 `telegram_sends` 行、都过限流与 429 重试；屏障只查第一条。 [已证实，devlog `20261009-send-reply.md` + `src/capabilities/send/index.ts:146` 的 tool description]

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `6ee5a4e8` | 2026-08-16 | Implement Telegram agent bot | 确立「普通文本永不发布，只能 `send`」不变量 |
| `e9d81fc6` | 2026-08-20 | Add opt-in send nudge for agents that forget to publish | `send_nudge_enabled`（默认关）+ `SEND_NUDGE_MIN_TEXT_CHARS = 40` + `harness_nudge` 审计角色 + 迁移 `009_harness_nudge.sql` |
| `b8323a26` | 2026-09-09 | Nudge send for any non-empty private draft | 删掉 40 字门槛，改 `text.trim().length > 0` |
| `5b7b00ac` | 2026-09-14 | Implement continuous Context and long-lived Invocation | nudge 改为每注入批次一次，并前置到注入/空闲 grace 之前 |
| `67d763c` | 2026-09-22 | Hold back a send when newer messages arrived mid-reply | send 屏障（`send_barrier` 错误码，不写 `telegram_sends`、不占额度） |
| `e5487fb6` | 2026-10-08 | Add configurable reply deduplication | `allow_reply_message_multiple_times`；按 `telegram_sends` 的 Conversation+reply 目标判重（`reply_already_sent` / `reply_delivery_unknown`）；迁移 032 |
| `66a77d5c` / `c218193f` | 2026-10-09 | Add send_reply for multi-part replies / Document send_reply | 外部贡献者 `beiwater`；`createSendTools` 抽出 `deliver`，`SEND_REPLY_MAX_PARTS = 4` |
| `2fcecac6` | 2026-10-10 | Merge pull request #7 from beiwater/add-send-reply | PR #7 合并 |
| `08908e16` | 2026-10-17 | Add Harness tuning page for hot-reloadable agent settings | `send_nudge_enabled` 进面板可热改（PR #14） |
| `e2e03434` | 2026-10-17 | Gate agent CoT recording behind developer switch | CoT 落库受 developer switch 控制 |
| `890bed6b` | 2026-10-18 | Fix send input validation loop | 点名缺失字段、忽略异种 kind 占位字段、`repeated_tool_failure` 三次同签名熔断 |
| `f5824407` | 2026-10-18 | Reject duplicate sends within an invocation | `send_duplicate` 逐字判重 + `DUPLICATE_SEND_REJECTION_LIMIT = 3` + `duplicate_send` 停止原因 + `send_duplicate_guard_enabled`（默认开） |
| `e3ad4ed` | 2026-10-18 | Enforce the reply-policy no-bypass rule within an invocation | `send_bypass`：被 Reply 策略拒过的内容烧毁（kind+text / sticker file id） |
| `ee3f29a8` | 2026-10-18 | Burn repeated replies and key sticker burns on the file | 原样重发已发出 Reply 也烧；贴纸按解析出的 file id 取键 |
| `38fc917` | 2026-10-19 | Reject the previous send's content re-aimed at another reply target | `repeatsLastSend`：只与本次运行上一条成功发送比内容 |
| `39e9335` | 2026-10-19 | Return Telegram error descriptions from failed sends | `reason` 附 `GrammyError.description`，同时写 `tool_calls.result_text` |
| `da4514f2` | 2026-10-31 | Make missing send text error actionable | 错误文案改为「text is missing — put the message itself in text…」 |
| `31ddedab` | 2026-11-03 | Add an optional fallback text for sends without text | `send_empty_text_fallback_enabled` + `send_empty_text_fallback_texts`（默认 `["……"]`） |
| `7d275fed` | 2026-11-04 | Add missing send report | 调查报告入库 |
| `82444bb4` | 2026-11-04 | Add configurable empty-text send strategies | `send_empty_text_strategy` 三态 + `SILENT_SEND_LIMIT = 3` + `silent_send` 停止原因 + `onSendOutcome` 复位计数 |
| `6ca8d102` | 2026-11-05 | Fix send_reply part numbering and silent breaker counting | silent part 保留模型自己的 part 编号；熔断改为每次 `send_reply` 一步 |
| `ef69c368` | 2026-11-17 | Keep the three legacy config fields as deprecated no-ops | 旧布尔彻底变 no-op |

### 6. 上线后的实际表现与反馈

**重复守卫这一支基本没有上线后验证。** 三份 devlog / PR 都自认「没有在真实 Telegram 上验收」「没有对 5943 做付费重放」「部署后可观察 `error_code = send_duplicate`」。[已证实，`20261018-duplicate-send-guard.md` 验证节、PR #16 body、PR #22 body] 我也没在仓库里找到部署后的 `send_duplicate` / `send_bypass` / `duplicate_send` 观测记录。 [无法还原：这些错误码在真实流量里出现过多少次]

**空文本与沉默这一支有真实反馈，而且是负面的。**
- 17 次缺 text 的 send 在 11-06 之前被记成 `success` + `side_effect=false` 零投递，其中三次以 `silent_send` 收尾。用户原话：「我会怀疑 LLM 没有得到充分警告。我甚至没有在 invocation log 里面看见 send 调用。」 [已证实，thread `opencode-ses_e4f3c74c...` msg#12（用户原话）+ msg#21]
- 第二阶效应被审计实锤：`run-hooks.ts` 在**任何** `send` 执行结束都置 `sendUsed = true`（含 `silent_success`），而 nudge 要求 `!sendUsed`，所以「空调用成功」会**吞掉本该触发的提醒**。 [已证实，现 `src/orchestration/agent-runtime/run-hooks.ts:146-148` + `run-turns.ts:149`；11-06 msg#18 独立发现同一联动]
- nudge 在真实群里确实会触发，也确实会改变行为：11-09 三小时审计 3/29 触发，3/3 由沉默翻成发送。 [已证实（审计汇报）]
- 同一份审计同时推翻了「改 prompt 能降频」的假设：改稿后 19 次 Invocation 全部发言、40 条 send，比改稿前 20 次 30 条还多。 [已证实（审计汇报），msg#150/#153]

**静默成功的代价也在生产显形。** 4f53141c 记录：11-06 排查时线上 `send_empty_text_strategy = silent_success`；到 2026-11-09 再次查看时已变回 `random_text`（thread `omp-01a1c035-...` msg#146 的 active config 显示 `send_empty_text_strategy: "random_text"`）。**谁在何时改回去，我查不到。** [无法还原]

### 7. 后续调整与可总结的经验

**后续调整（都在代码里可查）：**
- `6ca8d102`（11-05）修 `silent_success` 引出的 `send_reply` part 编号错位与熔断按 part 计数——这是「修 A 引出 B」里**唯一有 commit message 逐条列出副作用**的一次。 [已证实]
- `ef69c368`（11-17）把旧布尔降级为 deprecated no-op，只留三态字段。 [已证实]
- nudge 至今默认 `false`，且 `send_empty_text_strategy` 默认 `reject`——即**新部署默认既不催也不兜底**。 [已证实，`schema-sections.ts:198`、`resolve.ts:56`]
- 重放**永远关掉 nudge**：`src/orchestration/replay/run.ts:403` 的 fidelity 元数据里写着 `send_nudge: 'disabled'`。这意味着任何付费重放都验证不了 nudge 的行为。 [已证实（代码）]

**经验（只收来源里说过的结论）：**
- 用户（2026-08-20）：「我虽然会担心这是不是过度工程。」——安全网的正当性从头就没被证实，只被论证过。 [已证实，用户原话]
- 用户（2026-11-06）：「我只是把 harness nudge 给关掉了。」——用户把「沉默」归因于自己关掉了 nudge。 [已证实，用户原话]
- 当时的审计者（2026-11-06）：「开关没有直接禁止发言，而是让后来出现的发送遗漏持续暴露」+「提醒也不保证成功：8669 就出现过提醒后仍未发送」。 [已证实，assistant 汇报]
- 当时的审计者（2026-11-09）：「真正的闸门是 `agent.send_nudge_enabled = true`：只要写了任何正文，就会被当成没发出的草稿。」 [已证实，assistant 汇报；用户随后照此关闭]
- 事后记忆（2026-11-11）：「Judge silence and delivery from audit state…never from natural-language response text」，并明确写「Earlier nudge-centric explanations of the 8690 silence were incomplete and had to be corrected once the missing audit rows were checked」。 [已证实，memory `crystal_57ae5b04dc0f`]
- [推断] 「nudge 是闸门」这个结论本身只在**有正文**时成立；8690 窗口连 `send` 审计行都没有，nudge 即使开着也依赖「模型先写出非空正文」这个前提——而那份审计没有、也无法从仓库侧复核模型是否真的写了正文（`agent_messages` 不在我只读范围内）。依据：`run-turns.ts:149-157` 的触发条件要求 `text.trim().length > 0`，而 4f53141c 只说「12 个 Invocation 零发送」，未逐条列出每个 turn 的 assistant 私文本长度。

---

## 证据等级汇总

### 已证实
- 不变量自 `6ee5a4e8`（2026-08-16）起存在，现行 core protocol 第 16 条仍是同一表述。
- nudge 是**用户自己提出**的：机制（字数门槛、从未 send、只催一次）、落点（stop 边界）、可审计要求、默认关，全部来自 2026-08-20 用户原话。
- `e9d81fc6` 的 40 字门槛在 `b8323a26`（2026-09-09）被删除，测试注释自称这是修 regression。
- `5b7b00ac`（2026-09-14）把 nudge 改成「每注入批次一次」并前置到注入/空闲之前，理由写在代码注释里。
- 5943 / 5962 / 6035 / 6052 / 7729 五个真实 Invocation 编号及其失败形状，均由 devlog/PR body 逐条描述；5943 与「拦截重复发送」的用户指令有用户原话。
- 2,031 / 5,388（37.7%）的缺正文统计、以及「单响应多 send 强相关」这一结论，出自仓库内调查报告。
- 8690–8709 十二次 Invocation 零发送、零 `send` 审计行，有用户原话 + 审计汇报双重来源。
- 11-09 审计：29 次 Invocation 中 3 次 `harness_nudge` 全部把沉默翻成发送（9273/9299/9284）。
- 用户在 2026-11-09 明确下令关掉 nudge，`PUT /api/harness` 落到 generation 21，`saved`/`active` 均为 false，无需重启。
- `silent_success` 会置 `sendUsed = true` 从而吞掉 nudge，这是当前源码里的既有行为。
- `send_nudge_enabled` 当前默认 `false`；`send_empty_text_strategy` 当前默认 `reject`。
- 重放永久 `send_nudge: 'disabled'`，因此重放无法验证 nudge。

### 基于证据的推断
1. **「关 nudge → 草稿不发 → 彻底沉默」这条链的中间环只有一半证据。** 依据：8690 窗口的 config 确实是 nudge-off（4f53141c 的 config_hash 在 8670 生效），窗口内确实零发送；但同一份审计自己写「8687、8688 仍能正常发送」「开关没有直接禁止发言」，且 8669 出现过「提醒后仍未发送」。所以「nudge off」是**充分暴露条件**，不是**已证实的充分原因**。
2. **「开 nudge → 沉默被翻成发送」有审计数据，但只在有正文的场合成立。** 依据：3/3 的 nudge 都落在写了括号备注的批次上；`run-turns.ts:149` 要求 `text.trim().length > 0`。
3. **7497 eval（2026-10-30）的「nudge 把沉默锁死」属推断链。** 依据：memory `d11f1ac1` 是 assistant 汇报（thinking 通道为空 → 斟酌漏进正文 → nudge 每批触发 → 模型被要求「要发就发」而非「重新考虑要不要参与」）；同一 thread 里没有用户原话，也没有审计原文。且该 eval 的重放本身 `send_nudge: 'disabled'`，nudge 行为是**推断**出来的，不是重放出来的。
4. **`e5487fb6`（2026-10-08 Reply 去重）的动机是设计推理而非事故。** 依据：devlog 背景三段全是「不能阻止…」「仅靠工具描述提醒不足以保证…」，无任何 Invocation 编号。
5. **`31ddedab` → `82444bb4`（兜底 → 三态）的动机是「兜底会制造额外群聊内容」这一设计判断。** 依据：devlog 背景原文如此写，但没给 Invocation；同一时期（11-04）的调查报告反而说本窗口「没有观察到 `send_empty_text_fallback` 的成功补全痕迹」。
6. **PR #7 的 `send_reply` 与「屏障把一次回复切成两半」相关。** 依据：PR #7 body 把「发送屏障可能在第一条发出后拦下第二条，一次回复被切成两半」列为三个问题之一；但该动机出自贡献者，不是作者，也没有 Invocation 编号。

### 无法还原
- **2026-09-09 删 40 字门槛的真实触发事件**：只有提交标题和测试注释「regression」，没有 Invocation、没有用户原话、没有 devlog（devlog 2026-09-21 才开始）。
- **8690 之后有任何 git 提交吗**：没有。`git log --grep` 全库无 `8690`；11-06 之后的 send 相关提交只有 `ef69c368`（11-17，字段废弃），与 8690 无引用关系。**8690 的应对全部是运行配置改动，不在仓库里，无法从 git 复核。**
- **11-06 之后 nudge 被谁、何时重新打开**：thread `opencode-ses_e4f3c74c...` msg#21（12:19Z）只写「当前 nudge 已重新开启」，没有执行记录；到 11-09 16:06Z active config 才是 `true`。
- **`silent_success` → `random_text` 的回退时间与执行者**：11-09 thread 的 active config 已是 `random_text`，中间无记录。
- **5943 / 5962 / 6035 / 6052 / 7729 的原始审计行**：我只能读 devlog 与 PR 转述，不能读 `dev-data/`、不能连生产 Admin API，因此无法独立复核这些 Invocation 的 `tool_calls` / `telegram_sends` 计数。
- **8690 窗口每个 turn 的 assistant 私文本长度**：4f53141c 只说「50 个成功 agent turn、零发送」，没有逐条列出正文长度，因此「nudge 开着能否救回来」无法从现有证据判定。

---

## 协调者提供的线索中，核查后不成立或有出入的

1. **`e9d81fc6` 与 `b8323a26` 的日期、标题完全正确**，但线索暗示的「事故 → 修」关系只在 `e9d81fc6` 上成立（有用户原话）；`b8323a26` 的动机**没有**任何事故证据，只有测试注释里的「regression」自称。
2. **`agent-doc/devlogs/20260926-send-stale-and-accepted.md` 与本案例基本无关。** 它的背景是 open-code-review 扫描报的两条 high（abort/过期不检查、落库失败当发送失败），**没有**任何真实 Invocation 或群聊事故；内容属于「发送状态一致性」，不是「沉默/重复」。
3. **`e5487fb6`（2026-10-08）没有 PR。** PR 流程 2026-10 才启用，这条是 develop 上的直接提交；`gh pr list --search "reply dedup"` 只命中 #16、#24，没有对应 PR。
4. **PR #7 的「外部贡献者？」——成立。** 作者是 `beiwater`，两个提交都是他，`tcdw` 只做了 merge（`2fcecac6`）。devlog `20261009-send-reply.md` 也是他写的（`c218193f`）。
5. **PR #14 与 `e2e03434` 被线索放在同一行，但它们是两件不同的事**：PR #14 是 Harness tuning 页（merge 2026-10-17T13:45Z），`e2e03434` 是同一时期把 CoT 落库放到 developer switch 后面。前者与本案例强相关（nudge 因此可在面板热改，用户 11-09 就是用它关的），后者只是让审计里「推理 vs 草稿」更难分辨。
6. **`ee3f29a8` 的标题线索写作「Burn repeated replies」，git 里的实际标题是「Burn repeated replies and key sticker burns on the file」**，日期 2026-10-18，是 PR #16 的第二个提交，不是独立 PR。
7. **「这些 devlog 的『背景』里有没有写真实 Invocation 编号或群聊事故？」——分三档：**
   - 有编号：`20261018-duplicate-send-guard.md`（5943）、`20261018-send-bypass-guard.md`（5962）、`20261019-consecutive-content-duplicate-guard.md`（6035）、`20261019-telegram-send-error-description.md`（6052）、PR #46 body（7729）。
   - 无编号只有审计数据：`20261104-empty-text-send-strategies.md`（只有「模型偶尔调用 send 时漏掉 text」+ 报告里的聚合数字）、`20261008-configurable-reply-deduplication.md`。
   - 与本案例无关：`20260926-send-stale-and-accepted.md`。
8. **`82444bb4` 的日期是 2026-11-04，但提交时间戳是 2026-11-04T23:48+08:00，`6ca8d102` 是 2026-11-05T00:32+08:00**——即「三态策略」上线后 44 分钟就被修 bug，线索把两者列在同一段但没提这个时间差。
9. **`4f53141c`（8690）里的「nudge-off 已生效」与 11-09 的「nudge=true」不矛盾，但线索把两者当成同一条链**：11-06 排查结束时 nudge 已被重新打开（msg#21），11-09 那次审计是在 **nudge 开着**的状态下做的，之后才被再次关掉。所以真实状态是 **开 → 关 → 开 → 关**，不是单向一次。
10. **「`crystal_57ae5b04dc0f`（Silence control: send-nudge gate）」是 2026-11-11 的事后提炼记忆，不是当时的一手记录**，而且它自己在文末承认「Earlier nudge-centric explanations of the 8690 silence were incomplete and had to be corrected」。引用它时不能当作 11-06 的现场结论。
11. **`d9ad9f5e-94bd-4b5b-b81b-6ec90932a8dd`（「模型普通文本不得直接发布到群聊」）与本案例只有间接关系**：它是一条 2026-09-14 的事实型记忆，内容是复述 `AGENTS.md` 的不变量，**不含**任何事故或设计讨论。线索把它列为 11-06 的一组记忆之一，实际它早两个月。
12. **`267a0aaa-e635-4736-a876-866540af39f2` 的数字与 11-09 thread 完全一致**（改前 20 inv/30 send、改后 19 inv/40 send、3/29 nudge 全翻成发送），核查通过；但它把「改稿」描述成「prompt revision」而没说改的是全局参与段。

---

## 来源清单

### Git（均亲自在 `git log`/`git show` 输出中看到）
`6ee5a4e8`、`e9d81fc6`、`8ddd9543`、`b8323a26`、`5b7b00ac`、`67d763c`、`e5487fb6`、`66a77d5c`、`c218193f`、`2fcecac6`、`08908e16`、`e2e03434`、`890bed6b`、`f5824407`、`f3d9c7e5`、`e3ad4ed`、`ee3f29a8`、`124b5847`、`38fc917`、`5883880b`、`39e9335`、`2f5d3711`、`a71aa692`、`da4514f2`、`2c79f313`、`31ddedab`、`9cde6d39`、`7d275fed`、`82444bb4`、`fb5c2576`、`6ca8d102`、`ef69c368`

### PR（`gh pr view`）
#7（beiwater，2026-10-10 merge）、#14（2026-10-17）、#15（2026-10-18）、#16（2026-10-18）、#22（2026-10-19）、#24（2026-10-19）、#46（2026-10-31）、#54（2026-11-03）、#56（2026-11-04）

### 仓库文档
- `agent-doc/devlogs/20260922-send-barrier.md`
- `agent-doc/devlogs/20260926-send-stale-and-accepted.md`（核查后判定与本案例无关）
- `agent-doc/devlogs/20261008-configurable-reply-deduplication.md`
- `agent-doc/devlogs/20261009-send-reply.md`
- `agent-doc/devlogs/20261017-agent-message-cot.md`
- `agent-doc/devlogs/20261018-duplicate-send-guard.md`
- `agent-doc/devlogs/20261018-send-bypass-guard.md`
- `agent-doc/devlogs/20261019-consecutive-content-duplicate-guard.md`
- `agent-doc/devlogs/20261019-telegram-send-error-description.md`
- `agent-doc/devlogs/20261104-empty-text-send-strategies.md`
- `agent-doc/investigations/2026-11-04-send-missing-text.md`
- `agent-doc/telegram-agent-flow.md:418`（沉默语义）
- `agent-doc/configuration.md:518`（`send_nudge_enabled` 说明）
- `src/platform/prompts/1-core-protocol.md:16`
- `src/orchestration/agent-runtime/run-turns.ts:143-160`、`run-hooks.ts:146-148`
- `src/capabilities/send/index.ts`、`support.ts`（`DUPLICATE_SEND_REJECTION_LIMIT = 3`、`SILENT_SEND_LIMIT = 3`、`SEND_REPLY_MAX_PARTS = 4`）
- `src/orchestration/replay/run.ts:403`（`send_nudge: 'disabled'`）
- `src/ingress/admin/harness.ts:54`、`src/platform/config/schema-sections.ts:198`、`src/platform/config/resolve.ts:56`
- `agent-doc/design/archived/20260913 连续 Context 与长活 Invocation 设计计划.md`（只提到 `harness_nudge` 按 user 消息写入，未讨论每批语义）

### Nowledge Mem（只读）
- `omp-01a01e3e-7fa8-7000-a4e4-3a3400aae170`（thread，2026-08-20，msg#0/#31/#32/#164）
- `omp-01a1c035-5a8e-7030-8df2-c9f2694c79d3`（thread，2026-11-09，msg#113/#146/#150/#153/#154/#156/#158）
- `opencode-ses_e4f3c74c1ffewNLxilrOLV1dWK`（thread，2026-11-06，msg#0/#11/#12/#18/#21）
- `omp-01a188a8-01bb-74f7-bd81-c751261e2969`（thread，2026-10-29/30，无用户正文）
- `claude-code-90b1ef2f-ec9b-4a0b-8d6d-5ac9d38585a0`（thread，2026-10-18，msg#0/#21/#24/#27）
- `claude-code-6be495fd-eb84-49fb-9cae-9eb0b40a9cfe`（thread，2026-11-03，msg#0）
- `4f53141c-c670-4c9b-a5ac-8afb5ff94489`（memory，2026-11-06，Surowan 8690 silence）
- `d7851d97-3272-4774-a821-c861834fdb7c`（memory，2026-11-10，User directed disabling send_nudge_enabled after audit）
- `267a0aaa-e635-4736-a876-866540af39f2`（memory，2026-11-10，Audit found prompt revision did not reduce send frequency）
- `d11f1ac1-928a-49aa-9f0a-e0c0872d1782`（memory，2026-10-30，Harness nudge and output degradation in the 7497 eval）
- `de75d2c8-fe55-492e-9b37-2cc1e43d4e02`（memory，2026-09-14，Agent send nudge is an opt-in safeguard）
- `crystal_57ae5b04dc0f`（memory，2026-11-11，Silence control: the send-nudge gate）
- `d9ad9f5e-94bd-4b5b-b81b-6ec90932a8dd`（memory，2026-09-14，模型普通文本不得直接发布；与本案例仅间接相关）
