---
title: Discord configuration
description: Create the Discord bot application, switch on the Message Content intent and invite the bot, plus what the optional discord section means — token, string IDs, batch timing, channel scope, at_only, the 2000-character limit and what the first version leaves out.
---

# Discord configuration

`discord` is an optional section, independent of `telegram`: run Discord alone, Telegram alone, or both. Leaving the whole section out, or writing it without a `token`, means "Discord disabled": the process starts as usual and the Admin Panel and the [Playground](../guides/playground.md) work, there is just no Discord connection. Field types, ranges and defaults are in the [`discord` field reference](fields-discord.md); the bot commands are in [Discord commands](../developer/discord-commands.md).

The bot receives messages over a Gateway connection and sends them over REST. It connects outward, needs no public address, and deploys the way Telegram's long polling does.

## Create the bot application

In the [Discord Developer Portal](https://discord.com/developers/applications):

1. Choose **New Application**.
2. Open the **Bot** page, choose **Reset Token** and copy the token. The token is the whole authority of this bot. Never paste it into a chat, a screenshot or an issue; the panel's Discord page is the only place it belongs.
3. On the same page, under **Privileged Gateway Intents**, switch on **Message Content Intent**. This is required: it is a privileged intent, and without it Discord refuses the Gateway session. The connection then shows `config_error` with reason `intent_missing`, and the bot cannot read any message text. The **Server Members** and **Presence** intents are not needed.
4. On **General Information**, make sure **Interactions Endpoint URL** is **empty**. If it is set, Discord sends slash commands to that HTTP address instead of the Gateway, and the bot never receives them.
5. Under **OAuth2 → URL Generator**, select the scopes `bot` and `applications.commands`, then give the bot these permissions:
   - **View Channel**: see the channel.
   - **Send Messages**: speak.
   - **Read Message History**: read earlier messages. An attachment's download address is signed and expires, so to read a picture the bot fetches that message again; without this permission it cannot read images.
   - **Attach Files**: send pictures and files.
   - **Use Application Commands**: let members use slash commands.

   Open the generated link to invite the bot to your server. Permissions can be overridden per channel, so check that the bot has all of them in every configured channel; Discord does not tell you which one is missing.

## Save the token and connect

On the panel's **Discord** page, paste the token into **New bot token** and choose **Save and apply** in the save bar at the bottom of the page. The page is one form covering the token, message batches, trigger keywords and the other-bots switch, with section markers for unsaved or invalid changes. Only changed fields are sent in one revision-checked request; **Discard changes** restores the file's values, and a conflict with an edit made elsewhere keeps the draft until you discard it and load the latest settings. The token goes into the Keychain and `config.jsonc` keeps only a `{ "jar": "entry-name" }` reference; the panel names the entry `discord` by default. It applies at once; no restart. Clearing the token is a draft step too: choose **Clear token**, then save and confirm the dialog.

`token` is a SecretRef; a plain string is rejected. Tell three states apart:

- **Disabled**: no `token`, or it resolves to an empty string. No warning.
- **Configuration error**: the SecretRef gave no value (reason `token_unreadable`), Discord rejected the token (`unauthorized`), the Message Content intent is off (`intent_missing`), or the Gateway refused the shape of the session (`gateway_refused`). These are not retried: once the cause is fixed, saving the token again on the panel's **Discord** page (choosing the same entry is enough) is the retry, and needs no restart; applying the configuration file alone does not reconnect a token that has not changed.
- **Network error**: when Discord is unreachable the status is `network_error` and the bot retries in the background with exponential backoff (capped at 60 seconds), recovering by itself.

The status shows on the panel's **Discord** page, on Overview, and on the Warnings page (`discord_network_error`, `discord_config_error`). At startup the process waits only for the first connection attempt to settle, so a slow connection does not hold the start.

`token` is a hot field: rotate the Keychain entry or point it at another SecretRef and the next apply moves the connection to the new token. When the new token belongs to another bot application, replies the old bot had already queued are voided; the new bot does not send them.

## Get channel and user IDs

Every Discord ID in the configuration is a **string**. A Discord ID (a Snowflake) has 17–20 digits, more than a JSON number can hold exactly, so a number would lose precision at the moment the file is read. Only a quoted decimal string is accepted; a number is rejected by `check-config`.

1. In Discord, turn on **Developer Mode** under **Settings → Advanced**.
2. Right-click a channel and choose **Copy Channel ID**: that is `chats[].id`.
3. Right-click a member and choose **Copy User ID**: that is the value for `admins[]` and `ignored_user_ids[]`.

You can also choose **Add Chat** on the panel's **Discord → Channels** page and paste the copied channel ID. An ID cannot be changed after saving.

## Minimal configuration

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

When the section is present, `process_bot_messages`, `bucket_window_seconds` and `chats` are required; `token` is the exception and may be left out. `chats` may start empty and be filled once the bot is in the server.

## Message batches

The rules are those of [Telegram's message batches](telegram.md#batch-timing): after a message that can open a batch arrives, the bot collects for a short time and then hands the whole batch to the model. All three fields are whole seconds from 0 to 300:

- `bucket_window_seconds`: a batch collects for **at least** this long.
- `bucket_bump_seconds` (optional, runtime default `0`): each new message that can open a batch pushes the settle time to "its arrival + this value".
- `bucket_max_seconds` (optional, default **equal to `bucket_window_seconds`**): the longest wait, counted from the batch's first message.

`discord.bucket_*` governs Discord only and does not touch `telegram.bucket_*`. The same cross-field rules apply: `bucket_max_seconds` cannot be below `bucket_window_seconds`, and with long-lived runs on (`agent.context.idle_grace_seconds > 0`) it cannot exceed `bucket_max_seconds`. All three are hot but affect only batches opened afterwards.

## Channel scope

`chats` is the only source of truth for what is allowed. One Discord channel is one Chat, and `{ "id": "…" }` alone allows a channel:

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

- Only text channels and announcement channels in a server are served. **Threads, forum posts and direct messages are not**, and neither is any channel not listed in `chats`; writing a thread's ID into `chats` does not make it work. A channel has no topics, so there is no `topic_ids`.
- A Chat ID must be a unique 17–20 digit string no larger than the signed 64-bit maximum.
- A channel may set `timezone`, `language`, `pause_by_members`, `instructions_file`, `ignored_user_ids`, `group_memory`, `participation`, `dictionary_injection_mode`, `mcp`, and the per-chat model override `provider` / `model` / `thinking_level`, all meaning what they mean on Telegram (see [Telegram configuration](telegram.md#chat-and-topic-ranges)). `language` defaults to `zh-CN` and selects the language for command replies and built-in manual/product knowledge; the slash command list itself stays in the global default language. A member in `ignored_user_ids` still gets through when they @ the bot, and can still use `/help`, `/ignoreme` and `/unignoreme`.
- `proactive_reply` and `decision_gate` do not exist on Discord; writing them is rejected.

Adding or removing a channel is a hot apply. Removal stops receiving that channel's messages at once and stops its running Invocations and long tasks, but **does not delete** stored data (deleting in the panel/API does). A channel's `timezone` needs a restart.

## Administrators

`admins` is an array of Discord user ID strings and the only source of truth for bot administrators. Only a listed member can run `/pause`, `/resume`, `/model`, `/effort`, `/cut_topic` and `/rebuild_context` (a channel's `pause_by_members` can open `/pause` to its members). **A server role or the "Administrator" permission counts for nothing here.** The list applies hot; the next command run uses the new value. A member can look up their own user ID with `/whoami`. The panel's **Discord → Bot admins** page edits this list.

## Participation and at_only

`active_windows`, `trigger_keywords` and `attention_window_seconds` in `discord.participation` and `discord.chats[].participation` are exactly Telegram's, with the same inheritance; see [Telegram configuration: participation](telegram.md#participation). There is one difference: Discord has no `/ask`, so there is no `ask_only`. Its counterpart is `at_only`.

Keywords are likewise independent of the schedule: only `active_windows` (including `[]`), `attention_window_seconds` or the empty object turns the schedule gate on; a config with only `trigger_keywords` changes from the old trigger-only behaviour to unrestricted, so write `"active_windows": []` explicitly to wake only by @mentions, replies or keywords. Outside `at_only`, a keyword hit counts as a direct trigger and bypasses proactive sampling and the entry gate (Discord has no proactive sampling or entry gate, so it simply opens a batch as usual); in `at_only` mode keywords are inert. Panel entry: the **Trigger keywords** section on the **Discord** page edits global keywords and is saved with the rest of the page; The **Active hours and keywords** section of the Chat options page edits a channel's keywords and lists inherited global keywords read-only, hiding the editor while keeping existing keywords in *Only @mentions* mode.

With `at_only` set to `true`, only a message that @-mentions the bot can open a batch:

- "@ the bot" means the message's mention list contains this bot, so a **reply with ping on** counts; `@everyone`, `@here` and role mentions do not, and neither does a reply with ping turned off.
- The new batch has a zero-second window, collects just that message, and leaves no attention window.
- Every other message is still stored and still feeds group memory; it just does not wake the bot.
- Slash commands are unaffected.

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

Telegram's `ask_only` and Discord's `at_only` are each accepted only by their own section; writing one in the other is rejected.

## Sending and limits

The bot speaks through the `send` tool exactly as on Telegram, but Discord has limits of its own:

- **A message is at most 2000 characters.** `agent.send_max_text_length` can still be set up to 4096 (kept for Telegram); what applies on Discord is the smaller of that and 2000. A longer message is rejected (`send_text_too_long` in the audit) and the model is told the limit; it is neither truncated nor split automatically. When you **explicitly** set `agent.send_max_text_length` above 2000, the Warnings page shows `discord_send_max_text_length`: the value can never be used on Discord. Leaving it unset raises no warning.
- One message carries at most 10 attachments, each file at most 20 MiB, and the whole request at most 25 MiB. A generated picture sent as an image is compressed into these limits first (JPEG, or WebP when it has transparency), and an album's pictures share the request's allowance equally; an original sent as a file is never compressed and is refused before any request when it is over a limit.
- Text goes out as written; there is no `parse_mode` or similar format switch.
- Replying to a message notifies the person replied to. An `@everyone`, `@here` or role mention the bot writes mentions nobody, and a user mention takes effect only when the bot explicitly asks for it.
- The bot shows "typing" while it works on messages.

Discord keeps its own daily budget ledger; it does not consume the Telegram usage counted against `agent.daily_budget.max_tokens`.

## What the first version does not support

The first Discord version is deliberately narrow. These do **not** exist:

- Threads, forum posts and direct messages.
- Discord stickers: no sending, no visual index; a sticker you receive leaves only a `[sticker: name]` in the text.
- Offline catch-up: messages sent while the service was down are not fetched, and Discord does not replay history.
- `/ask` and `/allowlist`: channels are added and removed in the panel or `config.jsonc`, and `at_only` takes the place of `ask_only`.
- `proactive_reply` (proactive reply probability) and `decision_gate` (the entry gate).
- Message-delete events, embeds, components, polls and reactions.

Everything else works: picture input and sending, alarms and recurring alarms, the dictionary, image generation, web fetch and search, outbound MCP, group memory, the Memo Pad and sleep. Discord reads image attachments (JPEG, PNG, WebP, each up to 20 MiB); a GIF, a file or any other attachment is not read and does not appear in the text the model sees.

## Two instances on one token

Telegram's long polling does not let two processes share a token; the second gets a conflict. **Discord has no such protection**: one token may open several Gateway sessions at once, both processes receive every event and both reply, and nothing reports an error. The single-instance lock only protects one `data_dir`; it cannot see an instance started from another configuration. When deploying Discord, make sure exactly one instance uses the token, and give a development instance its own bot.

## Other switches

- `process_bot_messages` (required): whether messages from other bots and webhooks are processed. With `false` they are dropped outright; with `true` they are stored but can never create a batch, so two bots cannot wake each other. Hot field; switch it in the *Other bots* section on the panel's **Discord** page and save the page together with any other changes. A change stops every running Discord invocation (Telegram is untouched): the batch it was answering gets no reply, and the next message starts a new run.
- `mention_typing_enabled` (optional, default `true`): show "typing" right away when the bot is @-mentioned and the message enters a batch. Restart field.

## When changes take effect

`token`, the three batch fields, `admins`, `process_bot_messages`, adding or removing a channel, a channel's model override, `language`, `pause_by_members`, `instructions_file`, `ignored_user_ids`, `participation`, `group_memory`, `mcp` and `dictionary_injection_mode` are hot. A channel's `timezone` and `mention_typing_enabled` need a restart. The full matrix and failure handling are in [Configuration lifecycle](lifecycle.md).
