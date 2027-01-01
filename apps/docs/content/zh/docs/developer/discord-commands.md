---
title: Discord 命令
description: Discord 上 slash 命令的注册与识别、管理员与成员权限、公开与仅调用者可见的回复、参数，以及成功和失败回复。
---

# Discord 命令

Bot 的控制命令在 Discord 上是 **slash 命令**。和 Telegram 一样，它们是**确定性回复**：不经过 `send` 工具、不进入模型，也不作为聊天消息入库；失败只写日志。Telegram 上的同名命令见 [Telegram 命令](telegram-commands.md)，Discord 的设置见 [Discord 配置](../configuration/discord.md)。

本页引用的回复文字是默认的简体中文文案。回复、`/help`、拒绝提示与失败通知跟随频道的 `language` 设置（见 [Bot 命令语言](../guides/chats.md#bot-命令语言)）；斜杠命令描述是全局注册的，Discord 没有按频道的命令列表，所以描述保持默认的简体中文，`/pause` 固定标作「默认仅管理员」。

## 识别与注册

- 命令只通过 Discord 的 interaction 到达：在输入框里敲 `/` 选择的 slash 命令才算，手打的 `/pause` 文字只是一条普通消息。
- 每次连上 Discord，Bot 都把命令清单整体注册一次，成员在输入框里看到的就是这份清单。注册使用默认的简体中文，清单只含 Discord 提供的命令，没有 `/ask` 与 `/allowlist`；回复与 `/help` 跟随频道自己的语言。
- 命令只能在服务器频道里用，私信里不可用。
- `/model` 与 `/effort` 带一个可选的文字参数（选项名 `value`），`/ignorethem` 与 `/unignorethem` 带一个必填的成员参数（选项名 `member`），其余命令没有参数。
- 命令只在该频道已列入 `discord.chats` 时执行；子区与论坛帖子不支持。

应用的 **Interactions Endpoint URL** 必须留空，否则 Discord 不再通过 Gateway 派发命令，见 [Discord 配置](../configuration/discord.md#创建-bot-应用)。

## 权限

| 层级 | 谁能用 | 命令 |
| --- | --- | --- |
| 管理员 | `discord.admins` 里的 Discord 用户 ID（每次读取当前生效配置，改名单立即生效） | `/pause`、`/resume`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`、`/ignorethem`、`/unignorethem` |
| 成员 | 能识别出个人账号的发送者 | `/whoami`、`/ignoreme`、`/unignoreme` |
| 任何人 | 能触达这只 Bot 的发送者 | `/help`、`/status` |

管理员只由用户 ID 是否在 `discord.admins` 里决定，服务器角色、「管理员」权限或服务器所有者身份都不起作用。非管理员使用管理员命令只会收到 `该命令仅对本 Bot 的管理员可用。`

例外只有 `/pause`：频道的 `pause_by_members` 为 `true` 时，它在这个频道里降为「成员」层级，`/resume` 不变。见[让成员暂停 Bot](../guides/chats.md#让成员暂停-bot)。

## 谁能看到回复

Discord 的回复可以限定可见范围。只与调用者自己有关的命令用**仅调用者可见**（ephemeral）回复，会改变本频道状态的命令**公开**回复：

| 回复 | 命令 |
| --- | --- |
| 公开 | `/pause`、`/resume`、`/model`、`/effort`、`/cut_topic`、`/rebuild_context`、`/ignorethem`、`/unignorethem` |
| 仅调用者可见 | `/help`、`/status`、`/whoami`、`/ignoreme`、`/unignoreme` |

命令被拒绝时（不是管理员、频道没有启用、调用者被忽略）提示**一律仅调用者可见**，并且不会执行命令。

公开命令先以「正在回应」的占位回复让整个频道看到，执行完再把占位改成结果。如果命令在这时被第二次校验拒绝（例如频道刚被移出配置、管理员权限刚被撤销）或执行失败，占位会被删除，调用者收到一条私下的回复；删不掉时频道里只留一句 `命令未能执行。`

## /help

只列**发送者在当前频道实际能用**的命令，按菜单顺序：

```text
/help — 查看你可以使用的命令
/status — 查看当前模型、thinking effort 与本日 token 用量
/whoami — 查看你的 Discord 用户 ID
/ignoreme — 让 Bot 忽略你在本 Chat 的消息
/unignoreme — 恢复 Bot 接收你在本 Chat 的消息
```

管理员会多出一段：一个空行、`管理员命令：` 标题，再加八条管理员命令。频道开放了 `/pause` 时，它对所有成员列在前一段，管理员命令剩七条。被列入本频道 `ignored_user_ids` 的成员仍能用 `/help`，但只列 `/help`、`/ignoreme`、`/unignoreme`，并附一句 `Bot 正在忽略你在本 Chat 的消息，发送 /unignoreme 可恢复。`

## 命令细节

### /status

列出本频道模型（有昵称就用昵称）、思考强度与是否继承全局，本频道今日 token 用量，Discord 全局今日用量与日预算百分比，以及读取/写入/缓存读取/缓存写入的分项。随后按情况补：`互动：已暂停`、`参与模式：仅 @Bot 唤起`、`互动：活跃时段内` 或 `互动：注意力窗口至 …`，最后是上下文块：`上下文：保留 N 条消息（其中回复 M 条）`，下一行 `上次清理：YYYY-MM-DD HH:mm`（按频道自己的时区；尚未清理时显示 `上次清理：尚未清理`）。

用量按 Discord 自己的记账范围统计，不含 Telegram 的用量。

### /model 与 /effort

```text
/model            → 列出可用文本模型（每页 20 条，显示昵称或 provider / model）
/model 3          → 把本频道模型覆盖设为第 3 条
/model page 2     → 翻页
/model default    → 清除本频道覆盖，跟随全局
/effort           → 当前强度、当前模型接受的级别，以及改法
/effort high      → 写本频道 thinking_level 覆盖
/effort default   → 删除这条覆盖，回到继承全局
```

规则与 Telegram 的同名命令相同，只是写入的是 `discord.chats[<频道 ID>]` 下的 `provider` / `model` / `thinking_level`，并立即热应用。切换模型后，本频道仍在用旧模型运行的 Invocation 会被**直接终止**，不会二次确认。

Discord 的命令回复整个频道都看得到，所以配置写入失败时只回 `配置未能应用，详情已记入运维日志。`，文件路径等细节只写进运维日志；成功回执里「同时应用了配置文件中的其它修改」也只报条数，不列路径。

### /ignoreme 与 /unignoreme

把自己的 Discord 用户 ID 加进当前频道的 `ignored_user_ids`（或移除），立即热应用，结果写回 `config.jsonc`：

- 生效后，之后的普通消息与编辑都不再进入模型；@ Bot 的消息仍会放行，`/help`、`/ignoreme`、`/unignoreme` 仍可用。
- 只影响当前频道，不影响其他频道；重复发送同一条命令不会重复加入 ID。
- 已有消息与 Context 不会追溯删除。

写入的 ID 是字符串，不会经过数字转换。

### /ignorethem 与 /unignorethem

管理员替别人改忽略状态：把 `member` 选项指定的成员加进当前频道的 `ignored_user_ids`（或移除），效果与对方自己执行 `/ignoreme`、`/unignoreme` 相同。

- `member` 必填，可以 @ 选中成员，也可以填 Discord 用户 ID。slash 命令不能回复消息，所以没有 Telegram 上「回复对方」的写法。
- Bot 自己不能被忽略。
- 回执公开，写明是哪位成员但不会 ping 到 TA，并附一句 `成员也可以自己发送 /ignoreme 或 /unignoreme，管理自己的忽略状态。`

两组命令改的是同一份名单：被管理员忽略的成员可以自己 `/unignoreme`，管理员也可以用 `/unignorethem` 恢复自行 `/ignoreme` 的成员。

### /pause 与 /resume

与 Telegram 相同：`/pause` 暂停本频道互动，把本频道仍在收集、排队与尚未注入的批次置为过期，取消尚未投递的任务回执，中止排队中和正在运行的 Invocation；回执是 `已暂停本群互动，发送 /resume 可恢复。` 频道的 `pause_by_members` 为 `true` 时成员也能执行，非管理员的回执是 `已暂停本群互动，本 Bot 的管理员发送 /resume 可恢复。` `/resume` 始终只有管理员能用，它删除暂停记录，回 `已恢复本群互动。` 暂停期间收到的消息仍然入库。

### /cut_topic

```text
/cut_topic
已切掉此刻及更早的历史，并清空该话题的连续 Context。
```

Discord 上命令不是一条消息，没有自己的消息号，所以切口落在**此刻频道已分配的最新消息号**上，该号及更早的历史对新会话不可见；还没有任何消息的频道也会回复成功。同一条命令还会中断该频道正在跑的 Invocation 并清空连续 Context。

### /rebuild_context

丢弃当前频道的连续 Context，不移动历史切口、不删聊天记录；下一条消息会基于最近的聊天记录重新构建。它会先中止正在跑的 Invocation。没有入库的频道回 `当前 Chat 尚未入库，无需重建连续 Context。`，没有 Context 时回 `当前话题还没有连续 Context，无需重建。`

### /whoami

回调用者的 Discord 用户 ID（一串十进制数字），可以直接填进 `discord.admins`。识别不出个人账号时回 `无法识别发送者。`

## 没有的命令

- `/ask`：Discord 没有它，用 `at_only`（只有 @ Bot 的消息开批次）代替，见 [Discord 配置](../configuration/discord.md#参与策略与-at_only)。
- `/allowlist`：频道在面板或 `config.jsonc` 里增删。

## 排错

| 现象 | 原因 |
| --- | --- |
| 输入框里看不到命令 | Bot 没有以 `applications.commands` scope 邀请进服务器，或还没连上 Discord；也检查成员有没有 Use Application Commands 权限 |
| 命令完全没反应、一直「正在思考」后失败 | 应用设了 Interactions Endpoint URL，命令走了 HTTP 而不是 Gateway；清空它 |
| `此频道未启用。` | 频道没有列入 `discord.chats` |
| `暂不支持在子区或论坛帖子中使用该命令。` | 在子区里发了命令，换到主频道 |
| `该命令只能在服务器频道中使用。` | 在私信里发了命令 |
| `该命令仅对本 Bot 的管理员可用。` | 调用者的用户 ID 不在 `discord.admins` |
| `配置未能应用，详情已记入运维日志。` | 配置写入或应用失败；看服务日志里的详情 |

关于「Bot 在线但不回复」的完整分流见[排查启动失败和不回复](../guides/troubleshooting.md)。
