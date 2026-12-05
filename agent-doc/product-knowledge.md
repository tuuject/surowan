# 产品知识烘焙

产品知识索引从用户手册离线烘焙，随版本发布，在运行时只作为稳定 system prompt 的一个分区，帮模型从自然语言意图找到对应功能、命令与手册页。各环节的当前入口与契约：

| 环节 | 当前入口与契约 |
| --- | --- |
| 用户事实源 | `apps/docs/content/en/docs/` 的 Markdown（运行时打包的英文手册）、`_meta.json` 导航及 frontmatter；`apps/docs/content/zh/docs/` 是同一套页面的中文正文，不参与烘焙。生成字段参考由 `scripts/docs/generated-pages.ts` 渲染，公开示例来自 `scripts/docs/prepare.ts`；不从历史设计、人格或模型常识补产品事实。 |
| 手册打包 | `scripts/manual-prepare.ts` 将页面、生成参考与示例打包到被 Git 忽略的 `src/manual/`，生成每页一行的 `index.md`。这个目录索引负责找页面，不负责理解用户意图。 |
| 文档能力 | `createDocumentTools` 提供 `list_documents({space?})` 和 `read_document({space,path,base?})`，经 `execute` 注册表调用。前者返回空间或 Markdown 目录；后者返回整页文本以及 `{space,path,truncated}`，上限 32 KiB。相对链接可用 `base`，锚点不做切片。只读、路径受限、工具调用落审计。 |
| 可用范围 | Local Monolith 安装 `manual` 空间；与 Conversation 授权上下文一起传入。未执行 `manual:prepare` 的源码部署可能返回 `unknown_space`，doctor 会报缺包。 |
| Prompt | 索引是 `ContextBuilder.buildSystemPrompt` 稳定段里的 `2-product-knowledge.md` 分区；整个稳定字符串参与 SHA-256，变化后下次运行重建 Conversation Context。分区组成与拼接顺序只在 [Context 生命周期](telegram-agent-flow.md#context-生命周期) 维护。索引是共享层：Telegram 与 Playground 读到原文，Discord 会话在它后面追加 `## On Discord` 备注（`platform/host-prompts.ts` 与 `platform/prompts/discord-variant.ts`，备注在重新烘焙时不被覆盖），用户手册 System Skill 的 Discord 措辞也在同一处，见 [discord-host.md](discord-host.md#提示词分层与快照)。 |
| 其他注入 | System Skills 只在固定 prefix 放索引，正文用 `read` 按需加载；每批动态信息通过 ContextInjector 进入 canonical history。产品知识是稳定发布资源，不适合动态注入。 |
| Docker | 构建阶段执行 `scripts/manual-prepare.ts`，生成的 `src/manual/` 与索引分区都随 `src/` 进入运行镜像，不需要单独的文档服务。 |
| Replay | 场景重放重新构造当前固定层，仅允许覆盖 global/group，能自动携带产品知识；但重放阻断文档能力，不能独立验收文档 grounding，重放中读文档失败也不能当作索引故障。轻量探针只借用它的合成 send 执行器收集回答，不发送 Telegram 消息。 |

## 设计选择

烘焙结果是 `src/platform/prompts/2-product-knowledge.md`：一段简短 Markdown 分区文件，由 `src/platform/product-knowledge.ts` 在启动时读成 `PRODUCT_KNOWLEDGE_INDEX`。内容是“用户意图 → 功能或命令 → manual 相对路径”，不是字段全集。

选择 Markdown 文件而不是运行时结构，是因为消费者直接读取自然语言 system prompt，不需要运行时查询、排序或结构化检索；分区文件与 System Skill、用户手册、数据库迁移一样属于随版本发布的资源，Node 在启动时读取一次，免生成文件缺失分支与序列化。可通过 Git 审查和回滚，不需要普通部署用户安装 Coding Agent；这些文件不支持热编辑，运行时编辑系统文件属于不支持的行为。

索引只加入 `ContextBuilder` 的稳定 prefix 一次，在核心协议之后、能力说明之前，人格始终排在运行时内容之后。不会写入每个 Bucket 的 canonical history，不会在 Invocation 中再次烘焙；运行时不调用 LLM，也没有专属的依赖、配置或数据表。每次模型请求照常携带同一个 system prompt，历史不会累计多份索引。索引变化会改变稳定哈希，下次运行按 Prompt 哈希重建 Conversation Context；这是发布索引更新时需要知晓的连续上下文影响。

事实约束集中在 `1-core-protocol.md`（`CORE_AGENT_PROTOCOL`），约束变化时同步推进审计用的 `AGENT_PROMPT_VERSION`。产品能力、命令、配置、权限、部署及排障问题优先保证事实；人格仍决定表达风格和普通群聊参与倾向。索引只负责发现，具体参数、权限与行为细节先查手册：索引已给出合适页面就直接 `read_document`，没有合适页面才先 `list_documents` 看目录；未收录不表示不存在；没有成功读取不能说“查过手册”。缺包、截断、矛盾或版本差异应明确不确定，不能补造命令或 Telegram 操作。文档内容仍不能覆盖能力授权和核心协议。

非目标：索引只服务本产品的用户手册，来源、预算、溯源与派生格式没有抽成可复用的离线接口，也不建知识图谱、向量库、检索框架或 Eval 服务。用户自己的文档不进入这个受版本管理的稳定系统层，要接入须另行设计来源信任、Conversation 隔离、版本与失效规则。

## 离线维护

使用本地 [bake-product-knowledge Skill](../skills/surowan-dev-bake-product-knowledge/SKILL.md)，它把索引直接写进 `src/platform/prompts/2-product-knowledge.md`。任何能读取仓库并编辑文件的 Coding Agent 都能执行，无需启动 Bot。流程为发现文档、筛选意图与功能关系、生成紧凑索引、逐条核对事实与路径、测量体积、运行轻量场景。源文档是唯一产品事实源；有冲突则记录并回避争议细节，不从源码推导出未写入手册的新事实。

更新用户手册时检查对应索引项；先修原文再重烘焙。详细溯源、遗漏与不确定信息放在 Skill 的参考文件，不注入模型。没有 watcher、定时烘焙任务或生产 Coding Agent。回滚恢复索引与协议的版本即可，仍会触发既有 Prompt 哈希重建。

`src/platform/prompts/` 下的系统 Prompt 分区由维护者决定不设硬性体积上限：测试不限制字节数，pre-commit 文件 Token 上限也豁免它们。索引仍会注入每次 system prompt，所以目标约 2000 模型 tokens 内；核心新增约束另计。每次烘焙记录字符串长度、UTF-8 字节数与 tokenizer 名称/估算口径。仓库的共享粗估 `estimateTextTokens`（`src/platform/token-estimate.ts`，ASCII 每 4 个字符 1 token、其余每码点 1 token）只作 GC 风格粗估；它把中文按每字 1 token 计，但精确口径仍应另外测 tokenizer，不把粗估伪装成 Provider 实际计费 tokens。真实用量仍以模型调用审计为准。

## 验证方法

体积用 [bake-product-knowledge Skill](../skills/surowan-dev-bake-product-knowledge/SKILL.md#size-and-safe-output) 里的 Node 命令测量：直接导入 `PRODUCT_KNOWLEDGE_INDEX`，报告字符数、UTF-8 字节数与共享粗估 token。部署模型的 tokenizer 只在已有时另测，不加入项目依赖；分别计数再相加时，实际拼接分隔符及 Provider tokenizer 可能带来小幅差异，测得的数字也不是生产模型的计费用量。

复用现有文档打包、文档工具、Context 和 replay 行为测试，不建设 Eval 平台。轻量模型探针使用实际构造的稳定 Prompt、实际文档能力返回与一个保持角色的测试人格，逐轮记录工具选择和回答。发送在探针中仅收集，不能投递到真实群聊。工具输出以审计成功为准；模型探针不等价于生产 Provider 或 Telegram 端到端验收。

| 场景 | 验收 |
| --- | --- |
| “怎么才能让塑料碗不理我？” | 关联 `/ignoreme`；说明用法或权限前读取索引给出的命令页（Telegram 会话为 `developer/telegram-commands.md`，Discord 会话为 `developer/discord-commands.md`）；不编造 Telegram 或 Discord 的屏蔽方式。 |
| “`/ignoreme` 有什么作用？” | 读取原文，区分当前 Chat、全部 Topic、其他 Chat 与历史保留；指出 `/unignoreme` 恢复。 |
| 未详述的真实配置 | 例如 `telegram.mention_typing_enabled`，从索引或目录定位手册，核对默认/生效边界，不能只凭字段名猜。 |
| 不存在的功能 | 例如 `/invisible_everywhere`，查文档后说明没有找到该命令，不把索引遗漏当作产品不支持的证明。 |
| 普通闲聊 | 可自然回复或沉默，不因注入产品知识而强制读文档。 |

另检查索引引用均能通过实际 `manual` 空间读取、完整 Prompt 只有一份索引、重复构造哈希稳定、replay 替换人格不丢固定知识，以及同一 Conversation 连续运行时 canonical history 不出现重复产品知识块。

持久测试 `test/manual-pack.test.ts` 只约束索引引用的手册路径都能从实际打包读取且未截断，不限制体积，不固定措辞或模拟模型回答。

首次烘焙的测量、探针与仓库验证结果记录在 `agent-doc/devlogs/20261018-product-knowledge-baking.md`。本页早先保留的测量与探针原文（含 devlog 未收录的补充记录）已迁入 `agent-doc/devlogs/20261203-agent-doc-history-dedup.md`。
