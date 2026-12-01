# Surowan - 20261201 由 runtime 分配工具调用 ID

## 背景

生产上有一次 Invocation，Bot 在群里画完图以后，第二轮画图失败了。它准备发一句「画图工具好像炸掉了喵，一直报数据库错误……」，这条被发送闸门拦下，没有发出去。审计里这次 Invocation 以 `repeated_tool_failure` 结束；`tool_calls_used` 是 17，`tool_calls` 表里却只有 13 行。

agent 模型是经 OpenRouter 调用的 `moonshotai/kimi-k3.1-pro`。它返回的 tool call ID 混着好几种格式：`chatcmpl-tool-…`、`call_resp_…`、`call_…`，以及 Kimi 原生的「工具名:序号」，例如 `execute:2`、`send:4`。最后这种只是序号，会重复：同一个 Invocation 的不同 turn 里 `execute:1`、`execute:2` 各出现两次；后面的 Invocation 用的 `execute:3`、`execute:4` 又和这次已经写入的行同名。

改动前，runtime 直接把 provider 给的 ID 写进 `tool_calls.tool_call_id`（`startToolCall` / `rejectToolCall`，以及 send 管线自己的 insert），而这一列是全库 `UNIQUE`。ID 一重复，insert 就抛出 `UNIQUE constraint failed: tool_calls.tool_call_id`。Pi 把抛出异常的 message 原样当成工具结果交给模型，所以工具没有执行，审计行也没有写进去，模型只看到一句数据库错误，反复重试后撞上 `repeated_tool_failure`。

只把唯一约束放宽成「Invocation 内唯一」也不够，因为同一个 Invocation 里同样会重复。另外，transcript 内的 ID 重复还会影响按 `toolCallId` 配对的逻辑，例如工具图片授权和 Context GC。

## 主要变更

### 1. 在 provider 流进入 Pi 之前改写 ID

新增 `src/orchestration/tool-call-stream.ts:11` 的 `RuntimeToolCallStream`，包在 `streamSimple` 返回的流外面。生产（`src/orchestration/agent-runtime/run-hooks.ts:84`）和重放（`src/orchestration/replay/run.ts:230`）共用它。Pi 用 partial 事件发布进度，用 `result()` 的终态执行工具和写 transcript，所以 partial、`toolcall_end`、`done`/`error` 事件和 `result()` 都要改写成同一个 ID：

```ts
// src/orchestration/tool-call-stream.ts
  #rewriteCall(call: ToolCall, index: number, recordOrigin?: RecordToolCallOrigin): ToolCall {
    // The content slot is stable even if the provider fills in the ID later
    // or uses the same ID for other calls in this response.
    let id = this.#ids.get(index);
    if (id === undefined) {
      id = `surowan_${randomUUID().replaceAll('-', '')}`;
      this.#ids.set(index, id);
    }
    recordOrigin?.(id, call.id);
    return { ...call, id };
  }
```

新 ID 是 `surowan_` 加 32 位十六进制，正好 40 个字符，只用 `[A-Za-z0-9_-]`，满足 OpenAI tool call ID 最长 40 字符和 Anthropic 的字符集要求，也不会和存量行的旧格式撞上。ID 按 content 位置分配，所以同一响应里重复的原始 ID 也会拿到各自的新 ID。后续请求、canonical Context、工具结果、`agent_messages` 和审计都只用这个 ID，Context GC 和工具图片授权沿用原来的配对逻辑。`tool_calls.tool_call_id` 的唯一约束保留，现在由 runtime 自己保证。

### 2. provider 原始 ID 另外保存

迁移 `src/store/migrations/068_provider_tool_call_id.sql` 给 `tool_calls` 加了可空列 `provider_tool_call_id`，`src/store/schema/agent-loop.ts:74` 同步。原始 ID 在终态改写时记录下来，由 `src/store/tool-call-origin.ts` 里限定在单次 Invocation 内的 AsyncLocalStorage（`withToolCallOrigins`，在 `src/orchestration/agent-runtime/run.ts:192` 包住整个运行）带到 `startToolCall` / `rejectToolCall`（`src/store/store.ts:158`、`:190`），运行结束就清掉。

派生行（`<父 ID>:<能力名>`、`<父 ID>:<MCP 工具名>`、`<父 ID>:<part 序号>`）和迁移前的行在新列里都是 `NULL`。Admin `GET /api/invocations/:id` 的 `tool_calls[]` 返回这个字段（`src/ingress/admin/audit/invocation-detail.ts:182`），以后可以直接看出是哪类上游返回了什么样的 ID。

### 3. 非预期异常不再原样交给模型

新增 `src/platform/tool-error.ts` 的 `ToolError`，表示「这句报错就是写给模型看的」。`src/orchestration/tool-execution.ts:38` 的 `guardToolExecution` 包住生产、`zzz` 和重放的每个工具（`run-agent.ts:147`、`run-round.ts:177`、`replay/run.ts:155`）：遇到 `ToolError` 原样抛出；其他异常改成固定文案 `Tool execution failed due to an internal error.`，经 `SecretStore` 脱敏后写一条 `tool_execution_failed` 诊断日志。`beforeToolCall` 里的异常同样处理。

原来本该给模型看的报错都改成了 `ToolError`，文案不变，包括 send 的各种拒绝、`execute` 的参数与能力错误、MCP、web_fetch/web_search、Memo、群聊记忆、辞典、Alarm 和图片生成等。`execute` 的内部能力失败时（`src/capabilities/execute-tool.ts:275`），`ToolError` 仍记 `capability_error`，非预期异常记 `internal_tool_error`。send 管线里不属于宿主拒绝、闸门或取消的异常，也改记 `internal_tool_error`（`src/capabilities/send/publish.ts:115`）。

### 4. 补齐模型能自己改正的报错

逐处检查了工具执行能走到的普通 `Error`，下面这些是模型输入或预期中的运行状态引起的，改成了 `ToolError`，文案不变：

- 图片准备：`Media is unavailable as generation input` / `as scene input`、`Room media is unavailable`；`MediaTooLargeError` 改为继承 `ToolError`（`src/capabilities/media/download.ts:19`），Admin 仍按类型映射 413。
- 图片本身：`Image input exceeds 20 MB`、`Unsupported image format`、`Image dimensions are unavailable`、`Decoded image exceeds pixel limit`、`Normalized image exceeds output limit`，以及几条贴纸转换校验。
- 群聊记忆：不存在的日历日期，例如 `Invalid day: 2026-02-30`。

注册和组装错误、存储不变量、只在后台 worker 里跑的贴纸索引，以及调用方已经映射过的路径（例如发文件时的 `resolveFileSource`），仍然保持普通 `Error`。

`web_fetch` 存图失败时，不论哪种异常，都记 `image_processing_failed`（`src/plugins/web-fetch/content.ts:54`）。`ToolError` 带上原文；其他异常只给 `Image could not be decoded`，不带外部转换命令的报错原文。

### 5. 文档

`agent-doc/data-layer.md`、`agent-doc/telegram-agent-flow.md`、`agent-doc/admin-panel.md` 补充了新 ID 的来源和 `provider_tool_call_id`，`agent-doc/verification.md` 登记了新增测试。

## 验证

新增测试都用真实 `SqliteStore` 和 runtime，Provider 与 Telegram 用 Faux 替身：

- `test/agent/runtime-tool-call-ids.test.ts`：第一个 Invocation 的两个 turn 都返回 `execute:1`，第二个 Invocation 又返回 `execute:1` 和 `send:1`。断言审计行数、状态、ID 唯一和格式、`provider_tool_call_id`、canonical Context 与下一轮请求里的配对、`context_refs`、`head_seq`；还断言非预期审计写入失败不会把原文交给模型，预期内的拒绝文案保持不变。
- `test/image/agent.test.ts`：`image_generate` 收到贴纸、超过 20 MB 的图（元数据声明和实际下载两种）、GIF 时，模型拿到原来的报错，并且没有建出 generation 行或长任务。
- `test/group-memory/tool-errors.test.ts`：`search_group_memory` 收到不存在的日期。
- `test/web-fetch/images.test.ts`：转换抛出普通 `Error` 时记 `image_processing_failed`，不带原文。

这些测试都先在没修的代码上跑过，确认会失败：

```text
$ pnpm test test/agent/runtime-tool-call-ids.test.ts test/replay/replay.test.ts test/admin/audit.test.ts --silent
Tests  5 failed | 8 passed (13)
AssertionError: expected [ …(3) ] to deeply equal [ …(7) ]
Received agent_messages text (3 rows): UNIQUE constraint failed: tool_calls.tool_call_id
Received tool result text: private SQLite tool audit failure

$ pnpm test test/image/agent.test.ts -t 'image_generate reports' --silent
Tests  4 failed | 6 skipped (10)
Expected: execute.call image_generate failed: Media is unavailable as generation input
Received: Tool execution failed due to an internal error.

$ pnpm test test/group-memory/tool-errors.test.ts --silent
Tests  1 failed (1)
Expected: Invalid day: 2026-02-30
Received: Tool execution failed due to an internal error.
```

web_fetch 的回归测试在修之前也是失败的，审计码记成了 `internal_tool_error`。

最终 HEAD（`1878c530`）上的结果：

```bash
pnpm test               # 506 files, 2697 tests passed, exit=0
pnpm run check          # exit=0
pnpm run lint           # exit=0
git diff --check origin/develop...HEAD   # exit=0
```

未执行：

- 没有接真实的 OpenRouter / Kimi 或 Telegram。改写后发给 provider 的历史里，tool call ID 都是 `surowan_…`。这在协议上没有问题，但对 Kimi 回复质量有没有影响，要等部署以后再观察。
- 没有改 Admin 前端，所以没跑 `admin:build` 和 `admin:test:e2e`。
- 迁移前少写的审计行补不回来，存量行的 `provider_tool_call_id` 都是 `NULL`。

## 提交

```txt
7acccf77 Assign runtime IDs to agent tool calls
c60cd746 Preserve actionable tool errors
1878c530 Classify web fetch image decoding failures
```
