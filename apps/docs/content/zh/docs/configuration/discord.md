---
title: Discord 配置
description: 创建 Discord Bot 应用、开启 Message Content 权限、邀请进服务器，以及可选 discord 段的语义：Token、字符串 ID、消息批次时间、频道范围、at_only、2000 字上限与第一版不支持的功能。
---

# Discord 配置

`discord` 是可选段，与 `telegram` 段彼此独立：可以只配 Discord、只配 Telegram，或两者同时运行。整段省略、或写了段但没有 `token`，都是「停用 Discord」，进程照常启动，管理面板与[虚拟群聊](../guides/playground.md)可用，只是没有 Discord 连接。字段的完整类型、取值范围与默认值见 [`discord` 段字段参考](fields-discord.md)；Bot 命令见 [Discord 命令](../developer/discord-commands.md)。

Bot 用 Gateway 长连接收消息、用 REST 发消息，由 Bot 主动外连，不需要公网地址，部署形态与 Telegram 的 long polling 等价。

## 创建 Bot 应用

在 [Discord Developer Portal](https://discord.com/developers/applications) 里：

1. **New Application** 新建应用。
2. 打开 **Bot** 页，**Reset Token** 并复制 Token。Token 是这个 Bot 的全部权限，不要贴进聊天、截图或 issue；它只应该出现在面板的 Discord 页里。
3. 在同一页的 **Privileged Gateway Intents** 里打开 **Message Content Intent**。这是必须的：它是 Discord 的特权 intent，没打开时 Discord 会直接拒绝 Gateway 会话，连接状态变成 `config_error`、原因 `intent_missing`，Bot 读不到任何消息正文。**Server Members** 与 **Presence** 两个 intent 不需要。
4. 在 **General Information** 页确认 **Interactions Endpoint URL** 是**空的**。填了它，Discord 就把 slash 命令发往那个 HTTP 地址而不再走 Gateway，Bot 永远收不到命令。
5. 在 **OAuth2 → URL Generator** 里勾选 scope `bot` 与 `applications.commands`，再给 Bot 这些权限：
   - **View Channel**：看到频道。
   - **Send Messages**：发言。
   - **Read Message History**：读取历史消息。图片附件的下载地址带签名、会过期，Bot 读图时要重新取一次那条消息，没有这个权限就读不到图片。
   - **Attach Files**：发送图片和文件。
   - **Use Application Commands**：让成员使用 slash 命令。

   打开生成的链接，把 Bot 邀请进服务器。权限也可以在频道级别单独覆盖，所以要确认每个配置的频道里 Bot 都有以上权限；Discord 不会替你报告缺了哪条。

## 保存 Token 并连接

在面板的 **Discord** 页把 Token 粘贴进 **新的机器人 Token**，点页面底部保存栏的 **保存并应用**。整页是一张表单，包含 Token、消息批次、触发关键词与其他机器人开关，每个分区会标出未保存或待修正项；只有改过的字段会写进一次带版本校验的请求。点 **放弃修改** 恢复文件里的值；若保存前配置已在别处被修改，草稿会保留并提示冲突，放弃后载入最新设置再改即可。Token 进入 Keychain，`config.jsonc` 只留 `{ "jar": "条目名" }` 引用，面板写入的条目默认叫 `discord`。保存即生效，不需要重启。清空 Token 也是草稿操作：点 **清空 Token**，保存时再确认对话框。

`token` 是 SecretRef，写成字符串会被拒绝。三种状态要分清：

- **停用**：没写 `token`，或它解析出的值是空字符串。不发警告。
- **配置错误**：SecretRef 取不到值（原因 `token_unreadable`），或 Discord 拒绝了 Token（`unauthorized`），或没有打开 Message Content Intent（`intent_missing`），或 Gateway 拒绝了会话的形态（`gateway_refused`）。这类错误不会自动重试：修好之后在面板的 **Discord** 页重新保存一次 Token（选用同一条目也行）就是重试，不需要重启；单独点「应用配置文件」不会让没有变化的 Token 重连。
- **网络异常**：连不上 Discord 时状态是 `network_error`，Bot 按指数退避在后台重试（上限 60 秒），连上后自动恢复。

连接状态会出现在面板 **Discord** 页、概览页与「警告」页（`discord_network_error` 与 `discord_config_error`）。进程启动时只等第一次连接尝试落定，慢连接不会拖住启动。

`token` 是热字段：轮换 Keychain 条目或改成另一个 SecretRef，下一次应用就让连接跟上新 Token；换成另一个 Bot 应用的 Token 时，旧 Bot 已经排队的回复会作废，不会由新 Bot 发出。

## 获取频道与用户 ID

配置里的 Discord ID 一律是**字符串**。Discord 的 ID（Snowflake）有 17–20 位，超过 JSON 数字能精确表示的范围，写成数字会在读取那一步丢精度，所以带引号的十进制字符串才被接受，数字会被 `check-config` 拒绝。

1. 在 Discord 的 **设置 → 高级** 里打开 **开发者模式**。
2. 右键频道，选 **复制频道 ID**：这是 `chats[].id`。
3. 右键成员，选 **复制用户 ID**：这是 `admins[]` 与 `ignored_user_ids[]` 里的值。

也可以在面板的 **Discord → 频道** 页选 **添加会话**，把复制的频道 ID 粘贴进去。ID 保存后不能修改。

## 最小配置

```jsonc
{
  "discord": {
    "token": { "jar": "discord" },
    "process_bot_messages": false,
    "bucket_window_seconds": 15,
    "admins": ["123456789012345678"],
    "chats": [{ "id": "1122334455667788990" }]
  }
}
```

段存在时 `process_bot_messages`、`bucket_window_seconds` 与 `chats` 必填，`token` 是例外，可以省略。`chats` 可以先留空，等 Bot 进了服务器再添加频道。

## 消息批次时间

规则与 [Telegram 的消息批次](telegram.md#消息批次时间)相同：一条能开批次的消息到达后先收集一小段时间，再把整批交给模型。三个字段都是 0–300 的整数秒：

- `bucket_window_seconds`：一批**至少**收集这么久。
- `bucket_bump_seconds`（可选，运行时默认 `0`）：每条能开批次的新消息把结算时刻推到「这条消息到达 + 这个值」。
- `bucket_max_seconds`（可选，默认**等于 `bucket_window_seconds`**）：从第一条消息算起的最长等待。

`discord.bucket_*` 只管 Discord，与 `telegram.bucket_*` 互不影响。跨字段约束同样适用：`bucket_max_seconds` 不能小于 `bucket_window_seconds`；开启长生命周期运行时（`agent.context.idle_grace_seconds > 0`），它不能小于 `bucket_max_seconds`。三个字段都是热字段，只作用于之后新开的批次。

## 频道范围

`chats` 是允许范围的唯一事实源，一个 Discord 频道对应一个 Chat，只写 `{ "id": "…" }` 就放行一个频道：

```jsonc
{
  "discord": {
    "token": { "jar": "discord" },
    "process_bot_messages": false,
    "bucket_window_seconds": 15,
    "chats": [
      { "id": "1122334455667788990" },
      {
        "id": "1122334455667788991",
        "timezone": "Asia/Shanghai",
        "ignored_user_ids": ["223344556677889900"],
        "group_memory": { "enabled": true },
        "participation": { "at_only": true }
      }
    ]
  }
}
```

- 只处理服务器里的文字频道和公告频道。**子区（Thread）、论坛帖子和私信都不处理**，没写进 `chats` 的频道也不处理；把子区 ID 写进 `chats` 不会让它生效。一个频道没有 Topic，也就没有 `topic_ids`。
- Chat ID 必须是不重复的 17–20 位字符串，并且不超过 64 位有符号整数的上限。
- 每个频道可以写 `timezone`、`language`、`pause_by_members`、`instructions_file`、`ignored_user_ids`、`group_memory`、`participation`、`dictionary_injection_mode`、`mcp`，以及按群的模型覆盖 `provider` / `model` / `thinking_level`，含义与 Telegram 的同名字段相同，见 [Telegram 配置](telegram.md#chat-与-topic-范围)。`language` 默认 `zh-CN`，控制命令回复以及内置手册/产品知识的语言；斜杠命令清单本身仍使用全局默认语言。`ignored_user_ids` 里被忽略的成员 @ Bot 时仍会放行，他们仍可使用 `/help`、`/ignoreme`、`/unignoreme`。
- `proactive_reply` 与 `decision_gate` 在 Discord 上没有，写了会被拒绝。

新增或删除频道是热应用。删除会立刻停止接收该频道的消息并停掉它正在运行的 Invocation 与长任务，但**不删除**已存数据（面板/API 的删除才删）。频道的 `timezone` 需要重启。

## 管理员

`admins` 是 Discord 用户 ID 字符串数组，是 Bot 管理员的唯一事实源，只有名单里的成员能执行 `/pause`、`/resume`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`（`/pause` 可以用频道的 `pause_by_members` 开放给成员）。**服务器里的角色或「管理员」权限不起作用**。名单热应用，下一次命令执行就用新值。成员可以用 `/whoami` 查到自己的用户 ID。面板「Discord → 机器人管理员」页编辑的就是这个列表。

## 参与策略与 at_only

`discord.participation` 与 `discord.chats[].participation` 的 `active_windows`、`trigger_keywords`、`attention_window_seconds` 与 Telegram 完全相同，继承规则也相同，见 [Telegram 配置：参与策略](telegram.md#参与策略)。区别只有一处：Discord 没有 `/ask`，所以没有 `ask_only`，对应的开关叫 `at_only`。

关键词同样独立于时段：只有 `active_windows`（含 `[]`）、`attention_window_seconds` 或空对象才开启时段门控；只写 `trigger_keywords` 的配置从旧版的「仅触发」变为「不限制」，想只靠 @、回复或关键词唤醒请显式写 `"active_windows": []`。在非 `at_only` 模式下命中关键词算直接触发，会绕过主动回复抽样与入场闸门（Discord 没有主动回复与入场闸门时仍会正常开批次）；`at_only` 模式下关键词不生效。面板入口：**Discord** 页的「触发关键词」分区编辑全局关键词，随整页一起保存；**频道**页的「活跃时间与关键词」分区编辑本频道关键词并只读展示继承的全局关键词，`仅 @机器人 唤起` 模式下隐藏编辑区并保留已有值。

`at_only` 为 `true` 时，只有 @ Bot 的消息能开批次：

- 「@ Bot」指消息的提及列表里有这只 Bot，所以**开着 ping 的回复**也算；`@everyone`、`@here` 与角色提及不算，关掉 ping 的回复也不算。
- 新批次是 0 秒窗口，只收这条消息，不留注意力窗口。
- 其他消息照常入库并进入群聊记忆，只是不会唤醒 Bot。
- slash 命令不受影响。

```jsonc
{
  "discord": {
    "token": { "jar": "discord" },
    "process_bot_messages": false,
    "bucket_window_seconds": 15,
    "participation": { "at_only": true },
    "chats": [{ "id": "1122334455667788990" }]
  }
}
```

Telegram 的 `ask_only` 与 Discord 的 `at_only` 各自只被自己的段接受，写错段会被拒绝。

## 发言与上限

Bot 通过 `send` 工具发言，规则与 Telegram 相同，但 Discord 有自己的上限：

- **每条消息最多 2000 字符。** `agent.send_max_text_length` 的上限仍是 4096（为 Telegram 保留），Discord 上实际生效的是它与 2000 中较小的一个。超过的消息会被拒绝（审计里是 `send_text_too_long`）并告诉模型上限，不会被截断或自动拆分。把 `agent.send_max_text_length` **显式**设成大于 2000 的值时，面板「警告」页会出现 `discord_send_max_text_length`，提醒这个值在 Discord 上永远用不到；不设置则不警告。
- 一条消息最多 10 个附件，单个文件最多 20 MiB，整个请求最多 25 MiB。生成图片按图片发送时，超限的会先压缩进这些上限（JPEG，带透明度时是保留透明的 WebP），相册按整个请求等分每张的额度；以文件发送的原图不会被压缩，超限会在请求前被拒绝。
- 正文原样发送，没有 `parse_mode` 之类的格式开关。
- 回复某条消息时会通知被回复的人；Bot 写的 `@everyone`、`@here`、角色提及都不会真的提及任何人，用户提及只有 Bot 明确要求时才会生效。
- Bot 处理消息期间会显示「正在输入」。

Discord 的每日预算单独记账，不与 Telegram 共用 `agent.daily_budget.max_tokens` 的用量。

## 第一版不支持什么

Discord 接入的第一版刻意收窄，下列功能**没有**：

- 子区、论坛帖子与私信。
- Discord 贴纸：收发与视觉索引都没有，收到的贴纸只在正文里留一个 `[sticker: 名字]`。
- 离线补偿：服务停机期间的消息不会补拉，Discord 也不会重放历史。
- `/ask` 与 `/allowlist`：频道在面板或 `config.jsonc` 里增删，用 `at_only` 代替 `ask_only`。
- `proactive_reply`（主动回复概率）与 `decision_gate`（入场闸门）。
- 消息删除事件、Embed、组件、投票与反应。

其余功能都可用：图片输入与发送、Alarm 与定时任务、辞典、图片生成、网页读取与搜索、外部 MCP、群聊记忆、Memo Pad 与睡眠。Discord 能读图片附件（JPEG、PNG、WebP，单张不超过 20 MiB）；GIF、文件等其他附件不读取，也不会出现在模型看到的正文里。

## 同一个 Token 开两个实例

Telegram 的 long polling 不允许同一个 Token 同时被两个进程使用，会返回冲突。**Discord 没有这层保护**：同一个 Token 可以同时开多个 Gateway 会话，两个进程都会收到事件、都会回复，也不会报任何错。单实例锁只保护同一个 `data_dir`，用另一份配置另起的实例它发现不了。部署 Discord 时务必确认只有一个实例在用这个 Token，测试用的开发实例要换一只 Bot。

## 其他开关

- `process_bot_messages`（必填）：是否处理其他 Bot 与 webhook 的消息。`false` 时它们被直接丢弃，`true` 时入库但永远不能创建批次，避免两个 Bot 互相唤醒。热字段，在面板 **Discord** 页的「其他机器人」分区切换后，与页面上其他改动一起保存即可。值有变化时会中止所有运行中的 Discord Invocation（Telegram 不受影响），它们正在回复的那一批不再回复，下一条消息开新的运行。
- `mention_typing_enabled`（可选，缺省 `true`）：被 @ 且消息进入批次时立刻显示「正在输入」。重启字段。

## 生效方式

`token`、三个批次时间字段、`admins`、`process_bot_messages`、新增/删除频道、每个频道的模型覆盖、`language`、`pause_by_members`、`instructions_file`、`ignored_user_ids`、`participation`、`group_memory`、`mcp` 与 `dictionary_injection_mode` 是热字段。频道的 `timezone` 与 `mention_typing_enabled` 需要重启。完整矩阵与失败处理见[配置生命周期](lifecycle.md)。
