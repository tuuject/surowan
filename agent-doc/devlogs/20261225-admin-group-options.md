# Surowan - 20261225 会话设置合并为群组选项页

## 背景

会话列表里，一个群的设置分散在六个对话框：铅笔按钮打开话题、语言、模型和思考强度，行菜单的「会话设置」再列出活跃时间、主动回复、入场闸门、群聊记忆和 MCP 服务器。每个对话框各存各的，改三项就要写三次配置文件。

用户要求把这些设置合并到「群组选项」子页面，使用 sectioned form 布局。

本改动基于 `origin/develop` 的 `9a098061`。

## 主要变更

### 1. 群组选项页

新路由 `/chats/$chatId?host=<host>`，对应 `apps/admin-next/src/pages/chat-options.tsx`。铅笔按钮改成指向它的真链接，行菜单只剩「打开相关页面」和「删除」。五个旧对话框已删除，`ChatDialog` 只负责添加会话。

标题按会话种类显示为群组选项、频道选项或会话选项。分区由 `apps/admin-next/src/components/chats/facts.ts:87` 的 `chatOptionsSections` 决定：私聊只有基本设置和 MCP 服务器，Discord 频道没有主动回复和入场闸门。

### 2. 合并写入接口

新增 `PATCH /api/chats/:id?host=`，请求体见 `src/ingress/admin/chat/patch.ts`。每一部分沿用原来单项 `PUT` 的解析函数，全部校验通过后只写一次文件；任何一部分无效、版本冲突或 `model_in_use` 都不会改动文件。原有的单项 `PUT` 保留。

含 `settings` 的请求要持有启动栅栏，避免切换模型期间又有新的运行用上旧模型。栅栏在请求体解析之后才取得，由最外层的 `finally` 释放（`src/ingress/admin/routes/chats.ts:337`），预检抛错也不会泄漏。

CLI 和 MCP 同步增加 `chat patch`。

### 3. 草稿模型

`apps/admin-next/src/components/chats/chat-options-draft.ts` 和 `chat-options-parse.ts` 是不依赖 React 的纯逻辑：

- 每个分区的编辑是一层覆盖。没碰过的分区不校验、不提交，也不会挡住别的分区保存。
- 第一次编辑时固定基准快照，之后整页的显示、校验和对比都用这一份，直到保存或放弃。后台刷新因此不会让字段跳值；别处若改过配置，保存时由 `If-Match` 返回 409。
- 入场闸门和 MCP 列表来自独立的查询，在各自分区第一次编辑时才固定。先改基本设置、闸门数据后到，两边都能保存。
- 分区是否有改动，比较的是解析后的请求体。`0.5` 改写成 `0.50`、话题列表只多了空格，都不算修改。

服务器列表过期时，已保存但不在列表里的 MCP 绑定会原样带回，不会因为编辑别的服务器而丢失。

### 4. 保存与失败处理

- 409 保留草稿，按钮变成「重新加载」，文案写明重新加载会丢弃未保存的修改。
- 配置已写入但没应用成功（`file_written`）时，表单锁定并自动读回。读回失败可以手动重试。
- 双击保存只发一次请求。`isPending` 要等下一次渲染才变化，所以另用一个 ref 同步加锁。
- 话题 ID 和静默分钟数的错误显示在对应输入框下方，其余错误显示在分区底部。

### 5. 文档与截图脚本

中英手册、产品知识和 `skills/surowan-utils` 里的对话框描述改成分区。10 张手册截图重拍。关键词、Discord 和语言三套 QA 脚本改走页面级保存。`ui-capture.mjs` 新增 17 个场景和 6 条录屏流程，同一套场景能识别改前改后两个版本。

## 未改动

- 离开页面时不提示未保存的修改，其他设置页也没有这个提示。
- MCP 服务器列表读取失败时，该分区不能编辑，其他分区照常。
- 桌面宽度下，基本设置的输入框占满整张卡片，没有改成两列。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  692 passed (692)
# Tests  3850 passed | 2 skipped (3852)
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots
pnpm --filter surowan-admin-next run build
# 通过
playwright test
# 70 passed
```

「后台刷新不改动未编辑分区」和「双击只发一次」两条 e2e，都先在没有修复的构建上确认会失败。

opencodereview 跑了四轮，第一轮看完整改动，后三轮只看修复增量。没有参与实现的 QA 会话拍了改前改后对比图，录了 6 条流程，并发现了双击保存的问题。截图和录屏没有进仓库。

未执行：真实 Telegram 群或 Discord 频道上的写入；读屏软件实测。

## 提交

```txt
b428e17e Capture the Chat options page in the docs and QA flows
fe6e0904 Send one PATCH when save is double-clicked
8a03adec Show Chat option errors on the field they belong to
604c958a Tighten the Chat options recovery test and pinning code
6a2a4cbc Show untouched Chat sections from the pinned snapshot
78551781 Use one Chat options source and keep recovery reload usable
6d514094 Point the remaining guides at the Chat options page
122b928c Pin per-section Chat options data and compare parsed bodies
89c3c849 Keep the Chat route imports in their original order
ed43fb77 Fix the Chat options draft model and section visibility
7072b611 Add a sectioned Chat options page with a combined PATCH
7e3b8732 Update Chat QA scripts for the options page entry
```
