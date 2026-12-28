# Surowan - 20261228 系统提示变化后保留连续 Context

## 背景

`agent-doc/design/20261222 第一性原理优化实施计划.md` 的 OPT-1a。

`ConversationContextStore.open()` 原来发现系统提示的 sha256 和上次不同，就清空 `context_messages` 和 `context_refs`。改人格、改 Chat 语言、开关网络搜索、换到不支持图片的模型、群改名（提示里用了 `{{ ctx.group_name }}` 时），都会让会话忘掉刚才说过的话。发版也一样：查到的 2026-11-14 以来 35 次生产部署里，有 16 次改过内置提示或 Skill 索引，也就是近一半的发版会清空全部会话。之前几个 PR 因此刻意绕开提示分区。

这个设计的前提是「配置只在启动时加载」，热更新上线后已经不成立。而保留的 transcript 里本来就没有系统提示和工具定义，它们是建 Agent 时临时放进去的，所以换一份提示接着用同一份历史，在结构上没有障碍。

用户确认了三件事：做这一包、允许用真实模型做付费探针、保存提示全文。

### 探针

唯一没把握的是：历史里有已下线工具的调用时，供应商会不会拒绝请求。动手前经 OpenRouter 测了 12 个模型，用项目自己的 codec 和播种方式，历史取自真实调用（含思考签名），然后去掉那个工具并换掉系统提示：

- `anthropic-messages`：claude-haiku-5.5、claude-haiku-4.5
- `openai-completions`：gpt-6-luna、gpt-5.4-mini、gemini-3.8-flash、gemini-3.1-flash-lite、deepseek-v4.1-flash、glm-5.3-flash、grok-4.3、mistral-small-2603、kimi-k3、minimax-m3

全部接受，和保留工具的对照组没有差别，所以没有做「工具集变窄时退回重建」的备选。直连供应商和 `openai-responses` 没有测。

## 主要变更

### 1. `open()` 只在 transcript 不能用时才丢弃

`src/context/store/index.ts` 原来四条重复的分支合成一条，返回值改成 `src/context/store/types.ts` 的 `OpenedContext`：

```ts
export type ContextRebuildReason = 'context_format' | 'context_window';

export interface OpenedContext {
  readonly header: ContextHeader;
  /** Set when the retained transcript was discarded. */
  readonly rebuilt: ContextRebuildReason | null;
  /** The prompt the kept transcript last ran under, when this open replaced it. */
  readonly replacedPromptHash: string | null;
}
```

- `context_format`：存储格式和 `src/context/codec.ts` 的 `CONTEXT_FORMAT_VERSION` 不同。这是唯一的人工重置开关，只有旧历史没法再重放时才递增；`AGENT_PROMPT_VERSION` 含义不变。
- `context_window`：transcript 装不下了。原来只有窗口参数变化才检查，现在提示变化时也检查，因为提示变长同样会挤占空间。这一条计划里没有。

MCP 收窄、`group_memory` 开关和 `/rebuild_context` 仍然显式重建，和 `open()` 共用同一个 `#reset`。

### 2. 每次运行记下用的提示

迁移 `080_context_prompt_continuity.sql`：`conversation_contexts.format_version`、`invocations.system_prompt_hash`，以及按内容去重的 `system_prompt_texts`。`recordSystemPrompt`（`src/orchestration/agent-runtime/observability.ts`）在一个事务里写全文和 hash。保留期清理会删掉没有任何 Invocation 引用的全文。

提示变化时不再记 `context_rebuilt`，改记 `context_prompt_changed`，带新旧两个 hash。

### 3. 管理端

- 保存提示的响应去掉 `context_rebuild` 字段。
- 运行详情返回并显示 `system_prompt_hash`；Context 详情的标签改为「当前提示词哈希」，因为一份 transcript 现在可能跨几版提示。
- 全文目前只存在库里，面板和 API 都还没有查看入口。

### 4. 文档与产品知识

中英文手册各 9 页、两份产品知识分区，改为「下次运行换用新 Prompt，保留连续 Context」。`guides/knowledge.md` 原来写着换模型会重建上下文，也一并改成实际的重建条件。

### 5. 测试

- 新增 `test/context/store-prompt-continuity.test.ts` 和 `test/context/hot-inject-prompt-continuity.test.ts`：历史、引用和 generation 保留；下一次请求用新提示并带着之前的发言；全文随最后一次引用它的运行一起清理。
- `test/mcp/image-fixtures.ts` 与 `test/mcp/live-vision.ts` 先显式重建再打开 Context。种子数据里那几行是给面板展示用的，codec 解不开，以前靠换 hash 顺手清掉。

## 影响

提示变化后的第一次调用会错过供应商的提示缓存，这一点和以前一样；区别是现在要按未缓存的价格重发保留下来的整份 transcript，以前只有一小段。

## 验证

```bash
pnpm exec vitest run --shard=N/4 --maxWorkers=2   # 四片并行
# 710 个文件：3,924 条通过，2 条跳过，1 条失败

pnpm exec vitest run test/playground/only.test.ts
# 上面失败的那条：四片同时跑时撞上 5 秒超时。单独跑 3 次都通过，耗时和 develop 一样

pnpm run lint
pnpm exec tsc --noEmit && pnpm run cli:check && pnpm --filter surowan-admin-next run check && pnpm run docs:check
# 全部通过

pnpm exec playwright test   # apps/admin-next
# 70 passed
```

界面：`audit-invocation-overview` 与 `audit-context-detail` 两个截图场景，桌面和手机、浅色和深色都生成了改前改后对比图；由 AI 看过其中三张，还没有人看过。

未运行：真实 Telegram 与 Discord、直连供应商、`openai-responses`、需要真实模型的 `test/mcp/live-vision.ts`。

## 提交

```txt
6ba8dd5c chore: add audit capture scenes
e406ef8d Keep the Conversation Context when the system prompt changes
```
