# 塑料碗产品知识

下列来源都是 `manual` 文档空间中的路径。

## 身份与命令

- 塑料碗 / Surowan 是自托管、人格无关的 Harness 服务端。Telegram 与 Discord 是两种真实平台，各自可选且可同时接入；不填 Token 时管理面板与 Playground 虚拟房间仍可用，但只处理白名单里的 Telegram Chat/Topic 或 Discord 频道。[开始](guides/index.md)、[Telegram](guides/first-bot.md)、[Discord](configuration/discord.md)、[Playground](guides/playground.md)、[会话](guides/chats.md)
- Telegram Bot 命令按层级：`telegram.admins`（`/pause`、`/resume`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`、`/allowlist`、`/ignorethem`、`/unignorethem`）；可识别的个人账号成员（`/whoami`、`/ignoreme`、`/unignoreme`）；任何人（`/ask`、`/help`、`/status`）。群主或 Telegram 管理员身份不额外授权；回复是确定性回复，不经过模型，也不入库。只有 `/allowlist` 能在白名单外的会话执行。[命令](developer/telegram-commands.md)
- Discord 只支持服务器频道里的斜杠命令：`discord.admins`（用户 ID 字符串，角色不算）可用 `/pause`、`/resume`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`、`/ignorethem`、`/unignorethem`；可识别成员用 `/whoami`、`/ignoreme`、`/unignoreme`；任何人用 `/help`、`/status`。没有 `/ask` 与 `/allowlist`。改变频道状态的回复公开，其余回复与所有拒绝都仅调用者可见。[Discord 命令](developer/discord-commands.md)
- 群或 Discord 频道的 `pause_by_members: true`（默认关闭，热生效，私聊不可用；面板「基本设置」）把 `/pause` 开放给该处所有可识别成员；`/resume` 始终只有管理员能用。[会话](guides/chats.md)
- 自助忽略意图“别理我 / 不要回复我 / 忽略我的消息 / ignore me” → `/ignoreme`；“恢复接收 / 重新理我 / 取消忽略 / unignore me” → `/unignoreme`（是发现用标签，不是别名）。它们只改发送者在当前 Chat 的 `ignored_user_ids`，跨该 Chat 全部 Topic，持久化到 `config.jsonc`，应用失败保留旧配置。管理员用 `/ignorethem`、`/unignorethem` 替别人改同一份名单：后接成员 ID 或 @ TA，Telegram 也可不带参数直接回复对方；被忽略的成员仍能自己 `/unignoreme`。
- Telegram `/ask <问题>` 只为这一条消息唤起 Bot，被忽略成员与匿名管理员也可用，不保证回复。`/help` 列出发送者可用的命令；`/status` 显示模型、思考强度、Token 用量与上下文。
- 每个 Chat 的可选 `language`（`telegram.chats[]` / `discord.chats[]`，默认 `zh-CN`，只接受 `ar`、`en-US`、`de`、`fr`、`es`、`ru`、`ko`、`ja`、`zh-CN`、`zh-HK`、`zh-TW`）决定命令回复、`/help`、权限与错误提示、内置手册及产品知识的语言。`zh-*` 使用中文手册与中文产品知识，其他语言使用英文；Telegram 全局菜单保持 `zh-CN`，其余语言使用该 Chat 自己的菜单 scope。Discord 斜杠命令描述保持全局默认 `zh-CN`。修改热生效，保留 Context。[Bot 命令语言](guides/chats.md)

## 能力与边界

- Discord（`discord.*`）：ID 是字符串；需要打开 Message Content Intent 且 Interactions Endpoint URL 为空；只服务列入 `chats` 的文字频道与公告频道，不支持子区、私信、贴纸、离线补拉、主动回复与入场闸门；单条消息最多 2000 字符，独立每日预算；同一 Token 开两个实例不会被检测。[Discord](configuration/discord.md)
- 参与策略：活跃时段门控普通群消息；直接 @、回复 Bot 或触发关键词会开批次，时段外命中打开注意力窗口（按 Chat + Topic）。关键词不开启时段门控：只有 `active_windows`（含 `[]`）、`attention_window_seconds` 或空 `participation` 对象开启；只写关键词等于不限制，要只靠 @/回复/关键词唤醒请写 `active_windows: []`。Chat 时段整体替换全局列表，关键词追加；面板在 Telegram/Discord 页编辑全局关键词，在会话选项页的「活跃时间与关键词」分区编辑每群关键词（仅 /ask 或仅 @ 模式下隐藏编辑区）。`ask_only`（全局或每群，显式 `false` 可退出）只留 `/ask` 入口，批次 0 秒、无注意力窗口，普通消息仍入库并进入群聊记忆；Discord 用 `at_only` 对 @ Bot 做同样限制（带 ping 的回复也算）。私聊绕过；编辑不触发；单独贴纸需 `sticker_trigger_enabled`。[会话](guides/chats.md)
- 入场闸门（仅 Telegram；`telegram.decision_gate`，默认关闭，支持每 Chat 覆盖）：小决策模型在到期群批次开始运行前回答一道是非题。`shadow` 只记录；`enforce` 让被拒批次以 `skipped_budget` / `decision_gate_dropped` 关闭并保留消息为历史。直接触发、私聊、Playground、任务回执、定时任务、续跑与仅 `/ask` 会话均绕过；请求或密钥失败一律放行，开启后应跑 `doctor`；`enforce` 还会停止主动回复抽样，其费用不在每日预算内。热更新，面板「入场闸门」。[调优](guides/tuning.md)
- 模型：主模型需文本输入；直接图片理解与 Vision 角色需图片输入。每 Chat 可覆盖 `provider`+`model`（必须成对）与单独的 `thinking_level`；Topic 跟随 Chat；切换模型会终止旧模型上的运行。昵称只改变 `/status`、`/model`、`/effort` 的显示。[模型](guides/models.md)
- 人格：全局 `agent.system_prompt_file` 加每 Chat 的 `instructions_file`，路径相对 `config.jsonc` 所在目录，Topic 共用所属 Chat 的层；Prompt 改动从下次运行起生效并保留 Context，不授予任何权限。[人格](guides/first-persona.md)
- Memo Pad：按 Chat 共享给全部 Topic 的条目，含摘要、Markdown 详情与可选过期时间；短期条目自动注入，长期条目用 `search_memory` 查找；Chat 自有的图片成为 `pwblob://` 附件。[记忆](guides/knowledge.md)
- 群聊记忆（按 Chat，默认关闭）：后台把安静或已结束的本地日期整理成带 message-id 区间的事件摘要；`search_group_memory` 搜索摘要，`read_group_messages` 与 `search_member_messages` 直接读原始消息，未开启群聊记忆也可用。引用窗口内的图片以 `img_` 引用显示。`thirty_hour_clock` 只改变按日期搜索的时段；原始消息不随 `online_days` 清理。[记忆](guides/knowledge.md)
- 辞典：全局与当前群共享的词条和别名，Topic 共用群词条，私聊只读全局；模型只能编辑自己群的词条。字面大小写敏感匹配，`off` / `on_demand` / `aggressive` 三种注入模式，支持 CSV/JSONL 导入与人工确认的 AI 融合。[记忆](guides/knowledge.md)
- 图片：图片理解与可选图片生成是两件事；配置 `image` 段后面板出现工作台、记录与素材库，素材逐个设为 Agent 可用（按文本匹配），AI 提取只填表单，是一次计费的工具模型调用。[图片理解](guides/vision.md)、[贴纸](guides/stickers.md)、[图片生成](guides/image-generation.md)、[Vision 配置](configuration/vision.md)
- 提醒：`alarm`、`list_alarm`、`delete_alarm` 管理一次性提醒；到点注入回执，由模型决定是否跟进。定时任务是管理员定义的计划（规则或 5 段 Cron、自己的时区、立即执行、未来触发预览），`list_alarm` 能只读列出当前会话里启用的那些；可信的 `<admin_scheduled_task>` Prompt 不占每日预算且不受睡眠限制。`web_fetch` 保留页面图片链接，并为具备图片输入能力的模型打开最大 20 MiB 的 JPEG/PNG/WebP（可选 `referer`）；不支持登录、Cookie 或 JavaScript。[提醒与定时任务](guides/recurring-alarms.md)、[网络搜索](guides/web-search.md)
- 出站 MCP：服务器由管理员配置（stdio 只能写在 `config.jsonc`，HTTP 可在面板管理），后台连接、各自降级。`exposure: progressive` 把工具收进唯一的 `mcp` 搜索/帮助/调用网关；`skills` 把校验过的 `mcp-skill://` 文档提供给 `read`；每 Chat 绑定只收窄工具。[接入 MCP](guides/mcp.md)、[MCP 配置](configuration/mcp.md)
- System Skills 是 `system:///skills/` 下的只读 Markdown；模型用 `read` 读取，用 `execute` 调用内部能力。没有 Skill 上传、插件市场或可插拔 IM 宿主。[扩展](developer/extensions.md)
- 预算：`agent.daily_budget.max_tokens` 是 Chat 与会话内 `read_image` 的 Token 上限，按平台分别计量；后台 Vision 有自己的限额，入场闸门请求不计入每日预算。它是熔断器，不是金额上限。预算睡眠关闭新批次且不补发；提醒与定时任务回执豁免。[预算](guides/tuning.md)
- 发送：每个目标默认只允许一次显式回复；同一次运行内相同文本或贴纸、以及把先前内容改发给别处会被拦截。`agent.allow_reply_message_multiple_times` 与 `agent.send_duplicate_guard_enabled` 是两个独立保护；都不会取消图片结果未知时的保护。[发送](configuration/agent.md)

## 配置与运维路由

- 没有文件监听：只保存不会应用；使用「设置 → 应用配置文件」或任意面板保存。热更新：新增与移除 Chat（移除会停掉运行并保留数据）、`language`、Prompt、模型、Agent 参数、`developer`、MCP、入场闸门、批次时间、`process_bot_messages`（变化会停掉该平台的运行）、`retention.online_days`、原地轮换 Keychain 条目。重启生效：Chat 的 `topic_ids` 与 `timezone`、`admin.*`、`data_dir` / `paths`、`web_fetch`、`vision.max_concurrency` / `prompt_version` / `daily_budget`、`telegram.sticker_trigger_enabled`、`mention_typing_enabled`、`retention.warning_read_days` 等。`admin` 段必填（`enabled` 默认 true）；Telegram 与 Discord 各自可选，缺 Token 即停用。[生命周期](configuration/lifecycle.md)、[Admin](guides/admin.md)
- 从配置移除 Chat 与面板删除不同：面板删除会先停运行，再删除该 Chat 的 Memo、图片与已存消息，可能返回 `chat_delete_pending` 或 `chat_still_authorized` 并保留数据。[会话](guides/chats.md)
- 管理面板：审计消息、Invocation、Context、用量与支出（费用页永久保留每笔入账），并管理 Playground 房间。没有网页注册：首个管理员来自 `pairing create --web`（会建一个无密码 `admin`）或离线 `admin-account`（需停服务，注销 Session，默认保留 Passkey，加 `--revoke-passkeys` 才删除）。Passkey 与 MCP OAuth 都需要 `admin.public_url`。[Admin](guides/admin.md)、[MCP Server](developer/mcp-server.md)
- API key 有四种模式——`read`、`read_write`、`read_paid`、`all`——能做该模式允许的一切，包括 `read_write` / `all` 写配置、Chat 与 Prompt；重放与续跑还需付费权限。账号、Passkey、API key、OAuth 授权、Keychain 管理与 `/api/live/*` 仅限面板 Session。已配对客户端与 MCP OAuth 授权使用相同模式。[HTTP](developer/http/index.md)、[Agent 接入](guides/agent-assisted.md)
- 密钥放在 Keychain（`key.json`）的命名条目里，配置通过名字引用。面板列出使用处、新建条目、原地轮换（全部引用在下一次应用时换新值）、删除未使用条目并清理孤儿；永不显示值，`env` / `command` 引用只读。[Admin](guides/admin.md)
- 服务端 CLI：`serve`、`check-config`（离线校验）、`doctor`（真实探测，模型可能计费，无 Token 时跳过 Telegram/Discord）、`backup`、`configure`（需要 TTY）、`admin-account`，以及可和 `serve` 共存的 `pairing` / `clients`。客户端 CLI `surowan-client` 是原生可执行文件（GitHub Releases，tag 前缀 `surowan-client-v`，不需要 Node.js），没有业务专用命令：只有 `login`、`auth init/pair/status/permissions/logout`、`doctor`、`version`，业务路由一律 `exec <METHOD> <PATH>`；可用 API、用法、展示方式与手册都由服务器在运行时通过接口目录与 Help Center 提供（`help`、`docs`）。[服务端 CLI](developer/service-cli.md)、[客户端 CLI](developer/client-cli.md)
- 安装与恢复：[安装](guides/installation.md)（Telegram/Discord 可选、Playground 试运行、Docker 或宿主机）、[Agent 辅助调优](guides/agent-assisted.md)、[升级、备份与恢复](guides/maintenance.md)（没有恢复命令；配置、Prompt 与 `key.json` 要单独备份）、[排查不回复](guides/troubleshooting.md)（投递、白名单、批次、参与/暂停/预算、Discord 连接状态，再看工具会话；沉默也可能是故意的）。
- 精确配置：[生命周期](configuration/lifecycle.md)、[字段](configuration/fields.md)、[完整示例](examples/config.example.jsonc.md)、[最小示例](examples/config.minimal.example.jsonc.md)、[Prompt 示例](examples/system-prompt.example.md)、[Compose](examples/docker-compose.yml.md)。
