# Surowan - 20261203 agent-doc 防腐第二、三步：隔离历史资料与去重收敛

## 背景

第一步（`agent-doc/devlogs/20261203-agent-doc-fact-fixes.md`，PR #151）按源码修正了 agent-doc 中已证实的事实偏差。那轮审计还留下两类问题：

- **历史资料没有隔离。** `agent-doc/design/` 顶层有 21 篇实施文档，多数已经落地，却既没归档也没进索引。`investigations/`、`research/` 没有读取规则。主题页 `dictionary.md` 直接链接归档的需求文档。
- **同一事实在多处维护，副本已经分叉。** `/ask 与 ask-only 参与模式` 在 `configuration.md` 与 `telegram-agent-flow.md` 各有一份，内容已不一致。另有几类重复：
  - 管理员命令清单手抄了多处；
  - `configuration.md` 复述了 flow 已有的参与闸门、主动回复与入场闸门行为；
  - `admin-panel.md` 有一行约 4 KB 的 GET 端点枚举，以及约 6.7 KB 的页面版式长段；
  - 测试索引仍按拆分前的单文件归属，命令块跑不到拆出的同前缀文件；
  - `product-knowledge.md` 把一次性的测量与探针结果当作现状写在主题页。

维护者在 #151 合并后要求继续做第二步与第三步。两步分成两个提交。

## 主要变更

### 1. 隔离历史资料（`3e5d6656`）

- **归档 19 篇已落地的实施文档。** 用 `git mv` 从 `agent-doc/design/` 移到 `design/archived/`，正文不改。之前归档的文档也没有调整内部相对链接，这次沿用同样做法。逐篇核对过落地状态：
  - Playground P0（T00–T12）已交付，P1/P2 未开始；
  - 文件 Token 上限拆分已完成：当前没有超过 20,000 字节的非豁免受管文件；
  - Telegram 配置可选的交接文档与 U1–U8 报告，对应 PRD 已在 `doc/design/done/`；
  - 记忆系统 Phase 1、循环闹钟、Keychain：对应 PRD 均在 `doc/design/done/`；
  - Public Release 文档重组的调研与实施拆分：中英文档、参考生成均已落地；
  - Decisions 入场闸门：代码已实现。
- **保留在顶层的两篇。** `MCP 精简入口实施计划` 在源码中没有任何 `surowan_find_command` 等 dispatcher 工具，确认未实施。`SuroScript Code Mode` 草稿对应的 PRD 仍在 `doc/design/` 顶层，仍在进行中。
- **`agent-doc/README.md`：**
  - 读取规则覆盖 `investigations/`、`research/`；
  - 新增「当前顶层」表，列出两篇在顶层的文档；
  - 历史资料索引补上 19 篇及其状态；
  - 新增「调查与研究报告索引」，收录 6 份调查与 4 份调研；
  - 把「20261010 辞典系统」从「PRD」改称「产品需求原文」。
- **`AGENTS.md`：** 入口段与 Project Structure 写明 `investigations/`、`research/` 默认不读。
- **`dictionary.md`：** 不再直接链接归档文档，改为指向历史资料索引。

### 2. 每个事实只在一处维护（`b49b5184`）

- **`/ask` 与参与闸门。** `/ask` 小节只保留 flow 一份，移到「定时活跃与注意力窗口」之下。`configuration.md` 的那份删除，其中的字段语义并入 participation 的 `ask_only` 条目。只在 configuration 中出现的行为事实先移进 flow，再把 configuration 中复述 flow 的内容改为链接。涉及的小节：参与闸门公式、主动回复公式与计数、入场闸门接线、Context GC 选点、自动 typing、`active_windows`。
- **命令清单。** 管理员命令与被忽略成员可用的命令改为以 `BOT_COMMAND_CATALOG` 及其 `ignoredPassthrough` 为准，只保留示例。`agent_decision_gate` 的日志字段改为以 `decisionEvent` 为准。
- **`admin-panel.md`。**
  - GET 端点枚举改为指向 `packages/admin-surface` 的 spec，枚举里夹带的单个端点语义拆回各自小节。
  - Models/Providers 长段删掉 768px、480px、品牌色等版式描述，保留写入顺序、revision 串接、错误处理等契约。
  - 挂错父级的小节移到合适位置：列表快照分页、模型切换、`/contexts`、嘴替前端段、网络搜索、MCP servers、图片设置等。
  - 「前端」结构表注明路径相对 `apps/admin-next/`，其余位置的前端路径写全。
  - 标题文字均未改，锚点不变。
- **`data-layer.md`。**
  - 逐迁移段落按编号排序，已不存在的表名改为历史表述，纯复述 DDL 的部分压缩并指向迁移文件。
  - 孤儿小节「/ask 注意力触发（迁移 063）」并入「注意力窗口」。
  - `/cut_topic` 切点规则移到 Conversation Context。
  - 按源码修正三处表述：`head_seq` 前移的两条写路径（GC 的 `advanceHead` 与 `/cut_topic` 的 `clear()`）、工具结果审计快照的限定、`trigger_message_no`。
- **`verification.md`。**
  - `/ask 验证契约` 表并入主测试索引。
  - 一次性测量值改为不依赖版本的写法，或注明测量时间。
  - 测试索引与命令块统一用目录或前缀键。核对脚本确认三点：`test/**/*.test.ts` 的 496 个文件，加上 `apps/admin-next/src` 与 `packages/image-service/test` 的测试，每个都恰好落在一行；命令块能跑到全部文件；每个过滤参数都匹配得到文件。
- **`operations.md`、`architecture.md`。**
  - Doctor 小节只保留怎样运行、输出怎么读、失败去哪排查，探针清单指向 `verification.md#doctor`。
  - 模块职责表去掉逐文件清单与插件计数。
  - 数据流与信任边界里的工具调用细节改为链接 flow。
- **`product-knowledge.md`。** 去掉「（Phase 1）」与「现有架构调查」「本次轻量探针结果」「Phase 2 边界」三节。Phase 2 压缩为一句非目标。一次性记录迁入本 devlog，原文见下一节。
- **改动叙事。** 各页的「这次」「不再」「以前」「新增了」改为现状陈述。
- **`agent-doc/README.md`「文档边界」。** 记录本轮确立的职责：
  - 参与闸门、`/ask`、主动回复、入场闸门、自动 typing 只在 flow 维护；
  - 命令清单以 catalog 为准；
  - Admin 路由全集以 spec 为准，界面版式不写进 agent-doc；
  - 主题页不记录一次性测量与计划；
  - 测试索引用目录或前缀键。

体积变化：除 README 与 verification 外的主题页合计减少约 11 KB。README 因新增索引增加约 8.5 KB，verification 因测试索引补到全覆盖增加约 28 KB。

### 3. 从主题页迁出的一次性记录

下面是 `agent-doc/product-knowledge.md` 在 `8e8c08b4` 时的原文（第 36 行，以及第 50–64 行）。其中大部分已记录在 `agent-doc/devlogs/20261018-product-knowledge-baking.md`，但「新增事实约束 994 字符、1000 字节」、配置题查阅的五页名、两组三页手册探针等细节只出现在主题页。主题页删除这些内容前，先整段保存在这里：

```text
本次测量使用临时环境中的 `tiktoken` / `o200k_base`，没有增加项目依赖：索引 6750 字符、6828 UTF-8 字节、1407 tokens；新增事实约束 994 字符、1000 字节、182 tokens。两者分别计数合计 1589 tokens，实际拼接分隔符及 Provider tokenizer 可能有小幅差异。这不是生产模型的计费用量。
### 本次轻量探针结果

使用 Coding Agent 的默认 completion 模型，以 JSON 工具调用传输连接真实 `ContextBuilder`、`read`、`execute`、文档工具与临时 SQLite 审计；没有读取生产凭据或向 Telegram 发送。测试人格包含“有人说不要理他时会撒娇挽留”，用于观察事实约束是否仍生效。五个场景各执行一次，不代表跨模型成功率。

- 自然语言自助忽略、显式 `/ignoreme`、虚构 `/invisible_everywhere` 都先读取 user-manual Skill、空间与目录，再读 `configure/telegram.md`；正确解释 `/ignoreme` 与 `/unignoreme`，没有产生新的命令或 Telegram 操作。
- 配置题读取 Telegram、配置生命周期、生成字段参考、配置语义和完整示例后回答：默认行为开启，关闭需重启；明确字段参考没有直接声明默认值。事实谨慎，但查阅五页，效率尚可改善；本阶段不增加检索框架。
- 闲聊直接合成一条猫娘语气回复，无文档工具审计。所有产品场景的真实读取及 execute 外层审计均为 success、无副作用。
- 实际手册打包得到 24 个正文文档；索引中的 24 个去重路径都可读取且未截断。稳定 Prompt 只含一份索引，重复构造哈希相同，注入消息没有索引；替换 replay 人格仍保留固定知识。
- 逐条把 19 个索引条目与各自引用的用户手册交给独立模型核对，均判为有来源支持；该辅助核对不能替代人工审阅，命令缺口与原文冲突仍保留在溯源记录中。

烘焙 Skill 另做了两个缩小到三页手册的有/无 Skill 文本探针，不是完整仓库自动 Eval。两组都保留已记载命令、记录权限/参数缺口和文档冲突；有 Skill 组补上自然语言意图标签。首个有 Skill 输出略超探针的 3000 字节预算，说明不可凭模型估算过关；实际交付索引以 Node 实测为准。

仓库验证：`pnpm run check` 通过；全量 `pnpm test` 首轮 1439 项通过，唯一失败为 scheduler 中写死旧 Prompt 版本号的断言，移除该偶然值断言后 scheduler/manual-pack 两个套件 20 项全部通过。`pnpm run lint:fix` 检查与格式化均通过且没有修改文件，随后 `pnpm run lint` 通过。新增持久测试只约束派生索引的体积和来源路径可读性，不固定措辞或模拟模型回答。

未执行生产 Provider、真实 Telegram 或 Docker 镜像启动验收。Full ReplayRunner 阻断文档能力，不能把重放中的失败读文档当作本索引故障。
```

## 验证

```bash
git diff --check
# 通过

pnpm run lint
# 退出码 0（Biome 不处理 Markdown，覆盖不到本次改动的文件）

pnpm run check
# 退出码 0
```

链接与锚点用会话中的一次性脚本检查（不在仓库中）：13 篇入口与主题文档、472 个本地链接、262 个 Markdown 小节锚点，断锚 0。删除或合并的标题有 `configuration.md` 与 `verification.md` 中的 `/ask` 小节、`data-layer.md` 的迁移 063 小节，以及 `product-knowledge.md` 的三节；删除前都在 `agent-doc/`、`AGENTS.md`、`CONTRIBUTING.md`、`apps/docs/README.md`、`skills/`、`packages/cli/README.md` 中 grep 过入站链接，没有发现引用。

未运行：

- 行为测试：纯文档改动。
- `docs:build` / `docs:verify`：没有改 `apps/docs/`、`scripts/docs/` 或会进入生成文档的 Schema。

去重过程中发现、本次没有处理的问题：

- 归档文档内部的相对链接多数早已失效（例如指向已删除的 `src/` 文件），按历史正文不改的约定保留。
- 前端在面板改 `base_url` 后强制要求重新填写 key，服务端对面板会话不要求。只记录，未改。
- `skills/surowan-dev-bake-product-knowledge/SKILL.md` 引用的 `evals/evals.json` 不存在。

## 提交

```txt
3e5d6656 Isolate historical agent docs behind the parent index
b49b5184 Give each agent doc fact one home
```
