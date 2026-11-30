# 产品演进复盘 · 证据报告

这是 [`../2026-11-30-product-evolution-retrospective.md`](../2026-11-30-product-evolution-retrospective.md) 的原始证据。复盘正文是对这些报告的归并与抽查，结论以正文为准；这里保留的是每个案例的完整时间线、逐条出处、被推翻的线索和试过的检索词。

## 文件

第一轮，按案例核查（每份回答同样的七个问题，并标注已证实 / 推断 / 无法还原）：

| 文件 | 案例 |
| --- | --- |
| `w1-bucket-rhythm.md` | 消息分桶与调度节奏 |
| `w2-presence-control.md` | 参与控制：prompt、`/pause`、活跃时段、`/ignoreme`、`/ask` |
| `w3-continuous-context.md` | 连续 Context 与长活 Invocation |
| `w4-send-semantics.md` | send 语义：nudge、空文本、沉默、重复发送 |
| `w5-replay-eval-gate.md` | Replay / Eval 基建与 Decisions 入场闸门 |
| `w6-memory-line.md` | 短期记忆、Memo Pad、群聊记忆 |
| `w7-web-and-dictionary.md` | web_fetch 与辞典 |
| `w8-alarm-and-model-incidents.md` | Alarm 与换模型事故 |

第二轮，核验一份 ChatGPT 历史检索交回的线索清单（每条按事件存在 / 作者动机 / 实现关联 / 上线反馈四个维度给结论）：

| 文件 | 线索 |
| --- | --- |
| `v1-participation-and-scheduling.md` | GF-01、GF-02、GF-03、CD-02、GF-09、GF-10 |
| `v2-context-and-identity.md` | GF-04、GF-05、CD-01、CD-08 |
| `v3-memory-alarm-replay.md` | CD-03、CD-04、GF-07、GF-08、GF-06 |
| `v4-product-boundary-candidates.md` | CD-05、CD-06、CD-07、CD-09、CD-10 |

## 怎么读

- 报告由只读的 pi worker（`deepseek-v4.1-flash`，thinking max）在 2026-11-30 生成，基线 `develop` @ `9cd9a729`。它们没有读 `dev-data/` 和生产库。
- 报告里的「协调者」指派发任务的主会话。「协调者提供的线索中，核查后不成立或有出入的」一节记录的是任务书里给错的线索，不是产品问题。
- 第一轮报告里提到的 w 编号与复盘正文的案例编号不完全一致：w7 拆成了案例七与反例，w8 拆成了案例八的两个短案例，案例九来自第二轮的 CD-10。
- `ext-openai-…`、`claude-code-…`、`omp-…` 是作者本地 Nowledge Mem 的线程 id，短 UUID 是记忆 id。仓库的其他读者无法打开它们；commit、PR、Issue 与仓库内文档可以直接复核。
- 进入公开仓库前做过第三方脱敏：群友与朋友的昵称改为「一位群友」「一位朋友」，他们的发言改为转述，外部贡献者只保留公开的 GitHub 用户名，本机路径替换为仓库名。作者本人的原话与 Bot 的原话保持原样。
