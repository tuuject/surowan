# Surowan - 20261208 「处理其他 Bot 的消息」进面板并热更新

## 背景

`telegram.process_bot_messages` 与 `discord.process_bot_messages` 原本是 restart 字段：面板看不到，只能手改 `config.jsonc` 再重启。Discord Phase 1 当时把它连同 `mention_typing_enabled`、`timezone` 一起留在重启组，理由是「要热更新就得连 Telegram 的同名字段一起改」。

改动前的事实：

- 入站其实早就每条消息读当前发布的配置：`src/ingress/intake/messages.ts` 与 Discord 编号前的 `src/ingress/discord-ingestion/index.ts` 都经 `hostIntakeSettings(configStore.current().config, host)` 取值。字段卡在重启组，只是因为它不在 `diff-merge.ts` 的 `HOT_PATHS` 里，diff 把它留在 candidate 之外。
- 面板 `GET /api/telegram`、`GET /api/discord` 只返回 token 与消息批次节拍。

用户的要求：两个宿主的开关在面板可见、可热更新；热更新时中止正在运行的 Invocation，遵循项目惯例。

## 主要变更

### 1. 热白名单与发布钩子

- `src/platform/config/diff-merge.ts` 的 `HOT_PATHS` 加入 `telegram.process_bot_messages` 与 `discord.process_bot_messages`，下一条他 Bot 消息即按新值入库或丢弃。
- 新增 `src/adapters/local-monolith/runtime/bot-messages.ts` 的 `publishBotMessagePolicy`：逐个 `HOST_KINDS` 比较发布前后的 `hostIntakeSettings(...).process_bot_messages`，值变化时用 `hostKindsSql('ch.host_kind', [host])` 查出该宿主全部 running Invocation，以 `process_bot_messages_changed` 中止。值不变（含 `publish_incomplete` 重跑同一配置）不中止任何运行；Playground 的值恒为 `false`，永远不会被选中。
- `src/adapters/local-monolith/runtime/serve-run.ts` 的 `onPublished` 在贴纸集发布之后调用它，每个变化的宿主记一条 `bot_message_policy_changed`（`host`、`process_bot_messages`、`stopped_invocations`）。

中止范围按宿主收窄，与 `sticker_sets_changed`（只停 Telegram）同一做法；只中止 running，不 fence 排队中的 Invocation，与 `web_search_disabled`、`sticker_sets_changed` 一致——排队的运行开始时拿到的已经是新配置。

### 2. 面板端点

`src/ingress/admin/host-connection.ts`（两个宿主共用的连接页处理器）：

- 视图新增 `process_bot_messages: { saved, active }`：`saved` 取磁盘文件（整段缺失按默认值解析），`active` 取当前发布的配置。
- 新路由 `PUT /<host>/bot-messages`，body 只接受 `{ process_bot_messages: boolean }`，其余一律 400 `invalid_body`；`If-Match` 规则同其它配置写端点。与文件解析值相同时不写文件、`apply` 为空；否则走 `writeAndRespond`，与节拍写入同一条 reloader 路径。
- `packages/admin-surface/src/specs/settings.ts` 加 `telegram bot-messages` / `discord bot-messages` 两行，CLI 命令、MCP 工具（`surowan_telegram_bot_messages`、`surowan_discord_bot_messages`）与 API key 的权限判定都从这张表派生；`scripts/docs/interface-catalog/pages.ts` 同步把它们归到 Telegram、Discord 页。

### 3. 面板前端

- `apps/admin-next/src/components/telegram/bot-messages.tsx` 的 `BotMessagesPanel`：一个 `SettingRow` + `Switch`，「保存并应用 / 放弃修改」与消息批次面板同一形状；保存值与运行值不一致时显示「运行中：…」。两个宿主共用，只有标签按宿主区分（Discord 写明含 Webhook）。
- 「会中止运行」按网络搜索开关、群聊记忆开关的惯例写在面板描述里（「修改后会中止正在进行的运行。」），不另弹确认；模型切换那种 409 确认流程用于「是否在旧模型上继续跑」这类需要权衡的场景，这里没有可选项。
- 四个 locale（en、zh-CN、de-DE、ar）补齐文案；`telegram.tsx`、`discord.tsx` 在消息批次面板下渲染它。

### 4. 测试与文档

- 新增 `test/admin/bot-messages.test.ts`：真实 `AdminServer`、真实 reloader，发布钩子就是生产的 `publishBotMessagePolicy`，运行由真实 `BucketScheduler` 持有。断言 Telegram 开关只中止 Telegram 运行（行状态 `aborted`、scheduler 传出的原因 `process_bot_messages_changed`），Discord 运行与调度器之外的房间运行不动；之后经真实 `TelegramIngestion` 的他 Bot 消息即入库；Discord 开关对称；同值、缺段写默认值不写文件；非法 body、缺/过期 revision 被拒；API key 走同一路由。把 `HOT_PATHS` 改回原样时其中 4 条失败。
- 以它为 restart 示例的既有测试改用别的重启字段：`test/config/diff.test.ts`、`test/config/reload-pending.test.ts` 改用 `telegram.sticker_trigger_enabled`；`test/discord/config-lifecycle.test.ts` 把它移进热字段组并断言不碰 Telegram 同名字段；`test/discord/reload-token.test.ts` 的待重启断言改为 `discord.mention_typing_enabled`；`test/docs/lifecycle.test.ts` 两行改为 `hot`。`test/admin/discord-fixtures.ts` 的面板 fixture 增加 `onPublished` 透传。
- 文档：`agent-doc/configuration.md`（热更新白名单表、Discord 字段生命周期表）、`agent-doc/admin-panel.md`（GET 视图字段、两条写端点白名单）、`agent-doc/verification.md`；用户手册中英 `configuration/{lifecycle,telegram,discord}.md`、`developer/http/configuration.md`、`developer/mcp-server.md`；`src/platform/prompts/2-product-knowledge.md` 把它从 Restart 移到 Hot；`skills/surowan-mcp/references/tools.md` 与 `skills/surowan-utils/references/panel.md`。

## 验证

```bash
pnpm exec vitest run test/admin/bot-messages.test.ts
# 5 passed；临时还原 diff-merge.ts 后 4 failed（确认测试能抓到重启字段的旧行为）

pnpm test
# Test Files 620 passed (620), Tests 3432 passed (3432)

pnpm run check
# exit 0
pnpm exec biome lint . && pnpm exec biome format .
# exit 0
git diff --check
# exit 0

pnpm run admin:build
# exit 0
pnpm run admin:test:e2e
# 49 passed

pnpm run docs:build && pnpm run docs:verify   # DOCS_BASE_PATH=/ 与 /surowan/ 各一遍
# 均通过，构建后 apps/docs 下没有新增生成文件需要提交
```

人工走查：`admin:dev:mock` 中 Telegram 页切换开关并保存，`GET /api/telegram` 返回 `process_bot_messages: { saved: true, active: true }`；Discord 页标签为「…and webhooks」。保存时 toast 提示的「1 项需重启」来自 mock 自己改写的 `admin.port`，与本改动无关。

未执行：真实 Telegram/Discord 环境下切换开关、观察运行中的回复被中止与他 Bot 消息开始入库。

## 提交

```txt
a8559a65 Hot-apply process_bot_messages from the admin panel
```
