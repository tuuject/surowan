---
title: Discord commands
description: How slash commands are registered and recognised on Discord, who may use them, which replies the whole channel sees and which only the caller does, their arguments, and the replies on success and failure.
---

# Discord commands

On Discord the bot's control commands are **slash commands**. As on Telegram, their replies are **deterministic**: they bypass the `send` tool, never reach the model and are not stored as chat messages; a failure only writes a log line. The Telegram counterparts are in [Telegram commands](telegram-commands.md); setting Discord up is in [Discord configuration](../configuration/discord.md).

The reply strings quoted on this page are the default Simplified Chinese copy. Replies, `/help`, refusals and failure notices follow the channel's `language` setting (see [Bot command language](../guides/chats.md#bot-command-language)); the slash-command descriptions themselves are registered globally, so they stay in the default Simplified Chinese because Discord has no per-channel command list, and `/pause` is always marked `默认仅管理员` (admin only by default).

## Registration and recognition

- A command arrives only as a Discord interaction: a slash command chosen after typing `/` in the message box. A hand-typed `/pause` is just an ordinary message.
- Every time the bot connects to Discord it registers the whole command list again, and that list is what members see in the message box. It is registered in the default Simplified Chinese language and holds only the commands Discord offers; there is no `/ask` and no `/allowlist`. Replies and help follow the channel's own language.
- Commands work in server channels only, never in direct messages.
- `/model` and `/effort` take one optional text option named `value`; `/ignorethem` and `/unignorethem` take one required member option named `member`; the other commands take none.
- A command runs only in a channel already listed in `discord.chats`; threads and forum posts are not supported.

The application's **Interactions Endpoint URL** must stay empty; otherwise Discord stops delivering commands over the Gateway. See [Discord configuration](../configuration/discord.md#create-the-bot-application).

## Who may use them

| Tier | Who | Commands |
| --- | --- | --- |
| Admin | Discord user IDs in `discord.admins`, read from the live configuration so a list change applies at once | `/pause`, `/resume`, `/model`, `/effort`, `/cut_topic`, `/rebuild_context`, `/ignorethem`, `/unignorethem` |
| Member | A sender the bot can identify as a personal account | `/whoami`, `/ignoreme`, `/unignoreme` |
| Anyone | Any sender that can reach the bot | `/help`, `/status` |

Admin status is decided only by whether the user ID is in `discord.admins`; a server role, the "Administrator" permission or owning the server counts for nothing. A non-admin who runs an admin command only gets `该命令仅对本 Bot 的管理员可用。`

`/pause` is the one exception: in a channel whose `pause_by_members` is `true` it moves to the member tier, while `/resume` stays where it is. See [Letting members pause the bot](../guides/chats.md#letting-members-pause-the-bot).

## Who sees the reply

Discord can limit who sees a reply. A command that concerns only the caller answers with a reply **only the caller sees** (ephemeral); a command that changes something the channel shares answers **publicly**:

| Reply | Commands |
| --- | --- |
| Public | `/pause`, `/resume`, `/model`, `/effort`, `/cut_topic`, `/rebuild_context`, `/ignorethem`, `/unignorethem` |
| Only the caller | `/help`, `/status`, `/whoami`, `/ignoreme`, `/unignoreme` |

When a command is refused (the caller is not an admin, the channel is not enabled, the caller is ignored), the notice is **always visible to the caller only**, and the command does not run.

A public command first shows the whole channel a "responding" placeholder, then replaces it with the result. If a second check rejects the command at that point (for example the channel was just removed from the configuration, or the caller's admin right was just revoked), or it fails, the placeholder is deleted and the caller gets a private reply; when it cannot be deleted, the channel is left with just `命令未能执行。`

## /help

Lists only the commands the sender can actually use in this channel, in menu order:

```text
/help — 查看你可以使用的命令
/status — 查看当前模型、thinking effort 与本日 token 用量
/whoami — 查看你的 Discord 用户 ID
/ignoreme — 让 Bot 忽略你在本 Chat 的消息
/unignoreme — 恢复 Bot 接收你在本 Chat 的消息
```

An admin gets an extra block: a blank line, the `管理员命令：` heading, then the eight admin commands. Where the channel opened `/pause`, it is listed in the first block for every member, and the admin block has seven. A member listed in the channel's `ignored_user_ids` still gets `/help`, but it lists only `/help`, `/ignoreme` and `/unignoreme`, ending with `Bot 正在忽略你在本 Chat 的消息，发送 /unignoreme 可恢复。`

## Command details

### /status

Shows this channel's model (its nickname if it has one), the thinking effort and whether it is inherited, this channel's token usage today, the Discord-wide usage today with its percentage of the daily budget, and the read / write / cache-read / cache-write split. It then adds, as applicable, `互动：已暂停`, `参与模式：仅 @Bot 唤起`, `互动：活跃时段内` or `互动：注意力窗口至 …`, and finally the context block: `上下文：保留 N 条消息（其中回复 M 条）` followed by `上次清理：YYYY-MM-DD HH:mm` in the channel's own time zone (`上次清理：尚未清理` before the first collection).

Usage is counted in Discord's own ledger and excludes Telegram's.

### /model and /effort

```text
/model            → list the available text models (20 per page, nickname or provider / model)
/model 3          → set this channel's model override to entry 3
/model page 2     → turn the page
/model default    → clear this channel's override and follow the global model
/effort           → the current effort, the levels the current model accepts, and how to change it
/effort high      → write this channel's thinking_level override
/effort default   → remove that override and inherit the global one
```

The rules are those of the Telegram commands of the same name; what differs is that they write `provider` / `model` / `thinking_level` under `discord.chats[<channel ID>]` and apply hot at once. After a model switch, Invocations of this channel still running on the old model are **terminated outright**, with no second confirmation.

Everyone in the channel can read a command's reply, so when writing the configuration fails the reply is only `配置未能应用，详情已记入运维日志。` — file paths and similar detail go to the operations log — and a successful reply reports "other changes applied from the file" as a count, not a list of paths.

### /ignoreme and /unignoreme

Add your own Discord user ID to this channel's `ignored_user_ids` (or remove it), applied hot and written back to `config.jsonc`:

- Afterwards your ordinary messages and edits no longer reach the model; a message that @-mentions the bot still gets through, and `/help`, `/ignoreme` and `/unignoreme` still work.
- Only the current channel is affected; sending the same command twice does not add the ID twice.
- Existing messages and Context are not deleted retroactively.

The ID is written as a string and never passes through a number.

### /ignorethem and /unignorethem

An admin changes somebody else's ignore state: the member named in the `member` option is added to (or removed from) this channel's `ignored_user_ids`, exactly as if they had run `/ignoreme` or `/unignoreme` themselves.

- `member` is required: pick the member with `@`, or enter a Discord user ID. A slash command cannot reply to a message, so Telegram's reply form does not exist here.
- The bot itself cannot be ignored.
- The receipt is public. It names the member without pinging them, followed by `成员也可以自己发送 /ignoreme 或 /unignoreme，管理自己的忽略状态。` (members can manage their own state with `/ignoreme` and `/unignoreme`).

Both pairs edit the same list: a member an admin ignored can run `/unignoreme`, and an admin can use `/unignorethem` on a member who ran `/ignoreme`.

### /pause and /resume

As on Telegram: `/pause` pauses this channel — it expires the batches still collecting, queued or not yet injected, cancels task receipts not yet delivered, and stops queued and running Invocations — and replies `已暂停本群互动，发送 /resume 可恢复。` Members can run it too when the channel's `pause_by_members` is `true`; the reply to a non-admin is `已暂停本群互动，本 Bot 的管理员发送 /resume 可恢复。` `/resume` is always admin only: it removes the pause record and replies `已恢复本群互动。` Messages received while paused are still stored.

### /cut_topic

```text
/cut_topic
已切掉此刻及更早的历史，并清空该话题的连续 Context。
```

A command on Discord is not a message and has no message number of its own, so the cut falls on **the latest message number the channel has handed out at that moment**; that number and everything earlier is hidden from new sessions. A channel that has no messages yet also replies with success. The same command interrupts the channel's running Invocation and clears its continuous Context.

### /rebuild_context

Discards this channel's continuous Context without moving the history cut or deleting chat records; the next message rebuilds from recent chat history. It aborts the running Invocation first. A channel with nothing stored replies `当前 Chat 尚未入库，无需重建连续 Context。`, and one with no Context replies `当前话题还没有连续 Context，无需重建。`

### /whoami

Replies with the caller's Discord user ID (a string of decimal digits), which can go straight into `discord.admins`. When no personal account can be identified it replies `无法识别发送者。`

## Commands that do not exist

- `/ask`: Discord has none; `at_only` (only a message that @-mentions the bot opens a batch) takes its place. See [Discord configuration](../configuration/discord.md#participation-and-at_only).
- `/allowlist`: channels are added and removed in the panel or `config.jsonc`.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The commands do not appear in the message box | The bot was not invited with the `applications.commands` scope, or has not connected to Discord yet; also check the member has the Use Application Commands permission |
| A command does nothing, or shows "thinking" and then fails | The application has an Interactions Endpoint URL set, so commands go over HTTP instead of the Gateway; clear it |
| `此频道未启用。` | The channel is not listed in `discord.chats` |
| `暂不支持在子区或论坛帖子中使用该命令。` | The command was sent inside a thread; use the parent channel |
| `该命令只能在服务器频道中使用。` | The command was sent in a direct message |
| `该命令仅对本 Bot 的管理员可用。` | The caller's user ID is not in `discord.admins` |
| `配置未能应用，详情已记入运维日志。` | Writing or applying the configuration failed; read the detail in the service log |

For the full triage of "the bot is online but silent" see [Troubleshoot startup failures and silence](../guides/troubleshooting.md).
