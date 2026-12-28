# 中文产品知识来源账本

本账本用于本地维护 `src/platform/prompts/2-product-knowledge.zh.md`，不会注入到 Bot 提示里。产品事实只来自中文用户手册及其公开示例。索引保留必要的英文技术 token 与命令名，以保持路由与参数查找准确。

## 覆盖范围

手册现在打包为 `src/manual/en/` 与 `src/manual/zh/` 两套，相对路径一致。本次烘焙读完了 `apps/docs/content/zh/docs/` 下的全部人工编写页面、各 `_meta.json` 导航、公开示例以及打包脚本生成的字段参考和接口目录。

| 来源 | 读法 | 选取的事实与路由作用 |
| --- | --- | --- |
| `index.md`（站点首页） | 全文 | 三类文档入口与常用任务；不链接进索引（运行时由打包脚本生成根索引）。 |
| `guides/index.md` | 全文 | 产品身份（人设无关的 Harness 服务端）、Telegram 与 Discord 两个可选平台、无 Token 时的管理面板与虚拟群聊、首次顺序。 |
| `guides/installation.md` | 全文 | Docker 与宿主机安装、一次性码登录、管理员凭据、主模型、`admin.public_url`/Passkey、离线 `admin-account`、`manual:prepare`。 |
| `guides/first-bot.md` | 全文 | Token 与 Keychain、连接状态、Telegram 隐私模式、白名单与 `/allowlist`、`/help`、第一次对话、沉默排查。 |
| `guides/first-persona.md` | 全文 | 全局与群组两层 Prompt、模板变量、版本历史、虚拟群聊试运行、人格不授予权限。 |
| `guides/models.md` | 全文 | 供应商与模型分工、模型元数据来源、昵称、三种角色、换模型终止运行、健康检查、`/status` 与 `/effort`。 |
| `guides/playground.md` | 全文 | 房间、成员、待放行与放行、运行检查器、重试与续跑、房间图片开关、房间不适用项。 |
| `guides/admin.md` | 全文 | 面板导航、远程访问与 `public_url`、无网页建号、一次性码、锁定、Passkey、MCP OAuth、`admin-account`、钥匙链、API 密钥模式、已授权应用、运行自动刷新、界面语言与安全清单。 |
| `guides/agent-assisted.md` | 全文 | 三种接入凭据、配对与签名、API 密钥模式、MCP（API key 或 OAuth）、客户端 Skill 安装、文档读法。 |
| `guides/chats.md` | 全文 | 白名单范围、Topic、每群模型与思考强度、**`language` 设置及其影响**、附加指令、时区、忽略名单、自助命令与管理员的 `/ignorethem` / `/unignorethem`、活跃时段、注意力窗口、`ask_only`、主动回复、入场闸门覆盖、MCP 绑定、移除与删除的区别。 |
| `guides/tuning.md` | 全文 | 证据面、入场闸门、批次时间与跨字段规则、Harness 运行参数、主动回复公式、批改导出、续跑条件。 |
| `guides/knowledge.md` | 全文 | Context / Memo Pad / 群聊记忆 / 辞典四层区别、Memo 短期与长期、群聊记忆整理通道与 30 小时制、成员消息检索、辞典作用域/匹配/注入/导入/融合。 |
| `guides/recurring-alarms.md`、`guides/web-search.md`、`guides/mcp.md`、`guides/image-generation.md`、`guides/vision.md`、`guides/stickers.md` | 全文 | 提醒与定时任务、搜索与网页读取/看图、MCP 配置与渐进式暴露及 Skill、生图工作台/素材/预算、直接看图与 Vision、贴纸集与视觉索引。 |
| `guides/maintenance.md` | 全文 | 镜像标签、升级步骤、自动迁移、废弃字段、保留清理、备份内容与恢复清单。 |
| `guides/troubleshooting.md` | 全文 | `check-config` 错误、权限、密钥故障、配对/签名错误码、模型与图片故障、Discord 连接状态、入场闸门与 MCP 排查、群聊记忆失败、配置漂移与续跑错误码。 |
| `guides/ai-deploy.md` | 全文 | AI 辅助部署流程与安全边界（不单独进入索引，归入安装/恢复路由）。 |
| `configuration/index.md`、`configuration/agent.md`、`configuration/lifecycle.md` | 全文 | 必填与可选段、严格 JSONC、Agent 三元组/预算/发送保护/Context 参数、三层配置、继承表、热更新与重启矩阵（含 `language` 与 `developer`）、Keychain 轮换、废弃字段。 |
| `configuration/providers.md`、`configuration/models-dev.md`、`configuration/vision.md`、`configuration/tool-model.md`、`configuration/image.md` | 全文 | 内置与自定义供应商、模型字段与能力、元数据目录、Vision 模型对/预算/降级、Tool Model 继承、生图字段与软校验。 |
| `configuration/telegram.md`、`configuration/discord.md`、`configuration/mcp.md` | 全文 | 可选 Telegram/Discord 段、连接状态、批次时间、Chat/频道范围（含 `language`）、管理员、参与策略、主动回复、入场闸门、群聊记忆、贴纸集、MCP 与每群绑定、Discord 第一版限制与双实例提示。 |
| `configuration/storage.md`、`configuration/secrets.md`、`configuration/admin.md`、`configuration/developer.md`、`configuration/dictionary.md`、`configuration/web-search.md`、`configuration/web-fetch.md` | 全文 | 数据路径与保留/备份、SecretRef 与 Keychain、admin 重启字段、developer 记录开关与 Agentation、辞典注入模式、搜索与 URL 过滤、网页读取安全开关。 |
| `developer/index.md`、`developer/telegram-commands.md`、`developer/discord-commands.md` | 全文 | 命令识别、权限层级、`/help`、错误回复、**按 Chat 语言本地化与 Telegram chat 级菜单**、Discord 描述保持默认语言。 |
| `developer/http/index.md`、`developer/http/configuration.md`、`developer/http/audit.md`、`developer/http/data.md`、`developer/http/playground-images.md` | 全文 | 凭据与权限模式、面板配置写接口（含 Chat `language`）、审计/续跑/导出、知识数据与虚拟群聊/图片接口。 |
| `developer/mcp-server.md`、`developer/service-cli.md`、`developer/client-cli.md`、`developer/replay.md`、`developer/extensions.md` | 全文 | 入站 MCP 工具与权限、API key 与 OAuth 鉴权、服务端 CLI、客户端 CLI、重放保真度、System Skills 与本地化 `manual` 空间边界。 |

导航读取：`_nav.json`、`docs/_meta.json`、`guides/_meta.json`、`configuration/_meta.json`、`developer/_meta.json`、`developer/http/_meta.json`。

公开示例只路由不复制：`apps/docs/examples/config.example.jsonc` → `examples/config.example.jsonc.md`、`apps/docs/examples/config.minimal.example.jsonc` → `examples/config.minimal.example.jsonc.md`、`apps/docs/examples/system-prompt.example.md` → `examples/system-prompt.example.md`、`docker-compose.yml` → `examples/docker-compose.yml.md`。

打包读取仅用于确认路径：`scripts/manual-prepare.ts`、`scripts/docs/prepare.ts`、`scripts/docs/generated-pages.ts`、`scripts/docs/config-fields/`、`scripts/docs/interface-catalog/`。这些都不作为产品行为证据。

## 取舍与省略

中文索引覆盖产品身份、平台与命令层级、自助忽略与恢复的自然语言意图标签、每个 Chat 的 `language` 设置及其影响、主要能力边界（参与策略、入场闸门、模型、人格、四层记忆、辞典、图片、提醒、MCP、System Skills、预算、发送保护）以及配置/运维路由。

详细数值范围、接口参数与错误码表、面板完整页面清单、安装命令、模型 ID 与价格、批改草稿格式、备份恢复步骤、MCP Skill 大小限制与签名串留在链接的手册页面。自然语言忽略/恢复词组是作者选取的意图标签，不表示发送这些文字就会执行命令。`language` 的 11 个代码在索引中列全；`zh-HK`/`zh-TW` 目前与 `zh-CN` 共用简体中文手册这一限制也在索引与手册中说明。

## 来源缺口与冲突

- 本次阅读的中文页面之间没有发现冲突。
- 命令页的 `guides/tools.md` 等旧重组前路径已不存在，索引使用当前 `guides/`、`configuration/`、`developer/` 路径。
- 中文手册本身不提供 `zh-HK`/`zh-TW` 独立手册；运行时按需求把繁体中文本地化语言映射到现有简体中文手册，索引明确写出这一点。
- `/status` 的权限文档为「任何人」；`/effort` 与 `/rebuild_context` 的参数语法主要在示例中出现，索引只保留名称、层级与作用域。

## 交接证据

烘焙时已运行 `pnpm run manual:prepare`（或等价的打包校验）并确认中英手册路径一致；`test/manual-pack.test.ts` 会同时校验中文产品知识里的每个链接都存在于 `zh` 手册包中。最近一次刷新只重读了 Prompt、语言与搜索开关变化后 Context 去留的段落（`guides/chats.md`、`guides/knowledge.md`、`guides/web-search.md`、`configuration/lifecycle.md`、`configuration/agent.md`、`configuration/telegram.md`、`configuration/web-search.md`、`developer/extensions.md`、`developer/http/configuration.md`），没有整页重读。实测索引：7428 个字符、12588 UTF-8 字节，GC 风格估计 3792 tokens（`estimateTextTokens`：ASCII 每 4 字符 1 token，其余每个码点 1 token；不是模型 tokenizer 的测量）。技能目标为 2000 model tokens 或更少，本次未达到，与英文分区现状一致，后续如需压缩应优先删除重复解释与低价值细节。覆盖文档中的全部斜杠命令（含 Discord 没有 `/ask` 与 `/allowlist` 的限制）。
