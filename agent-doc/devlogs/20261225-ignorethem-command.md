# Surowan - 20261225 管理员忽略与恢复成员命令

## 背景

`ignored_user_ids` 此前只能由成员自己用 `/ignoreme`、`/unignoreme` 改，管理员要替别人改就得进面板或编辑配置文件。现在增加 `/ignorethem` 与 `/unignorethem`，仅管理员可用，Telegram 与 Discord 都有。

## 主要变更

### 1. 指定成员的方式

平台边界把成员读成 `ParsedCommand.target`（`src/orchestration/bot-commands/index.ts`），命令服务不接触平台消息。

- Telegram（`src/ingress/telegram-ingestion/commands.ts`）接受数字 ID、`@用户名`、无用户名成员的 `text_mention`，不带参数时取被回复消息的作者。带了参数就只看参数，看不懂时提示用法，避免写错参数却忽略了被回复的人。
- Forum Topic 里没有回复任何人的消息，`reply_to_message` 会指向话题创建通知。它不算回复，否则会误伤开话题的人。匿名管理员与频道身份没有个人 ID，同样不算。
- Bot API 不能凭用户名查询账号，所以 `@用户名` 在 `senders` 表里找，不区分大小写，多个账号用过同一用户名时取最近更新的一个（`src/store/senders.ts`）。找不到时提示改用数字 ID 或回复消息。
- Discord 的 slash 命令不能回复消息，因此注册一个必填的成员选项 `member`（type 6）。
- Bot 自己不能成为目标：把它放进名单会让回复它的消息丢掉引用摘录。

### 2. 写入与回执

两组命令共用 `writeUserIgnored`，写同一份名单，所以成员可以自己解除管理员的忽略，管理员也可以恢复自行忽略的成员。回执写明名字与 ID，并提醒成员可以用 `/ignoreme`、`/unignoreme` 管理自己的状态。Discord 上回执公开，这句提醒才能被当事人看到；成员显示为 `<@id>`，提及锁保证不会 ping。

### 3. 被忽略提示改口径

原文案「你已让 Bot 忽略你」在管理员忽略时不成立，11 种语言统一改为「Bot 正在忽略你」。双语手册、产品知识索引与 Discord 差异说明同步更新。

## 验证

```bash
pnpm test
# 687 个文件，3808 passed，2 skipped
pnpm run lint
# 通过
pnpm exec tsc --noEmit; pnpm run cli:check; pnpm --filter surowan-admin-next run check; pnpm run docs:check
# 通过
pnpm run docs:build && pnpm run docs:verify
# 通过，双语 154 页
```

完整测试之后只改了测试里的类型断言和 `skills-lock.json`，随后重跑了命令相关测试并通过。

未执行真实 Telegram 与 Discord 联调。Discord 成员选项直接填写用户 ID 的客户端行为没有实测。

## 提交

```txt
37f2e01c Add admin commands to ignore and unignore another member
```
