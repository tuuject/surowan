# Surowan - 20261208 `/status` 的 Context 行改成中文明白话

## 背景

群里一个成员执行 `/status`，看到的最后一行是：

```text
Context 消息 66，保留 send 12，head_seq 1400，上次 GC 2026-12-08T12:06:05.777Z
```

用户指出这行不通俗易懂。它确实把三处内部黑话直接漏给了群成员：

- `head_seq` 是 `conversation_contexts.head_seq`，即保留窗口 `[head_seq, next_seq)` 的左端点，纯调试游标。
- `保留 send` 里的 `send` 是发送台账术语，指窗口内成功发出的 `send` 次数（`send_seq IS NOT NULL` 的行），不是「消息」。
- 上次 GC 时间是 UTC ISO 原样打印，连群自己的时区都没换。

`/status` 在 `src/orchestration/bot-commands/catalog.ts` 里是 `tier: 'anyone'`（`visibility: 'caller'`），任何成员都能调用，所以这些数既看不懂也没法据此行动。admin 侧的 `GET /contexts/:conversation_id` 与 `context_gc` 日志本来就暴露 `head_seq`/`next_seq`，从这行删掉不损失可观测性。

## 主要变更

### 1. 命令输出

`src/orchestration/bot-commands/status.ts` 的 `contextLines` 改为每个 Conversation 输出两行：

```text
上下文：保留 66 条消息（其中回复 12 条）
上次清理：2026-12-08 12:06
```

- 去掉了 `head_seq`，`保留 send` 改成「其中回复 N 条」。
- `上次 GC …` 换成 `上次清理：`，时间按该 Chat 的 `timezone`（缺省回落到全局 `timezone`）格式化为 `YYYY-MM-DD HH:mm`。新增的 `localMinute` 只看时区与分钟，与 `src/context/builder/format.ts` 的 `formatMessageTime` 是同一种 `Intl.DateTimeFormat('en-CA', …)` 取件方式，但那个函数还会按「是否同一批」决定省略日期，不适合这里。
- 尚未清理时显示 `上次清理：尚未清理`，替换原来的 `未 GC`。
- 没有 Context 时 `Context: 尚未建立` → `上下文：尚未建立`。
- 群话题前缀从 `Context #12 消息 …` 收成 `上下文 #12：保留 …`，话题 id 仍在，方便对上是哪个 Topic。

`contextLines` 现在多接一个 `ChatConfigEntry` 参数（`chatStatus` 里已经拿到的 `chat`），因为时区要按群解析。

### 2. 测试

- `test/bot-commands/service.test.ts` 的 `status reports the retained Conversation Context`：断言改成新文案；并追加一段：再 append 一条、用 `contexts.advanceHead(header, 2n, new Date('2026-12-08T12:06:05.777Z'))` 造一次清理，断言 `上次清理：2026-12-08 12:06`。fixture 的全局 `timezone` 是 `UTC`，所以这个断言同时钉住了「按配置时区而非服务器本地时区格式化」。
- `test/discord/commands-channel.test.ts`：`Context: 尚未建立` → `上下文：尚未建立`，`/^Context /gm` → `/^上下文/gm`（这条断言本来就在数「只出现一行」，改成两行块之后仍然只匹配一次，因为第二行以 `上次清理` 开头）。

### 3. 文档

- `apps/docs/content/{en,zh}/docs/developer/telegram-commands.md` 与 `discord-commands.md` 的 `/status` 小节改写为新的两行块，注明时区与「尚未清理」。
- `agent-doc/telegram-agent-flow.md` 的 `/status` 段落同步（不再是「一行 Context 状态」）。
- `agent-doc/verification.md` 的 `/status` 验收条同步。
- `agent-doc/data-layer.md` 第 140 行原来写「`/status` 命令与 Admin Panel 的 `contexts` 接口只读展示 `head_seq`…」，改成只有 Admin 接口展示这些列，`/status` 只讲保留条数、回复数与清理时间。

## 未做

- 没有加 `/status debug`。`generation`、`next_seq` 这类调试字段仍只在 Admin Panel 与日志里，真需要时再单开一个管理员档位。
- 没有改 `读取` / `写入` / `缓存读取` / `缓存写入` 四行（用户这轮只确认了 Context 两行）。它们同样缺主语，属于后续可收的同类问题。
- `catalog.ts` 里 `/status` 的 description 仍是「查看当前模型、thinking effort 与本日 token 用量」，「thinking effort」未中文化，同样留到下一轮。

## 验证

- `pnpm exec vitest run test/bot-commands/service.test.ts test/discord/commands-channel.test.ts`：13 passed。
- `pnpm run check`：通过。
- `pnpm run lint`：通过（1980 文件，无 fix）。
- `pnpm run docs:build` + `pnpm run docs:verify`：`DOCS_BASE_PATH=/` 与 `/surowan/` 各一遍，154 页 / 39 截图 / 556 资源全部通过，构建后 `git status --porcelain` 只有本改动的 10 个文件。
- `pnpm test`：621 个文件通过、1 个失败，3448 passed / 2 skipped。失败的是 `test/mcp/availability.test.ts`「start() returns promptly even with a black-holed server」——期望 blackhole server 停在 `starting`，实际已 `degraded`。在未改动的 `develop`（0023c6ca）上单独复跑同样失败，与本次改动无关，属既有计时/环境问题。