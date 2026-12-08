# 验证

本页记录 Surowan 的验证层级。不要用单一 `pnpm test` 代替真实 Provider、Telegram 或媒体工具链验证，也不要把自然语言回复当作内部 Tool 成功证据。

## 静态与单元验证

```bash
pnpm run lint
pnpm run check
pnpm test
```

### CI 对齐

GitHub Actions 会跑同一组检查；提交前按改动范围自己跑过，不要等 CI 才发现。Docker 镜像构建与镜像内容断言不在下表：

| Workflow | 触发 | 执行的验证 |
| --- | --- | --- |
| `.github/workflows/docs.yml` | PR、push `main`/`develop`、手动 `workflow_dispatch` | `pnpm install --frozen-lockfile`、`pnpm run check`、`pnpm run lint`、对 workflow 里逐条列出的 `test/docs/*.test.ts` 各跑一条 `pnpm test <文件>`（逐文件跑，避免 vitest OR 多个过滤器时静默放过改名后的文件；清单以 `docs.yml` 为准，`test/docs/navigation.test.ts` 不在其中，只由 `docker.yml` `verify` job 的全量 `pnpm test` 覆盖）、`pnpm run docs:build`、`pnpm run docs:verify`；构建后 `git status --porcelain` 必须为空；`DOCS_BASE_PATH=/` 与 `/surowan/` 各跑一遍 |
| `.github/workflows/docker.yml` 的 `verify` job | PR、push `main`/`develop` 与 `v*` tag | `pnpm install --frozen-lockfile`、`pnpm run lint`、`pnpm run check`、全量 `pnpm test`、`pnpm run admin:build`；不运行 `pnpm run admin:test:e2e`（镜像构建见 [Docker 部署](operations.md#docker-部署)） |
| `.github/workflows/npm.yml` | push `main` 与匹配 `v[0-9]*.[0-9]*.[0-9]*` 的 tag；job 只在 `tuuject/surowan` 仓库运行 | `scripts/npm-release.ts` 的 ref/版本校验、`pnpm install --frozen-lockfile`、`pnpm run cli:check`、`pnpm test test/invocations test/cli`、`pnpm test test/npm-release.test.ts`；打包后先以 `npm stage publish --dry-run` 检查发布载荷，再经 OIDC 执行 `npm stage publish`：包只进入 npm 暂存，须维护者用 2FA 批准后才正式发布 |
| `.github/workflows/docs-screenshots.yml` | 仅手动 `workflow_dispatch` | `pnpm install --frozen-lockfile`、安装 Playwright Chromium headless shell 与 CJK 字体、`pnpm run docs:screenshots`、`pnpm test test/docs/screenshot-assets.test.ts`；截图与 manifest 只作为 artifact 上传，不推送提交 |

依赖变更必须同步提交 `pnpm-lock.yaml`：凡安装依赖的 job 都用 `pnpm install --frozen-lockfile`。本页其余检查（`git diff --check`、`actionlint`、[Admin Panel 浏览器 E2E](#admin-panel-浏览器-e2e)、`check-config`、`doctor`、服务冒烟与真实 Telegram 验收等）不在 workflow 里执行，仍需按范围在本地完成。

`docker.yml` 在 `main` 上 `build` 之后还有 `deploy` job 部署生产，它不做验证，见[运维：生产部署](operations.md#生产部署)。

npm 发布 workflow 可另用 `actionlint .github/workflows/npm.yml` 静态检查，部署相关的改动同样用 `actionlint .github/workflows/docker.yml .github/workflows/deploy.yml`。若 actionlint 报 `unexpected key "queue" for "concurrency" section`，说明所用版本的 Schema 还不认识 GitHub 已支持的 [`concurrency.queue: max`](https://docs.github.com/actions/writing-workflows/choosing-what-your-workflow-does/control-the-concurrency-of-workflows-and-jobs)：人工核对 queue，再用 `-ignore 'unexpected key "queue" for "concurrency" section'` 只忽略这一条误报。dry-run 不能替代真实 OIDC、npm 权限与版本冲突验证。

按改动范围可先运行目标测试：

```bash
pnpm test test/telegram test/startup test/participation test/proactive test/runtime/catch-up test/schema/migrations-ask test/admin/chats-participation test/admin/chats-proactive
pnpm test test/scheduler test/sleep test/admin/telegram-bucket-timing test/schema/migrations-bucket-timing
pnpm test test/context/store test/context/gc test/context/token-estimate test/context/hot-inject
pnpm test test/context/send test/send test/duplicate-send-guard test/cut/topic test/cut/rebuild-context
pnpm test test/image/agent test/image/delivery test/media/original-file test/media/scene
pnpm test test/image/config
pnpm test test/agent test/conversation-runtime test/models/request-audit test/runtime/config-snapshot test/optional
pnpm test test/providers test/models/metadata test/admin/models-dev-source test/tool-schema test/token-usage test/reconcile-daily-token-usage
pnpm test test/typing
pnpm test test/admin/developer
pnpm test test/mouthpiece test/schema/migrations-mouthpiece   # 嘴替草稿：Prompt 组成与块转义、审计行与零业务副作用、校验与权限、模型侧失败/超时/中止、MCP 与路由表、迁移 070
pnpm test test/admin/live-invocations   # Invocation 实时变更流：鉴权面、SSE 头与事件、指纹覆盖（含模型请求/响应快照）、心跳、Session 撤销与复查抛错、stop/断开/首拍失败/读端不排空的定时器收尾、并发上限
pnpm test apps/admin-next/src/lib apps/admin-next/src/locales   # Admin 前端纯函数与文案目录；其中 coalesced-refresh 是 Invocation 实时重取的合并：不取消在途请求、只补一次尾随、失败不卡死
pnpm test apps/admin-next/src/components   # 面板表单草稿；其中 image-settings/sync 是图片设置「同步能力」的合并：旧模型补齐尺寸能力、按供应商匹配端点、失败行保留旧能力
pnpm test test/admin/api-keys test/admin/mcp test/admin/inspection test/admin/invocation-media test/admin/invocation-batches test/admin/message-audit test/admin/tool-images
pnpm test test/invocations test/cli
pnpm test test/npm-release test/version test/file-token-limit
pnpm test test/docs/examples test/docs/search test/docs/markdown
pnpm test test/docs/spaces test/manual-pack test/manual-links
pnpm test test/docs/config-fields test/docs/lifecycle test/docs/redirects test/docs/navigation
pnpm test test/docs/interface-catalog
pnpm test test/docs/screenshot-
pnpm test test/replay test/scene
pnpm test test/skills test/system-resources test/plugins
pnpm test test/media test/stickers test/sticker-sets test/admin/sticker-sets
pnpm test test/mcp test/cut/mcp-cutover test/config/mcp-bindings test/admin/mcp test/admin/chats-mcp
pnpm test test/mcp/progressive test/admin/mcp-servers-presentation test/skills/execute-search   # MCP 渐进式暴露、mcp 网关、描述起草与共享中文分词搜索
pnpm test test/web-fetch test/web-search
pnpm test test/plugins   # 插件依赖、扩展点与贡献冲突
pnpm test test/operations test/runtime/retention test/serve-signals test/foundation test/schema test/load-env
pnpm test packages/image-service/test test/image test/admin/image-
pnpm test test/admin/admin test/admin/auth test/admin/audit test/admin/context test/admin/passkeys test/admin/recovery test/admin/sessions test/admin/providers test/admin/config test/admin/chats test/admin/harness test/admin/telegram test/admin/model-switch test/prompts/admin test/models/switch
pnpm test test/discord test/im test/config/discord test/participation/discord-rules test/bot-commands test/prompts test/dictionary test/schema/migrations-dictionary-host test/alarm test/media/bounded-body test/runtime/connection-shutdown   # Discord 宿主：身份与特征表、编号、连接管理器与热重载、入库、命令、发送、媒体、插件与记忆、提示分层
pnpm test test/scripts   # `pnpm run dev:seed` 对 Discord 频道 ID 的校验
pnpm test test/admin/discord test/admin/connection-resave test/admin/chats-discord test/admin/audit-hosts test/admin/hosts-memory test/admin/hosts-legacy test/admin/recurring-hosts test/warnings-discord test/doctor-discord   # 面板的 Discord 后端：连接页、Chat 管理、按宿主的审计列表与警告、doctor 探针
pnpm test test/warnings test/admin/warnings
pnpm test test/keychain test/admin/keychain test/admin/secret-caller
pnpm test test/pairing
pnpm test test/playground test/admin/playground
pnpm test test/bot-commands
pnpm test test/config test/chat/model-runtime test/doctor-telegram
pnpm test test/runtime/host test/config/boundary test/store-boundary
pnpm test test/memo
pnpm test test/group-memory test/admin/group-memory test/admin/chats-group-memory-cutover
pnpm test test/dictionary
pnpm test test/decision-gate test/admin/decision-gate
pnpm test test/tasks
pnpm test test/alarm
pnpm test test/recurring-alarms
pnpm test test/prompts test/tui-
pnpm test test/im test/intake test/schema/migrations-host-neutral-ids test/config/projection test/config/host-projection-boundary test/group-memory/candidates test/mcp/publication test/media/tool-descriptions test/participation/cues test/scheduler/catch-up-scope
```

产品知识改动还需按 [产品知识烘焙](product-knowledge.md#验证方法) 做五类轻量模型探针；固定文本断言不能证明模型会查文档。`manual-pack.test.ts` 检查烘焙索引的所有来源路径在实际手册包中可读取且未截断。Full ReplayRunner 当前阻断文档能力，不能独立完成 grounding 验收。

上面的命令按改动范围组织；新增测试文件时同步补充对应命令与下表契约。测试按主题放在 `test/<主题>/` 目录里，文件名不再重复主题前缀，按目录过滤即可覆盖整组，例如 `pnpm test test/alarm` 会运行该目录下全部测试。vitest 的过滤参数按文件路径子串匹配，上面的命令都写成目录或不带 `.test.ts` 的前缀，拆出的同前缀文件会被同一条命令跑到；新增测试文件时确认至少有一条命令能跑到它。`pnpm test` 运行 `vitest.config.ts` 覆盖的全部测试（`test/**/*.test.ts`、`apps/admin-next/src/**/*.test.ts` 与 `packages/image-service/test/**/*.test.ts`），文件间串行（`fileParallelism: false`）。配置分两个 project：`shared` project 内的文件共用模块注册表（`isolate: false`，共享 fixture 的清理经 `onTestFinished` 绑定到创建资源的测试），`vi.mock` 外部模块的文件（清单见 `vitest.config.ts` 的 `ISOLATED_FILES`）在 `isolated` project 保持逐文件隔离。全量约 12 分钟（2026-11 测量）。

维护约定：行键用目录或前缀通配，新增同前缀测试文件时更新对应行的契约。

| 测试 | 主要契约 |
| --- | --- |
| `typing.test.ts` | 模型显式开始、4 秒节流、Chat/Topic 隔离、请求不重叠、重复调用不延长上限、取消在途和排队刷新、平台失败不阻塞 |
| `foundation/*.test.ts` | 严格配置（含 `agent.context` 与 `agent.rate_limits`）、`allow_reply_message_multiple_times` 可选且仅接受 boolean、Secret 脱敏（含前缀与重叠值）、迁移与备份；`configuration-*` 拒绝未知字段与已删除的每次 Invocation 上限、Bucket 窗口接受 0 秒而拒绝超过 300 秒，校验模型能力与 compat（Agent 模型可无图片输入而 Vision 模型必须有、builtin Provider 未列出的模型拒绝、compat 字段须在所选集合内且被模型 API 支持、tool-schema 档位须为 runtime 已实现、thinking 档位须为模型接受且 `xhigh`/`max` 只给声明它们的模型），以及 Provider 别名、builtin Provider 的模型列表与目录、Chat 级 `ignored_user_ids` 与 `telegram.admins` 的 ID、JSONC 语法、Prompt 文件保留 HTML 注释（只改注释也改变配置哈希）而拒绝纯注释 system prompt 与含 NUL 的文件 |
| `schema/config-chat-settings.test.ts` | Chat 模型设置：`provider` 与 `model` 必须成对、引用的 Provider 与模型必须存在、Chat 模型须有 text 输入，继承或显式的 `thinking_level` 须为 Chat 生效模型接受（不推理的模型、超出声明的档位拒绝）；`resolveAgentSettings` 覆盖 provider/model 时继承 `thinking_level` |
| `packages/image-service/test/*.test.ts` | 图片域核心（包内测试自带连接）：意图档位/能力校验（含 `sizeControl`/`outputSizes` 的声明规则与 `outputSize` 能力拒绝）、adapter v3 请求体（resolution 模型发 `resolution` 与比例、pixels 模型发算出的 `size` 且不带比例、`auto` 两个字段都不发）、引用展开与去重、行内图片引用原位替换为 `图 N` 序号标签（首次出现定序、重复引用同号、显式输入列表排后且不进文字、紧邻 ASCII 数字加空格隔开、Prompt 引用仍原位展开、非法/悬空/归档引用仍拒绝）、幂等重放/冲突、retry 全轮、透明像素校验由 adapter 决定、部分成功与未知上游结果不自动重试、崩溃恢复、关停缺项、并发上限、单 Worker 串行化；素材关键词搜索（`_`、`%`、`\` 按普通字符匹配、Agent 投影同谓词）、Agent 可见开关（创建默认私有、更新路径改写、归档后退出 Agent 库）；`output-limits.test.ts`：provider 返回超过 20 MiB 的合法 PNG 照样成功落盘（字节与返回逐字节一致），`usage` 与 `providerRequestId` 留在尝试记录里；超过 20 MiB 的上传仍以 `payload_too_large` 拒绝且不留文件（上限只属于上传，生成输出没有字节上限） |
| `test/image/models.test.ts` / `test/image/admin-server*.test.ts` | 图片模型目录鉴权、禁用时发现、真实路由标签、能力映射（含 `resolution` 枚举与 `size` 参数到 `sizeControl`/`outputSizes` 的映射、词汇表外档位不取）、非法/超大/错误响应、自动配置到 adapter 的参数契约（resolution 模型发 `resolution`、pixels 模型发算出的 `size` 且不带 `aspect_ratio`、旧模型两个字段都不发）、未声明档位的 `output_size` 以 `unsupported_capability` 在创建与计费前拒绝、配置回显与凭据保留、模型备注的文件往返及非法备注拒绝不落盘、复用 OpenRouter SecretRef 修复旧空凭据、重复模型/未知凭据/错误来源在写入前拒绝、修订冲突拒绝及 Origin 边界 |
| `test/image/pixel-size-parity.test.ts` | 面板分辨率标签与核心像素算法的漂移守卫：每个档位 × 每个比例的 `apps/admin-next/src/lib/image-size.ts` 镜像与 `@surowan/image-service` 的 `pixelSizeFor` 逐项相等，`auto` 两侧都是 `null` |
| `test/image/admin.test.ts` | 图片管理处理器：写入段前状态为禁用、禁用时移除配置段（条目不自动回收）、资产 CRUD 与二进制往返、Admin 提交以 admin actor 运行并进入审计列表 |
| `test/image/config-reload.test.ts` / `test/image/config-degrade.test.ts` | 图片配置热更新与同名密钥轮换、在途轮次固定快照、候选校验与并发应用；仅改备注发布新版本且不调用上游；空/1000 字符边界通过、结构非法的图片段被剥离、修复后恢复 |
| `test/image/service-store.test.ts` | 宿主借入连接下的图片域：safe-integer 列返回 number 且 JSON 无 BigInt、迁移 024 在有数据的既有库重放、宿主事务回滚核心写入、启动对账（claimed→interrupted、queued→恢复）、优雅关停中断落盘、备份图片快照成对轮换与恢复字节一致 |
| `test/image/startup.test.ts` | 真实 `serve` 本地启动流程在首次 Telegram 调用前发布已保存图片配置，第二次启动自动恢复；缺失/结构错误/无法解析凭据仅禁用图片能力，启动日志与实际快照一致且不泄露凭据。Telegram 边界使用 mock，无外部连接 |
| `test/image/agent.test.ts` / `test/image/agent-delivery.test.ts` / `test/image/agent-model-directory.test.ts` | 图片插件桥：生成落定推进 long task 与回执、`send kind:image` 交付本 Conversation 已落定输出并审计 bot 消息与 `media`、跨 Conversation 拒绝、失败生成仍回执、重启后 `reconcile` 对账、能力开关、输入引用授权；模型目录只读、无凭据、热更新/禁用与取消审计、转义备注的完整字节预算分页、超大单项拒绝；显式模型选择钉住路由/提示词/回执、无效选择零生成；声明输出文件缺失时发送以 `image_generation_unavailable` 拒绝且不新增发送行；真实 Invocation 经 `execute.call image_generate` 拒绝贴纸、元数据或下载字节超限及不支持的图片格式，Faux Provider 在下一轮收到对应原因，内外层审计一致且未创建任务或发起生图请求 |
| `test/image/agent-quota.test.ts` | 同一 Invocation 可越过进行中上限逐轮编辑图片；第四个并行提交以并发上限拒绝，待其中一个落定后可以提交 |
| `test/image/agent-assets.test.ts` | Agent 素材库与提交闸门：`search_image_assets` 只返回已提升且未归档素材（文本查询四字段、`next_offset` 分页且接受自己广播的任何 offset、成功审计）、禁用会话拒绝审计、非法输入被 execute 网关拦下；`image_generate` 经 `library_image_refs` 或行内 `{{image:…}}` 引用私有/已归档/未知素材时在创建任何生成行、长任务或上游调用前以 `image_asset_unauthorized` 拒绝并审计、提升素材经新参数提交后进入有序输入列表（行内定序、显式排后）、管理员在搜索后或输入图转换等待期间降权的竞态都由 bridge 复查拒绝；`agentAssetLibrary` 全量收集所有分页（超过单页 30 条仍完整） |
| `test/image/agent-prompts.test.ts` | 提示词素材搜索的授权、字面匹配、分页、字节预算与审计；行内引用展开冻结，私有、未知、归档及提交过程中被降权的素材在写入任务或计费前拒绝并审计；最长正文可返回预览并继续翻页；超限展开在转换输入图片前拒绝，转换期间模板增长也会在提交时拒绝并审计 |
| `test/admin/image-prompts.test.ts` | 真实 AdminServer 提示词创建默认私有、同源更新正文和 Agent 可用标志、跨源或非法标志不落盘、私有素材仍能用于管理员提交、展开上限在预检和提交生效且恰好 32000 字符可提交 |
| `test/admin/image-preview.test.ts` | 真实 AdminServer 的原图与缩略图读取：非法参数、WebP 尺寸上限、不放大、强 ETag 复验（304 不解码，凭据撤销或文件缺失均不返回 304）、超像素预算和解码失败不当作 404、原图字节与响应头保持一致 |
| `test/image/agent-output-size.test.ts` | Agent `image_generate` 的 `output_size`：显式档位在 `pixels` 模型上成为权威 `size` 像素且不带比例、在 `resolution` 模型上作为档位与比例同发、省略时请求体与改动前一致并快照 `auto`、模型未声明的档位在创建生成/任务/付费调用前拒绝并审计、词汇表外的字面量被 execute 网关按非法输入拦下 |
| `test/image/asset-extract.test.ts` | 元数据提取预览端点：图像可读工具模型成功并写 `model_calls`（role `tool`）且不落盘、纯文本工具模型不发起调用返回 409 `tool_model_no_image_input` 并附可读图模型清单、一次性覆盖模型经注册表校验（未知/无图输入/级别不支持分别 400/422）且不落盘、非法模型输出按 error 审计、超宽建议（关键词上限推导前）直接拒绝而不是返回存不进去的建议、最大尺寸建议经面板同样的 `, ` 拼接后走真实更新端点保存成功、未知/已归档素材 404/409、无工具模型可继承 502、未登录 401、API key 仅 `all`（write+paid）放行、跨源写入 403；共享夹具在 `asset-extract-fixtures.ts`，`asset-extract-downscale.test.ts` 钉住约 20 MB 的大图交给模型的是长边 ≤ 2048、≤ 3 MiB 的缩小副本（MIME 与实际格式一致），资料库原图字节不变；`asset-extract-downscale.test.ts` 还钉住：无法交给模型的图（头部声称 1.08 亿像素的 PNG）返回 422 `image_not_preparable`，不是 502 `tool_model_unavailable`，不发起模型调用、`model_calls` 为空 |
| `test/schema/migrations-image-asset-visibility.test.ts` | 迁移 `065`：存量 `image_assets` 行升级后保持私有且无关键词、Drizzle 读写新列、迁移后新建行默认私有 |
| `test/schema/migrations-image-prompt-visibility.test.ts` | 迁移 `069`：保留旧提示词，升级和新行默认私有 |
| `test/recurring-alarms/*.test.ts` | 循环闹钟：cron 方言白名单与拒绝项、IANA 时区、夏令时切换日、并集与日/星期「或」语义、`croner` 只被 local-monolith 引擎引用；定义校验与上限、revision 冲突与 `next_fire_at` 重算；同一周期只物化一次、错过合并与 30 分钟丢弃、`previous_pending`、目标暂停/移除/Topic 不在白名单只跳过、停用与删除抑制未领取投递、单宿主进程不触发他宿主、物化失败整体回滚并停泊、retention 保留未投递的触发记录；真实 Scheduler + AgentRuntime 下立即执行与定时触发注入同一个转义后的 `<admin_scheduled_task>`、payload 校验失败退回不可信回执、Telegram 绕过睡眠与预算而房间不绕过；Admin API 的 targets/preview/增改删/立即执行、API key 的 write+paid 门槛、跨源写入被拒 |
| `load-env.test.ts` | CLI `.env.local`/`.env` 加载语义：内置 `.env` 解析（含 BOM）、真实环境变量 > `.env.local` > `.env` 优先级 |
| `schema/schema.test.ts` / `schema/index-plans.test.ts` | Drizzle 层 bigint 主键返回、STRICT 与 CHECK 约束、better-sqlite3 IMMEDIATE 事务回滚、`sql` 模板绑定与 FTS5 查询；Invocation 审计索引的新建/升级、分页统计与查询计划；Reply 查重索引新建/升级及既有重复审计保留；全新与升级库中按 Conversation 读消息走索引，实时 Invocation 指纹探查索引而不扫描审计表 |
| `schema/migrations-{admin-web-pairings,image-delivery,mcp-images,telegram-upgrade}.test.ts` | 从旧版本形态的库升级并核对既有数据；与某一主题绑定的迁移列在该主题的行。`027` 只在数量能证明时推断图片交付资产 id（图片交付台账旧库升级、已知/未知资产回填与查询索引）；`037` 升级在用的 Telegram 库而不扰动它；`050` 保留 049 版本的文本历史、工具审计与本地图片；`059` 把 058 的票据保留为 client 票据并隔离 web 用途 |
| `telegram/ingestion*.test.ts` | allowlist、Revision、Bot/Service、Topic 隔离、先到的 `migrate_from_chat_id` 授权新 Supergroup、匿名管理员（占位 Bot + `sender_chat`）按真人处理 |
| `telegram/spoiler.test.ts` | Telegram spoiler 到 Agent 可见上下文：整条/部分/多条 spoiler、UTF-16 偏移在 emoji 与中文后仍对齐、媒体 caption、回复引用行（含截断与前缀校验）、与其他 entity 并存（区间随 Markdown 标记偏移）、保留历史中的标签，以及无 spoiler 时快照不新增字段 |
| `telegram/markdown.test.ts` | Telegram 格式到 Markdown：无格式 entity 原样、行内格式/链接/提及、嵌套与 emoji 后的 spoiler 偏移、代码块与引用独占行、交叉/坏 entity 裁剪；Rich Message 块结构、图片与图片 Document 的媒体槽位顺序、坏数据降级；pre/code 的字面内容、内部及继承 spoiler、反引号与空行；完整 caption 提及的目标折叠；fragment 一致性、`match_text`、回复 Rich Message 的 spoiler |
| `telegram/markdown-context.test.ts` | 格式消息入库到 Agent 上下文：Revision 保留原文，快照冻结 Markdown 与必要的 `match_text`；完整链接 spoiler 包含 URL、部分标签 spoiler 不扩大范围；Rich Message 的 Revision/媒体行/`media_slots`、多模态 `figure_N` 顺序与 `context_refs` 对应；保留历史与回复引用 |
| `participation/{participation,configuration,retention,rules,startup-catch-up}.test.ts` | 全局/每 Chat 规则合并、私聊配置拒绝、跨午夜时段、触发与注意力窗口（含 Rich Message 内的 @ 与关键词）；复制载荷与 caption/credit 跨字段短语不创建 Bucket/attention，按钮可见标签仍触发；暂停/编辑边界、启动追赶与清理；时段是本地时间的半开区间并按配置时区与星期解析、`00:00-24:00` 覆盖全天，零长度时段与畸形时间、星期、空关键词拒绝；`mentionsBot` 只比对本 Bot 的 @username（正文与 caption） |
| `participation/ask*.test.ts` | `/ask`：命令身份、入库、注意力、typing、0 秒独立桶、ignored 例外、继承、编辑、追赶与 direct sampling；ask-only 追赶（`ask-catch-up`）保留 history、独立限制 ask 数量、排除 revision-1 编辑、保留跳过批次审计 |
| `schema/migrations-ask.test.ts` | 063 保留旧注意力、索引并扩展 CHECK |
| `proactive/reply*.test.ts` | 默认关闭、概率递增与硬保底、命中/未命中计数、聚合批次一次抽样、批次内直接唤起绕过、@/Reply/关键词/Bot Command；隐藏复制载荷及 caption/credit 拼接不绕过抽样，分段格式的可见关键词仍直接唤起；直呼不改变计数、按群隔离、跨重启恢复、配置变更清零、attach 前抽样、私聊/暂停/participation 边界；`startup/catch-up-commands.test.ts` 覆盖追赶批次抽样 |
| `proactive/ask.test.ts` | 零概率时 ask 批次仍创建 queued Invocation；原始 ask 编辑成普通文本后仍绕过抽样，不修改保底状态 |
| `decision-gate/*.test.ts` | 入场闸门的真实调度与落盘状态：默认关闭时无请求无决策行；`shadow` 的时序与关闭时一致且只多一行 `applied = 0`；`enforce` 的送入（含阈值边界）、抛弃（`skipped_budget` + `decision_gate_dropped`，消息保留）与 attach 路径；失败表逐行（超时、网络、401/402/429/500、非 JSON、缺 `answers.gate.noul`、refusal、悬空 keychain 与未设环境变量、超预算的 `command` 引用、在途上限）都以 `error`/`enter` 收尾并带稳定 `error_code`；决策期间的新增消息触发重新决策（最多 2 次后送入）、send 屏障取走批次后行标 `stale`、Chat 暂停/移除/闸门关闭或切 `shadow` 时不产生 Invocation 也不抛弃、进程停止不挂起且残留行变 `interrupted`、已放行批次被推迟后不重复决策；直接触发（`/ask`、@、回复 Bot、关键词）、`ask_only`、私聊、Playground 房间、`startup_catch_up`、任务回执、循环闹钟与面板恢复的 Invocation 全部不发请求；`enforce` 不动保底计数而 `shadow` 照旧抽样；请求内容（history/pending 选取与顺序、两个条数上限、`<name> [bot]`、`[photo]`/`[sticker]`、500 字截断、`reply_to`、自定义提问与 Chat 覆盖、决策时读取 Bot 名称）；密钥轮换与脱敏；保留清理随 Bucket 删除决策行；`doctor` 探测（关闭跳过、悬空引用、鉴权失败、成功、输出脱敏） |
| `admin/decision-gate-*.test.ts` | 闸门配置写端点：缺省段报告 runtime 实际使用的默认值且不含 key，saved 报告文件而 active 报告进程实际运行值；patch 保留省略字段、写入改动字段并热应用，移除最后一个字段即删除整段，无变化的写入返回空 apply 且文件字节不变；非法值、未知字段、空 body、缺失或过期的 If-Match、没有凭据就开启闸门（全局或 Chat）、不是纯 HTTPS 前缀的 `base_url` 都在文件改动前拒绝（`form`）。Chat 覆盖只接受六个行为字段而连接字段保持全局、patch 保留未点名的字段、私聊拒绝、未知 Chat 404、跨源拒绝（`chat`）。新明文写成 `decision-gate` keychain 条目而非文件值，面板可选条目名、重名加后缀、可复用既有条目；程序化凭据不能引用既有条目，保留 key 时也不能改有效地址；单用途条目原地轮换、共享条目另建条目、悬空引用按原名修复，启用时拒绝移除引用；校验失败与被拒的写入不在响应或日志中回显明文（`secrets`）。决策行列表新到旧并带所属 Chat 与 Conversation，Chat 过滤不泄露其它 Chat 且按冻结集合分页，分页与过滤参数有界校验，`read_all` key 可读而无凭据不可读，config view 投影闸门但不含凭据与地址（`list`） |
| `startup/catch-up*.test.ts` | 每 Conversation 一个追赶 Invocation（同群不同 Topic 分开）、`history_messages` 上限、`ignored_user_ids` 与 `sticker_trigger_enabled` 生效、排空后切换实时 Bucket、各 Topic 发送落回自己的 Topic；积压 `/pause`/`/resume` 顺序执行与鉴权、其他命令只审计不入上下文、重复 Update 不重放；慢排空或崩溃续跑后刚排队的追赶不被启动恢复判为过期，真正排队超过 recovery 年龄的仍以 `recovery_age` 过期 |
| `runtime/catch-up.test.ts` | 运行中补拉：每个 Chat 只保留最新 100 条消息、超出上限的 `/pause`/`/resume` 仍按 Update 顺序重放、中途中止时存下已确认的积压但不建追赶工作、已确认页之后某页失败仍存储并调度之前的页、保留消息的编辑保留而被丢弃消息的编辑丢弃、Scheduler 与追赶 pass 不会重复排队同一 Conversation |
| `runtime/connection-shutdown.test.ts` | 关停时两个 IM 连接同时开始停止并都等到结算，其一报错只写脱敏日志、不拖累后续的调度器与存储清理 |
| `scheduler/{scheduler,recovery,concurrency,live-run}.test.ts` | 配置 deadline 与冻结快照（`scheduler`）、恢复（`recovery`）和并发串行（`concurrency`）；运行循环（`live-run`）把失败的 handler 记为 `invocation_error` 而非裸错误名，0 秒窗口逐个消费下一个 Bucket 一次，不空闲重触发也不在同一 Chat 重入 |
| `scheduler/bucket-timing.test.ts` | 自适应 Bucket 节拍：缺省与旧配置保持固定窗口、bump 延长与只往后推（不拉回轮结束写入的更晚 deadline）、`bucket_max_seconds` 截断与持续消息流仍按上限结算、不能开 Bucket 的消息不延长、deadline 附近的消息与结算竞争时每条消息只进一个 Bucket、运行中的 Scheduler 循环在 fake timers 下按延长后的 deadline 重排定时器且只结算一次、配置校验（max ≥ window、idle grace 覆盖 max） |
| `im/strict-host-kind.test.ts` | `parseHostKind`/`isHostKind` 严格性：未知 `host_kind` 一律拒绝或跳过而不折叠成别的宿主（存储 Conversation 解析、任务 scope、context builder、投递目标、媒体读取），config Host 缺原生 ID 不把内部 ID 当线上 ID 用，一行坏数据不堵住批量扫描（图片 worker、model-switch 对账、任务回执领取） |
| `im/lossless-topics.test.ts` / `im/contract.test.ts` | `topicId` 是 `bigint`：超出 number 安全范围的 Topic ID 原样穿过存储解析与 send target 解析，安全整数到线上 JSON number 不变，线协议装不下的值拒绝而不是四舍五入；Conversation 身份只按内部字段比较，key 区分 Host、Chat 与 Topic，超出 number 范围的 Topic ID 构造引用时不变，仅低位不同的 Topic ID 产生不同 key（`contract`） |
| `im/host-scope.test.ts` | 按宿主原生 ID 反查只命中同一 Host 的行 |
| `schema/migrations-member-message-index.test.ts` | 迁移 `071`：从 070 形态升级后新增 `message_revisions_sender_idx`，既有 message/revision 行与 `current_revision_id` 原样保留，迁移只记录一次 |
| `schema/migrations-dictionary-host.test.ts` | 迁移 `073`：既有群词条回填 `telegram`、全局词条保持 NULL，所有列原样保留；两个索引带上 `host_kind`；新 CHECK 要求全局词条无宿主无 Chat、群词条两者都有；同号 Chat 可在两个宿主各有词条，Snowflake 往返无损 |
| `schema/migrations-host-neutral-ids.test.ts` | 迁移 `064`：混合宿主库上身份列改名、`message_no` 两列合并、`host_kind` 前缀唯一约束，既有数据与引用不受扰 |
| `schema/migrations-host-neutral-ids-rollback.test.ts` | `064`：缺宿主消息号的行中止迁移并整体回滚 |
| `im/host-literals.test.ts` | Host 字面量边界：allowlist 外不得出现 `'telegram'`/`'playground'`/`'discord'` 字面量或 `host_kind = '…'` SQL 字面量；`hosts: [...]` 挂载声明豁免而别处不豁免；allowlist 条目必须指向真实路径；扫描器覆盖三种引号与 SQL、注释/标识符/更长字符串不误伤 |
| `im/discord-host.test.ts` | Discord 宿主身份：`HOST_KINDS` 含 `discord` 且近似名仍被拒、线上 ID 是频道 Snowflake 原样十进制串（缺原生 ID 抛错、不退回内部 ID）、`DISCORD_PROFILE` 逐项取值与独立记账 scope/快照格式、`hostsWhere` 按特征取集合、wording 不夹带别的宿主；成员 token 只给 `user` 发送者，`uid:<Snowflake>` 精确解析到 int64 上限而 Telegram 的 2^53 界会拒掉它；`resolveConversationPolicy('discord')` 的 2000 上限与 typing 刷新节奏、Telegram/房间策略不变、`unwiredImHost('discord')` 拒绝投递；两个 Discord 连接警告码与 Telegram 的互不触发；两宿主的 `photoBudget` 被钉死（Telegram 10_000_000 字节、宽高和 10000、比例 20、显示长边 2560、铺白底；Discord 20 MiB/请求 25 MiB 与信封常量、保留 alpha）；两宿主的 `fileBudget`（Telegram 单文件 50_000_000、Discord 与照片同一组字节常量）与房间的 `photoBudget`（10 MiB、4000 万像素、保留 alpha，房间 `fileBudget` 为 `null`）被钉死 |
| `config/discord-section.test.ts` | `discord` 配置段文件形状：只配 Discord 能加载、ID 是字符串且经面板式写入与重载无损（超过 2^53）、数字 ID/非 Snowflake 形状/超出 int64/重复频道被拒、Telegram 专属字段被拒、明文 token 被拒而三种 SecretRef 通过 |
| `config/discord-independence.test.ts` | Discord 段与 Telegram 段互不共用规则：`ask_only` 在 Discord 被拒而 `at_only` 可解析往返、Telegram 反之；缺段时 `RawConfig.discord` 仍存在且取默认值；两段各读自己的 Bucket 时间；`bucket_max_seconds < bucket_window_seconds` 与 `idle_grace_seconds` 校验点名 Discord 字段，缺 Telegram 段的纯 Discord 文件不受 Telegram 默认窗口约束，而两段都缺（只有 Playground）的文件仍按 Telegram 默认窗口校验；diff 把 `discord.*` 的热字段（Chat 增删、token、Bucket 三字段、`admins`、`process_bot_messages`、Chat 的 model/ignored/参与/群聊记忆/MCP/提示词文件等）带进候选配置，其余（`mention_typing_enabled`、Chat 的 `timezone`）留待重启（逐字段的生命周期见 `discord/config-lifecycle.test.ts`）
| `bot-commands/status-budget-scope.test.ts` | `/status` 按提问宿主 profile 的 `budgetScope` 读 `daily_usage`：Discord 频道只见 `discord` 记账（本群与全局两个数字），不混入 Telegram 的 `chat` 与房间的 `playground` |
| `participation/discord-rules.test.ts` | 参与规则按 Host 用各自的段编译：Discord 频道取 `discord.participation` 的全局关键词与注意力窗口、频道自己的时段与时区，继承频道不吃 Telegram 的设置，未列出的频道在任一 Host 都没有规则；`at_only` 编译成显式触发 `mention`、Telegram 的 `ask_only` 编译成 `ask`，Chat 级 `false` 覆盖段默认值，只改窗口的 Chat 仍继承段的开关 |
| `media/tool-descriptions.test.ts` | 模型可见工具标签与描述按 `wording` trait 逐字节钉住（`read_image` 与 `read_member_profile` 两个 Host 各自文案与迁入特征表前一致） |
| `im/pinned-surface.test.ts` | 固定 Update 的模型可见封套、Telegram 发送请求与审计行逐字钉住 |
| `config/projection.test.ts` | 配置投影：`resolveChatConfig` 按 `{ hostKind, hostChatId }` 解析（含 `chat_migrations` 别名）、文件 Chat 枚举、`hostIntakeSettings` 按 Host 取值、invocation scope 身份（`internalChatId`/`hostChatId` 分离）、`modelsForChats`；Discord 条目按 Host 与精确字符串 ID 解析（超过 2^53 的 Snowflake 不经 number）、数值相同的 Telegram/Discord ID 互不串用、Telegram `chat_migrations` 不重定向 Discord 频道、`storedChatsForConfig` 与 `hostIntakeSettings`（Discord 无贴纸/主动回复/入场闸门设置）按 Host 取值 |
| `config/host-projection-boundary.test.ts` | 投影边界：allowlist 外不得直接读 `config.telegram` 或 `config.discord`（点访问、`['telegram']`/`['discord']` 方括号、`RawConfig[...]` 索引类型都算）；allowlist 条目必须指向真实路径 |
| `group-memory/candidates.test.ts` | 群聊记忆整理候选按配置条目反查已存行：启用条目经 `chat_migrations` 落到继任 Chat 的行，禁用条目不贡献行 |
| `mcp/publication.test.ts` | MCP 绑定校验预览按各自 Host 的上下文评估（`previewContext(host)`） |
| `im/raw-fragments.test.ts` | raw fragment reader 表每个 `HostKind` 一条：Telegram reader 从 `raw_fragment_json` 提取 mention/reply/ask cues 与可检索正文（含 Rich Message 内部 mention、bot 发送与畸形片段无 cue、坏数字 ID 降级不抛错、ask-only 只看 revision 1 且非编辑）；playground reader 不产 cues、正文原样返回；discord reader 从 Discord 自己形状的片段读出 mention/reply cue 与可检索正文、永不判 ask，Telegram 形状、畸形与空片段不产 cue（不把 Telegram 解析器用在 Discord 片段上），正文取已存正文 |
| `participation/cues.test.ts` | `telegramMessageCues` 从实时 Telegram 消息抽 `MessageCues`；`matchTriggerKind` 直接按 cues 判定触发类型 |
| `intake/inbound.test.ts` | 中立入库：手写 `InboundMessage` 入库并开 Bucket、media/reply/forward/service 元数据原样保存、编辑追加 Revision 不开新 Bucket、重复消息不重复写、触发 cue 刷新注意力窗口并回报 mention、bot/service/sticker 的 eligibility 语义、写中途失败整批回滚、catch-up 入库不排 Bucket、`intake: 'release'` 的 Host 与跨 Host 的 Chat 一律拒绝 |
| `im/transport-imports.test.ts` | grammy import 边界：`grammy` 只被 `adapters/local-monolith/telegram/`、`ingress/telegram-ingestion/` 与 `doctor/index.ts` 引用；allowlist 条目必须真实；扫描器覆盖各种 import 形态、忽略注释/字符串/形似 specifier |
| `im/discord-sdk-imports.test.ts` | Discord SDK import 边界：`@discordjs/*`、`discord-api-types`、`discord.js` 只被 `adapters/local-monolith/discord/` 与 `ingress/discord-ingestion/` 引用；allowlist 条目必须真实且目录里确有 SDK import（边界不是空的）；扫描器覆盖各种 import 形态、忽略注释/字符串/形似 specifier |
| `discord/numbering.test.ts` | Discord 消息编号分配器：每 Chat 从 1 起连续、两个 Chat 各自计数；同一 Snowflake 重放保持原号且不耗计数器；入站与出站交错不出空号或重号；双向映射与超过 2^53 的 Snowflake 精确往返；消息回滚时号码一并归还；没有计数行时拒绝而不是悄悄起号；重复登记 guild 不重置计数器；删 Chat 级联清掉计数行与映射且只清自己的 |
| `discord/numbering-schema.test.ts` | 迁移 `072` 的两张表：`STRICT`、指向 `chats` 的级联外键、Drizzle 的 CHECK/索引与迁移 DDL 逐项对得上、计数器与号码的下界约束、Snowflake 与号码在 Chat 内各自唯一、行不能先于 Chat 存在 |
| `discord/connection-state.test.ts` | Discord 连接管理器的状态与迁移：token 连上并发布 Bot 身份；被拒的 token（REST 401）与 Gateway 关闭码 4004/4014（后者是 `intent_missing`）都是不重试的配置状态；不可达时报告网络错误并按指数退避重连（上限一分钟、尊重限流给的延迟）；握手迟迟不就绪按超时算网络失败；在线实例忽略自己的 token、换 token 时旧会话先销毁；清空 token 停用且无警告、再保存即重连；停用/配置错误/token 不可读的迁移表与 Bot 身份的保留规则；在线会话断开是保留 Bot 的网络错误、SDK 恢复后回到 connected；在线会话收到 4004/4014 走停止流程；转换期间调度闸门关闭、结算后释放；后来的 token 中止先前的退避与尚未打开会话的尝试；日志不含明文 token；关闭后的调用不再连接 |
| `discord/connection-stop.test.ts` | Discord 停止流程：停用或换 token 让 Discord 的 collecting/queued/已挂接未注入 Bucket 过期、queued Invocation 中止（理由 `discord_stopped`）、运行中的被中断并重排回执，Telegram 与 Playground 的队列逐行不变；不安静的运行保留认领并记日志；已完成/已开始发送/结果未知的运行回执不重投；进程关闭不作废任何存量工作 |
| `discord/connection-events.test.ts` | 在线连接交付给处理器的事件：消息/编辑/interaction 按序到达该次连接身份的处理器，异步处理器不交错，处理器抛错只记脱敏日志、不丢连接也不丢下一条，已停止或被替换的实例收不到任何事件，其余事件类型被忽略；guild 列表把 guild 与标题写进已存在的已配置频道 Chat，从不创建 Chat，热加频道在下次同步拿到标题，被替换 token 的目录不外泄 |
| `discord/connection-readiness.test.ts` | Discord 就绪：Discord 工作等待就绪连接并在连接到来时恢复；换 token 与重试期间调度器不为 Discord 启动任何工作；启动恢复在未就绪时也关闭死进程的运行；到期 timer 完成但回执保持 pending 直到就绪；Playground 照常运行；未就绪宿主的图片工作不合格 |
| `discord/reload-token.test.ts` | 面板路径（写文件→应用）经真实 reloader 到真实连接管理器：保存 token 不重启就连上且应用不等连接；清空 token 停用无警告；换 token 旧实例先停；SecretRef 换写法但值不变不重连；只轮换 keychain 条目也重连；读不出的 SecretRef 是 `config_error` 而应用成功；连续两次应用后者生效；Telegram 热改不碰 Discord 连接；Bucket 时间热改只影响之后新开的 Bucket（已 collecting 的行不变）；热加热删频道即刻生效、删除保留数据 |
| `discord/config-lifecycle.test.ts` | `discord` 每个字段的热/重启生命周期（真实 `diffConfig`）：Chat 增删、token（整个 SecretRef 当一个值）、Bucket 三字段、`admins`、`process_bot_messages`（不碰 Telegram 的同名字段）、Chat 的 model/thinking/ignored/字典模式/提示词文件、参与规则（全局与 Chat）、群聊记忆、MCP 绑定进候选配置；只改 Chat 提示词文件的内容（路径不变）也进候选配置、不会以新哈希发布旧提示词；`timezone`/`mention_typing_enabled` 记为待重启且不进候选；两段互不串用，超过 2^53 的频道 ID 在变更路径里保留每一位 |
| `discord/host-scope.test.ts` | 按宿主原生 ID 反查 `chats`：`hostChatScope` 只在所属宿主内命中，数值相同的 Telegram/Discord ID 互不串用，空 ID 列表什么都不命中而不是整个宿主 |
| `discord/config-write.test.ts` | 向没有 `discord` 段的文件首次写入：按文档默认值建段，写 token/频道后文件仍能加载，Snowflake 保持字符串；不碰 Discord 的写入不凭空建段 |
| `discord/chat-lifecycle.test.ts` | 按宿主的 Chat 增删：增删清单只含各自宿主；删除 Discord Chat 停掉其运行与长任务、保留历史与 Chat 行、不碰 Telegram/Playground；同一配置重复执行不重复停；仍被配置允许的 Chat 不被停；数值相同的两个宿主的 ID 互不串用；Discord 群聊记忆开关只切换并重建自己的 Conversation |
| `discord/mcp-cutover.test.ts` | MCP cutover 按宿主：受影响的 Chat 带着宿主名；被改动的 server 停掉绑定它的 Discord Chat 并重建 Context（与 Telegram Chat 一样），绑定别的 server 的 Discord Chat 不受影响 |
| `discord/model-switch.test.ts` | 全局模型切换时，Telegram 与 Discord 里继承全局模型且档位不兼容的 Chat 一并重置，应用不因遗漏的 Discord Chat 变成 `candidate_invalid`；没有 `discord` 段时行为不变 |
| `discord/only-serve.test.ts` | 真实 `serve` 子进程：只有 `discord` 段（无 token）也能启动面板并干净停止，`serve_started` 带 Discord 状态；面板关闭且没有任何 IM（无 Telegram 段、Discord 段无 token、token 解析为空）拒绝启动；Discord token 读不出是连接状态不是拒绝启动；一个 IM 的配置错误足以让面板关闭的进程活着 |
| `discord/sdk-adapter.test.ts` | 真实 SDK 适配器的 REST 半边（不连 Discord）：REST 对本地回环服务发请求，断言 token 检查带 Bot 凭据；401 是配置失败；200 但不是账号（空对象、数字 ID、缺名字、越界 ID）不算 token 可用；429 立即浮出且带 Discord 的延迟、不在 SDK 内排队；5xx 不被悄悄重试；不可达既不是配置失败也不是限流；中止信号取消无响应的请求；发消息是一次 JSON POST，带锁死的 `allowed_mentions` 与回复引用，typing 是无请求体的 POST；已接受消息的应答读不懂（空对象、数字 ID、缺/坏时间戳、越界 ID）是结果未知而不是带号码的消息；429/5xx/403 分别归为限流（带整秒延迟、不被 SDK 重试）、结果未知的瞬时失败（只发一次）、带 Discord 原因的拒绝，请求被中止与不可达各有自己的类别 |
| `discord/sdk-gateway.test.ts` | 真实 SDK 适配器的 Gateway 半边（只替换 `WebSocketManager`）：向管理器要的 intents 恰是 GUILDS+GUILD_MESSAGES+MESSAGE_CONTENT、token 与 REST 传入、只跑一个分片；SDK 事件映射成窄事件词表；读不懂的 READY 不当作会话并以脱敏错误让 connect 失败；connect 失败向上抛；destroy 只销毁一次、静音之后的事件，已销毁会话的迟到事件会再销毁一次管理器，被放弃的 connect 事后落定会销毁它打开的东西并失败，已销毁的 Gateway 不能再连接；只有 4004/4014 与 4010–4013 是配置失败 |
| `discord/sdk-lifecycle.test.ts` | 真实 `@discordjs/ws` 管理器的拆除窗口（本地回环 `/gateway/bot` 与只计连接数的 TCP 监听）：查询 Gateway 地址期间被销毁的会话事后不打开任何 socket；SDK 重连的 500 ms 延迟内被销毁的会话不再拨号 |
| `discord/connection-races.test.ts` | 连接请求之间的先后：被取代的后台重试在收尾时不覆盖替换者的状态（拒绝/超时/失败三种结束）；待处理的替换 token 不被迟到的致命关闭丢弃；重施已装 token 不吞掉更新的配置；启动时慢的 SecretRef 在更新的 apply 或关闭之后不生效；首次尝试的期限含 REST 凭据探测且区分期限与取消；服务端要求的等待超过一分钟时照办；关闭码 4010–4013 是 `gateway_refused` 并停止会话；重连延迟内关停不留会话也不改状态 |
| `discord/channel-directory.test.ts` | Gateway 会话的频道目录：畸形的 GUILD_CREATE/CHANNEL_* 不改任何行也不拖累连接（日志只写事件名）、畸形频道条目单独丢弃；新 READY 清空目录而 RESUMED 保留；永久 GUILD_DELETE 带走频道而 `unavailable` 不；CHANNEL_UPDATE 改已有 Chat 的标题、CHANNEL_CREATE/UPDATE 从不创建 Chat |
| `discord/token-command.test.ts` | command 型 token：无法启动、非零退出、输出过大、输出不是文本都是 `token_unreadable` 且消息不含 argv 与输出，空输出仍是 disabled，进程拒绝从启动时就被消费（不成为未处理拒绝）；Telegram 与 Discord 走同一解析 |
| `discord/send-stop.test.ts` | 发送与实例停止：等待 429 的发送在换/删 token 且 Gateway 慢关闭时，醒来后不再经旧 REST 客户端发出（审计 `discord_unavailable`） |
| `discord/chain.test.ts` | Discord 主链路：Gateway 事件经真实连接管理器与 `DiscordIngestion` 入库（Snowflake 映射成号码 1、发送者 ID 超过 2^53 无损、Bucket 在 `discord.*` 窗口后成为 Invocation，快照行显式写 Discord 的 `snapshot_format`）、faux 模型调 `send` 后 REST 请求带正确的 channel、回复引用与锁死提及，Bot 自己的消息拿到下一个号码并映射到 Discord 分配的 Snowflake，`host_sends`/`tool_calls` 记成功与序号；入站出站交错时号码连续不重；未配置频道不入库、热加频道后下一条消息端到端收到 |
| `discord/ingestion-numbering.test.ts` | Discord 入库边缘的编号与取舍：回声在分配号码前丢弃且不留空号；重放同一事件不重复入库；只有链接预览的更新不产生修订、真实编辑恰好一条、同一编辑重发不再加；停机期间发出的消息被编辑时拿新号码、存为首个修订且不开 Bucket；私信、Thread、未配置频道、系统消息不入库；回复映射到目标号码、引用未知消息不报错、快照保留 `sender`/`content` 字符串 |
| `discord/ingestion-content.test.ts` | Discord 入库边缘的内容与 cue：被忽略成员只在 @Bot 时放行、编辑一律丢弃；他 Bot 与 webhook 在未开 `process_bot_messages` 时不耗号码；`<@id>`/自定义表情/贴纸归一化、只有 jpeg/png/webp 且不超 20MB 的附件成为媒体行（`<channel>:<message>:<attachment>` 编码、不存签名 URL）；首条消息建 Chat 并取到 Gateway 列出的标题；片段 reader 的 mention/reply cue 与 asks 恒假；`mention_typing_enabled` 开关 typing；无时段的频道只被关键词、@ 与回复 Bot 打开 |
| `discord/ingestion-validation.test.ts` | Discord 入库边缘不信任的事情：形状不对的 MESSAGE_CREATE/UPDATE（坏时间戳、数字或越界 ID、缺作者名、非列表的 mentions/attachments、嵌套引用缺作者……）被忽略并写不含正文的日志、不留号码/行，只是预览的更新与别处的频道不算畸形；重放的旧编辑与比最新更旧的编辑不再成为当前修订，更新的编辑照常落库；重放已知的 MESSAGE_CREATE 不改发送者/会话行；只有目录里 Discord 说是文字频道（0）或公告频道（5）的已配置频道会入库，线程、论坛、语音与目录里还没有的频道不入库 |
| `discord/send-surface.test.ts` | Discord 发送面：2001 字被拒且审计 `send_text_too_long`、2000 字发出；配置上限低于 2000 时取配置值并写进给模型的提示；有效上限取配置与平台的较小者且 Telegram 仍是 4096；Discord 的 `send`/`send_reply` 无 `parse_mode`、无 sticker、文案只说 Discord；Telegram 与 Playground 的 send 面（标签、描述、schema）在三种配置下逐字节同改动前（摘要钉死） |
| `discord/send-mentions.test.ts` | 提及锁死：每个出站请求都带 `allowed_mentions`（含伪造 `@everyone`/角色/用户提及的正文、回复、完成提及；假 REST 对任何缺锁请求直接抛错，所以 `discord/` 下所有测试都在守这条）；完成提及只 ping 被点名的一人且前缀计入长度；回复未分配过的号码退化为普通消息 |
| `discord/send-failures.test.ts` | 发送失败分类与审计：429 带整秒重试并以重试成功入账、5xx/网络为结果未知、4xx 为拒绝并带 Discord 原因、无连接 `discord_unavailable`、中止，稳定审计码 `discord_<状态码>`/`discord_network`，失败的消息不占号码；图片/文件/贴纸投递在媒体阶段前返回 `unsupported` |
| `discord/send-delivery.test.ts` | Discord 投递契约：主机回执与出站记录保留 Discord 报的毫秒（同一秒内回复不排在父消息之前）；一次投递只接受一个部分（多部分/零部分在发请求前被拒）；请求发出前的中止是已知拒绝、请求在途时中止才是结果未知；REST 成功应答读不懂按结果未知处理且不占号码；首次被接受就结束 typing，即使号码记录失败 |
| `discord/send-activity.test.ts` | Discord typing：每频道一轮、模型要求的一轮可接管运行时一轮且发送后不被清掉、停止即清；没有连接的宿主拒绝投递且 typing 什么也不做 |
| `prompts/host-variants.test.ts` | 共享提示按宿主的措辞：Telegram 与 Playground 读到的是未经任何替换的同一份字符串，Telegram 会话的 system prompt 由未动过的几层按原顺序拼成；Discord 的每一处替换在共享文本里恰好出现一次（文本改动后替换失配会报错而不是悄悄失效）；Discord 读到 `untrusted_discord_history`、无 Telegram/房间/spoiler 字样、成员 token 写作 `uid:<id>`，规则本身仍是共享的那一套，产品知识索引原样保留并附 Discord 说明；Discord 会话实际发给模型的 system prompt 即这几层；System Skill 的 `SKILL.md` 同理：Telegram 与 Playground 拿到的是同一个资源对象，Discord 只改 `alarms` 里点名的那句（`Telegram user` 换成 `Discord user`），其余逐字节相同；Discord 对「被折叠的内容」的规则按 `||…||` 改写、机器人规则指向消息头的 `bot` 记号而不是用户名结尾，Telegram 的两条原样 |
| `prompts/host-skills.test.ts` | 系统 Skill 按宿主的措辞：Discord 对 Skill 的每一处替换在随发布的文档里恰好出现一次（`alarms`、`image-generation`、`image-inspection`）；Telegram 与 Playground 读到原样的文档与索引（同一对象）；Discord 读到的生图 Skill 里回放报的是频道消息号、图片「原样上传，过大才先缩成更小的副本」、文件超 20 MiB 或合计约 25 MiB 在发出前被拒、文件发送是附件，识图 Skill 是 Discord 图片附件且没有贴纸能力，索引里的一行描述与文档一致，真实 Discord 调用的 system prompt 带着改写后的索引行 |
| `discord/snapshot.test.ts` | Discord 快照与渲染：带点的用户名（`john.doe`）进消息头并能被转录读回，Telegram 的用户名规则不变，Discord 用户名谓词只认 2–32 位小写字母/数字/下划线/点；前一批与 Bot 自己的消息作为下一批的历史（`[2 … you re:1 uid:<bot> …]`）、可见发送者与调用者按 Discord 用户 ID；Discord 的 Bucket 窗口/上限/延长只读 `discord.*` 且不动 Telegram 的批次，缺 Telegram 段也照常开桶 |
| `discord/wiring.test.ts` | Discord 接入进程：Discord 的 Bot 身份每次读在线实例（无实例时是占位身份，换 token 即改名；停用/配置错误时注册表仍留着最后的账号供面板显示，但运行时不再以它发言）；运行时按会话所在宿主取 Bot 账号、记录时才读（中途改名也记新名）；Discord 的源码不出现任何追赶入口、追赶入口的调用方只有 Telegram 边缘与调度器转发、运行中的 Discord 连接不留追赶 Bucket 或标记 |
| `discord/at-only.test.ts` | Discord `at_only` 端到端（Gateway 事件→入库→Bucket）：只有 @Bot 开桶且新桶 0/0/0 秒、立即到期、不留注意力窗口；其余消息只入库；不带 ping 的回复不开桶、带 ping 的回复开桶；`@everyone`、纯文本 `@bot` 与他人提及都不算；被忽略成员 @Bot 放行而普通消息仍丢弃；Chat 级 `at_only: false` 覆盖段默认、未设的 Chat 继承；追赶路径对 `mention` 规则只把 @Bot 的积压排成新消息、其余作 history |
| `discord/commands-{answer,access,list,channel}.test.ts`（共享 `command-fixtures.ts`、`interaction-fakes.ts`） | Discord slash command 端到端（`INTERACTION_CREATE`→命令边缘→`BotCommandService`→interaction 回调）：公开命令发无 flag 的 deferred 回调再编辑结果、仅调用者可见的命令带 ephemeral flag、每个命令的可见范围逐项对得上目录标记；管理员 ID 按精确字符串比较（相差 1 的 2^53 以上 ID）；非管理员、未配置频道、DM、被忽略成员的拒绝都是单条 ephemeral 回复、不 defer 不编辑、命令不执行、不为被拒的频道建 Chat；被忽略成员只能用 passthrough 命令且 `/help` 只列它们；`/help` 不列 `/ask` 与 `/allowlist` 且 `whoami` 是 Discord 文案；注册的命令列表 = 目录的 Discord 条目（仅服务器、`model`/`effort` 带一个可选字符串选项、管理命令带「（仅管理员）」）、注册失败不拖垮连接、换 token 重新注册；直接派发 `allowlist` 在 Discord 被目录挡下且配置文件不变；`/cut_topic` 的截断点是频道已分配的最大号码、之后的消息不被切；重复投递的 interaction（40060）不再执行；命令抛错向调用者私下回通用失败文案（删除公开应答后发 ephemeral 新消息）；超长回复截到 2000；`/status` 读 Discord 自己的 Context 与账本、数值相同的 Telegram 行不串用、显示 `参与模式：仅 @Bot 唤起`；`/ignoreme`/`/unignoreme` 经真实 reloader 往返字符串 ID 并即刻热生效；每条命令回复都经假 REST 的 `allowed_mentions` 锁校验 |
| `discord/commands-private.test.ts` | 应答之后的命令行为：公开命令在 ACK 后被二次准入拒绝（频道被移出白名单、管理员权限被撤销、成员选择忽略）时删掉公开应答并私下回复、命令不执行、不建 Chat 行；仅调用者可见的命令就地编辑；命令服务自己报的拒绝同样私下回复；删除公开应答失败时不发会落进频道的文字；慢命令不拖后续 interaction 的 ACK、同一频道的命令按 ACK 顺序一个接一个；连接结束后才轮到的命令不启动、关停等待正在运行的命令；线程频道类型先于白名单被拒；频道取自 `channel.id`、顶层 `channel_id` 只是后备；ACK 失败或 40060 不建 Chat/guild/群记忆行；`member.user` 为空回「无法识别发送者」、选项名必须恰是 `value`；调度器在最终编辑之前就被唤醒（失败时也是）；日志只留状态码与 Discord 错误码、不含地址/token/正文；同一实例的新 READY（非 RESUMED）重新注册命令；命令回复的 mention 锁恰是 `{ parse: [] }`；DM 形状的 interaction 被当作非服务器频道拒绝 |
| `discord/command-config.test.ts` | 命令的配置写入按宿主：`/ignoreme`/`/unignoreme` 把超过 2^53 的成员 ID 以字符串写进该频道的 `discord.chats[…].ignored_user_ids`（顺序保留、不碰别的频道与整个 Telegram 段、重复命令不改文件）；`/model`、`/effort`（含 `default`）写该频道的 provider/model/thinking_level 并热生效，应用报告的路径是 `discord.chats[…]`；Telegram 的写入仍是数字 ID 且不碰 Discord 段；运行中配置没有的频道被拒且不写文件；写入层自己拒绝超出 Snowflake 范围的用户 ID 而接受 Telegram 上限以上的合法 ID；Discord 上命令带出文件里其它待应用修改时只报个数、不报路径，配置写入失败时回通用私密文案、详情进运维日志，Telegram 的详细文案不变 |
| `discord/media-download.test.ts` | Discord 图片输入：附件入库为 `<频道>:<消息>:<附件>` 坐标与 `discord:<附件>` 唯一 ID、已存行里没有带签名的 CDN 地址，读取时重新取消息拿新 URL；入库时的旧 URL 过期、CDN 签名全部失效后仍可再读；下载只走 `https` 的 Discord CDN 域名（别的域名、明文 http、相似域名、带凭据、带端口、不是 URL 都在请求前被拒），重定向不被跟随（第二跳从不被请求），Bot token 不发往 CDN；畸形 file id（含 Telegram file id）在问 Discord 之前被拒；消息已删或附件已被移走、声明超过 20 MB、流式超限（无 content-length）都失败且不留半截文件；无连接时拒绝；`MediaTooLargeError` 的措辞按行所属宿主，Telegram 与房间仍是 `Telegram media exceeds 20 MB`；消息已删或附件被移走抛出专门的 `MediaUnavailableError`（其余失败不是）；头像超过自己的上限时报的是那个上限；下载中途取消停止并不留文件 |
| `discord/send-media.test.ts` | Discord 发送图片与文件（真实 `send`/`send_reply` + 真实宿主，只替换 REST）：单图一条消息、说明文字放 `content`、一个号码与映射行、`host_sends`/`tool_calls` 落库、回复引用与锁死的 `allowed_mentions`，Bot 自己的图记成与入站同形的 `<频道>:<消息>:<附件>` 行并带 Discord 回报的类型与尺寸；相册是一条消息带多个附件且只占一个号码；文件发送是一条带文档的消息且不记图片行；入站与出站交错时号码连续；超过 20 MiB 的文件原图（`kind:file`，原图永不压缩）或超过 10 个附件在请求前被拒（claim 之前，审计 `discord_upload_too_large`/`discord_too_many_attachments`，只有 `tool_calls` 错误行：无 `host_sends` 行、`sends_used` 为 0、不占号），恰好 20 MiB 与 10 个放行；会话图片作为文件发回时带回发送者起的附件名（Telegram 的命名不变）；413 是该请求的拒绝而非未知结果；文本+生成图+会话图片的 `send_reply` 三部分按序全部发出 |
| `discord/send-media-limits.test.ts`（共享 `send-media-fixtures.ts`） | Discord 上传的整请求上限与部分可读的回报：几个各自不超 20 MiB 的文件（`kind:file`；`kind:image` 会被压缩，见 `send-media-fit`）合起来超过 25 MiB（含 JSON 与 multipart 外壳的保守余量）在 claim 之前以 `discord_request_too_large` 被拒（只有 `tool_calls` 错误行、无 `host_sends` 行、`sends_used` 为 0）、不占号，刚好放行与刚好越界；`send_reply` 在发出第一部分之前就按同一套宿主校验（单文件、整请求、附件数）检查每一部分——后面一部分会被拒则前面文字也不发（审计只有 `send_reply` 的 error 行），校验的是图片账本过滤之后真正要发的那几张；Discord 回报里读不懂的第一个附件保留空位，不把后面的附件当成第一份上传，消息照样记号、不记图片行 |
| `discord/send-media-fit.test.ts` | Discord 的图片压缩（真实 `send`/`send_reply` + 真实宿主，只替换 REST；大图用噪声 PNG 现场生成）：超过 20 MiB 的单图以 `.jpg`/`image/jpeg` 上传且落在额度内，自己的图记录也是 JPEG，`host_sends.request_json.compressed` 同时留着原图与投递副本的字节、格式与宽高；原图合计超过 25 MiB 请求的相册压成一条请求、合计含信封不超限、仍只占一个号码；预算内的图字节与文件名原样；带真实透明度的超大图变成保留 alpha 的 WebP；`kind:file` 超 20 MiB 仍以 `discord_upload_too_large` 拒绝（claim 之前：只有 `tool_calls` 错误行，没有 `host_sends` 行，`sends_used` 为 0、不占号）；超过 10 个附件的相册同样在 claim 之前以 `discord_too_many_attachments` 拒绝；Discord 上照片与文件共用字节限额，所以一张超 20 MiB 且解不开的图以 `photo_unreadable` 拒绝时，模型看到的文案是「原图也超出 Discord 文件限额」而不是 `kind:file`；`send_reply` 的预检校验压缩后的相册，压缩后放得下的回复整组发出 |
| `discord/sdk-media.test.ts` | 真实 REST 客户端对本地回环服务的媒体半边：上传是一条 multipart POST（`payload_json` 带锁死的提及与回复引用、每个文件各占 `files[n]` 且名字与类型不变，纯文件消息没有 `content` 字段）、回报里读不懂的附件逐条丢弃；按 id 读回消息只留格式正确的附件；成员读取按 guild 与用户 ID（超过 2^53 不失真），404 是答案（`null`）而 403/畸形是失败；回报里读不懂的附件保留位置（空位）、`attachments` 不是列表也不让已接受的消息变成读不懂；附件 ID 是线上的十进制 Snowflake（含超过有符号 64 位的 20 位数）、REST 与 Gateway 同一个范围；404 的消息读回是 `null`（已删），成员读取只有 10007 是「不在服务器里」的答案，未知服务器（10004）仍是失败 |
| `discord/own-image.test.ts` | Bot 自己发出的图片之后可读：记录行用与入站相同的坐标，`prepareInputImage`/`readOriginalFile` 经同一个 Discord 下载器重新取消息并取新 URL；第二次调用里模型经 `execute.call` 用 `img_` 引用 `read_image` Bot 自己的图（Faux 视觉），审计有 `execute`/`read_image` 行、`media_analyses` 与 `vision_chat` 模型调用，花费记在 Discord 账本的频道下 |
| `discord/plugin-alarm.test.ts`（共享 `plugin-fixtures.ts`） | 内置插件按真实挂载接在 Discord 主链路上：模型经 `execute` 创建的 Alarm 落库（Snowflake 无损、`delivery_json` 带提及目标）、到期由真实 Scheduler 开 Invocation 并以 `<@id>` 前缀 + 只点名一人的 `allowed_mentions` 投递、回执被该 Invocation 认领；目标不在可见发送者里时以 `alarm_target_not_authorized` 拒绝且不建任务；`deliveryBlockReason` 对已配置频道放行、频道移出配置后为 `chat_removed` |
| `discord/plugin-dictionary.test.ts` | 模型在 Discord 频道里 `add_dictionary_entry` 写入 `host_kind = discord` 与频道 Snowflake（工具审计为副作用成功）；命中词条的批次得到 `<untrusted_dictionary>` 注入，另一宿主同号 Chat 的词条不进上下文 |
| `discord/plugin-image.test.ts` | 图片插件按真实挂载接在 Discord 上：有图片桥且对该会话开启时 `list_image_models` 经 `execute` 成功并落审计，没有桥或已关闭时插件什么都不贡献（`unknown_capability`）；夹具现在把图片桥与 secret 存储交给插件 |
| `discord/alarm-bots.test.ts` | 应用账号与 webhook 不是 Alarm 能指名的人：它们的消息仍在消息头里（带 `bot` 记号），但不进可见发送者，Alarm 指向它们的 `target_user_id` 被 `alarm_target_not_authorized` 拒绝、不落任务；重启后从消息头读回可见发送者时同样不含它们（Telegram 不变） |
| `discord/group-memory.test.ts`（共享 `memory-fixtures.ts`） | Discord 上的群聊记忆：`read_group_messages` 在频道连续序号上读闭区间；`search_member_messages` 以 `uid:<Snowflake>` 找到成员、找不到另一宿主同号的发送者、超过 int64 的 token 被拒、被忽略成员按字符串 ID 拒绝；开关打开的频道经真实 `SleepingService` 整理一整天，模型看到频道自己的序号与 `uid:` 成员 token、系统指令说的是 Discord，事件 `2-4` 随 lane、run 审计与模型调用一并落库，再被 `search_group_memory` 与 `read_group_messages` 读回；工具描述按宿主措辞；整理提示与 `search_group_memory` 的描述把 Discord 的 id 说成「频道消息号（每条消息头最前面的数字，不是 uid）」，Telegram 的措辞逐字不变（`group-memory/host-wording.test.ts`） |
| `discord/memo-pad.test.ts` | Discord Chat 的 Memo Pad：已配置频道的写入按内部 Chat id 落库并读回，不被判成「Chat 已移除」；频道移出配置后写入以 `chat_removed` 拒绝且不落库 |
| `discord/memory-fixtures.test.ts` | 记忆测试夹具选的是 Discord 的 Chat 与它自己的会话：库里先有同一个原生编号的 Telegram Chat 与带话题的会话时，夹具按（宿主，原生 Chat id）和 Chat 内的会话选，而不是取第一行 |
| `discord/profiles.test.ts` | Discord `read_member_profile`（真实工具与运行时，只替换 REST 与 CDN）：`uid:<Snowflake>` 按 guild 成员接口读昵称/用户名/是否 Bot/加入时间，bio/title/standing/语言为 null，guild 来自状态表，头像优先用服务器头像再退到账号头像且受 10 MB 限制；在本频道没出现过的成员（含只在另一个频道出现的）在问 Discord 之前被拒；非法 token（前导零、越界、非数字、房间 token、空串）与他宿主的会话都不指向任何人；已离开 guild 的成员退回频道里存的名字；无连接时是 `profile_unavailable`；回退（成员已离开或查询失败）给的是账号级名字（全局显示名，否则用户名），不用共享发送者行里别的服务器的昵称 |
| `discord/direct-images.test.ts` | 直接附在批次上的图片：一张已消失（消息删除或附件移除）的图只让模型少一张，文本和其余图片都在，缺的那张在自己的位置上用一段文字标注、`figure_N` 不错位，调用返回 `completed` 而非 `invocation_error`；其余失败（Discord 不可达）仍使加载失败 |
| `discord/bot-marker.test.ts` | Discord 自己对 Bot 的分类进入快照头：`author.bot` 与 webhook 的消息头带 `bot` 记号（快照 `sender.is_bot` 由运行时写入），用户名恰好以 bot 结尾的真人没有；没有 Bot 时快照与消息头同以往一致；Discord 规则改写成「消息头标了 bot」而不是用户名 |
| `discord/fakes.test.ts` | Discord 测试替身自己的合同：CDN 替身按 `Request` 继承并由 `init` 覆盖重定向模式与头，`manual` 交回 3xx、跟随有上限，取消在开始前与流式传输中都生效；REST 替身对每条接受的消息（含文本）都可读回，附件地址按下载器真实请求的形式（文件名当路径段编码）并支持逐附件覆盖，开始前已取消的调用被拒且不入记录；`openChain` 的 `core` 选项只收它能一致支持的字段、`systemResources` 覆盖生效 |
| `test/discord/*-fixtures.ts`、`chain-*.ts`、`rest-fakes.ts`、`interaction-fakes.ts`、`media-fakes.ts`，`test/fixtures/discord-config.ts`、`discord-seed.ts` | Discord 测试的共享替身与夹具（不是测试文件）：假 Gateway 与假 REST（对任何缺 `allowed_mentions` 锁的请求抛错）、假 CDN、interaction 夹具、真实组件的主链路 `chain-*`、只含 Discord 的配置夹具（`testDiscordConfigJsonc`/`withDiscordSection`，Snowflake 取 2^53 以上的值）与手写的 Discord 行夹具。新增 Discord 测试复用它们，不再另造替身 |
| `scheduler/catch-up-scope.test.ts` | 追赶只扫调用方 Host 且仅 `intake: 'bucket'` 的 Host 执行；release Host 完不成启动排空（状态标记存活）、运行时 pass 不碰共享睡眠状态 |
| `playground/*.test.ts` | Playground 虚拟房间：上下文投影用房间 token 而非 Telegram uid、reply ref 不透明、超预算批次在登记引用前拒绝、Memo 列表守 10% 预算、不提供 Sticker 目录；入库 hold/release（请求 key 只收一次、revision 不符或竞争 release 拒绝、重试快照、只有房间人类成员可提交、不接受他房间资产、retention 可见地过期）；虚拟投递（房间身份、reply 序号、跨房间目标/房间无法显示的媒体/超长文本/非房间会话拒绝、同一投递 key 不重复发布）；媒体按真实字节校验并只在本地读取、去重与 sweep 保护；生图开关同时切换 Skill 索引、注册表与付费提交；Scheduler 对 release 只启动一次且重启后恢复、不读写全局睡眠；Host 特征表与插件按 Host 隔离；Telegram 停用时 `serve` 只运行面板与房间，面板与 Telegram 都没有时拒绝启动 |
| `playground/image-photo-budget.test.ts` | 房间的图片预算就是它自己图片库的限额（真实图片服务与 bridge、真实 `send`、真实房间 host 与资产库，只替换图片供应方）：超过 10 MiB 的生成图以更小的 JPEG 副本存进房间（审计 `compressed` 记着两个版本、生成档案里的原图字节不变），字节很小但超过 4000 万像素的图按面积缩到限额内且比例不变，预算内的图（含半透明 PNG）在房间里字节一致且审计没有 `compressed` |
| `admin/playground*.test.ts` | Playground 房间 API：房间的 Invocation 审计按房间自身身份对 Session 与 API key 作答，路径里每个嵌套 id 都必须属于该房间，非规范十进制 id 拒绝，比端点更深的路由 404 且不执行，read key 可列房间但创建被写权限拒绝；按请求 key 创建房间与身份、接收消息，复用 key 但内容不同被拒，房间创建重放与详情报告真实计数，字符数到上限的消息不论编码大小都接受，成员名都到上限的房间仍能创建，房间列表带每个标题且详情计入持有的输入（`rooms`）；每个 key 只 release 一次、过期边界拒绝，准备与发送 Release 之间的 Bot 输出不移动边界，attempt key 指一次 release 的一次重试，release key 只重放它释放的 revision（`releases`）；上传图片并提供字节、拒绝存储拒绝的内容，带 revision 切换图片开关并保留归属，房间数据混入不破坏 Telegram 范围的列表，时间线每条消息只带自己的图片，retention 移除图片后图片消息仍可按 key 重放（`media`）；时间线把输入链接到它的 Release、Bot 输出链接到它的运行，Invocation 读取只列该运行，Release 详情计入它封存的全部输入（`inspector`） |
| `sleep.test.ts` | 5% 阈值边界与 `zzz` 可见性、跨轮次工具注册表、睡眠状态只随注入批次下发而不进入 system prompt、睡眠跳过 due/queued 会话、跨进程持久化、UTC 预算重置唤醒、并发 `zzz` 幂等 |
| `context/store*.test.ts` | 淘汰行不会因为陈旧 header 的低 `head_seq` 复活、`AgentMessage` 编解码往返与过滤、保留段结构守卫、canonical history 追加与 checkpoint/send 计数、system prompt 变化触发重建、模型预算缩小且 transcript 超预算时重建而放得下时保留、升级前无预算行只采纳预算、`generation` 拒绝重建/清空后旧 header 的 append/advanceHead/clear、`advanceHead` 淘汰行并回收其引用、整段清空、capability 引用按 Context 隔离与 TTL、媒体引用被工具重新签发时保持 token 但把 `source_seq`/`expires_at` 前移，所以旧批次被回收后仍可解析；Memo 状态写入失败时 checkpoint 与活 header 原子回滚、不提前推进，并在同一 seq 重试（`store-conversation`） |
| `context/gc.test.ts` | 丢弃式 GC 计划：send 数未超上限且无 token 压力时不动、滑到仍保留 `retained_sends_target` 次 send 的最新 checkpoint、没有可用 checkpoint 时不裁剪、Tool 多 send 少时退回 token 判据、token 压力下按 send 数选出的候选超预算时改用 token 判据、保留段会以 `toolResult` 开头时放弃 |
| `context/token-estimate.test.ts` | 文本 Token 估算：ASCII 每 4 字符 1 Token 向上取整、每个非 ASCII 字符 1 Token、代理对算一个字符而孤立代理仍计数；CJK 工具注册表超过窗口 10% 被拒；canonical Context 中 CJK 批次按约每字符 1 Token 落盘，超过硬 Token 比例的 CJK 历史被回收 |
| `context/hot-inject*.test.ts` | 空闲等待期间到期的 Bucket 注入同一 Invocation（`invocation_buckets` 两行、一次运行两次模型调用）、`/pause` 立即打断空闲等待、`idle_grace_seconds = 0` 退回一 Bucket 一 Invocation 但 transcript 仍连续、同 Chat 另一个 Topic 不 attach、attach 未注入的 Bucket 重新排队（且不会被下一次运行重复注入）、已 closing 的运行不再接收 attach、睡眠期间到期的 Bucket 跳过而不 attach、GC 缓解 token 压力后不进入收尾、steer 的批次落库失败时重新排队、抛异常的运行驱逐 Agent 缓存、输入估算不随模型调用次数增长、复用缓存的运行里每一批注入各自锚定自己的行（`context_injected.seq` 递增，`context_refs.source_seq` 等于承载该批的 user 行）、保留窗口首行不是 `user` 时播种前先对齐到 turn 边界或整段丢弃；多个 queued batch 各自提交 Memo refresh 状态，后续无变化/刷新/失败重排不覆盖前一批状态，重开 Context 后状态可恢复（`hot-inject-memo-state`） |
| `context/send-tool*.test.ts` | Context 可见性、Reply capability、滑动窗口内的 `send` 速率限制与 `send_rate_limited` 审计、未知网络结果不重试、abort/过期不发送、429 等待后命中屏障不重试但允许稍后重新回复、已接受的发送在落库失败时仍为成功 |
| `context/send.test.ts` | Invocation 上下文：取 20 条先前的 Telegram 消息并与当前 Bucket 分开，消息渲染为紧凑头且内容无法伪造回读头，agent 模板按生效模型渲染而记忆不参与模板 |
| `send/empty-text-fallback.test.ts` | `send_empty_text_fallback_*`（旧开关）开启时无 `text` 的文本发送按纯文本发出兜底（丢弃 `parse_mode`、保留 Reply 目标）、结果追加说明、`tool_calls.arguments_json` 记录实际文本、连续两次发出同一条兜底以 `send_duplicate` 拒绝、`send_reply` 逐条补全并按 part 说明 |
| `send/empty-text-strategy.test.ts` | `silent_success` 下空 `send` 返回成功且不调用 Telegram/不写 `host_sends`/不计 `sends_used`，审计为 `success` + `side_effect = 0` 并保留原始参数；`send_reply` 跳过缺文本的 part、其余照常发送并把 Reply 目标落到第一条实际发出的 part；全部 part 缺文本时整组成功且零发送，并只上报一次静默；有 part 真正发出时整次调用不计静默；预检拒绝沿用原调用的 part 序号；静默 part 之后中途失败时报错只列出真正发出的 part；Sticker/图片/`resend` 等形状错误仍拒绝；带文本发送照常发出 |
| `send/reply.test.ts` | `send_reply` 按序发布每一条且只有第一条带 Reply、整组超出 send 限流时预先拒绝、send 屏障只拦第一条、后续某条失败时保留已发部分并停止、reply-once 策略下第一条消耗 Reply 目标 |
| `send/input.test.ts` | 只带 Reply 目标的 `send` 被拒并说明文字应放在哪里，修正后的 `send` 正常发出 |
| `send/photo-fit.test.ts` | Telegram 的图片压缩与文件上限（真实 `send`/`send_reply` + 真实宿主，传输层是记录字节的替身）：超过 10 MB 的生成图作为 JPEG（扩展名 `.jpg`）落在 10 MB 内、审计 `compressed` 对得上原图与副本、资料库原图字节不变，之后同一 generation 的 `kind:file` 仍发原图；预算内的图逐字节一致且审计没有 `compressed`；相册逐张压缩、已合规的那张原样；小文件但宽高之和超过 10000 的图被缩到合规且比例不变；带透明度的大图铺白底（透明区读出来是白色）；长宽比超过 20 的图在请求前以 `photo_aspect_ratio_unsupported` 拒绝、解码像素超限的以 `photo_pixels_too_large` 拒绝（只有 `tool_calls` 错误行，不写 `host_sends`、不调用 Telegram）；`send_reply` 的后一部分图在发第一部分前就被压缩或拒绝；`kind:file` 超过 50 MB 在 claim 之前以 `telegram_upload_too_large` 拒绝（只有 `tool_calls` 错误行：没有 `host_sends` 行、`sends_used` 不变、无消息号，错误文本建议 `kind:image`），恰好 50 MB 放行，`send_reply` 预检同样拦住；不可解码的图以 `photo_unreadable` 拒绝；夹具在 `photo-fit-fixtures.ts` |
| `send/photo-delivery.test.ts` | Telegram 图片投递的边界（真实 `send`/`send_reply` + 真实宿主）：拒绝文案只在原图放得进文件限额时建议 `kind:file`，原图连 50 MB 都超时说「原图也超出文件限额」且不出现 `kind:file`；取消发生在拟合期间时 `send` 报 `aborted`、不 claim（无 `host_sends` 行、`sends_used` 不变、备忘清空），`send_reply` 在部分之间停下（只有一条 `aborted` 的 `send_reply` 错误行）；备忘生命周期——claim 成功后、`send_reply` 结束后、终局拒绝后都为 0，被屏障拦下的发送留着拟合给重试用、重试 claim 后清空，备忘总量不超过 256 MiB 且先忘最老的；懒读取——重放已交付的 generation 一个文件都不读、后来多出的输出只读自己、`send_reply` 的预检与投递共读一次、`kind:file` 的原图只读一次、文件读不出来时以 `image_generation_unavailable` 失败而不是少发一张、别人的 generation 仍是 not authorized 且不开任何文件；没有照片预算的策略原样规划 |
| `send/{dedup,allow-multiple,barrier,outcomes,pending,persistence,scope}.test.ts` | 省略/关闭 `allow_reply_message_multiple_times` 时，同 Conversation/原消息 ID 跨文字、贴纸、图片只回复一次；开启后可多次回复但不绕过可见性/屏障/限流/图片交付去重及未知保护；运行中固定配置快照、下次 Invocation 切换工具描述与行为；默认并发 pending/未知结果拦截、崩溃遗留 pending 经重启恢复仍拦截、明确失败可重试、跨 Invocation/Context 重建/重启持久化、不同消息和 Conversation 隔离、拒绝不占发送额度或触发屏障、屏障审计失败不回滚已排队的 Bucket 挂载、未引用发送不受影响；Telegram 已接受而落库失败的 Reply 仍阻止重试、已完整交付的图片重放为 no-op 且不绕过去重、授权检查先于去重 |
| `duplicate-send-guard.test.ts` | 缺省/显式 `true` 开启、显式 `false` 关闭；同一 Invocation 内与已成功发送完全一致的文本与贴纸以 `send_duplicate` 拒绝且不调用 Telegram、不写 `host_sends`、不计 `sends_used`；忽略字段与省略 kind 不算不同；与上一条成功发送内容相同（重搜贴纸的新 ref 也算）而只改 Reply 目标或 `parse_mode` 也拒绝为 `send_duplicate` 并烧毁，中间隔了别的消息后则放行；Telegram 明确拒绝的发送可原样重试；`send_reply` 预检比对之前的发送与本组前面的条目（内容判重时 part 1 比上一条发送、后续 part 比前一条 part），命中整组不发，其各条也算本次已发；每次拒绝回调计数；关闭后描述不含守卫说明、重复照常发出 |
| `agent/runtime-duplicate-sends.test.ts` | 真实 Invocation：填了占位字段的 send 照常发出，失败后原样重复的 send 停止运行；模型重复已发出的消息只发布一次并停止运行；交替出现的重复被拒超过三次也停止运行；关闭重复发送守卫时重复消息照常再发 |
| `send/guard*.test.ts` | Reply 去重拒绝（`reply_already_sent`/`reply_delivery_unknown`）把该内容（kind + 文本或贴纸 file id，含留原始输入占位字段的归一化比对）在本次 Invocation 内烧毁；原样重发已发出的 Reply（`send_duplicate`，含 `send_reply` part 1）同样烧毁，`allow_reply_message_multiple_times` 开启时不烧；重搜贴纸得到的新 ref 仍命中烧毁：改换/省略 Reply 目标或改 `parse_mode` 重投以 `send_bypass` 拒绝、不调 Telegram、不占额度、拒绝回调计数；新内容不受影响；贴纸同规则；屏障拒绝不烧毁、放行后可原样发出；`send_reply` 预检命中烧毁整组不发、交付中途被拒的 part 内容同样烧毁；图片豁免；`send_duplicate_guard_enabled` 关闭时烧毁仍生效；烧毁跨 Invocation 失效而 Reply 去重持续 |
| `image/delivery*.test.ts` | 图片按 Conversation/generation/asset 去重、跨 Invocation/重启有效、已送成功 no-op 的审计/限流/屏障与 canonical send 计数、后续新增输出、显式重发与完成轮限制、并发 pending/未知结果保护、回执 `image_delivery` 三类互斥且未知优先、无法证明集合的旧发送整代保守拒绝、权限与过期引用；工具链先发送后注入回执的真实 Faux 回归及普通回执不受影响；`send kind:file`（`delivery-file`）：generation 原图以 document 组发出且不算图片交付、Bot 生成照片的 `img_` 反查回该次交付的原图（原图已清理时 `file_original_unavailable` 拒绝而不发压缩版）、其他图片原样读取并补扩展名、Sticker/未授权引用/来源歧义在副作用前拒绝、缺 `sendDocuments` 的 transport 以 `send_unsupported` 失败、grammY 单文件与 document 组映射、迁移 `049` 重建后行与索引不变 |
| `cut/topic*.test.ts` | `/cut_topic` 切点排除命令消息及更早历史、切点只前移、按 Chat 与 Forum Topic 隔离、非管理员拒绝、重建服务后仍生效、同时清空该 Conversation 的 Conversation Context、中断仍持有切点前 transcript 的运行 |
| `cut/rebuild-context.test.ts` | `/rebuild_context` 丢弃连续 Context 但保留聊天历史与 `/cut_topic` 切点、按 Forum Topic 隔离、中止运行中 Invocation（`context_rebuild`）并拒绝其迟到写入、非管理员拒绝、重复执行安全、无 Conversation/Context 时无副作用 |
| `config/context-window-reload.test.ts` | 热更新降低模型 `context_window` 后，下一次 Invocation 重建超预算的 Context、从持久化聊天记录恢复最近对话、不把旧 transcript 发给模型 |
| `agent/runtime.test.ts` / `agent/runtime-tool-limits.test.ts` | 新建 Agent 的 Tool 循环、工具定义根为 object Schema 与工具可见性审计（`tools_json`、`tool_registry_json`）、关闭 CoT 录制时丢弃 assistant thinking、关闭调试报文录制时公开消息快照与正常审计仍保留；`runtime-tool-limits` 覆盖每批注入的 turn 预算（没有每次 Invocation 的 Tool Call 上限，到点以 `turn_budget` 结束）、工具描述计入注册表上限与 `minimal` 工具 Schema 精简 |
| `agent/runtime-end-invocation.test.ts` | 缺省配置下 `end_invocation` 不出现在 `tools_json` 与 `tool_registry_json`；开启后真实 Scheduler 驱动的 Invocation 在调用它的那一轮结束（`completion_reason = end_invocation`、一次模型调用、同一回复里的 `send` 照常发出），`idle_grace_seconds > 0` 时该轮期间到达的批次不 attach 而开新 Invocation，新运行读到同一份 Context，`context_messages` 保留 `end_invocation` 的 toolResult |
| `agent/runtime-empty-text-strategy.test.ts` | `silent_success` 下真实 Invocation 连续三次空 `send` 以 `silent_send` 结束且 Telegram 零发送；中间成功发出一条消息后连续静默计数清零，运行正常结束 |
| `agent/runtime-multimodal-photos.test.ts` / `agent/runtime-photo-history.test.ts` | Telegram 照片直接交给多模态 Agent，Sticker 只经工具读取；历史照片对多模态 Agent 保留为 `img_` 引用、只附带新照片；text-only Agent 经 `read_image` 读取 Telegram 照片 |
| `agent/runtime-nudges.test.ts` | 模型起草私有回复时只提醒一次改用 `send` 且不再重复提醒，没有草稿文本就结束时不提醒；`send_reply` 按序发布各条并在 canonical history 中计为一次 send |
| `agent/runtime-payload-audit.test.ts` | 模型错误详情完整且脱敏地写入审计 |
| `conversation-runtime.test.ts` | 每次驱逐 pass 都重新读取 Agent 缓存上限 |
| `chat/model-runtime*.test.ts` | 按 Chat 解析模型覆盖（覆盖生效、缺省逐项继承全局、仅 `thinking_level` 覆盖时重绑缓存 Agent）、Topic 共用 Chat 设置、群迁移解析迁移前 Chat 配置且直接配置的新 ID 优先、跨 Provider 切换保留未变的 Context 与模型审计、queued→running 用当前快照而下一次 Invocation 才用新值、Chat 选用的 Agent 模型具备 image 能力时启用对应图片提示 |
| `skills.test.ts` / `skills/execute-guards.test.ts` | Skill 索引注入 system prompt、原语不经 execute、`execute` search/help/call、`{text, refs}` 封套驱动 `search_stickers → send` 贴纸链路、Memo 写能力经 execute 调用而读原语直接暴露、原语/未知能力拒绝的审计、半填的 action 在 dispatch 前拒绝并审计、已 abort 的运行不 dispatch 能力 |
| `system-resources.test.ts` | Skill manifest 校验与启动失败、插件 Skill 目录挂载与重名拒绝、`system:///` 绝对/相对 URI 解析、越界与非 Markdown 拒绝、32 KiB 截断、progressive disclosure fixture |
| `plugins.test.ts` | 插件 id 校验与重名拒绝；`contextInjectors` 名称校验与重名拒绝，ContextBuilder 按加载顺序在递减预算内运行注入器并放置注入块 |
| `models/request-audit.test.ts` | `request_json` 中 inline base64 图片被结构化摘要替换、其余请求数据保留、重复清洗幂等 |
| `runtime/config-snapshot.test.ts` | 每次运行使用自己的配置快照：缓存 Agent 重绑 thinking、send 上限按快照、system prompt 变化重建 Context、Prompt 文件的 HTML 注释不进入模型且纯注释改动不重建 Context、Scheduler 在 `queued → running` 交出当时的配置 |
| `providers.test.ts` | 模型注册表：选中模型与 thinking 组合去重枚举、builtin 只注册配置列出的模型、连接未变的 Provider 复用且不重解析 Secret、连接变化重建 |
| `models/metadata*.test.ts` | Provider `/models` 列举：按 API 规划端点、分页、过滤非语言模型、超 1 MiB 列表；元数据解析（`metadata-resolution`）：读取 OpenRouter 扩展字段并换算每 Token 价格、Gemini 取列表其余取 models.dev、模糊匹配或无来源匹配时只要求确认关键字段、null completion 上限与未列模态的目录要求确认而不取默认值、未匹配的 Provider 按各部署每字段最高价定价、builtin Provider id 映射到 models.dev 的 Provider id |
| `tool-schema.test.ts` | `tool_schema_keywords = minimal` 的 Schema 精简：保留调用形状、覆盖所有子 Schema、联合类型收敛、不修改入参且仍接受原参数 |
| `token-usage.test.ts` / `reconcile-daily-token-usage.test.ts` | 日预算 Token 计入缓存读写的口径与 Provider usage 归一化；对账脚本 dry run 不写库、apply 幂等重建含缓存的总量 |
| `admin/developer.test.ts` | 旧配置缺省关闭、显式开关与 JSONC 持久化/热应用、权限/Origin/revision/类型校验、应用失败后文件与运行态分离、`record_agent_thinking` 独立读写（缺省 `false`、单项更新保留另一项、至少一个字段）、`agentation` 缺省关闭/面板写入热应用/手改文件经 reload 生效/非布尔拒绝且 `GET /auth/session` 只对已登录会话报告 `agentation: true`、分批清除只置空调试报文且保留公开场景/审计/关联/统计、重复清除与并发写入 |
| `admin/api-keys.test.ts` | 一次性 `pwk_` 明文与 SHA-256 存储、Session-only 管理边界（TypeBox、Bearer 不能管理密钥）、撤销立即生效且保留元数据、malformed Origin 返回 400 而非 500 且 Origin 只守写 |
| `admin/api-keys-bearer.test.ts` | read key 覆盖全部只读面（如 invocations、models、overview、usage、contexts、messages、stickers、alarms、config view），写端点与付费端点一律 403；`read_write` 与 `read_paid` 各自独立授权（write 不能调用付费端点）；账号、密钥管理与未知路由 403；Authorization 存在时不回退 Cookie，有效 Session 也不能提升 key 的权限 |
| `admin/api-keys-replay.test.ts` | replay 端点只接受可编辑的 `global_prompt`/`group_prompt`（每层 prompt 65536 字符上限、`global_prompt` 不能为空、`system_prompt` 与多余字段拒绝、body 上限 1 MiB）、中止信号传给 engine、engine 错误映射与失败脱敏（日志不含 key、响应为固定错误）；切片 `before_send_id` 与临时 `provider`/`model`/`thinking_level` 见 `replay/http-slices.test.ts`、`replay/http-model-selection.test.ts` |
| `admin/mcp.test.ts` | Admin 反向 MCP Server（`/mcp`）：新版协议公布工具、权限与 Skills，key 模式更新与轮换改变生效权限，非法权限行鉴权失败并产生常驻告警，旧版 initialize 仍可用且共享工具目录，每个计费工具都要 confirm 且重放跟随调用方取消，通用 body 不能把只有带确认的清除工具才能删的字段置空，二进制下载字节精确且有界，超过字节上限的 MCP 封套在解析前拒绝，Skill 目录读取接受带尾斜杠的已发布 URI |
| `admin/inspection*.test.ts` | 配置与 prompt 检查视图是显式脱敏投影（key 与 Session 共用、不改配置、不调用模型）：config view 只回 Provider header 名称与 Chat 的 `group_prompt_configured`，Secret、路径与 prompt 正文不出现在响应；`allow_reply_message_multiple_times` 完整回显（省略时不出现、写入后原样返回）；`prompts/global\|group` 回 `scope`、`prompt` 与 `core_read_only`，`source=active\|file` 互不代替；Chat 迁移后 `chat_id` 与 `configured_chat_id` 可分辨；非法 source、重复参数、path 参数与越界或重复 chat/id 返回 400，未配置 chat 404，未鉴权 401，未知路由与写请求 403；invocation prompts 与 replay-preflight 经密钥脱敏且不发模型请求；媒体内容在鉴权后按 `variant` 读取，未知媒体 404、越界 id 400，original 字节保真并以 attachment + nosniff 提供 |
| `admin/invocation-media*.test.ts` | 快照授权媒体列表与字节读取：只列快照显式授权、属于同一 Conversation 且指向快照 revision 的媒体，不泄露 file ID、Telegram JSON 或 Telegram message ID，size 不能精确往返时为 null；快照不可解析或缺 ID 为 409 `snapshot_invalid`、未知为 404；original 透传白名单 MIME、preview 仅 photo/sticker 且走共享规范化管线；授权与超限检查先于下载；同一进程单飞（429 `media_busy`，元数据列表不占槽位）；20 MiB 上限映射 413，60 秒读取预算在下载或读回检查点映射 504，请求中止 499，上游失败 502；getFile 挂起时中止立即释放槽位（后续读取再次进入而非 429），超时后槽位与临时目录释放且可再次成功读取；退出时以 `rm` 有界重试清理目录，确定性 mock 验证瞬时失败吸收、持续失败返回 500 `media_cleanup_failed`（优先于成功/失败读取、不泄漏原始错误或路径）且单飞槽位释放；真实 Windows 文件锁下的重试不在该测试覆盖内；`invocation-media-discord.test.ts`：Discord 行经行所属宿主的下载器（Discord 的）读出原图与预览、不经 Telegram 下载器，没有该宿主下载器时是通用的 `media_download_failed`；`media.host_kind` 与其消息的 `host_kind` 不一致的行不可见（列表为空、读取 404、两个宿主的下载器都不会拿到它的 file id） |
| `admin/live-invocations*.test.ts` | Invocation 实时变更流（SSE）：只有 Cookie Session 能打开流，405/400/404 在建流前答复，响应是无缓冲事件流并带面板安全头，详情页渲染的每一行变化都改变指纹而其它变化不改变，列表流只报告新到达与在途行的变化，注释心跳保持空闲流且不发变化信号，撤销 Session 在下一次心跳结束流；服务器停止与客户端中止都结束流及其定时器，超出流预算以 503 拒绝，连接时指纹失败或消失不留定时器，Session 复查失败时结束流而不从定时器抛出，不排空的读端被切断而不是无限排队（`lifecycle`） |
| `invocations/cli*.test.ts` | `surowan-utils` 的 list/get/replay 请求形状与输出契约、`--api-key` 覆盖环境变量、切片 replay 缺少 `--confirm-paid` 时在参数解析阶段以 `confirm_paid_required`、退出码 2 拒绝，不读 prompt 或 stdin 且零 HTTP；通过本地校验后 replay 先走 preflight（不可用或带覆盖而预检不允许时不发 POST）、`--global-prompt`/`--group-prompt` 从文件或 stdin 读取并在发请求前拒绝空 global 与超长、`--search`/`--at`/`--from`/`--to`/`--before-send` 的本地形状校验与前导零规范化（空或超长 search、0/负数/越界 `--before-send` 以退出码 2 拒绝且不发请求）、replay 失败仍保留 stdout 文档、退出码、重定向/超时/超大响应拒绝、stdin 无 EOF（部分输入）超时后非零退出且无 HTTP 请求、参数与端点校验、任何输出（含服务端回显与 JSON 转义形式）都不泄露 key |
| `cli/inspection*.test.ts` | `config show`（默认 `source=active`、`--source file`、`--json`）、`prompt get global\|group`（含 `--chat`）、`models list`（`GET /api/models` 无查询参数；只接受 `source: active`、generation 与每项模型字段形状合法，畸形目录返回 `invalid_response`、空目录合法、回显 key 被脱敏）与 `invocation prompts\|preflight` 的请求路径、查询与输出校验（config/prompt 响应形状不符或 scope 不匹配返回 `invalid_response`）；切片 replay 缺少 `--confirm-paid` 时零 HTTP 拒绝，未切片 replay 不要求该 flag；通过本地校验后 `invocation replay` 先探 preflight：不可用按 reason 非零退出且不发 POST，带覆盖而预检不允许同样不 POST，无覆盖仍发空 body；`--before-send` 在预检查询与 POST body 中保持同一选择（切片重放不受 `prompt_overrides_available` 限制，同时带 prompt 覆盖仍被守卫）；临时模型/thinking 选择（`--provider`/`--model`/`--thinking-level`）在预检查询与 POST body 中保持同一选择、不是 prompt 覆盖（`prompt_overrides_available=false` 仍可带模型选择重放）、选中模型预检失败（`replay_model_unavailable`）时不 POST、本地不成对/空值/超长/控制字符与非法 thinking 级别以 `invalid_model_override`/`invalid_thinking_level` 退出码 2 拒绝，`models list` 不接受 `--source`/模型 flags/`--confirm-paid`（`unexpected_option`）；`invocation list` 原样转发 `--search`/`--model`/`--at`/`--from`/`--to` 并透传 `matched_messages`，`--model` 本地只做 1–256 字符/无控制字符校验（空值 `invalid_model`），无过滤保持旧人类格式，两端都不带 offset 的时间范围不在本地猜顺序；新端点回显 key 时 stdout 脱敏且 JSON 不破坏；未知或错位子命令/参数在发请求前以退出码 2 拒绝，`--help` 列出新命令（含 `models list`、`--provider`/`--model`/`--thinking-level`）且不出现 `--system-prompt` |
| `cli/media*.test.ts` | `invocation media` 顺序下载到一次性目录并写与 stdout 一致的 manifest（sha256、bytes、绝对路径；文件名由 id 与 MIME 推导并忽略远端名，未知字段不复制）；前导零 id 规范化；原始字节含测试 key 时不做文本脱敏且 sha256 对应落盘内容，manifest 仍脱敏；variant 不支持时该条目记为 `variant_not_available` 后整体失败；33 条与声明总量超限在下载前拒绝、单文件与流式超限不留下半文件且清理目录、累计 100 MiB 预算耗尽时中止当前条目并保留部分 manifest；重定向、停滞与未确认 variant 记为条目失败；成功文件与脱敏 manifest 在部分失败时保留 |
| `invocations/search*.test.ts` | 公开消息搜索：关键词只命中冻结 `section=new` 快照与成功 Bot 发送的 text/caption（私有文本与失败发送不可见）、caption 匹配与预览、`%`/`_` 字面化、`at` 按 Chat 时区解析的精度窗口（主机时区不参与）、`from` 含端点与 `to` 不含端点（含小数边界）、关键词与时间必须命中同一条消息、bot 时间优先出站消息 `telegram_date` 并回退发送时间、快照冻结不随后续编辑、最新 5 条从新到旧且同时间按精确 ID 稳定排序、预览截断 2000 字符、分页/chat/state 与搜索取交集、DST 不存在/重复时间拒绝、参数级错误码、全表无写入 |
| `invocations/model-filter.test.ts` | Invocation 模型过滤：只按 `role = 'agent'` 的 `model_calls.model` 精确匹配并区分大小写（视觉与辅助调用不算），可与 `chat`/`state` 取交集；空值与 `null` 等同不过滤，超长或控制字符值以 `invalid_model` 拒绝 |
| `invocations/resume.test.ts` | Invocation 续跑：沿用 canonical Context 且不重复注入失败批次，从未进入 Context 的批次按冻结快照重跑且不带续跑行；只有 Telegram Chat 中最新且 Chat 仍可运行的终态失败可续跑；只有同时具备 write 与 paid 授权、来自面板 Origin 的凭据可续跑；可信续跑行不回显 runtime 未写入的原因码；仍在另一批次收集中的消息留给该批次而不作为历史快照；retention 在续跑等待期间保留该运行 |
| `cli/panel/{auth,writes,pages,specs}.test.ts` | 真实 `AdminServer` + 真实 CLI 子进程，凭据是保存的 `{endpoint,apiKey}`：账号、Session、passkey 与 API key 管理命令不存在（`unknown_command`），用户名/密码登录以 `invalid_arguments` 拒绝；面板命令按 API key 模式放行（read key 可读、写命令 `forbidden`，`read_write` 可写）；写入命令自动读取配置 revision 并把字段落到 `config.jsonc`、写请求带上所指 Chat 的 query、破坏性/计费命令缺少 `--yes` 时在发请求前以 `confirmation_required` 拒绝、`--dry-run` 只打印请求、`commands` 列表的 `revision` 标记、未知面板命令与不安全的 set 键在请求前拒绝、恢复群 Prompt 版本时自行找出 Chat 与哈希；Playground 建房/发消息与按十六进制 id 下载房间资产、Memo 增改删与字典导出走文本响应、spec 表转发的每个 query 参数都已声明为 CLI 选项 |
| `cli/credentials.test.ts` | 凭据文件固定路径（忽略 XDG，Windows 同样在 `~/.config/surowan-utils/`）与仅含 `{endpoint,apiKey}` 的结构、端点规范化与不安全 endpoint 拒绝、POSIX `0700`/`0600`（更窄亦可）与符号链接/不安全权限拒绝、序列化超出 16384 字节时不创建目录或改写旧凭据、写入失败不覆盖旧凭据且读写错误不泄露文件内容、解析顺序（明确参数 > 环境变量 > 保存文件）、显式 endpoint 不与文件 key 混用（不同 endpoint 且未显式给 key 报 `missing_credential`）、明确成对来源齐全时不读文件、参数与环境变量不写回文件 |
| `cli/{login,login-doctor,login-key-input,login-redaction}.test.ts` | 非交互 `--endpoint`+`--api-key` 或环境变量、`--api-key-stdin` 读取单行 key（去掉尾部 CRLF；空输入、多行或超过 4098 字节拒绝）、未结束的 key 输入超时后不保存也不发 HTTP、空的显式值不回退、任意短 key 的脱敏不破坏 JSON 结构、`login --json` 输出 `{status:"saved",endpoint,credentials_file}` 且不含 key、不访问服务器、失败不覆盖旧凭据、保存的 key 不发往另一个 endpoint；doctor 遇 HTTP 错误、重定向或意外 JSON 时失败、脱敏且不重试 |
| `cli/login-http.test.ts` | 凭据文件驱动的 doctor 真实 HTTP 链路：`GET /api/invocations?limit=1` 验证连通与鉴权、成功输出 `{status:"ok",endpoint,credential_sources}` 与退出码 0、凭据值缺失或不合法退出码 2、文件校验或请求失败退出码 1、不输出 Invocation 正文、不调用模型/不发送 Telegram/不重试、鉴权仍更新 key 的 `last_used_at` |
| `npm-release.test.ts` | main canary 版本含 run/attempt/SHA 且不同 run、retry 与 commit 互不相同、仅精确稳定 tag 进入 latest、拒绝非 push/其它仓库与非法 ref、GitHub 输出不改源码 manifest、仅独立 CLI 包公开 |
| `version.test.ts` | 版本解析：解析 release、staging 与 develop 版本并拒绝畸形渠道后缀，版本文件优先于 Git 状态并接受文档化的 key/value 格式，选 HEAD 上最新的精确 tag 且 Release 优先于 Staging 优先于 Develop，未打 tag 的检出报告当前提交为 Develop，既无 Git 也无版本文件时回落到固定 Develop 版本，进程级版本同时供两种 user-agent 形式 |
| `file-token-limit.test.ts` | pre-commit 文件 Token 上限：恰好 5,000 token 通过、任一文件多 1 字节即拒绝提交，按暂存内容而非工作区计算，跳过生成、二进制、Markdown 与 `agent-doc/` 文件并允许删除超限文件，结束合并只检查解决冲突改动的路径 |
| `docs/examples.test.ts` / `docs/search.test.ts` / `docs/markdown.test.ts` | 公开配置示例的离线语义校验、生成字段与部署 URL、已安装搜索组件的键盘回归；Markdown 检查正确区分缩进代码块与真实 H1，LF/CRLF 下不漏提取代码块 |
| `docs/spaces.test.ts` / `manual-pack.test.ts` | 文档空间路径语法（绝对路径、`..` 越界、空段、非 Markdown 拒绝）与 `base` 链接解析（含 `#锚点` 丢弃与纯锚点链接）；真实目录读取、索引、缺失文档、符号链接逃逸（含根内链接可读）、32 KiB 截断；未安装空间与缺失索引的加载语义；两个能力经 `execute` 注册表调用并与外层审计一致（成功/`unknown_space`/`document_not_found`/`invalid_path`/`unsupported_document`）；构建产物把 `content/en/docs` 与 `_meta.json` 导航打包为 `src/manual`（无占位符的页面逐字节一致、`__DOCS_BASE__` 链接改写且示例原文成页、截图变成 `(Screenshot: …)` 文字、生成的英文分页来自 ConfigSchema、嵌套目录成为独立小节、索引完整且顺序正确、侧栏外页面进入 "Other pages"、重打包清理陈旧文档、导航指向缺失页面即失败），打包结果可经 `DocSpaces` 读取且文内相对链接全部落在包内 |
| `manual-links.test.ts` | 手册打包的链接与图片改写：标签换行或含行内代码的公开链接被改写，每张图片（含 alt 带行内代码的）都加图注，引用式链接经定义解析，示例从手册根解析而不需要上跳，所有代码形式保持原样，引用式图片加图注并删掉其定义，前缀在代码外残留时明确失败 |
| `docs/config-fields.test.ts` | 生成字段参考：并集分支逐分支发布 item/数组约束、`ConfigSchema` 用到的每个关键字都渲染、`patternProperties` 键模式随条目发布、Schema 默认值与运行时默认值分别标注（含必填字段的默认值指明缺失的兄弟段）、废弃字段在索引与段页都带替代项、两种语言发布同一批段页且每页不超过单次文档读取上限 |
| `docs/lifecycle.test.ts` | `configuration/lifecycle.md` 的热应用矩阵逐行由真实 `diffConfig` 重算：提示词文件内容算字段热更新、废弃字段在加载时只告警不失败 |
| `docs/interface-catalog.test.ts` | 接口目录与实现一致：每个 admin-surface 命令恰好出现在一个目录页、每条路由由所属分组发布且只出现一次、目录页上的路由都是已声明命令或仅面板 Session 路由、MCP 目录就是真实工具目录且排除账号与凭据路由、CLI 目录是同一接口表的面板子集、两种语言页集合与路由数据相同（只有标签不同）、生成页注册表覆盖每个目录、输出确定（不含时钟、绝对路径与跨语言泄漏）、权限列写的是服务端实际强制的那一档 |
| `docs/interface-catalog-labels.test.ts` | 目录页文案：Session 门之前的 `auth` 路由标为未鉴权而非面板 Session、仅程序化分发服务的路由点明凭据类别、Session 目录每行都有鉴权类别、body 列描述 HTTP 处理器的实际要求、纯文本摘要不会注入原始 HTML、每个分组在两种语言里都有标签 |
| `docs/redirects.test.ts` | 旧字段分页的三种公开形式（无扩展名、`.html`、`.md`）在 Schema 变化后仍保留跳转；被删除的段回落到字段参考索引，索引本身仍是手写重定向 |
| `docs/navigation.test.ts` | 文档站导航：两种语言的顶部导航都分成三部分，每个顶层部分有自己的侧栏且不串到别的部分，中英侧栏镜像同一路由树并使用简短标签，指南侧栏分为开始、功能、运维三段；文件条目的标签覆盖 frontmatter 标题而纯字符串条目回落到 frontmatter，畸形 `_meta.json` 条目与缺失页面立即失败，手册打包接受带标签的文件导航条目并保留 frontmatter 标题 |
| `docs/screenshot-assets.test.ts` | 截图资产：manifest 通过 Schema 与体积检查、每个场景恰好两种语言的 PNG 且目录里没有多余文件、id 与文件名符合约定、每个文件都能真正解码成 PNG；传入 `scenarios.ts` 的 id 时缺场景或多场景即失败 |
| `docs/screenshot-references.test.ts` | 页面与截图的配对：中文页只能引 `*.zh-CN.light.png`、英文页只能引 `*.en.light.png`，id 必须是 manifest 场景且文件存在，alt 不能为空（离线手册用它作图注），不能残留 `<!-- screenshot: -->` 占位符，每个场景在两种语言里都至少被一页引用（无孤立资产）；真实页面树必须全部通过 |
| `scene/context*.test.ts` | 开场冻结快照优先、当时可证明的公开历史、spoiler 标记与线上一致（开场、回退历史、回复引用）、Markdown 正文与 Rich Message 媒体行就位与线上一致（开场、回退历史）、后续 attach/编辑/迟到消息排除、切点/Topic/字符预算、损坏身份拒绝、缺修订与媒体降级、scene-local media/reply 引用、构建全表无写入 |
| `scene/slice*.test.ts` | 切片构建：两条 Bot 消息之间的冻结输入、上一条 Bot 可来自另一次 Invocation 或不带 send 行的消息、同一秒内边界仍精确、切点继续生效、只并入注入时间严格早于发送开始的 attach 批次（同毫秒保守省略）、同一消息重复冻结取最新合格快照、渲染冻结快照而非后续编辑、reply 引用只保留切片内消息、只授权冻结 revision 且已渲染的媒体、拒绝非本 Invocation/失败/跨 Conversation 的目标发送、连续两次发送之间为空、字符预算从新到旧裁剪、构建不写库 |
| `scene/retention.test.ts` | 真实 029→030 有数据迁移仅移除旧 replay payload，调用/工具/发送/用量/冻结快照整行保留，迁移前备份含完整旧列且 integrity check 通过，重复打开与外键检查；retention 只清理审计行，消息/Revision/Media/Context 保留 |
| `replay/{tools,tools-capabilities,tools-guards,tools-resources}.test.ts` | 当前定义下合成 send（同一重放场景内 Reply 去重、重复发送守卫与拒后内容烧毁（`send_bypass`，含 `send_reply` 组内重复、原样重发已发出 Reply 同样烧毁、未开启时照常合成）、各场景独立；配置开启 `allow_reply_message_multiple_times` 时同目标可多次回复但仍校验场景可见性）与内存 Memo Pad/Alarm、`list_image_models` 内存分页（带 description、无凭据、offset 越界拒绝）、生图假回执、当前只读 system 资源、MCP/未知能力阻断、execute search/help/call 共用校验、abort 不 dispatch、无生产执行器 |
| `replay/{replay,scene-safety}.test.ts` | 历史公开场景 + 当前 prompt/模型/工具、当前 Reply 策略的省略/关闭/开启同时影响描述与执行、`list_image_models` 回放当前图片目录且无凭据无付费调用、录制关闭与调试报文清除后仍可用、全表无写入、两层覆盖与模板边界、scene-local 图片读取和 reply 校验、图片错误脱敏/文本模型降级、来源守卫、共享模型闸门/单飞、取消与模型错误、context/turn/tool/trace/wall-clock 预算、参数键与 dispatch 脱敏、合成 sleep 终止且 zzz 不写状态、`end_invocation` 合成后在本轮结束且同轮 `send` 仍计入；与线上一致，同一失败调用原样重复三轮或重复发送超过三次即结束重放（`scene-safety`） |
| `replay/guards.test.ts` / `replay/model-selection.test.ts` | 场景守卫对缺失、未完成、未配置、非法与空场景给出原因且不调用模型，未知宿主与（尚未支持重放的）Discord 的已存 Invocation 以 `replay_host_unsupported` 拒绝，当前白名单外的 Topic 在调用模型前拒绝；显式跨 Provider 模型对驱动 prompt、图片、预算、成本与 Provider 连接，未知目标、缺 text 能力与不支持的 thinking 档位在任何请求前拒绝，显式同模型对把 thinking 重置为最弱档而单独给出的档位须受支持 |
| `replay/prompt.test.ts` | 当前配置的 global/group 分层覆盖；新增首个 global 人格或清空唯一 group 人格时，临时覆盖与保存同样配置后发送给模型的 system prompt 完全一致，且重放不改数据库状态；可编辑层按原文（含 HTML 注释）返回，发给模型的仍是去注释文本 |
| `replay/prompt-assets.test.ts` | 重放按启动时的提示词素材快照匹配完整正文，和线上分页及预览一致，不读私有或归档条目，注册表没有能力时不取快照，拒绝超出安全整数范围的 offset，无生产写入 |
| `replay/http*.test.ts` | CLI 子进程 → 回环 AdminServer → ReplayRunner → Faux Provider 真实 HTTP 链路，当前 prompt/模型与分层覆盖、合成 send/记忆/Alarm、MCP 阻断、preflight 与 active prompts 免费只读、切片 preflight/replay（`before_send_id` 在查询与 body 的校验：0/溢出/重复/未知参数 400、非法目标 409；窗口输入一次注入且生产表不变；缺少 `--confirm-paid` 时模型调用为零、连密钥使用时间都不更新）、keyword+公开消息时间搜索经 key 与 Session 结果一致、生产表不变（密钥使用时间除外）、无场景 409/非零退出、撤销 key 401 |
| `media/{media,vision,download}.test.ts` | 图片标准化、缓存和 Vision reasoning、换 vision 模型后按新 `analysis_version` 重新分析；`read_image` 只标准化一次并复用 30 天描述缓存，Vision 分析按 `vision.thinking_level` 运行（未设置时用模型默认），Playground 的 `read_image` 按 playground scope 与内部房间 id 记用量（`vision`）；下载客户端把 content-length 与流式超限统一类型化为 `MediaTooLargeError`，并在 `getFile` 挂起时立即中止而迟到响应不写文件 |
| `media/fit-image.test.ts` | 把本地图片缩到限额内的唯一 sharp 助手：已合规的图原样返回（`as_is`、不重编码）；同一输入与限额得到逐字节相同的结果；硬长边上限把字节很小的宽图缩到恰好 2048 且保持比例；透明度在 `flattened` 下铺白底成 JPEG、在 `kept` 下成保留 alpha 的 WebP；无法解码、解码像素超限（只带头部的 PNG）、长宽比超限、字节限额永远达不到各自以 `image_unreadable`/`image_pixels_too_large`/`image_aspect_ratio`/`image_not_fittable` 拒绝（有界尝试后才放弃）；宽高之和规则让首次尝试就落在规则内且比例不变；取消——预先 abort 的信号不碰图片即抛 `FitCancelledError`，不带截止时间的同一输入走完有界尝试后以 `image_not_fittable` 收尾，时钟在第三次查看时越过截止时间的那次在第一次编码后离开阶梯（抛 `FitCancelledError`，不是 `image_not_fittable`）；`maxPixels` 规则把字节很小的大面积图按面积缩小且比例不变 |
| `media/bounded-body.test.ts` | 两个下载器共用的有界下载 `writeBoundedBody`（真实 `Response` 体，只包装文件句柄）：声明长度超限、目的文件打不开、目的文件已存在这三种提前退出都释放响应体；一次只写进一部分的写入会循环写完剩余、写入毫无进展则失败而不空转；关闭失败不盖掉先前的失败且仍删掉半截文件，`unlink` 失败也不盖掉；正常下载的成功路径不变 |
| `media/member-profile.test.ts` | `read_member_profile` 的两端：Telegram 侧读本 Conversation 里出现过的成员（`standing`/`custom_title`、私聊 `bio`、最大尺寸头像转成工具图片并提供标记），未出现过的 uid 在任何 Bot API 调用前被拒绝；隐藏资料/`getChatMember` 无权限只降级字段不失败；头像无法规范化时报告 `unavailable (...)` 而不是整体失败；房间侧只给显示名、角色、加入时间与裸 `member_<n>` 形式，跨房间 id 与不存在的 id 都返回未找到 |
| `agent/runtime-member-profile.test.ts` | 真实 Invocation 里原语进入模型注册表、头像在 provider 请求中成为 image block、canonical history 只留 `toolImages` 引用不留 base64；没有资料读取器的宿主仍保留该原语，调用时返回 `profile_unavailable` |
| `agent/runtime-tool-call-ids.test.ts` | 真实 runtime 内同一 provider ID 跨 turn 和 Invocation 复用时，审计、canonical 配对、Context 引用与下轮请求一致；SQLite 工具审计写入失败时模型只见稳定错误文案，日志可按调用 ID 排查；预期的发送拒绝和能力错误沿用原文 |
| `agent/runtime-web-fetch-image.test.ts` | 真实 Invocation 里模型经 `execute` 读网页、按 Markdown 图片链接带 `referer` 取图：provider 请求里该结果是「封套 + 标签 + image block」，canonical history 的 execute `details.toolImages` 只留引用、封套文本不含标记，外层与内层 `tool_calls` 都写 `result_content_json`，资产归属本 Chat |
| `schema/migrations-tool-images.test.ts` | `051` 把 050 写下的 `details.mcpImages` 与 `[MCP image …]` 就地改写成 `toolImages`/`[image …]`，升级后旧工具结果仍可解码、审计行同步改写 |
| `schema/migrations-group-memory-lanes.test.ts` | `054` 把旧水位行迁成空闲 live lane（运行中的认领清掉、退避保留）、摘要原样保留且上限变为 200、backfill 必须有终点、外键完整 |
| `media/original-file.test.ts` | `readOriginalFile`：下载字节原样交出（不归一化）、保留 document 文件名、拒绝 Sticker、下载临时目录不留残留 |
| `media/scene.test.ts` | `prepareSceneImage` 只读读取照片、图片 Document 与 Sticker，生图输入仍拒绝 Sticker |
| `stickers.test.ts` | Set 同步、结构化视觉 Tool Call、索引、搜索、发送 |
| `sticker-sets.test.ts` | 对账：改名保留同一行与索引、昵称互换与复用已删除 Set 的昵称、名称大小写不敏感、删除后贴纸退出目录与搜索但保留分析、重新添加时缺搜索行的贴纸回到 `pending`、拉取期间被删除的 Set 丢弃结果；目录按 Set 分行带转义备注、备注无法伪造标签、改备注后目录变化 |
| `admin/sticker-sets.test.ts` | Sticker sets 写端点：revision、昵称/名称/备注校验、链接解析、重复名称（大小写不敏感）与昵称、`name` 不可改、热应用与文件落盘、改名保留同一行；增删只中止 Telegram 运行（`sticker_sets_changed`），改名/改备注不中止，Playground 房间不受影响 |
| `media/image.test.ts` | 视频 Sticker 只按 WebM 解码（其他容器冒充时拒绝）、真实 WebM 仍能取帧、解压超过 8 MiB 的 TGS 在转换前拒绝；预取消或下载后立即取消均不启动 ffprobe/ffmpeg/Lottie；本机没有 ffmpeg/ffprobe 时仅视频取帧组跳过，TGS 与取消回归仍运行 |
| `mcp.test.ts` | stdio/HTTP transport、策略、Header、重定向和审计、发现 Tool 失败时关闭 stdio 子进程、连接中 `stop()` 后保持 stopped 且关闭子进程 |
| `mcp/{availability,availability-recovery,abort,reconcile}.test.ts` | Server 可用性：`start()` 遇黑洞 Server 也及时返回并降级，废弃的 `required` 仍可加载、按别名告警并产生常驻告警，掉线 Server 不再交出 Tool、排队调用以 `server_unavailable` 拒绝，`mcp_server_unavailable` 只在失败 Server 重试期间保持（首次启动、已删除的别名与启动中的 Server 不报），`stop()` 中止挂起的握手，无 close 的传输错误只降级一次并在恢复后交回 Tool，降级期间溢出注册表的刷新不发布，掉线后重试的已发送只读调用保留首次失败；调用方中止不影响 ready、不重连，单次调用超时仍降级并安排重连（`abort`）；热改只替换改动的别名，删除的 Server 单独停止并从绑定它的 Chat 消失，新增 Server 连接并送达解析到它的 Chat，起不来的 Server 降级重试而非致命，旧发布 generation 的对账不改任何东西，只翻转废弃的 `required` 是 no-op（同一进程、同一批 Tool）（`reconcile`） |
| `mcp/bindings.test.ts` / `config/mcp-bindings.test.ts` | Chat 的 MCP 绑定：Chat 只看到绑定的 Server、Tool 与策略，无绑定即全部 Server；注册表校验与 61 上限按每个不同的 Chat 集合而非并集计算，并按该集合的 Chat 可运行的模型校验；通配 Server 上点名的 Tool 与覆盖按发现结果校验，只改绑定的 reload 拒绝已连接通配 Server 未暴露的 Tool 或覆盖；配置侧（`config/mcp-bindings`）要求绑定指向已配置别名、同一 Server 不重复绑定、所选 Tool 与策略在 Server 列表内且策略名唯一，改 Server 或绑定都是热更新，收窄绑定、改 Server 或改既有 Tool 的策略算 affecting，而新增绑定、放宽到 `*` 且只覆盖新暴露的 Tool、翻转废弃的 `required` 不算 |
| `cut/mcp-cutover/*.test.ts` | MCP 变更的切换：改动的绑定 Server 只停止其 Chat、重建 Context 并排队续跑（只在等待的已完成运行不续跑、非 MCP 工具的未知结果不写进可信行、续跑可渲染宽于 `agent.history_messages` 的批次）；被替换实例交出的 Tool 被拒绝，停止释放的批次成为续跑而非第二次运行，停止的运行正在处理的任务完成由续跑再次渲染；轮换 env 或 HTTP headers 条目只替换使用它的 Server 且不执行 command 引用，绑定被轮换 Server 的 Chat 走切换；新增 Server 不中止任何运行，与 Server 一起删除的 Chat 交给 Chat 生命周期，新 Chat 在管理器对账前按已发布配置解析绑定；等待期间 handler 保留 Context 直到落定，排在卡住的切换之后的发布及时返回并按序完成，等待期间新建的 Forum Topic 同样隔离并重建 |
| `mcp/{images,image-limits,providers}.test.ts` / `agent/runtime-mcp-images.test.ts` | MCP 工具图片：原生图片保持混合顺序与 `isError` 且不存 base64，纯图片结果持久化，缺失图片或纯文本模型给出明确反馈，图片失败保留周围文本且不降级、不重发 MCP，伪造引用无法加载其它 Conversation 或未列出的资产，资产 sweep 遵守审计与 canonical 引用、cut 撤销像素、审计过期保留历史；stdio 响应溢出报 `payload_limit` 而不重试，格式、MIME 与解码大小失败显式报告且不序列化二进制，已有用户图片占用 MCP 请求的条数与字节预算，Streamable HTTP 接受原生混合图片并限制超大图片响应（`image-limits`）；各 API 经真实适配器发送带归属的工具像素并清洗审计（`providers`）；缓存重建后 runtime 从磁盘重新加载像素并保留错误与调用审计（`runtime-mcp-images`） |
| `mcp/progressive.test.ts` | progressive Server 离开注册表、只留一个 `mcp` 网关且 61 上限按它计一次；网关索引列出描述或退回 Tool 名；search/help/call 只在本 Chat 解析出的集合内（绑定收窄、直接暴露的 Tool 一律 `unknown_tool`）；call 先校验 Schema、外层 `mcp` 与内层 `<id>:<alias>__<tool>` 两行审计；工具图片按网关 call ID 加载；中文查询命中 Server 描述；只改 `exposure`/`description` 不重连、不影响任何 Chat；`execute` 拒绝 `mcp` |
| `mcp/progressive-limits.test.ts` | 两个 progressive Server 拼出同一暴露名时后连上的落为 `degraded`；130 个长描述 Tool 的搜索分页每页都是 32 KiB 内可解析的 JSON 并经 `next_offset` 取全；完整暴露名与 `web.fetch` 式查询命中；被调 Tool 超时的 `outcome_unknown` 同步到外层 `mcp` 行 |
| `mcp/skills.test.ts` | MCP Skills：发现与逐文件 digest/大小/文本校验（坏 Skill 单个丢弃、`skills_error` 短码、Server 仍 `ready` 且 Tool 照常）、无扩展不报错、重名保留第一个、URI 超长与 content URI 不符时丢弃、`read` 的 `mcp-skill://` 绝对/相对解析与越根拒绝、未绑定/无可达 Tool/`skills: false`/Playground/未就绪时索引缺席且 `resource_not_found`、`read` 审计行、切换 `skills` 不重连、索引上限与单行化、面板视图字段 |
| `mcp/skills-race.test.ts` | Skill 发现期间的三种竞态：卡在 `resources/read` 时 `stop()`（attempt 的 abort 让它及时返回，过期 attempt 不发布 Skill、错误码、Tool 或 `ready`）；Server 在发现中退出（attempt 失败、从未持久化 `ready`、退避不被清零）；发现中收到 `tools/list_changed`（不报 degraded、不重连，发布后重列出新增的 Tool） |
| `admin/mcp-servers-skills.test.ts` | `skills` 开关可单独 `PUT`、`true` 删除字段、非布尔 400、创建接受、视图与运行配置跟随 |
| `admin/mcp-servers-presentation.test.ts` | `exposure`/`description` 可单独 `PUT` 且不动其它字段、空白描述即删除、`direct` 回落为缺省、超长 400、`mcp_description_missing` 常驻告警；描述起草只读被选中的 Tool、不写文件、审计 `model_calls`、无效回复 502、未连接 409、无付费权限的密钥 403 |
| `admin/mcp-servers-{view,writes,writes-callers,writes-policies}.test.ts` | MCP Server 管理：列表报告配置、使用情况与继承的 Chat 且不含任何 Secret，程序化调用方只看到 header 名称而看不到来源，URL Secret 只给面板 Session（程序化调用方只拿到 origin），运行中的管理器提供实时状态与完整的公布工具列表；新增 HTTP Server 写入 `follow_redirects: false` 并热应用，新增 stdio Server 被拒并指向配置文件，stdio Server 只能改 tools、限制与策略，写入钉在调用方读取时的 revision（无变化的写入也拒绝过期 If-Match），删除被绑定的 Server 被拒并列出 Chat id 而未绑定的可删除（`writes`）；`null` 删除策略字段、空的显式 tool 列表与文件中一样合法、名为 `__proto__` 的 header 被拒、写入按部署注册的搜索服务商校验（`writes-policies`）；程序化调用方不能复用既有 keychain 条目作 header、改 url 须重输 header Secret、回显脱敏 URL 的读改写保留原 URL（`writes-callers`） |
| `skills/execute-search.test.ts` | `Intl.Segmenter` 分词（中文、日文、`_` 连接的名字）、去虚词与单个假名、评分规则；`execute.search` 用中文请求命中能力且英文排序不变 |
| `web-fetch/address.test.ts` | 有界不可信文本结果与审计、公网 IPv4 放行与 IPv4 映射字面量拒绝、私网/合成地址拒绝（含跳转目标）、fake-ip 网段默认拒绝且需 `allow_proxy_synthetic_addresses` 开启、6to4/Teredo 过渡地址拒绝、`dangerously_allow_all_ip_addresses` 从配置到插件生效并放行私网/环回/跳转目标但仍拒绝非默认端口 |
| `web-fetch/charset.test.ts` | 非 UTF-8 文本按 Content-Type `charset`（含引号与别名）、HTML `<meta>` 预扫描（`http-equiv` 形式、超过 1024 字节的声明、注释与其它标签属性里的诱饵不算、`utf-16` 当 UTF-8、未知头部标签跳过）与 XML 声明解码，BOM 优先于头部、头部优先于页面；已声明编码的坏字节替换为 U+FFFD，未声明且非 UTF-8 仍记 `invalid_text_encoding`；解码后按 UTF-8 结果预算截断、读取上限切开的半个字符（UTF-8/UTF-16）丢弃而非报错或替换 |
| `web-fetch/content.test.ts` | 默认 `Accept` 优先 `text/markdown` 且站点 Markdown 原样返回、`raw` 与 `accept_markdown: false` 不声明 Markdown、HTML 默认转 Markdown（正文在 32 KiB 之后仍保留、去导航/脚本，图片保留为绝对链接）、`raw` 返回原始 HTML、Markdown 按 UTF-8 边界截断、转换不发任何网络请求 |
| `web-fetch/images.test.ts` | 能看图时 Markdown 带 `Images:` 提示且内联 `data:` 图片剔除；图片响应存成本 Chat 工具图片（标记 + `toolImages` + 审计 `result_content_json`，不含字节）、`referer` 去 fragment 后随每一跳发送、无存储时图片按二进制拒绝、GIF/伪装 HTML/超 20 MiB（声明或实际）/非法 referer 各自的失败码且不留资产、图片转换异常记 `image_processing_failed` 并隐藏解码器细节、插件 scope 只把图片存进本 Invocation 的 Chat |
| `web-search/*.test.ts` | 联网搜索（服务商相关用例按插件分文件）。`tool`：请求构造与结果归一化、标题/URL 注入清洗、单条 600 字符与整段 24 KiB 截断、空结果、URL 正则过滤、重定向拒绝、401/402/432/433/429/5xx/其余 4xx 的错误分类、无密钥服务商 403 的提示、超时与 Invocation 到期、密钥无法解析、按服务商裁剪查询、禁用引擎的 steer、未知引擎不 steer、关闭功能或禁用所有引擎后的失败、按请求冻结配置（在途请求用旧配置、下一次用新配置）、`action: "list"` 的引擎与备注、响应超过 256 KiB 与非 JSON 响应。`providers`：每个服务商各自的请求构造（地址、方法、认证头、条数/查询上限）与响应解析（含 Firecrawl/You.com 的两种形状、空结果）。`config`：整段可省略、开关与「禁用所有引擎」等价、未知服务商、缺失/禁止的密钥、SearXNG 必填地址、重复引擎 ID、非法 URL 与正则、明文密钥、条数与超时边界，以及注入的已注册服务商集合生效。`plugin`：能力与 Skill 索引同步可见、重复服务商标识在加载时报错、`scope.steer` 贯通到能力。`availability`：禁用搜索时按 id 停下所有运行中的 Invocation，无运行时不发信号。`admin`：`GET/PUT /search/config` 的密钥不回显、写入 keychain、保留引用、程序化凭据改地址须重交密钥、revision 冲突、缺失 `If-Match`、未注册服务商被拒、条目复用、无密钥 SearXNG 保存 |
| `operations.test.ts` | 审计行 Retention、聊天记录保留、备份轮换、Scheduler 关闭 |
| `runtime/retention.test.ts` | 启动与每日清理只删除过期的终态行、跟随已发布配置，某次清理失败只记日志而不致命，下一次照常清理 |
| `serve-signals.test.ts` | 非 Windows 上第二次 `SIGINT`/`SIGTERM` 强制退出，退出码分别为 130/143 |
| `warnings.test.ts` / `admin/warnings.test.ts` | 告警：同 code 的未读告警更新而非重复，只清理超过保留窗口的已读告警，告警变量须为有界纯 JSON，常驻告警跟随当前配置且不留历史，失败率告警取最近 40 个完成或失败的运行、满 20 个终态 Invocation 才开始、读取或清除后从最新 Invocation 之后重新采样，登录失败计数到 5 次开始告警并在成功后重置；Admin 告警 API 列出常驻与事件告警、标记已读并清除历史、展示 runtime 提供的实时 MCP 可用性、新告警到达时按同一快照分页（`admin/warnings`） |
| `admin/admin.test.ts` | 静态托管（回退 `index.html`、拒绝路径穿越）与静态 bundle 的严格 CSP 及防嵌入响应头 |
| `admin/auth.test.ts` | 无网页建号（匿名 `auth/setup` 401、不建账号）、首个管理员由一次性码登录、登录（只存摘要、拒绝非法凭据）、登录锁定（不受 `X-Forwarded-For` 与用户名轮换影响、并发失败计数、过期后重新计数）、请求体按字节流式限长、HTTPS 下 Cookie 带 `Secure`、Session 活动写入节流与过期删除、审计只读路由对写方法返回 405、跨源写入在 Session 门之前 403 |
| `admin/audit.test.ts` / `admin/context.test.ts` | 只读审计 API：Tool session、消息与 Sticker 缓存，Conversation Context 列表/详情，写入尝试返回 405 |
| `admin/{invocation-batches,message-audit,tool-images}.test.ts` | 审计详情：运行中途 attach 的批次带注入时间列出并拥有自己的消息；消息审计把 Telegram 发送者 ID 保留为字符串，区分用户、频道与缺失身份；面板只对已鉴权且拥有该结果的请求提供真实工具图片并链接 Transcript/Context，MCP 按字符串 id 读取工具图片与 Context 图片 |
| `admin/sessions.test.ts` | 管理员可取消全部进行中的会话；取消会中止运行中的 Invocation，且不重新排队它已 attach 的批次 |
| `admin/passkeys*.test.ts` | 显式 public origin 开关、真实 P-256/CBOR WebAuthn 注册/登录、Origin/RP/UV/用户句柄与挑战绑定、过期/复用/伪造拒绝、多 key 与密码守卫、异步撤权与计数器竞态、恢复清理、旧 RP 安全、迁移保留用户/Session/外键 |
| `admin/recovery.test.ts` | 内置 `admin-account` 参数边界（含 `--revoke-passkeys` 命令边界与重复 flag）、非 TTY 拒绝、stdin 字节/超时/不泄露、运行中锁拒绝、空表建号、唯一管理员改名改密、会话必注销、passkey 默认保留/显式撤销、多管理员报错不改写、保留 API key、不重开 setup、锁释放；真实 CLI 子进程与临时数据库 |
| `pairing/*.test.ts` | Agent 客户端配对与 web 一次性码：签名 helper 与 `node:crypto` 一致且不依赖 Node.js、Authorization 头严格解析；配对码创建 `read_write` 客户端并签名请求，预绑定 ticket 只认指定 key，过期、重用与并发领取各有稳定结果；签名绑定 instance、method、target、query、body、时间与 nonce，body 到达后按新时钟复查、流式期间被撤销的客户端不 dispatch、nonce 按自身时间戳过期；私钥不输出、配对码不落库；auth status/permissions/logout、clients list/revoke 与 pairing list/cancel；web 码只开一个面板 Session，`client`/`web` 两类码互不串用，全新实例的管理员只能来自服务器 CLI；数据库或 schema 不存在时服务器 CLI 不启动任何东西 |
| `doctor-telegram.test.ts` | Doctor 的 Telegram 三态：无 `telegram` 段、段内无 token、token 解析为空串都是 `disabled`；可解析 token 交给 `getMe` 探针；SecretRef 缺失是 `Telegram token cannot be read` 配置错误，不静默当成停用 |
| `config/telegram-optional.test.ts` | 没有 `telegram` 段的配置以空运行段加载；`admin` 必填，省略 `enabled` 即启用；轮换 token SecretRef 是整个 token 的一次热更新 |
| `telegram/connection-*.test.ts` | 连接尝试重叠与补拉中断：被取代的网络重试晚醒时不清掉新实例的 holder 与 Sticker worker；重试中的意外异常只记日志、不成为 unhandled rejection；被新 token 取消或中途失败的冷启动补拉由下一次连接按冷路径续跑，marker 未清前实例不进入 long polling。连接状态（`state`）：冷启动被拒的 token 是配置状态而非启动失败，不可达时报告并在重试时重连，429 等待且指数退避上限一分钟，long polling 的 401/409 停止实例而不拒绝进程，冷启动无界排空而运行时启动用有界 pass，新 token 中止旧连接的退避与冷积压排空，日志不含明文 token，Sticker 索引跟随实例。就绪（`readiness`）：Telegram 工作等待就绪连接并在连接到来时恢复，到期 timer 完成但回执保持 pending 直到就绪，未就绪宿主的图片工作不合格，Playground 房间照常运行，启动恢复在未就绪时也关闭死进程的运行。停止（`stop`）：让 Telegram 工作过期、中止其 Invocation 并重排回执，替换 token 也先停旧实例的工作 |
| `admin/providers*.test.ts` | Provider/模型管理、SecretRef 只写不读、修订冲突、全局模型端点保留 Chat 覆盖、阻止删除 Chat 引用的 Provider/模型且不落盘（已热移除的 Chat 不再保护）；模型健康检查的固定最小请求、真实本地 SSE、TTFB 与总耗时分离、无 hook 返回 null、响应分类与脱敏、权限/Origin/未应用配置拒绝、零重试、超时/取消/并发上限和诊断审计、不切换当前模型 |
| `admin/config.test.ts` | admins API 管理配置中的管理员白名单并热应用；model API 经配置文件列出并切换 agent 模型 |
| `admin/chats-apply.test.ts` | 安全整数边界、Topic/模型严格校验、模型覆盖必须显式带 thinking、JSONC 注释及未管理字段保留、新增与删除 Chat 都热应用（删除立即移除该 Chat 的存储行，白名单可删空）而 Topic 范围待重启、模型热应用/恢复继承、迁移 ID、保存后应用失败的状态与脱敏审计 |
| `admin/chats.test.ts` | Chat 管理鉴权与 Origin、字符串 ID、revision 先于 body 解析与并发写入保护；群聊记忆 `thirty_hour_clock` 省略保留、`off` 删除字段、非法值拒绝且热应用，`group_memory` 逐字段写入并保留节内注释、删除不存在的字段不报错；群聊记忆开关热应用且保留其它字段、idle 分钟校验、30 小时制三档只在显式命名时写入 |
| `admin/chats-participation.test.ts` | 参与策略写入：移除活跃时段时保留其它 participation 字段、编辑校验 body、Chat 类型与 revision 且失败时不动文件与运行态；ask_only patch 保留时段、删除空对象、私聊拒绝，按子路径写入并保留手写注释 |
| `admin/chats-{group-memory-cutover,mcp,proactive}.test.ts` | 切换群聊记忆中止运行中的 Invocation 并重建 Conversation Context，被隔离的 Conversation 保留排队的 Invocation 直到解除，超过切换等待的 handler 保留 Context 直到落定再重建，切换失败时配置发布仍对账 sleeping lane（`group-memory-cutover`）；Chat 的 MCP 绑定在磁盘上的 inherit、none 与显式三种形态往返，未知别名与 Server 列表外的 Tool 在改文件前拒绝，绑定写入按部署注册的搜索服务商校验（`mcp`）；主动回复编辑拒绝私聊、非法值与过期 revision，未配置的 agent 身份报告为显式 null，超过旧上限 100 的自定义硬保底可保存、应用并重新加载（`proactive`） |
| `admin/harness{,-send}.test.ts` | Harness 写入（`harness-send` 收发送行为分组的用例，共用 `harness-fixtures.ts`）：每个改动字段都热应用（包括以前需要重启的），速率限制、引用 TTL、Agent 缓存与硬保底接受超过旧上限的值；`end_invocation_enabled` 缺省为关、开启热应用、`null` 删除字段，空文本策略与兜底列表写入、热应用并按内容比较，重置为默认即删除字段，保存未变的显式 reject 策略不写入，保留文件中的废弃开关且不写未选择的策略，等于文件值或缺省默认值的写入不改文件；跨字段规则按整份配置校验，过期或缺失 revision 拒绝，重置唯一的每日预算字段回落到默认预算；编辑 `telegram` 下的全局主动回复默认值并热应用，对 `agent: null` 写入时创建该段 |
| `prompts/admin*.test.ts` | Prompt 版本按内容去重并裁剪到保留数、保存后下一次 Invocation 生效、diff 与恢复、面板保存后文件/编辑视图/版本都保留 HTML 注释且只改注释时 `affected_running: 0`、`context_rebuild: false`、手改文件（含只改注释）在下次应用时成为新版本、群 Prompt 的作用域校验与新建文件不覆盖已有文件 |
| `models/switch.test.ts` | 可切换模型仅列 text 能力、`option()` 只校验不应用（未知 provider/model 与 image-only 拒绝）、`current()` 跟随 `store.publish` 变化 |
| `admin/{model-switch,models-dev-source}.test.ts` | Chat 模型切换先询问再停止仍在旧模型上的运行，下一批用新模型；全局切换只停止跟随全局模型的运行；在应用过别的配置后切回时，保留已在用目标模型的运行；切换隔离排队中的启动直到发布的模型就绪；移除 Chat 覆盖前先检查待定的全局模型再写入；发布钩子失败时已发布的切换仍中止旧运行；models.dev 目录地址是热设置，下一次查找读取刚保存的地址（`models-dev-source`） |
| `bot-commands/{commands,service*,ingestion,hot-allowlist,scheduler-pause}.test.ts` | 命令解析与 mention 匹配、`/pause` 中止与阻断、`/resume` 恢复、`/status` 用量与 Context 行口径、`/model` 分页与切换（写配置文件并 reload）、管理员鉴权与匿名拒绝、`/whoami` 回显发送者 ID 且不限管理员、`/allowlist` 仅管理员且在未允许 Chat 由 ingestion 放行并热应用、`/ignoreme` 与 `/unignoreme` 解析/身份校验且不越过 Chat/Topic 白名单、命令只审计不入库；`/model` 数字参数只写当前 Chat 并重置其 thinking、`/model default` 清除 Chat 覆盖且幂等、切换立即停止本 Chat 仍用旧模型的运行；`/effort` 只写 Chat thinking 并保留模型覆盖、拒绝未知与不支持的档位、`/effort default` 只移除档位覆盖且幂等；迁移后的 Chat 里命令写配置中的旧 ID；追赶只重放 `/pause`/`/resume` 且管理员 `/allowlist` 不绕过白名单；Scheduler 跳过暂停 Chat 的 collecting Bucket 与启动追赶；发布新增的 Chat 无需重建 ingestion 即入库 |
| `bot-commands/help.test.ts` | `/help` 按权限分层（管理员成员段加“管理员命令：”段、非管理员不列管理命令、匿名只列 anyone 档、被忽略成员只列 `/ask`/`/help`/`/ignoreme`/`/unignoreme` 并带恢复提示）、菜单由命令目录派生且既有条目逐字不变、`/help` 只审计不入库/不建 Bucket、启动追赶不重放、未允许 Chat 仍拒绝、忽略放行不放宽其他命令、逐层迭代目录校验列出的命令都能执行而管理命令对非管理员一律拒绝 |
| `runtime/host.test.ts` | `createCoreRuntime` 只用注入的资源装配，不读取宿主文件、不启动生命周期 |
| `config/boundary.test.ts` | 无文件来源的配置校验与本地文件加载结果一致；Schema 与 Secret 检查不需要文件访问；非法可选 `image` 段在读取 Prompt 文件前被剥离 |
| `keychain/*.test.ts` | `key.json` keychain：旧平铺格式原地迁移且新格式不重复迁移、缺文件视为无需迁移、读到旧格式给出可操作错误；非 `0600` 权限与符号链接拒绝，损坏内容或不可读条目报错时不回显内容；条目增删改、命名与派生名、引用遍历规则，首次 add 创建文件、缺文件时 replace 拒绝而 remove 无操作，原型键名条目可往返；写配置时保留图片凭据条目，移除最后一个引用也不自动回收条目 |
| `admin/keychain*.test.ts` / `admin/secret-caller.test.ts` | 面板 keychain 管理：列出条目及使用位置但从不返回值，可创建、轮换、删除条目，只清理确认过的孤儿，配置文件无法解析时阻止所有回收操作，程序化凭据看不到 keychain 端点，MCP Server 使用的条目轮换走热路径而非重启；同一请求的两个槽位不能静默共用显式条目名、撞名报冲突，共享条目不原地轮换（一处改指向、另一处保留原值），独占的非派生名条目原地轮换，过期 revision 拒绝只替换的写入且值不变，悬空引用经重新输入修复，运行配置仍在用的条目不算孤儿，`Object.prototype` 键名的条目可往返（`keychain-input`）；被拒的配置编辑回滚它携带的原地轮换，只替换轮换后 apply 失败时报告值已写入（`keychain-rollback`）；程序化凭据在任何位置都不能引用既有条目、改地址须重输 key、不能保留 key 改搜索端点，面板 Session 可以，且只有面板 Session 看得到每个 Secret 的来源（`secret-caller`） |
| `optional/*.test.ts` | 可选 `agent`/`vision` 段：Agent 身份三元组不完整时不开 Invocation，Chat 覆盖补全三元组后照常启动；完整的 Vision 组合仍按 Provider 校验，未配置时 `read_image` 以 `vision_unconfigured` 拒绝并审计、后台 Sticker 索引等待而不记失败，删除该段时热配对随之移除而仅重启字段待重启，切换 Vision 模型会在 `null` 段上写入新段 |
| `store-boundary.test.ts` | `BusinessStore` 事务原子回滚，bigint ID 跨 SQLite 重开保持精确 |
| `scheduler/bucket-timing-reload.test.ts` | Bucket 节拍热更新只作用于新开的 Bucket：收集中的 Bucket 在 reload 后仍按自己的 bump/max 延长（调大不拖长、调小不截断），Scheduler 轮中途推迟与运行结束推迟都用 Bucket 自己的 window；新 Bucket 使用新节拍并落在行内三列 |
| `admin/telegram-bucket-timing.test.ts` | `GET /telegram` 的 saved/active 节拍与缺省解析；`PUT /telegram/bucket-timing` 写文件并热应用（`apply.applied`）、`null` 删除可选字段、无变化不写文件、非法 body/范围/revision 拒绝且文件不变、`max < window` 与 idle grace 覆盖按整份文件 422、缺失 `telegram` 段时按默认建段 |
| `admin/telegram.test.ts` | `PUT /telegram` 把 token 写进 key jar、文件里只存引用，过期 revision 拒绝且从不回显 token，`null` 删除 token 并回收它的 jar 条目，缺失 `telegram` 段时按文档默认值创建；Chats、Admins 与 Harness 写入同样会创建缺失的 `telegram` 段 |
| `schema/migrations-bucket-timing.test.ts` | 迁移 057：旧行（含升级时仍在收集的 Bucket）记为 0/0/0 且 deadline 不变，三列 CHECK 拒绝负数与 `max < window` |
| `config/diff*.test.ts` | 热更新白名单分类（hot/restart/outside_serve）与 candidate 取值；Prompt 内容与路径变化归属到 prompt 字段；Chat 按 id 对齐，新增与删除都分类为热更新；候选仍在用的模型取文件定义，agent 改指别的模型、同一改动中编辑 agent 将切换到的模型、改 Provider kind 都是热更新（`diff-providers`）；同一 Chat 内 restart 字段同改时 Chat 覆盖仍是热更新，全局 `decision_gate` 的连接与行为字段、整段新增及 Supergroup（负 id）的 Chat 覆盖都是热更新（`diff-telegram`） |
| `config/reload*.test.ts` | `ConfigReloader` 外部契约：generation 与两个 hash、`config_reloaded`/`config_reload_failed`/`model_switch_failed` 日志、待重启字段撤销与只改注释后 active hash 跟上文件 hash、两遍校验（热字段组合在 candidate 里一起校验并一起采纳，例如 Bucket 窗口与 idle grace）、`secret_unresolved` 的整次拒绝、待重启列表、运行中 Invocation 钉住模型与 Provider 连接（两个本地端点验证换地址后的下一轮仍走旧地址）、`/model` 写入文件（保留注释、`0600`、符号链接拒绝）、`invocations.config_hash` 在 `queued → running` 写入、Admin `POST /config/apply` 与 `PUT /model` 的响应体；Chat 覆盖切换按文件 ID 定位（reorder 后仍解析正确、保留其它 Chat 与全局默认、文件里缺该 Chat 时拒绝写入不落盘）、并发 Chat 切换互不覆盖、发布前对全局与每个选中 Chat 模型逐一校验（删除在用 Chat 模型被拒）；全局换模型仅重置继承模型且不兼容的 thinking 覆盖（重置为新模型最弱档，并按 `chatId`/`previous`/`current` 返回重置清单，切回兼容模型不再重置），覆盖最弱档不为 off、文件重排/新增 Chat、兼容档位与独立模型保留、旧 Invocation 快照不变与落盘/运行态/日志一致；Chat thinking 写入保留模型覆盖、重置只移除档位，拒绝运行进程不认识的 Chat，热移除的 Chat 不再保护其 Provider/模型引用（`reload-chat-models`）；自助忽略持久化/恢复、重复与并发增删、跨 Chat 隔离、迁移 Forum Chat、实时/追赶名单热应用、失败后的文件/运行态与重试审计 |
| `dictionary/{dictionary,entries,scope}.test.ts` | 辞典词条与别名归一化、pangu 空格折叠匹配、revision 乐观锁且不改作用域、Agent 工具只写当前群、私聊只读全局、CSV 导入导出转义；群作用域的冲突含全局词条而不含其它群，迁移为 Supergroup 后原群辞典仍在作用域且只属于本群，Agent 可更新本 Chat 迁移前的词条而不能动其它群的（`scope`） |
| `dictionary/{runtime,injection}.test.ts` | 辞典注入生命周期：命中持久化、下一批去重、缓存遗忘后从数据库重新播种、GC 后刷新；禁用词条不注入；`on_demand` 双向 pangu 空格匹配；注入块（`injection`）以 id+revision 标签渲染不可信词条并按预算裁剪，不可信的 Telegram 文本无法伪造辞典标签或块封套，自动注入跟随模式、对保留的 Context 去重并在更新时刷新，text/caption/rich 部分格式下的 Term/Alias 匹配、链接目标排除及快照后编辑不改变注入，渲染的辞典块与插件化前的快照逐字节相同 |
| `dictionary/{admin,admin-views,lookup,plugin}.test.ts` | Admin 辞典 CRUD 按作用域与 revision 校验并报告冲突，设置往返全局模式与按 Chat 覆盖，导入先预览再一次批量写入且不按名称覆盖，Models 视图报告继承的工具模型且工具模型写入可往返；lookup 把大匹配集分页为带 `next_offset` 的完整 JSON 页且经真实 execute 封套不截断；插件按迁移前的副作用标志贡献能力，注入模式按 Chat 覆盖全局默认，工具模型未单独配置时继承全局 agent 设置，合并预览调用工具模型且不落盘、确认时原子写入，异常停止原因与非法建议拒绝并按 error 审计 |
| `dictionary/hosts.test.ts` | 群词条归属「宿主 + 原生 Chat ID」：同一数值在两个宿主上不共享词条，`chat_migrations` 别名只对 Telegram 生效；辞典工具按会话宿主读写，别的宿主同号 Chat 的词条不可改（`group_scope_required`）且审计为错误 |
| `dictionary/admin-hosts.test.ts` | 两宿主部署下的 Admin 辞典：Chat 选项带 `host_kind` 与精确 ID；草稿按 `host_kind` 写入（缺省 Telegram），宿主与 ID 格式不符、全局带宿主一律 400 且不落库；列表与导出按宿主取词条；注入模式覆盖写进该宿主自己的配置段 |
| `group-memory/day.test.ts` | Chat 时区日期、UTC/Asia-Shanghai 边界、DST 23/25 小时日、日期与下一天校验；`searchDayWindow` 三种 30 小时制窗口在 DST 日按本地 06:00 切分 |
| `group-memory/store.test.ts` | 摘要与 lane 游标原子提交、认领失效时不写、日期/关键词半数阈值/排序、Chat 隔离、认领互斥、失败退避与 stale claim 恢复、live/backfill 分流与各自退避、开启/关闭的 lane 生命周期、批次审计与重启中断 |
| `group-memory/consolidate.test.ts` | 模型 JSON 事件范围校验（批次外/倒退拒绝，重叠与乱序接受并排序）、summary 200 字符上限、带原因的一次修复调用、供应商错误不修复、`model_calls` 审计与 `attempt`；整理提示保持消息原文、不引入 XML 实体 |
| `group-memory/sleeping.test.ts` | 已完成日期立即整理与批次审计、开启时跳过历史、关闭再开启跳过关闭期间、旧积压切给 backfill 且两条 lane 恰好覆盖每条消息一次、backfill 失败不挡 live、忙碌只挡 live、跨 Chat 并行、每次扫描批次上限（含修复调用）、当天 idle 窗口、queued/running 与 collecting 跳过、禁用与全局睡眠不发模型调用、等待期间被暂停的 Chat 不再调用 |
| `group-memory/activation.test.ts` | 启用边界先于 Invocation 等待；激活失败保留首次游标并使发布重试；首次入库的 Chat 在实时与 catch-up 路径保留新消息 |
| `group-memory/eligibility.test.ts` | 修复请求前重查暂停、预算睡眠、关闭、Telegram 断连与认领失效；拒绝新增请求并立即释放认领 |
| `group-memory/scheduling.test.ts` / `group-memory/failures.test.ts` | live 满额时 backfill 公平推进；审计初始化或释放异常仍等待全部 worker；手动扫描与停机共用完成屏障，保持并发上限 |
| `group-memory/host-wording.test.ts` | Telegram Chat 的整理指令逐字节不变（宿主措辞化之后钉住的冻结面） |
| `group-memory/recovery.test.ts` | 子进程在首次或修复请求中退出，重开数据库后批次审计保留实际调用数与消息范围 |
| `group-memory/persistence-failures.test.ts` | 提交与成功/失败审计异常不重置调用数；摘要、游标与成功批次审计原子提交，失败不留下已提交却标错的摘要 |
| `admin/group-memory.test.ts` | 群聊记忆列表鉴权、Chat/Day/摘要过滤与 keyset 分页、summary 修改、删除事件只改对应行、原文区间读取与非法 id/摘要拒绝；整理进度的 lane 游标、待整理计数、backfill 终点、24 小时批次统计与最近失败原因，批次列表过滤与非法 state 拒绝，关闭后从进度中消失 |
| `admin/hosts-memory.test.ts` | 两宿主部署下的群聊记忆与循环闹钟 Admin：列表、进度、批次按宿主标注并过滤，Discord 事件可编辑、按编号区间回放源消息与删除；面板开关 `PUT /chats/:id/group-memory?host=discord` 写进 `discord.chats[]`（ID 为字符串），Telegram 不受影响；循环闹钟 targets 含已配置的 Discord 频道，移出配置后不再提供 |
| `admin/audit-hosts.test.ts` | 一次真实的 Discord Invocation（Gateway 事件 → Bucket → faux 模型 → `send` → REST）之后，经真实 `AdminServer` 读各审计列表：`/messages`、`/contexts`、`/invocations`、`/overview` 暂停列表与 `/memories` 各自带 `host_kind`，Discord 行的 `telegram_*` 冻结字段为 `null`、改由 `message_no` / `discord_message_id` / `host_chat_id` / `host_sender_id` 表达（Snowflake 逐位精确）；`?chat=` 缺省按 Telegram 读、`?host=discord` 才读 Discord，数值相同的两个 Chat 互不串行，`host=playground` 的 Invocation 过滤返回空列表而不是错误；Invocation 的 `chat` 对 Discord 不填 `room_id`、Telegram/Playground 字节不变；裸时间按 `?host` + `?chat` 指向的频道时区解析；`matched_messages` 与详情 `telegram_sends[]` 的 Discord 行；Memo Pad 按宿主创建/列出/改/删；Discord 的续跑拒绝文案点名 Discord；`/config/view` 的 `discord` 段 ID 是字符串且无 token |
| `admin/discord.test.ts` | `GET/PUT /discord` 与 `/discord/bucket-timing`：状态来自实时注册表而 token 答案与 revision 来自磁盘、`token_source` 只给面板会话；明文写进 key jar 且文件只留 `{jar}`、响应与日志无明文，已有条目引用只给面板会话，过期/缺失 `If-Match` 与非法 token 拒绝且不写文件，`null` 幂等清除并停用连接而不产生警告，缺段按 `DISCORD_DEFAULTS` 建段，读不出的 SecretRef 只是连接状态；Bucket 节拍热应用并只作用于 Discord 段（Telegram 的节拍与文件不变）、校验整份文件；没有 reloader 时 503 `config_reload_unavailable`、没有重连端点；面板保存 token 后真实连接管理器立即连上、清除后停用 |
| `admin/discord-bucket-timing.test.ts` | `PUT /discord/bucket-timing`：只写 `discord` 段并立即热应用，`resolveBucketTiming` 两个宿主各读各的、Telegram 段文本不变；`null` 删除可选字段、没有变化时不写文件、`apply` 为空；缺 revision、过期 revision、空 body、混入别的字段、越界值、整份文件拒绝的组合（`max` 小于窗口、大于 `idle_grace_seconds`）被拒且文件不变，错误信息带 `discord.` 前缀 |
| `admin/bot-messages.test.ts` | `PUT /telegram/bot-messages` 与 `PUT /discord/bot-messages` 经真实 `AdminServer`、真实 reloader 与生产发布钩子 `publishBotMessagePolicy`，运行由真实 `BucketScheduler` 持有：开启 Telegram 开关后文件与运行配置同时变为 `true`、`apply.applied` 只含该路径且 `restart_required` 为空；只中止 Telegram 的 running Invocation（行状态 `aborted`，scheduler 传给 handler 的原因是 `process_bot_messages_changed`），Discord 的运行与调度器之外的 Playground 房间运行不受影响；之后经真实 `TelegramIngestion` 进来的他 Bot 消息即入库（开启前同类消息不入库）；同值写入不改文件、不中止；Discord 开关对称且不碰 Telegram 段；非法 body、缺/过期 revision、`GET` 子路由都被拒且文件不变；API key 经 admin-surface 同一路由写入；缺 `discord` 段时读到默认 `false`，写默认值不建段，写 `true` 按默认值建段 |
| `scripts/seed-dev-data.test.ts` | `dev:seed` 的 Discord 输入：超过 int64、重复或其中一项不合法的 `SUROWAN_DEV_DISCORD_CHANNEL_IDS` 在动目录之前整体拒绝，`--force` 也不会用坏配置替换能用的 `config.jsonc`；合法列表按字符串写入且产物能被 `loadConfig` 加载 |
| `admin/connection-resave.test.ts` | 显式重新保存 token 是配置错误连接的重试：真实 reloader、AdminServer 与 Discord 连接管理器（Gateway 先以 4014 关闭、随后可连）下，保存同一条目让管理器用同一 token 新开一次会话并回到 `connected`、文件与 revision 不动；连接为 `connected`/`network_error` 时未变的 token 不交给管理器，`config_error`（`intent_missing`/`gateway_refused`/`unauthorized`）时各交一次，一次性、之后的普通应用不重复；Telegram 同一规则 |
| `admin/chats-discord.test.ts` | `?host=discord` 的 Chat 管理：列表一次一个宿主（Discord 项没有 Telegram 专有字段）、增删改写 `discord.chats[]` 且 ID 全程是字符串（数字 ID、`topic_ids`、重复被拒）并热应用；`participation` 对 Discord 收 `at_only`、拒 `ask_only`（Telegram 反之）；`mcp`、`group-memory` 写进 Discord 条目，`decision-gate` / `proactive-reply` 对 Discord 返回 `invalid_host`；删除 Discord 频道清掉其数据（含消息编号与公会记录、Memo）而数值相同的 Telegram Chat 完好 |
| `admin/recurring-hosts.test.ts` | 已保存的循环闹钟视图：Discord 闹钟的 `telegram_chat_id` 为 `null`、`host_chat_id` 是频道 Snowflake（列表、详情一致），Telegram 行不变；列表 `?chat=` 随 `?host=` 读，非法值 400 |
| `admin/hosts-legacy.test.ts` | 旧客户端的读法不变：群聊记忆/Alarm 列表的 Telegram `chat` 仍收任意有符号 64 位整数并保留原错误码与文案，只有 Discord 的 ID 按 Snowflake 读；群聊记忆开关、辞典查询与设置对 Telegram 保留原文案；`host` 不带 `chat` 的辞典设置读写被拒（不再静默落到全局）；Memo 创建的 Telegram `chat_id` 仍至多 16 位 |
| `warnings-discord.test.ts` | Discord 常态警告：`agent.send_max_text_length` 显式大于 2000 且 Discord 已配置时出现，载荷带设置值与 2000，等于 2000、未设置、只配 Telegram 时不出现；Discord 的网络/配置错误警告按原因（含 `gateway_refused`、`intent_missing`）给出，与 Telegram 的互不触发，停用不警告 |
| `doctor-discord.test.ts` | Doctor 的 Discord 探针对着两个 REST 读的替身：无 token 跳过、可读 token 才探测、读不出的 SecretRef 是配置错误；报告 Bot ID、应用 ID 与 Message Content intent（两个应用 flag 任一都算开启，缺失则失败并指向 Developer Portal），Interactions Endpoint URL 已设置时进提示而不失败（且不回显 URL），token 被拒时不读应用 |
| `group-memory/tool-errors.test.ts` | Faux Provider 请求不存在的日历日期时收到 `search_group_memory` 的原始校验文案，并产生 `group_memory_search_error` 审计行 |
| `group-memory/tools-search.test.ts` / `group-memory/tools-search-timezone.test.ts` / `group-memory/tools-read.test.ts` / `group-memory/execute-guard.test.ts` | `search_group_memory` 日期/范围展示、关键词零命中的放宽检索提示（有/无日期、命中与无关键词时不出现）、30 小时制三种取值的带日期搜索（06:00 两侧边界、Chat 时区、首条原文缺失时按归档日期、他 Chat 同 id 消息不影响归属、Chat 换时区后按首条消息时间而非归档日期归属、按时间顺序、热应用、不带日期不受影响、结果说明覆盖时段）、`read_group_messages` 回放与越界/过宽拒绝、消息头的本地时间与成员 token、信封转义（显示名与正文不能闭合 `<untrusted_group_messages>`）、审计行、未启用群聊记忆时只剩两个原始消息工具；`execute` 按名称拒绝这三个读原语（`execute-guard`） |
| `group-memory/recall-images.test.ts` | 回忆图片引用（A2）：31 小时前发送、来源 Context 消息从未进入当前 Context 的图片在回放后得到可解析的 `img_`，经真实 `resolveMedia` 交给 `image_generate.input_image_refs` 并被接受；窗口外只显示标记；Bot 自己发出的图片同样签发；单次 20 个上限与超出提示；`context_refs` 的 `kind`/`media_id`/`source_seq`/`expires_at` 落盘断言；他 Chat 的 message-id 区间读不到行也签不出引用 |
| `group-memory/member-messages-query.test.ts` / `group-memory/member-messages-tokens.test.ts` / `group-memory/member-messages-exposure.test.ts` | 按成员回忆原始消息（A3）：只返回本 Chat 该成员 `visible = 1` 的消息、他 Chat 同一宿主用户查不到、返回的消息 id 可直接作为 `read_group_messages` 区间；关键词 ASCII 大小写不敏感 OR 且 `%`/`_`/`\` 按字面匹配；Chat 时区跨日的 `since`/`until` 闭区间；`ignored_user_ids` 拒查、未知与畸形 token 的明确说明、超出安全整数/SQLite 行 id 的 token 边界、上限截断提示与图片上限提示；`group_memory.enabled` 关闭时两个原始消息工具仍可用；Telegram 与 Playground 两套成员 token 的渲染与解析、跨 Host 发送者行拒绝；信封转义；真实查询计划走 `message_revisions_sender_idx`、不扫 `messages` 且没有 `USE TEMP B-TREE FOR ORDER BY`；Discord 发送者与 Telegram 同号时，Telegram Chat 按 `uid:` 查不到它（宿主是成员身份的一半） |
| `group-memory/retention.test.ts` | 在线保留完全不删除 Message/Revision/Media，含未被任何记忆覆盖的旧消息 |
| `memo/store.test.ts` | Chat 隔离、短期 TTL 与永久条目、搜索（关键词与半数阈值、大小写、日期范围、排序与 limit）、更新（`ttl_seconds` 与 `null` 提升为永久；文本编辑省略 `ttl_seconds` 时保留原到期时间，小时级与同天数条目都精确到毫秒）、删除幂等、过期清理 |
| `memo/injection.test.ts` | 只列短期未过期条目、10% 预算隐藏最早条目并给出隐藏数、增量新增/更新/删除与空增量、`null`/落后 `head_seq`/`pending` 触发完整刷新、列表仍在保留窗口时不刷新；放不下的增量不把丢弃的变更标为已通知、单个超大变更不挡住较小的变更，截断增量跨批次及 SQLite 重开逐步通知新增/修改/删除，不重复已输出部分 |
| `memo/tools.test.ts` | `read_memory` 记录已读、`update_memo` 拒绝未读与读后被 Admin 修改、`delete_memo` 无需已读且幂等、Chat 移出配置后写入被拒、`tool_calls` 审计行 |
| `memo/blobs.test.ts` | 同 Chat 按 sha256 去重、跨 Chat 复制隔离、路径逃逸拒绝、detail 变化只清理无引用 Blob、sweep 的删除时引用/保护窗口复查、去重重用刷新保护窗口、`deleteChatFiles` |
| `memo/migration.test.ts` | 046 之前的库升级：同一 Chat 两个 Topic 的旧记忆合并、id/content/期限保留、`memories` 表消失；047 为既有 Blob 回填 `last_saved_at` 并保留文件/行 |
| `memo/chat-delete.test.ts` / `admin/chats-lifecycle.test.ts` | Admin 删除在迁移别名、慢速 abort、重授权和重试场景下保留或清理正确数据；手改配置停止 queued/running 工作但保留数据；群聊记忆开关变更中止 running Invocation、驱逐 Agent 并重建 Context |
| `memo/write-contracts.test.ts` | 同毫秒/回退时钟下修订递增、Admin 修改使读取失效、连续模型更新必须重读；完整 ASCII/CJK/转义 detail 经 execute 落盘及审计、超限拒绝、其它能力默认额度不变 |
| `memo/image.test.ts` | 图片准备与文件写入/重命名/重复副本清理期间撤权或取消，拒绝元数据写入、错误审计、无孤立文件且并发赢家不受损 |
| `replay/memory.test.ts` / `replay/tools-memory*.test.ts` | 到期边界、日期上界与线上一致，两个读原语 dispatch 完整；场景图片保存后读取相同字节、缺失/跨场景拒绝、两阶段 fidelity 与生产表无写入 |
| `tasks/{long-tasks,scoped-lifecycle,timers}.test.ts` | 任务/receipt 的 JSON 边界、终态 CAS 与唯一 receipt、plugin/Conversation/caller scope、quota（含取消记录）及外部 completion handle；complete/fail/cancel 竞争只写一个终态 receipt，只在状态成功变化后唤醒；`processDue` 到点完成 timer 任务并唤醒、跳过未来的 timer，`nextDeadline` 取最早等待的 timer，单宿主实例只完成自己的 timer |
| `tasks/migration*.test.ts` | 使用历史迁移建立 019/020 测试库再升级至 022：ID、owner、取消后 Invocation 关联、四态迁移、NULL 创建者、丢弃旧旁路观察（含非法 payload）、canonical history/refs/正常审计与任务回执整行保留，并验证 022 为每个 receipt 建立唯一 `bucket_id`、重复打开及新库无旧表、Drizzle CHECK/partial index 与 SQLite 一致性 |
| `tasks/delivery.test.ts` | 创建 Invocation 删除后的外部 complete/fail 真实内部链路、普通 assistant 不直发、目的地移除、queued 管理取消与 running AbortSignal 审计结算 |
| `tasks/runtime*.test.ts` | Scheduler 单一循环、Chat 串行/全局并发、同一 Conversation 运行中 attach 多个独立 receipt、closing 保持 pending、跨 Topic 串行、receipt 优先级、sleep 交界、busy timer 完成不空转、pending/claimed 的重启恢复、未消费 receipt 转移归属、Admin 取消当前会话仍保留未 claim 的 pending receipt |
| `tasks/context*.test.ts` | receipt opening 与后续普通注入的 canonical history/context refs/model audit、不可信数据边界、caller 清空、mention/bypass 不泄漏到普通批次、mention 仅首次成功文本发送、冻结预算豁免及 turn/send/context/wall-clock 限制 |
| `tasks/hot-injection*.test.ts` | 同一运行的多 receipt 等工具链结束后逐条独立注入、receipt 不触发 send barrier、独立 checkpoint/mention、idle grace 唤醒并正常完成、模型失败时未消费回执重排、`/pause`/Admin cancel 防止回执复活、跨回执与普通批次的 caller/budget/zzz 恢复 |
| `alarm/alarm.test.ts` / `alarm/context*.test.ts` | Alarm 输入与 ownership、列表/取消四态、canonical context_messages 保存与跨 Invocation/重启复用、checkpoint GC/话题清空遗忘、send 不泄漏、Admin 投影、pending/claimed 保留与终态 retention |
| `alarm/{scheduler,scheduling-behavior,runtime}.test.ts` | 到期 Alarm 领取为 Invocation 且不动该 Topic 的 Conversation，暂停、Chat 移除与 Topic 移除时取消到期 Alarm，firing 中的 Alarm 恢复为 `fired`/`outcome_unknown` 而不回到 pending；已领取的 Alarm 先于已排队的普通 Invocation 启动、睡眠时仍启动，同 Chat 有运行中的 Invocation 时等释放后再领取，领取后暂停以 `cancelled`/`chat_paused` 关闭，Invocation 的任何终态都关闭 Alarm 且不重试；Alarm Invocation 绕过每日 Token 闸门而普通 Invocation 仍被阻断 |
| `alarm/{admin,send-mention}.test.ts` | Admin 列表 pending 优先且新 Alarm 到达时仍按同一快照分页，取消原子地只作用于 pending 并记录 admin actor，HTTP 路由的鉴权、Origin、方法与 404/409/wake 语义；首次成功的文本发送前缀目标 mention 而后续发送不加，文本发送失败后重试首次联系，加 mention 时保留 MarkdownV2 解析，长度与空行检查在加前缀之后执行 |
| `alarm/admin-hosts.test.ts` | Alarm 管理视图跨宿主：每项 `chat` 带 `host_kind` 与字符串 `host_chat_id`，冻结字段 `telegram_chat_id` 只在 Telegram 行有值；`chat` 过滤按宿主（缺省 Telegram，Snowflake 当 Telegram ID 被拒），`host` 单独过滤 |
| `alarm/host-wording.test.ts` | Alarm 工具描述按宿主措辞：Telegram 字节不变，Discord 说 Discord 用户且不含 Telegram |
| `prompts/template.test.ts` | Prompt 模板白名单变量渲染、未知与格式错误表达式拒绝、运行时 prefix 不渲染且全局人格先于 Chat 指令、两层最终渲染为空时省略人格分区、组装时只剥离 global/group 两层的注释（prefix 原样）、覆盖按原文返回且注释里的模板表达式不参与校验、 NUL/BOM/未知变量/超长/空 global 拒绝 |
| `prompts/markdown.test.ts` | HTML 注释剔除、纯注释行移除、跨行注释与未闭合注释保留 |
| `tui-*.test.ts` | `configure` 向导输出可被 `loadConfig` 接受、非法配置不落盘、会话期间被改过的文件不被覆盖、reasoning 选项按弱到强映射为 Pi thinking level、模型追加到配置的 API root、Provider `/models` 拉取鉴权校验与去重、serve takeover 参数的解析与拒绝、没有 agent 模型时各档仍可选；向导里输入的 Secret 按使用位置派生条目名，header Secret 建议 `<alias>-<header>` 且已占用的名字不能保存（`tui-secret-ref`） |
| `mouthpiece/{drafts,guards,model-failures,surface}.test.ts` | 嘴替草稿走真实 `AdminServer` + `SqliteStore` + Faux Provider。`drafts`：Faux 实际收到的 system prompt 含嘴替框架与渲染后的全局人格（HTML 注释已去、模板变量已填）、不含 core protocol/capabilities/product knowledge/人格分区标题；意思在 `<owner_intent>`、材料在 `<untrusted_reference>`，含闭合标签或伪造块的文本解码后与提交逐字相等且标签各只出现一次；不带工具；用全局 agent 模型与 thinking 级别（Chat 覆盖与 Tool Model 不参与）；成功与失败各落一行 `role = 'mouthpiece'` 的 `model_calls`（无 Invocation、Token 与响应一致、`request_json`/`response_json` 为空，即使开了报文记录），除 `model_calls` 外每张表行数不变、`conversation_contexts` 行不变；没有 `telegram` 段时可用；草稿经脱敏。`guards`：缺失/空白/超长/多余字段/非 JSON 的 body 为 400 且不调用模型、不写审计，最坏转义的合法请求可通过、超限 413；无凭据 401、缺 `execute_paid_operations` 的 key 403、跨源 403、`GET`/`PUT` 405，Session、同源、`read_paid` 与 `all` key 成功。`model-failures`：全局 agent 模型未配置或未注册为 409 且无审计行；Provider 抛错、`error`/`length`/`toolUse`、空输出各自的稳定错误码与已关闭的审计行，错误详情脱敏，截断仍保留用量；客户端断开中止 Provider 调用，120 秒超时在适配器无视取消时仍落审计，3 个在途上限与 Admin 停止时的中止和排空。`surface`：路由表行为 `paid` + `confirm`，MCP 工具 `surowan_mouthpiece_draft` 无 `confirm` 或权限不足时不发起调用，确认后返回草稿 |
| `schema/migrations-mouthpiece.test.ts` | 迁移 070：从 069 形态的 `model_calls`（含挂 Invocation 的行与其它每种 role 的独立行）升级后逐列不变，索引与对 `invocations` 的级联仍在，`mouthpiece` 可写入，未知 role 与未知 state 仍被 CHECK 拒绝 |
| `apps/admin-next/src/lib/*.test.ts` | Admin 前端纯函数：初始语言解析（存储优先、中文浏览器选 zh-CN、未知存储值与不可用存储回退到浏览器语言）、模型元数据表单转换（缺失 limit 不静默补默认值、tool-schema profile 往返）与 Invocation 时间线（损坏的 send 参数不抛错、非法时间戳仍稳定排序、事件 key 唯一）；Invocation 实时刷新的合并重取（`coalesced-refresh`）：在途重取期间的事件不取消在途请求、只补一次尾随请求，重取落定后下一事件立即开始，失败不卡死后续重取；Harness 草稿边界（`harness`）：放宽的字段接受超过旧上限的值，runtime 依赖的上限仍强制；Invocation 对话视图（`invocation-chat`）：没有批次行的旧运行把新消息作为一批放在历史之后，attach 的批次按来源批次拆分消息、按注入时间拆分活动，未知批次的消息回落到开场批次，模型未读的批次被标记且没有活动，`send_reply` 显示为带全部 part 与投递的一条回复而被拒的 send 仍显示，步骤标出 Skill 与能力、畸形参数降级为工具名，运行中追加时步骤组保留 key，工具步骤与回复带模型收到的结果（否则用调用记录），无法解析的时间戳不抛错且活动留在开场批次 |
| `apps/admin-next/src/components/image-settings/sync.test.ts` | 图片设置「同步能力」的合并：旧模型（无 `sizeControl`/`outputSizes`）从端点补齐、能力一致与仅顺序不同都不算改动、同一 upstream 的两个供应商各用自己端点、供应商消失/端点不可用/读取失败保留旧能力并报告原因、一个 upstream 失败不影响其它行、更新只替换能力、行序与结果一一对应 |
| `apps/admin-next/src/components/{chats/mcp-binding-draft,decision-gate/fields,mcp-servers/draft}.test.ts` | 面板表单草稿：未改动的 MCP 绑定连同策略覆盖往返，取消选择某个 Tool 只丢该 Tool 的覆盖而通配绑定保留全部，对话框打开期间出现的 Server 可以绑定，发现无结果时 Tool 选项回落到已保存的选择（`mcp-binding-draft`）；闸门草稿中只差首尾空白的问题与带尾随零的数字不算改动，编辑其它字段时未动的问题不进 patch，编辑问题时发送规范化文本，非法编辑不进 patch 但仍算编辑（`decision-gate/fields`）；MCP Server 草稿保留通配 Server 的逐 Tool 覆盖，全部 Tool 且没有行时请求删除覆盖，显式列表可以为空，选中 Tool 的草稿发送列表与策略而不动默认值，只改展示字段（含单独切换 skills 开关）不改变连接也不重连（`mcp-servers/draft`） |
| `apps/admin-next/src/locales/catalog.test.ts` | 文案目录：带标记的键不经 `t()` 渲染，`count:` 值是数字而非格式化字符串，每种语言恰好有英文的全部键并保留每个插值变量与已翻译句子的标记标签，阿拉伯语为每个复数与计数基础提供全部六个 CLDR 类别 |

跨模块改动完成后运行全部测试与 TypeScript 检查。最终验收前先冻结源码与测试树，禁止并发创建、编辑或删除临时 `*.test.ts` 探针：Vitest 的发现和加载分开进行，发现后删除会令整轮以缺模块失败；临时探针应在全量发现前移除，或放在 include 之外单独执行。

## 配置验证

```bash
node src/cli.ts check-config --config dev-data/config.jsonc
```

检查：

- 输出 `status = ok`。
- `config_hash` 与预期文件一致。
- Chat ID、Topic、Provider alias、Model ID 和 MCP Tool policy 未被错误引用；Chat 的 `provider`/`model` 必须成对出现且引用存在，`thinking_level` 必须被该 Chat 解析后的生效模型接受，不成对或组合不合法会被严格拒绝。
- `agent.context` 与 `agent.rate_limits` 的越界值被拒绝；已删除的 `agent.max_turns`/`agent.max_sends`/`agent.timeout_seconds` 会被严格对象模式拒绝，旧配置必须一起改。
- 配置改变后，不要继续使用旧进程的哈希。
- 热更新白名单字段改完后，用 Admin「Apply config file」（或 `/model`）应用：日志出现 `config_reloaded`，`active_hash` 反映新配置；没有待重启字段时它与 `check-config` 的文件哈希一致，有待重启字段时两者不同，且这些路径出现在 `restart_required` 里。

## Doctor

按 [运行与运维：Doctor](operations.md#doctor) 执行检查；需要核对 Prompt 模板时使用该节的 `--output-agent-prompt` 命令，避免把 Prompt 正文转发到共享日志。

通过标准：命令成功退出、JSON 中 `status = ok`，以下检查均通过（下文注明按条件跳过的探针除外）；启用 Prompt 输出时还应核对 `agent_prompt` 的渲染结果。

检查覆盖：

- 配置文件权限（非 Windows：配置文件 `0600`、父目录 `0700`）与 `data_dir` 不得授予 group/other 权限（非 Windows），不满足即失败。
- 全部 Provider（`api_key`，custom Provider 另含 headers）与全部 MCP Server（stdio 的 `env`、HTTP 的 `headers`）的 SecretRef 都能解析，任一无法解析即失败。
- SQLite/FTS/磁盘。
- Sharp、FFmpeg、FFprobe、python-lottie。
- 内置用户手册包（`src/manual/`；缺失时失败并提示运行 `pnpm run manual:prepare`，成功时报告 `manual_documents`）。
- 每个配置了 text 模型的 Provider 各一次连通探针。
- Agent 严格 Tool Call（按全局默认与每个 Chat 实际选用的模型/思考组合去重探测，同一组合只探一次；解析后 `provider`/`model`/`thinking_level` 不完整的组合不探测）。
- 工具注册表容量：每个已配置的 Agent 模型在每个 Host 下的基础注册表（不含 MCP Tool）都须在注册表上限内（工具数，以及估算 token 不超过模型 context window 的 10%），否则失败。
- Vision 图片请求（仅在配置了 Vision 模型时发送；未配置时 JSON 报告 `vision: null`）。
- Telegram Bot Token：没有 `telegram` 段或没有 token 时跳过探针，JSON 报告 `telegram_status = "disabled"`、`telegram_bot_id = null`；有 token 时执行 `getMe`，成功报告 `telegram_status = "connected"` 与 Bot ID；SecretRef 无法解析时 Doctor 失败。
- Discord：没有 `discord` 段或没有 token 时跳过探针，JSON 报告 `discord_status = "disabled"`；有 token 时向 Discord REST 取 Bot 自身与应用信息，成功报告 `"connected"`、`discord_bot_id`、`discord_application_id` 与 `discord_message_content_intent = true`；token 被拒绝（401）或应用没有开启 Message Content intent 都是 Doctor 失败，SecretRef 无法解析同样失败；应用设置了 Interactions Endpoint URL 不失败，但 `discord_hints` 说明命令因此收不到，并常驻提醒频道权限与双实例没有冲突检测。Doctor 不连 Gateway，也读不到具体频道的权限覆盖，这些只能在真实环境验收（见下）。工具注册表容量检查按每个 Host 做，Discord 用 `unwiredImHost`。
- 全部已配置 MCP Server（Telegram 停用时仍检查；不可达报告为警告项而非失败）。
- 入场闸门：`telegram.decision_gate` 开启（全局或任意 Chat）时解析 `api_key` 并向 `base_url` 发一次最小决策请求，成功报告 `decision_gate.status = "connected"` 与模型/地址；未开启时报告 `"disabled"` 且不发请求。引用悬空、鉴权失败（401/402）、网络错误或响应不合法都是 Doctor 失败，不降级为警告；这是唯一能发现「闸门静默失效」的自动检查。

Doctor 成功只证明连接与最小能力，不证明真实群聊调度、Reply、Sticker capability 或“不回复”行为。

## 本地服务冒烟

按[运行与运维：启动与停止](operations.md#启动与停止)启动服务。以下是通过标准；运行方式、停止步骤与 lock 排障以该页为准：

1. Telegram 已启用且首次连接成功时，出现一次 `startup_catch_up_completed`，随后出现一次 `serve_started`（`mode = "connected"`）。Telegram 停用（没有 `telegram` 段或没有 token）时不做补拉，只出现一次 `serve_started`，`mode = "disabled"`、`bot_id = null`。`mode` 取 Telegram 连接状态：`connected`、`disabled`、`network_error` 或 `config_error`（后者另带 `reason`）；同一条事件还带 `discord_mode`（同样四种取值，`config_error` 另带 `discord_reason`）与 `discord_bot_id`，两个宿主的连接互不影响。
2. Telegram 已连接时 `bot_id` 与预期 Bot 一致；`config_hash` 与 `check-config` 一致。
3. 运行 30 秒以上没有退出/重启。
4. 同一 `data_dir` 上启动第二实例被 `ServeLock` 拒绝；带 `--takeover` 启动会停掉运行中的实例并在同一 `data_dir` 上接管（旧进程 `takeover_requested`、新进程 `takeover_completed`）。
5. `Ctrl+C` 后 Scheduler、数据库和 lock 正常收尾。

长期进程的运行方式见[运行与运维：长进程运行约定](operations.md#长进程运行约定)；不要让测试命令无限阻塞。

## Admin Panel 冒烟

先运行 `pnpm run admin:build` 产出 `apps/admin-next/dist`，再按[运行与运维：启动与停止](operations.md#启动与停止)启动服务。验证：

1. 出现一次 `admin_started`，host/port 与配置一致。
2. 首次打开 `http://127.0.0.1:<port>/` 渲染的是普通登录页（用户名/密码表单与 “Sign in with a one-time code”），`GET /api/auth/session` 不带任何建号状态，与已有账号的实例返回同一份文档。在另一个终端运行 `node src/cli.ts pairing create --web --config dev-data/config.jsonc`，输出 `account: { username: "admin", created: true }`，点 “Sign in with a one-time code” 粘贴 `code` 后进入面板。
3. 登录后 Overview 显示 Invocations / Stored messages / Cached media analyses 统计卡，以及 Invocation states、Configured sticker index states、Top tools 表和 7d/30d Usage 图表。
4. Tool session 详情六个 Tab（Overview / Tool calls / Model calls / Telegram sends / Agent transcript / Frozen context）各自渲染；默认落在 Overview 时间线。
5. 消息搜索命中当前 Chat 的文本，详情展示全部 Revision；列表与 Revision 显示并复制发送者的 Telegram User ID（频道身份明确标为 Chat ID）。Invocation Overview 与 Frozen context 复制冻结快照的 sender ID，缺失 ID 不提供复制按钮；剪贴板失败明确提示手动复制。
6. Bot sticker sets 页面（Telegram 分组下）说明列表保存在 `telegram.sticker_sets` 并立即生效；可添加（名称或 t.me 链接）、改昵称与备注、删除 Set，索引列表按 Set 与 `index_state` 过滤后行数变化。
7. Group memory 页按 Chat、日期与摘要过滤；查看原文区间、修改 summary、删除事件；在 Chats 页切换群聊记忆开关后 running Invocation 被中止、Context 重建且无需重启。
8. Memories 页面按 Chat 与状态（Active / Expired / Short-term / Long-term）过滤；新建/编辑/删除条目后列表刷新；列表只显示 summary，打开详情显示 Markdown 全文，`pwblob://` 图片经 `/api/memories/blobs/:id/content` 渲染；不再出现 `long_ttl` 警告标记。
9. Overview 的 Bot status 卡片显示 `sleeping`/`awake` 与 `sleep_until`，睡眠时 `Wake now` 带二次确认；同时列出所有 `chat_pause` Chat 与暂停时间。
10. Alarms 页面按 state/Chat/Target 过滤，pending 优先置顶，展开显示完整诊断并链接到对应 Tool session；取消只对 pending 开放且需二次确认，对非 pending 给出 409 冲突提示。
11. Bot admins 页面能添加/移除管理员：写回 `telegram.admins` 并热应用，命令权限无需重启即更新；列表在下次进入页面时反映文件值。
12. Providers 页面列出 Provider 与模型，Models 页面按 Agent / Vision / Tool 三张卡片显示当前模型与思考强度；在 Models 页或 Providers 页模型行的 “Use as” 切换 agent / vision 模型后 `config.jsonc` 的 `agent.provider` / `agent.model`（或 `vision.*`）被改写，页面立即反映新模型，后续 Invocation / vision 分析使用新模型，重启 `serve` 后仍然生效；Provider 增删、连接字段与模型列表的修改均热应用（在用引用仍受校验保护）。`PUT /api/model` 将全局 thinking 重置为最弱档，并将继承全局模型且不兼容的 Chat thinking 覆盖在同一次写入中重置为最弱档，弹窗列出受影响 Chat 与前后值；兼容档位和独立模型覆盖保持原值，最弱档按新模型的支持列表选择（不必是 off）。`PUT /api/thinking-level` 仍只写全局 thinking，保留 Chat 覆盖。未覆盖的 Chat 在 `/status` 中显示新的全局值，Chat 覆盖也可通过 Chats 页、配置文件或 Telegram `/model` 维护。Settings 页的 `Configuration file` 卡片显示 generation、active hash 与 file hash；改一个白名单字段后点 `Apply config file`，应用列表出现该路径，改一个 restart 字段则出现在待重启列表。
13. Conversation Contexts 页面按 chat 过滤，列表按最近活跃倒序并用 Previous/Next 翻页；详情显示 head/next seq、保留消息数与 capability refs，展开消息看到 `payload_preview` 与截断标记，且不出现已 GC 的行。
14. 登出后访问深链接回落登录页；重新登录恢复访问。
15. `admin_users.password_hash` 使用 Argon2id 格式，`admin_sessions` 只有 64 位十六进制摘要。
16. Manage → Chats 并排显示 Saved settings 与 Running settings：新增 Chat 后文件保存且运行态立即生效（状态为 Active，无待重启项）；删除 Chat 后文件保存且运行态立即移除、该 Chat 的运行与任务被停止，确认框明确提示 Memo Pad 与 Blobs 一并删除；修改 Topic 白名单后文件已保存但运行态不变；已有 active Chat 切换模型/thinking 后运行列同步，恢复 Global default 清除两种覆盖。删除需确认且保留其它 Chat 的历史；只剩一个已保存 Chat 时面板禁用它的删除菜单项，但 API 本身允许删到白名单为空。并发编辑/删除冲突不能覆盖新文件；保存后应用失败要显示两种状态，Settings 应用成功后刷新 Chats。待重启横幅列出字段，只在有 supervisor 时提供 Restart now。

未构建 bundle 时静态路由返回 503 `admin_bundle_missing`，API 仍可用；这不是启动失败。

### Admin Panel 浏览器 E2E

```bash
pnpm run admin:build        # 前置：E2E 驱动已构建的 dist（真实静态托管）
pnpm run admin:test:e2e     # Playwright 冒烟套件（apps/admin-next/e2e/**/*.e2e.ts）；先确保锁定版本的 Chromium headless shell 已装
```

这一层只在本地运行，是 agent 开发流程的一环：GitHub Actions 不跑它，改动 Admin Panel 前端后由开发者在提交前自己跑。浏览器层只保留冒烟，用来证明登录路径可用、每条路由在生产构建产物与生产 CSP 下能渲染且不报错、不发写请求，以及开发者开关打开时 Agentation 工具栏能在同样条件下加载；它不判断界面文案、布局或交互体验。套件由以下 spec 组成（以 `apps/admin-next/e2e/*.e2e.ts` 为准）：

- `00-auth.e2e.ts`：走一遍登录路径——全新实例用一次性 web 码建出 `admin` 并登录一次，密码登录，错误密码留在登录表单内，会话被撤销后回到登录表单。元素只按稳定属性定位（`autocomplete`、`type="submit"`、`data-testid`、`[data-route-error]`），结果经 session API 断言，不依赖可见文字或 locale。
- `01-routes.e2e.ts`：由文件内的路由表为每个面板路由与深链接生成一条用例。每条都在生产构建产物与生产 CSP 下带着已登录会话加载，断言 `main` 已渲染且非空、页面上没有 `[data-route-error]`、没有 status ≥ 400 的 API 响应、没有发往 `/api/` 的写请求、没有跨源请求、没有 console error、没有未捕获的页面错误；不做文字断言。
- `02-agentation.e2e.ts`：`developer.agentation` 关闭时已登录外壳不请求工具栏分块、页面上没有 `[data-feedback-toolbar]`；经 `PUT /api/developer` 打开后，同一外壳在生产 CSP 下只请求一次工具栏分块、工具栏根节点可见，且没有 console error（CSP 拒绝也算）、未捕获错误、写请求与跨源请求。`[data-feedback-toolbar]` 是库自带的标记，不含文案。文件结束时 `stopServer`，重复运行从关闭状态开始。
- `30-dev-mock.e2e.ts`：`pnpm run admin:dev:mock` 的命令生命周期，使用固定的 127.0.0.1:5273。`testMatch` 没有排除它，默认套件（`pnpm run admin:test:e2e`）已包含它，与其它 spec 文件并行；本地跑任何 E2E 前先停止占用 5273 端口的开发服务器（`admin:dev`/`admin:dev:mock` 的 Vite 都用这个端口），单独复现时用 `pnpm run admin:test:e2e 30-dev-mock --workers=1`；不终止其它进程。它通过真实 Vite 页面验证命令打印的 `ADMIN_DEV_MOCK_CODE` 完成首次登录、测试数据列表、Vite 热更新客户端与 Origin 保护，并验证 stdin EOF、端口冲突、后端意外退出时的两端收尾；生成消息页截图与 `mock-dev-lifecycle` JSON 验收产物，保存在 `playwright.config.ts` 的 `outputDir`（系统临时目录下 `surowan-admin-e2e-results`）中。
- **真实后端夹具**：每个 spec 文件由 `apps/admin-next/e2e/helpers.ts` 按需派生一个独立的 Node 子进程运行 `apps/admin-next/e2e/server.ts`，它创建临时目录 + 临时 SQLite，加载 `test/fixtures/admin-seed.ts` 的合成数据（各列表与详情页都有代表性行），构造 `SqliteStore` / `AgentModelSwitcher` / `ConfigReloader` / `AdminServer`，在回环地址随机端口启动，并同端口暴露仅测试使用的 `/__e2e/**` 状态与控制钩子（如 `/__e2e/ensure-admin` 按 `admin-account` 的方式建号、`/__e2e/pairing-create` 对本服务器的配置与数据库运行真实 CLI）；同一 worker 切换到下一个文件时关闭上一台，worker 退出（含被强杀导致 stdin 关闭）时夹具自行优雅关闭并清理临时目录。**不读 `dev-data/`、不启动 `serve`、不触碰 8787 或任何用户进程。** 夹具同时供 `pnpm run docs:screenshots` 与 `pnpm run admin:dev:mock` 使用，所以 `e2e/server*.ts`、`e2e/helpers.ts`、`e2e/docs-locale*.ts` 与 `e2e/models-fixture.ts` 一并保留；只为已删除用例服务的假服务与辅助文件不保留。
- 每个 spec 文件都是全新数据库，文件之间不共享任何状态，与执行顺序无关；`globalSetup` 只检查 `dist` 已构建。`00-auth` 自己从匿名访问建号，不用 `signedIn`；其余需要会话的用例用 `test.use({ signedIn: true })` 让 helper 先调 `/__e2e/ensure-admin` 钩子（按 `admin-account` 的方式建号，已有账号时什么也不做），再通过真实密码登录生成本文件的 storageState。
- 用例文件名以 `.e2e.ts` 结尾、目录独立，Playwright `testMatch` 单独声明，**不会**被 vitest 与 `pnpm test` 发现；`workers` 取 `availableParallelism()`，文件间并行、文件内串行，端口随机，不与固定端口冲突（例外是 `30-dev-mock`，它固定使用 127.0.0.1:5273，见上文）。`playwright.config.ts` 只为失败的用例保留 trace 与截图，产物写到仓库外的输出目录。
- 断言不得依赖可见文字、无障碍名称或 locale：改面板文案、布局、样式或交互细节都不需要动浏览器层；其中可测的契约（API 状态码、错误码、落库与审计状态）写在 vitest。界面观感与交互体验靠 `pnpm run docs:screenshots` 的截图与人工走查确认。浏览器之外的 API 契约只由 `test/admin/` 断言：CSP 与静态层在 `test/admin/admin.test.ts`，会话门 401 与跨源 403 在 `test/admin/auth.test.ts`，审计只读路由的 405 在 `test/admin/auth.test.ts`，API 密钥在 `test/admin/api-keys*.test.ts`，Playground 房间在 `test/admin/playground*.test.ts`。
- **种子时间基准**：`test/fixtures/admin-seed.ts` 的时间要么全部从当前时钟推导，要么全部是无关运行时刻的固定值。承担「仍然有效/未过期」语义的字段必须用运行时的 `Date.now() ± 偏移`（如批量 Memo 行的 `expiresAt`）；固定时间戳只用于「已过期/历史」这类永远成立的行。写死的未来时间会随时间穿过真实时钟，让整批种子在某个真实日期之后整体变成过期数据。
- `test:e2e` 先跑 `playwright install --only-shell chromium`，再跑 `playwright test`：浏览器版本跟随锁文件里的 `@playwright/test`，升级后缺的 headless shell 会自动下载，已装时是不联网的空操作。下载失败（离线、镜像不可达）时套件无法执行，属于环境前置问题而非代码缺陷。

## Invocation 重放与 API 密钥冒烟

密钥在面板的 **Manage → API keys** 页创建与撤销；重放仍只有携带密钥的 CLI/API 入口。以下检查不需要 Telegram：

1. 在 Manage → API keys 点 **Create API key**（名称 1–80 字符）→ **Create key**：**Save your API key** 弹窗是明文唯一一次出现，**Copy API key** 可复制，Done/关闭/刷新后不可再取回，`localStorage`/`sessionStorage` 里不出现 `pwk_` 明文；列表只显示 Name/Prefix/Created/Last used/Status 与操作，未使用时显示 Never used；**Revoke** 需在确认框确认，撤销后同一 key 的下一次请求立即 401，行保留并显示 Revoked。接口契约见 [admin-panel.md](admin-panel.md#程序化-api-密钥)。
2. 用该 key 与 `surowan-utils invocation list/get` 能读到 Invocation；read key 访问 `/api/overview`、`/api/memories` 返回 200，访问 `/api/api-keys`/`/api/auth/*` 返回 403；同时带有效 Session Cookie 也不会越过 key 的模式。
3. 先免费 preflight/prompts 核对公开场景与 `source: active` 当前模板；取得目标/次数/覆盖的明确授权后，对仍保留开场公开消息的已完成 Invocation 执行 replay（真实调用模型、按 Provider 计费）：返回 `version: 2`、`scene`、当前模型与 `fidelity`；合成 send 只在 `outputs`，生产业务表、Context/refs、审计与预算不变。关闭调试录制、无源 model call 或清除调试报文都应仍可重建。
4. 开场缺失/损坏、未完成、当前 Chat/Topic 不允许时，预检与 CLI 分别给出 `replay_scene_unavailable`/`replay_scene_invalid`/`replay_source_unfinished`/allowlist 错误且不发模型请求；不读私有 Context、`request_json` 或旧 replay payload。检查冻结历史/开场优先、后续 edit/attach 排除、保留媒体场景内按需读取与 reply 校验，图片失败或文本模型明确降级。
5. 用 `invocation list --search '<关键词>' --at '<公开消息时间>'` 定位目标：命中项带 `matched_messages`（incoming/bot 与 bot 条目的 `telegram_send_id`），非法日历、`--at` 与 `--from/--to` 同用被拒绝，无搜索或时间过滤时 item 不带 `matched_messages`。用 bot 条目的 `telegram_send_id` 执行 `invocation preflight <id> --before-send <send id>`：`scene.slice` 与 `history_count: 0`，输入只含该发言之前的公开消息；再执行 `invocation replay <id> --before-send <send id> --confirm-paid`（真实计费），确认输入不含原 Bot 回答、更早历史与窗口外的热注入，生产业务表不变；窗口为空或目标非法分别得到 `replay_slice_empty`/`replay_slice_target_invalid` 且不发模型请求。
6. 重放运行期间再次发起重放得到 429 `replay_busy`；模型请求失败或超限时响应仍带完整结构，`error` 非空。

这些检查替代不了真实 Telegram 验收：重放不会发送消息，也不覆盖调度、引用与配额路径。

## 真实 Telegram 验收

### Chat 与参与策略

- 在允许 Chat 使用 `/ignoreme`：`config_reloaded.applied` 包含该 Chat 的 `ignored_user_ids`，后续消息只有 Update 审计、不入库；再发 `/unignoreme` 能恢复入库。重启后名单保持，其它 Chat 不受影响；命令自身不写 Message 或 Bucket。
- 私聊发送普通消息：无需 mention，Bot 能观察到该消息。
- 群聊发送普通消息：无需 mention，Bot 能观察到该消息。
- 群聊 mention Bot：仍通过相同配置窗口的 Bucket，不走特殊旁路。
- 未允许 Chat：`telegram_updates.allowed = 0`，原因是 `chat_not_allowed`。
- 手改配置文件新增 Chat 但还没应用：旧进程仍拒绝；经 Admin「Apply config file」（`POST /api/config/apply`）应用，或管理员在该群发 `/allowlist`（把本群写入 `telegram.chats` 并热应用）后即放行，无需重启。

### 时间窗口与 Revision

- 空闲 Chat 的第一条消息等待 `telegram.bucket_window_seconds` 后启动 Invocation。
- `agent.context.idle_grace_seconds` 大于 0 时，Invocation 是运行窗口：运行期间到期的 Bucket 通过 `agent.steer()` 注入**同一个** Invocation，不新开会话；日志出现 `bucket_attached`，随后是同 Invocation 的第二次 `context_injected`。
- 注入粒度是 Bucket：运行期间连续发送多条消息，仍先进入各自 Topic 的 `collecting` Bucket，窗口从该轮结束起算，等满一个窗口才成为一批；`steer` 在 turn 边界可见，长 Tool 批次期间到达的消息要等该批次结束才进入上下文。
- 运行期间到达的消息在下一轮开始时被回答，不额外等待 grace：同一轮里连续两次 `send` 之间不应出现等于 `idle_grace_seconds` 的停顿。
- 同一 Chat 的 Invocation 仍串行：运行期间另一个 Forum Topic 到期的 Bucket 不 attach，等该 Chat 空闲后才开新 Invocation。
- attach 但从未注入的 Bucket 在运行结束时重新排队（`invocation_buckets.injected_at` 为 NULL，日志 `bucket_requeued`），不会被静默丢弃。
- Forum Topic 消息各自收集；一个 Topic 的会话不会让另一个 Topic 的消息混入 Context。
- 前一个 Invocation 短于窗口：下一 Bucket 仍等满自己的窗口（`first_received_at + bucket_window_seconds`）才启动，不因上一轮提前结束而缩短。
- 前一个 Invocation 长于窗口：运行期间到达的消息不会被注入到该轮中途，它们留在 `collecting`，deadline 被推到 `本轮结束 + bucket_window_seconds`，等满一个完整窗口才作为一批 attach。
- 前一个 Invocation 结束且没有新消息：不创建新的 Invocation。
- 消息在某一轮**运行期间**到达（无论该轮跑了多久）：它只在一个完整窗口后注入，且 `injected_at - 本轮结束时刻 >= bucket_window_seconds`；连续快速发多条也只成为同一批，不出现「上一轮一结束就注入」或几毫秒就注入的「秒回」（曾出现的回归形态：deadline 吸附到运行起点网格）。
- 消息在某一轮**结束之后**到达：窗口从消息自身起算（`deadline_at - first_received_at >= bucket_window_seconds`），不因上一轮存在而额外延长。
- `idle_grace_seconds = 0` 是唯一受支持的降级：到期 Bucket 不再 attach，退回“一次 Bucket 一次 Invocation”，Context 依然持久；运行期间到达的批次仍从本轮结束起算窗口。
- 锚点自动化用例：`test/context/hot-inject-long-lived-rounds.test.ts`「a batch that collects during a round is injected one window after that round ends」——`bucket_window_seconds = 1` 且一轮耗时约 1.5 秒，断言注入发生在该轮结束之后至少一个窗口（而不是轮一结束就注入）；同文件「keeps a batch collecting while the round runs instead of attaching it mid-round」断言轮中途不会 attach。
- 不同 Chat 的 Invocation 可以并发。
- Bucket 冻结前编辑：使用新 Revision；冻结后编辑：已注入的批次不变，之后的 history 使用新 Revision。

### 长活 Invocation 与 Conversation Context

这一节的检查在真实群里只能靠日志与数据库对照，不能只看 Telegram 上的回复：

- 同一次运行里连续回答两条消息：`invocations` 只有一行、`invocation_buckets` 有两行，两次 `context_injected` 的 `invocation_id` 相同而 `seq` 递增，`buckets` 两行都以 `completed` 收尾。
- 在 Developer 开启调试报文记录后，重启进程并继续同一 Conversation：新 Invocation 的 `model_calls.request_json` 仍带着重启前的 transcript（含上次的 assistant 文本与 `send` 结果），`conversation_contexts.head_seq` 保持不变；`context_rebuilt` 只在 system prompt/Chat instructions 变化或模型预算变化后保留 transcript 超预算时出现，出现即表示整段 canonical transcript 已重建。
- 热更新把模型的 `context_window` 调小到保留 transcript 放不下：下一次 Invocation 日志出现 `context_rebuilt` 且 `reason = context_window`，`conversation_contexts.context_window` 等于新值，`context_messages` 里不再有旧 transcript；下一次请求仍带着持久化聊天记录里的最近消息，不需要 `/cut_topic`。
- `/rebuild_context`：日志出现 `context_rebuilt` 且 `reason = rebuild_context`，`head_seq`/`next_seq` 复位为 1、`generation` 递增、`conversation_context_cutoffs` 不变；正在运行的 Invocation 以 `aborted` / `context_rebuild` 收尾，随后任何旧 header 的迟到 `message_end` 不会出现在 `context_messages`。下一条正常消息仍能看到最近的聊天记录与记忆。
- 连续对话直到保留段超过 `retained_sends_max`：日志出现 `context_gc`，`target_seq` 落在 checkpoint 上、`previous_head_seq` 小于 `target_seq`、保留段仍含至少 `retained_sends_target` 次 `send`；之后请求里不再出现被淘汰的那几轮，`head_seq` 与日志一致。
- 被 GC 淘汰的消息携带的引用立即失效：引用旧 `img_`/`stk_`/reply 的 `send` 必须被拒绝，而不是照旧发出。
- 睡眠状态只随注入批次下发：`zzz` 暴露前后两次请求的 system prompt 逐字节相同，睡眠状态出现在注入批次的 `<runtime_state>` 里；`zzz` 结束时 Invocation 的 `completion_reason` 是 `sleep`。
- `send_nudge_enabled = true` 且模型持续只写私文本：每个批次的提醒紧跟该批次（`agent_messages` 里 `harness_nudge` 排在下一次注入的 batch 之前，`host_sends` 逐批出现），而不是整段运行只提醒一次、其余批次的回复全部丢掉。
- `send_barrier_enabled = true` 且模型回复期间同一人补了一句：`tool_calls` 先出现一条 `error` / `send_barrier`，随后才有一条 `success`；`invocation_buckets` 里补话那批与开场批次属于同一 `invocation_id` 且 `injected_at` 非空；Telegram 上只有一条合并后的回复。自动化用例见 `test/context/hot-inject-send-barrier.test.ts` 的「send barrier」组（含每轮只拦一次、同一 turn 的第二次 `send` 也被拦、关闭时行为不变）。
- `end_invocation_enabled = true` 且在群里让 Bot 少说话：模型调用 `end_invocation` 的那次 Invocation 以 `completion_reason = end_invocation` 结束，之后的群消息不再出现在它的 `invocation_buckets` 里，而是按参与规则另开 Invocation（或被闸门挡下）。自动化用例见 `test/agent/runtime-end-invocation.test.ts`。
- `send_duplicate_guard_enabled` 缺省且模型反复调用同一条 `send`：Telegram 上只出现一条，`tool_calls` 是一条 `success` 后跟 `error` / `send_duplicate`，Invocation 以 `repeated_tool_failure`（同一条连发）或 `duplicate_send`（交替重复，累计超过 3 次）结束，而不是 `turn_budget`。自动化用例见 `test/agent/runtime-duplicate-sends.test.ts`（「a model repeating a sent message publishes it once and the run stops」与「more than three duplicate rejections stop the run even when they alternate」）与重放侧的 `test/replay/scene-safety.test.ts`。
- `/cut_topic`：日志出现 `context_cleared`，`conversation_contexts.head_seq = next_seq` 且 `context_refs` 清空，下一条消息不再看到切点前的 transcript（Telegram 上切了历史、模型仍记得的旧故障形态不应再出现）。该 Conversation 正在运行的 Invocation 会以 `aborted` / `context_cut` 收尾；切点落在某一轮中途时，下一次运行日志出现 `context_realigned` 而不是 provider 400。
- `/status` 的上下文块显示该 Conversation 的保留消息数、其中成功发送数，以及按群时区的 `上次清理：YYYY-MM-DD HH:mm`（尚未清理时为 `上次清理：尚未清理`）；尚未建立 Context 时显示 `上下文：尚未建立`。

### 入场闸门

- 在允许的群里把 `telegram.decision_gate` 打开、`mode: "shadow"`：`bucket_decisions` 每个到期批次一行（`state = "success"` 或 `error`、`applied = 0`），日志出现 `agent_decision_gate`，Bucket 的状态与时间线与未开启时一致，Bot 照常发言。
- 把同一群改成 `enforce`：日志与决策行的 `mode` 变为 `enforce`；`probability` 低于 `threshold` 的批次以 `skipped_budget`/`decision_gate_dropped` 收尾、没有 Invocation、消息仍可被下一条消息的 history 看到；送入的批次会出现一次 `bucket_decisions.applied = 1`，随后是正常的 `agent_invocation_start`。
- 群里发一条 `/ask`、@ Bot、回复 Bot 或命中 `trigger_keywords` 的消息：不产生 `bucket_decisions` 行，直接进入 Invocation。
- 决策期间再发一条消息：若结论是抛弃，该行标 `stale`、`applied = 0`，随后还有一行新的决策；同一 Bucket 最多重新决策 2 次。
- 临时把 `api_key` 指向不存在的 keychain 条目：每个到期批次都记 `secret_unresolved`，Invocation 照常启动；`doctor` 对此直接报错。
- 重启进程时若恰有决策在途：`bucket_decisions` 留下的一行在下次启动后变成 `error`/`interrupted`，Bucket 仍为 `collecting` 并被重新处理。

### 输出与 Reply

- Bot 回复必须对应 `send` Tool Call 和 `host_sends` success。
- 普通 Assistant Message 不应直接出现在 Telegram。
- Reply 只能指向当前 Conversation Context 授权且未过期的 Message；被 GC 淘汰的消息携带的 reply 引用立即失效。
- Agent 可以 completed 且 `sends_used = 0`，这是正常静默。

### 图片与 Sticker

- 使用 image-capable Agent 发送 Photo/图片 Document：首轮 User Message 直接包含标准化图片，不产生 `read_image` 或 `vision_chat`。
- 使用 text-only Agent 发送 Photo/图片 Document：Context 提供 `image_ref`（`img_` token），`read_image` 成功且产生 `vision_chat` 审计。
- 同一 Telegram Photo 的多尺寸数组只保留最高分辨率变体。
- 发送从未分析的静态/视频/TGS Sticker：`read_image` 或后台索引触发视觉分析并写结构化元数据。
- 普通图片与 Sticker 再次读取：命中各自的 `file_unique_id + analysis_version` 缓存。
- Sticker 分析必须产生 `report_sticker_analysis` Tool Call；文本 JSON/code fence 不算成功。
- `search_stickers` 只返回允许 Set 中已索引 Sticker。
- `send` 不能使用模型虚构的 file ID。
- **相册总量（未确认的限制，只记录结果，不据此改代码）**：Bot API 没有写明一次 `sendMediaGroup` 的总大小上限，所以代码只按单个文件限额（照片 10 MB、文件 50 MB）把关，不按相册总和预算。真实 Telegram 里各做一次并记下 Telegram 是否接受：① 一次生成 6 张各约 9 MB 的图，用 `kind:image` 发出（每张都在照片限额内、不会被压缩，合计约 54 MB 的相册）；② 同一 Chat 里用 `kind:file` 发一组两张各 < 50 MB、合计 > 50 MB 的大原图（相册文档）。若 Telegram 拒绝其中任何一种，在这里写下观察到的上限，再另开改动把它做成 `TELEGRAM_PHOTO_BUDGET`/`TELEGRAM_FILE_BUDGET` 的 `requestBytes`。
- 重复发送已交付的同一 generation：Tool 结果返回 `replayed:true` 并列出相关投递批次的旧 Telegram message ID，没有新 Telegram 消息、不新增 `host_sends` 行、不增加 `sends_used` 或限流用量；只有普通用户轮的显式 `resend:true` 才重发。完成回执轮拒绝 `resend:true`，但默认发送仍可返回去重结果；pending/未知结果阻止默认发送与显式重发。

### Forum Topic

- 允许 Topic：正常入库。
- 未允许 Topic：`topic_not_allowed`。
- 两个 Topic 的 Conversation、history、Bucket、Reply 和媒体 capability 不混合。

### Skills 与 execute

- system prompt 包含完整 Skill 索引；模型未读取任何 Skill 也能直接调用 `send`。
- 让模型处理匹配某个 Skill 的任务：审计出现 `read` 的 `system:///skills/...` 成功行，随后是 `execute` 调用行。
- 贴纸请求走「`execute.call search_stickers` → 封套 `refs.sticker_ref` → `send kind=sticker`」链路；`tool_calls` 中 `execute` 与 `search_stickers` 各自成功。
- 模型尝试 `execute.call send/zzz/read/execute`：审计记录 `execute_primitive_rejected`，消息未发出。
- 上下文收尾轮次仍可直接 `send`；`zzz` 暴露与休眠终止不受 Skill 加载影响。

### MCP

仅在配置 MCP 时执行：

- 启动不等待 Server：连不上的实例进入 `degraded` 并按退避重试，不阻止启动、不伪装 ready（`required` 已废弃无效）。
- `degraded` 期间该 Server 的 Tool 不出现在注册表；恢复后重新暴露。
- allowlisted Tool 可调用并审计。
- 未配置策略/超时/超大小结果被拒绝。
- Streamable HTTP 重定向被拒绝；静态 Header 生效且不进入日志。

## 真实 Discord 验收

测试替身（假 Gateway、假 REST、假 CDN、假 interaction）覆盖不了 Discord 自己的行为与权限，下面这些必须在一个真实的测试 server 里用一只专用的 Bot 走一遍，并把结果写进 PR。每一项后面是通过标准。

### 连接与权限

- **Gateway 握手与关闭码**：在 Developer Portal 里先关掉 Message Content Intent 再连：Gateway 以 4014 关闭，状态 `config_error`/`intent_missing`，警告页出现 `discord_config_error`，`doctor` 失败；打开 intent 后在面板重新保存 token 即连上，不需要重启，状态回到 `connected`。用一个无效 token：REST 401（或 Gateway 4004）得到 `unauthorized`，不重试。断网再恢复：状态 `network_error` 后自动回到 `connected`（SDK 自己 resume），没有重复入库。
- **Bot 身份**：连上后面板显示的 Bot 名与 ID 与 Portal 一致；换成另一个应用的 token 后旧实例先停（排队中的旧回复不会由新 Bot 发出），新实例连上并重新注册命令。
- **Interactions Endpoint URL**：留空时 slash 命令经 Gateway 到达；填一个地址后命令不再到达，`doctor` 输出对应提示。
- **频道权限**：在频道里去掉 Read Message History，图片附件读取失败（Bot 读图要重新取消息），消息文字仍正常；去掉 Send Messages 时发送被 Discord 拒绝，审计里是 `discord_<状态码>` 的永久失败而不是静默成功。`doctor` 不报告这类频道级权限，必须靠这一步。
- **同一 token 两个实例**：另起一个用同 token 的进程，两边都会收到事件、都会回复，**没有任何报错或状态变化**；这是已知限制，验收只确认文档里的警告与现状一致。

### 消息与编号

- 在已配置频道发普通消息与回复：`messages.message_no` 从 1 起连续，`discord_message_numbers` 有对应 Snowflake；Bot 自己的发送接在同一个计数器后面，没有空号与重号。
- 子区、论坛帖子、私信与未配置的频道：不入库；子区里发命令得到 `暂不支持在子区或论坛帖子中使用该命令。`。
- `at_only`：只有 @Bot（含开着 ping 的回复）开桶且是 0 秒窗口；不带 ping 的回复、`@everyone`、角色提及与普通消息只入库。
- 真实编辑只产生一条新 revision；链接预览解析（`MESSAGE_UPDATE` 但不是编辑）不产生。
- **成员的 `user.bot`**：用另一个 Bot 与一个 webhook 在频道里发消息：`process_bot_messages: false` 时被丢弃，`true` 时入库、快照头带 `bot` 记号且不能开桶；一个用户名恰好以 `bot` 结尾的真人没有这个记号。Discord 在 guild 成员对象里报告的 `user.bot` 与消息 `author.bot` 的一致性只能在真实环境确认。

### 命令

- 注册：命令清单出现在输入框里，只含 Discord 提供的命令（没有 `/ask`、`/allowlist`），`/help` 按身份列出可用命令。
- **私下应答路径**：让一个公开命令（如 `/pause`）在延迟响应之后被二次准入拒绝（确认后立刻把频道移出配置、或撤销调用者的管理员权限）：频道里那条公开占位被**删除**，调用者收到一条 ephemeral 追加消息，命令不执行；占位删不掉时频道只留 `命令未能执行。`。仅调用者可见的命令（`/status`、`/whoami`）与所有拒绝提示别的成员都看不到。
- 3 秒期限：在配置写入较慢时（`/model` 切换）命令仍先以延迟响应确认，不出现「应用没有响应」。
- `/model`/`/effort`/`/ignoreme` 写入 `discord.chats[…]`，ID 以字符串写回，Telegram 段不变；`/cut_topic` 之后新会话看不到此刻以前的历史。

### 发送与媒体

- 文本：2000 字符发得出，2001 字被拒并审计 `send_text_too_long`；`agent.send_max_text_length` 显式设为大于 2000 时警告页出现 `discord_send_max_text_length`。正文里的 `@everyone`、角色提及与用户提及都不会真的通知任何人，回复通知被回复者。
- **附件大小**：恰好 20 MiB 的单个文件发得出（所有 server 共有的保底上限，Bot 无法知道实际档位）；超过 20 MiB 在请求前被拒（`discord_upload_too_large`）。几个各自不超 20 MiB 但合计逼近 **25 MiB 整个请求上限**的文件：本地的保守余量估算与 Discord 实际是否接受要在真实环境对一次，估算偏紧只会多拒绝，不应出现 Discord 拒绝而本地放行。
- 入站图片：JPEG/PNG/WebP 能被读到（需要 Read Message History），旧的签名 URL 过期后仍能读；GIF 与其他附件不读取。出站图片与文件作为附件发出，之后同一张图可以被读回。
- typing：Bot 处理期间频道里持续显示「正在输入」，发送后停止。
- 成员资料：`read_member_profile` 用 `uid:<Snowflake>` 读到服务器昵称、用户名与是否 Bot；webhook 与应用账号不能被指名。

### 面板与长跑

- 面板 Discord 页保存 token、批次时间与频道增删立即生效；删除频道停掉它的运行与长任务但保留数据，面板删除才清数据。
- 审计列表（Messages、Contexts、Tool sessions、Overview）显示 `[Discord]` 前缀，两个宿主上数值相同的 ID 不串。
- 群聊记忆、Memo Pad、Alarm（带提及投递）与循环闹钟在 Discord 频道里各走一遍；Discord 的预算单独记账，不消耗 Telegram 的。
- 运行一晚：没有重复回复、没有 Gateway 重连风暴、`discord_mode` 保持 `connected`。

## 审计验收

对一次真实交互至少核对：

```text
telegram_updates
  → messages/message_revisions/media
  → buckets/bucket_messages + invocation_buckets
  → invocations/invocation_messages
  → model_calls
  → tool_calls
  → host_sends 或 media_analyses
```

Discord 没有 `telegram_updates` 这类原始 Update 表：它的链路从 `messages`/`message_revisions`（`message_no` 是频道连续序号，Snowflake 在 `discord_message_numbers`，原始载荷的子集在 revision 的 `raw_fragment_json`）开始，往后一致；被丢弃的事件（未配置频道、子区、他 Bot、被忽略成员）不留审计行，只有形状不对的载荷写一条脱敏日志。

`invocations` 不再与 Bucket 一一对应：`invocation_buckets` 记录哪些 Bucket 进入过哪次运行，只有 `injected_at` 非 NULL 的批次才真正送达模型。模型实际保留的输入不在这条链上，而在 `conversation_contexts`/`context_messages`/`context_refs`：判断“模型现在还看得见什么、还能用哪些引用”要看这里，不要从 `invocation_messages` 推断。

结论必须区分：

- Telegram 表面回复成功。
- Invocation 成功。
- 具体 Tool 成功。
- Vision/MCP 子调用成功。

曾出现“Bot 对 Sticker 给出自然回复，但 `read_image` 实际失败”的情况；只有审计链能识别这种降级。

## 备份与恢复验证

按[运行与运维：备份](operations.md#备份)执行备份命令。检查：

1. 生成新 `.sqlite`。
2. 数量不超过 `backup_copies`。
3. 对复制文件执行 `PRAGMA integrity_check` 返回 `ok`。
4. 在隔离目录使用备份启动或打开数据库。
5. 当前生产数据库、WAL、SHM 不被测试覆盖。

## 提交前检查

```bash
git diff --check
pnpm run lint
pnpm run check
pnpm test
```

- 改动 `apps/docs/`、`scripts/docs/`，或改动会进入生成文档的 `ConfigSchema` 与 `apps/docs/examples/` 示例时，额外运行 `pnpm run docs:build` 与 `pnpm run docs:verify`，并分别用 `DOCS_BASE_PATH=/` 与 `DOCS_BASE_PATH=/surowan/` 各跑一遍；构建后 `git status --porcelain` 必须为空（生成物的忽略规则以 `.gitignore` 里注释为 `Generated for both locales by scripts/docs/prepare.ts` 的那一段为准，例如两个语言的 `configuration/fields.md` 与分页 `fields-*.md`、`apps/docs/content/public/` 下的 `examples/` 与 `config.schema.json`；`dist/` 与 `src/manual/` 也被忽略。`apps/docs/content/public/` 并非整体忽略，`public/screenshots/` 是受 Git 管理的资产）。
- 依赖变更同步提交 `pnpm-lock.yaml`；本地 `node_modules` 过期会表现成 `Cannot find package '<name>'`，先按 lockfile 跑 `pnpm install --frozen-lockfile`。
- `.githooks/pre-commit` 按暂存内容拒绝超过 5,000 token 的文件，超限要拆分文件，不要绕过 hook；估算方式、豁免范围、合并提交的检查范围与 hook 的启用和冲突处理见 [CONTRIBUTING.md：提交检查](../CONTRIBUTING.md#提交检查pre-commit)。冲突未处理时 `pnpm run hooks:install` 以非零退出。

最终报告应精确写明：

- 哪些命令通过。
- 哪些真实场景执行过。
- 哪些外部场景因 Token、Chat、Provider 或 MCP 不可用而未执行。
- 观察到的审计状态，而不是推测状态。
