# 面板操作与确认

本指南的前提是入口的 `surowan-utils doctor --json` 已以退出码 `0` 返回 `status: "ok"`。先读取返回的 `mode` 与 `permissions`：`read` 只能读；`read_write` 能写但不能计费；`read_paid` 能计费但不能写；`all` 全部允许。权限不足时命令返回 `403 forbidden`，停止并请操作员到 Admin Panel → API keys 调整模式；Agent 不代为登录或改凭据。

## 先读命令表，再决定用哪个

```bash
surowan-utils commands --json     # 每个面板命令的 command/method/path/revision/confirm/summary
```

命令表就是 Admin Panel 的 `/api` 路由表：`revision` 说明写入需要哪种乐观锁（`config` 配置 revision、`prompt` Prompt 内容哈希、`entry` 词条自身 revision、`null` 不需要），`confirm` 说明是否属于 `destructive` 或 `paid`。不要凭印象拼命令；表里没有的路径不要假设存在。

## 只读命令

读取当前值永远是安全的第一步，也是写操作前必须做的核对：

```bash
surowan-utils config status --json                 # 生效代数、active/file hash、待重启字段与上次错误
surowan-utils harness show --json                  # agent 调优字段的 saved 与 active 两组值
surowan-utils decision-gate show --json            # 入场闸门的 saved 与 active 值与是否已配置密钥（永不回显值）
surowan-utils decision-gate decisions --chat <telegram chat id> --limit 20 --json   # 闸门决策行，最新在前
surowan-utils chat list --json                     # 已配置 Chat 的 saved/active 与继承结果
surowan-utils provider list --json                 # 磁盘上的 Provider、模型与 revision
surowan-utils prompt versions --scope global --json
surowan-utils search show --json
surowan-utils mcp-server list --json            # 出站 MCP Server：状态、暴露方式与描述、发现过的 Tool、绑定的 Chat（不回显任何密钥；HTTP 的 URL 只给 origin 并带 url_redacted）
surowan-utils image config show --json
surowan-utils image generation list --view summary --q '换装 立绘' --json   # 摘要浏览生图记录；另有 --status/--source/--model-id/--input-asset-id/--from/--to，完整快照用 image generation show <id>
surowan-utils telegram show --json                 # 是否已配置 token（不回显值）、消息批次节拍、其他机器人与全局触发关键词的 saved/active
surowan-utils warning list --json
surowan-utils cost summary --range 7d --json         # 最近 7 天支出：按日分桶、按用途与模型的分项（美元）
surowan-utils cost list --role agent --limit 20 --json   # 永久支出账本，新的在前，带 total_cost；关联运行被清理后 invocation.available 为 false
surowan-utils memo list --chat <telegram chat id> --json
surowan-utils group-memory list --chat <telegram chat id> --json
surowan-utils group-memory progress --json          # 每个开启群聊记忆的 Chat：lane 游标、待整理条数、退避与最近失败
surowan-utils group-memory runs --chat <telegram chat id> --state error --json  # 整理批次与失败原因
surowan-utils dictionary list --scope global --json
surowan-utils room list --json
```

`saved` 是磁盘文件值，`active` 是运行中配置值；两者不同意味着有字段等待重启或尚未应用。报告时分别说明，不要把 `saved` 当成当前行为。

## 写操作：先提案，再执行

写命令的 body 由 `--set`（字符串）、`--set-json`（任意 JSON）、`--body` 或 `--file` 组成。执行前必须让用户看到并确认以下四项，缺一项就先补读：

1. **目标**：哪个 Chat / Provider / 模型 / Prompt scope / 词条 / 房间，用精确 ID 或 alias 表示。
2. **字段与值**：`harness update --set-json values.history_messages=40` 这种确切形状，而不是“调大一点”。可选字段用 `null` 表示删除该字段（回到默认），不是“设成空”。
3. **影响范围**：是否热应用（大多数配置写入立即生效）、是否进入待重启列表、是否影响运行中的 Invocation（Prompt 写入只影响下一次 Invocation，`prompt cancel-running` 才会中断当前的；`chat group-memory` 会中止该 Chat 的运行并重建 Context；`mcp-server update` 与 `chat mcp` 的收窄改动会停掉受影响 Chat 的运行、重建 Context 并自动续跑一次，纯新增/加宽不打断；`chat delete` 会删除全部存储数据；`chat patch` 把多个部分合成一次写入，任一部分不合法、版本冲突或 `model_in_use` 被拒时文件不动，写进去了但没应用成功时返回 `file_written: true`；`model set` 与改模型的 `chat update` / `chat patch` 在还有会话用旧模型时返回 409 `model_in_use`，只有用户同意终止这些会话后才加 `--set-json abort_running=true` 重试——终止后它们正在处理的消息不再回复）。
4. **可撤销性**：删除类操作不可撤销；Prompt 写入会追加版本，可用 `prompt versions` + `prompt restore` 回退。

推荐的核对顺序：

```bash
# 1. 读当前值
surowan-utils harness show --json
# 2. 预览请求（不发请求，不需要 --yes）
surowan-utils harness update --set-json values.history_messages=40 --dry-run --json
# 3. 用户明确同意后执行
surowan-utils harness update --set-json values.history_messages=40 --json
# 4. 用同一命令族复查落盘结果与 apply 结果
surowan-utils harness show --json

# 入场闸门：逐字段补丁，省的字段保留，null 删除该字段；api_key 只接受新明文（不能选用已有条目）
surowan-utils decision-gate update --set-json threshold=0.6 --set-json mode=shadow --dry-run --json
# 单个 Chat 的覆盖：只接受 enabled/mode/threshold/history_messages/pending_messages/instructions
surowan-utils chat decision-gate <telegram chat id> --set-json enabled=true --dry-run --json

# 合并保存 Telegram / Discord 连接页的任意字段（一次带版本校验的写入并尝试应用，其他单项命令仍可用）
surowan-utils telegram update --set-json 'bucket_timing={"bucket_bump_seconds":5}' --set-json process_bot_messages=true --dry-run --json
surowan-utils discord update --set-json 'trigger_keywords=["surowan"]' --dry-run --json

# 消息批次节拍：热应用，只影响之后新开的批次；null 删除可选字段
surowan-utils telegram bucket-timing --set-json bucket_bump_seconds=5 --set-json bucket_max_seconds=60 --dry-run --json
surowan-utils discord bucket-timing --set-json bucket_bump_seconds=5 --dry-run --json   # Discord 段的节拍，同样热应用

# 是否处理其他 Bot 的消息（Discord 还含 webhook）：热应用，值变化时中止该平台所有运行中的 Invocation，另一平台不受影响
surowan-utils telegram bot-messages --set-json process_bot_messages=true --dry-run --json
surowan-utils discord bot-messages --set-json process_bot_messages=true --dry-run --json

# 全局触发关键词：热应用，trim 后按大小写不敏感去重；null 或 [] 删除，且不会留下空 participation
surowan-utils telegram trigger-keywords --set-json 'trigger_keywords=["塑料碗","wan"]' --dry-run --json
surowan-utils discord trigger-keywords --set-json 'trigger_keywords=["surowan"]' --dry-run --json

# 宿主：Chat 相关命令缺省按 Telegram 读；Discord 频道加 --host discord，Chat ID 是 Snowflake 字符串（不是数字）
surowan-utils chat list --host discord --json
surowan-utils chat participation 1122334455667788990 --host discord --set-json at_only=true --dry-run --json
surowan-utils chat participation -1001234567890 --set-json 'trigger_keywords=["值班"]' --dry-run --json
# 一次写入多个部分：settings / participation / proactive_reply / decision_gate / group_memory / mcp，顶层 abort_running 只在同时带 settings 时有意义
surowan-utils chat patch -1001234567890 --set-json 'settings={"topic_ids":null,"provider":null,"model":null,"thinking_level":"high"}' --set-json 'group_memory={"enabled":true,"idle_minutes":45}' --dry-run --json

# Prompt 编辑：--file 读原始 Markdown，- 表示 stdin；可同时写 note
surowan-utils prompt save global --file prompt.md --set note='更简短' --json
printf '%s' "$NEW_PROMPT" | surowan-utils prompt save global --file - --json
```

`--dry-run` 输出 `{ method, path, if_match, if_match_source, body }`：把它作为提案交给用户，比自己复述字段更不容易出错。dry-run 完全不发请求，所以也不读取 revision——`if_match` 只有在你显式给了 `--if-match` 时非 null，`if_match_source` 说明真正执行时会自动读取哪一种（`config`/`prompt`/`entry`）。

## 乐观锁：不要用 --if-match 强行覆盖

写入命令默认在发请求前读取当前 revision（配置写入读 `GET /api/providers` 的 `revision`，Prompt 写入读该 scope 的 `content_hash`）。因此：

- 返回 `config_conflict` / `prompt_conflict`：文件在读取与写入之间被别人改过。重新读取、重新向用户确认新值，再执行；**不要**用 `--if-match` 把旧值钉住覆盖别人的修改。
- `revision_required`：服务端没收到 `If-Match`。配置类写入不应出现（CLI 会自动补）；字典词条写入必须由调用方给出，因为它只存在于用户上次读取的结果里——重新读取词条拿新 `revision`。
- 字典词条写入（`dictionary update`/`delete`）的 `--if-match` 是**词条自己的 revision**，不是配置 revision；`dictionary settings update` 才是配置 revision。
- `prompt save` 用位置参数指定 scope（`global` 或 `group` + `--chat`）；`prompt restore` 会先读取该版本的 scope 与 `chat_id`（群 Prompt 版本自带 Chat，不需要也不接受 `--chat`），再取对应 Prompt 的 `content_hash`。

## 破坏性操作

这些命令在缺少 `--yes` 时会以 `confirmation_required`（退出码 2）在发请求前拒绝。**补 `--yes` 不是确认**；只有用户已经同意这个具体对象与后果后才加。

| 命令 | 后果 |
| --- | --- |
| `chat delete <id>` | 从白名单移除并**删除该 Chat 的全部存储数据**：Memo Pad、Blob、Conversation Context、Message、Invocation 与发送审计。不可撤销 |
| `chat group-memory <id>` | **不是** `--yes` 项，但切换 `enabled` 会 fence 该 Chat 的全部 Conversation、中止运行中的 Invocation 并重建 Context；确认前要说明这一点 |
| `mcp-server delete <alias>` | 仍有 Chat 显式绑定时返回 409 `mcp_server_in_use`（列出 Chat id），先 `chat mcp <id>` 解绑；删除后 keychain 里的 Header 条目不自动回收 |
| `model delete` / `provider delete` | 被 agent/vision/任一 Chat 引用时服务端返回 409，不会被删除；确认对象确实无人引用 |
| `prompt cancel-running` | 只取消仍按旧 Prompt 运行的 Invocation；已发出的消息不撤回 |
| `session cancel` | 中止全部 running/queued Invocation 并过期其 Bucket |
| `restart` | 进程以退出码 75 退出，依赖外部 supervisor 拉起；未声明 `PLASTICWAN_SUPERVISED=1` 时返回 409 |
| `discord token clear` | 删除 Discord Bot Token（keychain 条目保留）；Discord 随即停用且不产生警告。设置新 token 用 `discord token`，保存即连接，不需要 `--yes` |
| `telegram token clear` | 删除 Bot Token（keychain 条目保留，等面板「钥匙链」页清理）；Telegram 随即停用。设置新 token 用 `telegram token`，不需要 `--yes` |
| `developer clear-payloads` | 清空历史模型调用与生图尝试的报文，审计行保留但报文不可恢复 |
| `warning clear` / `group-memory delete` / `memo delete` | 删除事件告警 / 群聊记忆事件 / Memo 条目及其孤立 Blob |

删除 Chat 前必须核对：用户是否知道 Memo 与 Blob 会一并删除；该 Chat 是否仍有迁移别名（有则返回 409 `chat_still_authorized`，数据保留）；是否仍有运行中的 Invocation（可能返回 409 `chat_delete_pending`，可用当前 revision 重试）。

## 计费操作

这些操作真实调用模型或图片服务，按 Provider 计费，且不会自动重试：

| 命令 | 说明 |
| --- | --- |
| `invocation replay`（含 `--before-send` 切片） | 见 [Invocation 重放](replay.md)；切片重放另需 `--confirm-paid` |
| `provider health-check` | 每次一项、一条真实 prompt，最多 3 项并发；失败仍可能计费 |
| `dictionary merge preview` | 用 tool model 生成融合建议（不写库） |
| `mcp-server describe <alias>` | 用 tool model 根据该 Server 发现的 Tool 起草 `description`（不写文件）；用户确认或修改后再用 `mcp-server update <alias> --set description=...` 保存。只改 `exposure`/`description` 的 `update` 不会打断任何运行 |
| `image generation create` / `image generation retry` | 真实生图；同 `idempotency_key` 同内容重放不重复计费 |
| `image asset extract <id>` | 让模型看一张参考图素材并提议名称与关键词（只返回建议，不写库）；工具模型不能看图时返回 409 `tool_model_no_image_input` 并附可用模型清单，用户同意后可 `--set-json model='{...}'` 为本次临时选模型；图片本身无法交给模型（无法解码或像素超过 1 亿）时返回 422 `image_not_preparable`，不调用模型、不计费 |
| `room release` / `room release retry` | 封住房间输入并运行真实 Agent |
| `mouthpiece draft` | 嘴替草稿：`--set intent=...`（必填，主人的意思，1–4000 字符）加可选的 `--set material=...`（要回应的参考材料，至多 32000 字符，长文本用 `--file` 传整个 body），用全局 agent 模型与全局人格把意思写成一条 Bot 口吻的话。计费，意思与材料会发给模型供应商；草稿只返回（`draft` 与用量）、不发布到任何 Chat，也不写 Context 或 Memo；模型最长跑 120 秒，命令加 `--timeout-ms 150000`；最多 3 项并发（429 `mouthpiece_busy`），失败（`mouthpiece_*`）仍可能计费 |
| `invocation resume <id>` | 续跑所在 Conversation 最新一次失败的 Telegram Invocation：用当前配置真实运行，Bot 可能重复发送已发过的消息；同时需要写与计费权限，非最新、仍有排队/运行、Telegram 未连接或 Bot 睡眠时返回 409 `resume_*` |

授权必须覆盖目标、次数与可选覆盖（模型/thinking/图片参数）。授权一次不代表可以批量或自动重试。

## 凭据与授权

- 凭据文件固定为 `~/.config/surowan-utils/credentials.json`（未加密），只保存 `{endpoint, apiKey}`。
- 权限由 API key 的模式决定；`doctor --json` 的 `mode`/`permissions` 是当前模式。权限不足时按 `forbidden` 的提示请操作员修改 key，不要寻找绕过路径。
- 配置写命令自动读取配置 revision；Prompt 写命令使用 Prompt 的 `content_hash`；条目写命令使用条目自身 `revision`。冲突时重新读取并重新确认，不要用 `--if-match` 覆盖别人的修改。
- 不要读取、打印或转贴凭据文件内容，也不要向聊天索要明文 key。

## 明确不在 CLI 里的能力

- **账号与凭据管理**：管理员用户名/密码、Passkey、API key 的创建、权限修改、轮换与撤销只允许在浏览器面板完成；API key 自身永远不能管理这些。
- **Passkey 注册与登录**需要浏览器 WebAuthn authenticator，CLI 无法完成。
- **面板前端专属的本地偏好**（主题、语言）只存在浏览器 `localStorage`，没有服务端接口。
- 除上述之外，面板的每个可授权 `/api` 路由都有对应命令；`surowan-utils commands` 的输出就是完整清单，两者不一致即为缺陷。

## 报告

写操作完成后报告：执行的命令、被改的字段与前后值、`apply` 结果（`applied`、`restart_required`、`outside_serve`）、复查命令的输出摘要，以及仍待人工处理的事项（例如需要重启才生效的字段）。失败时报告 stderr 的 `error`/`message`、退出码，并说明文件是否已写入（`config.jsonc was updated but not applied:` 前缀表示已写盘但未应用；连接保存接口 `PATCH /api/telegram`、`PATCH /api/discord` 使用存储中立前缀 `Connection settings were saved but not applied:`）。
