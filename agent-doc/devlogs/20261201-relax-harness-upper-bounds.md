# Surowan - 20261201 放开 Harness 限流与缓存字段的数字上限

## 背景

群友问塑料碗单次调用工具是不是有轮次上限。排查后确认，上限来自 `agent.rate_limits.turns_per_injection`（默认 24）：达到这个数时 `src/orchestration/agent-runtime/run-turns.ts` 直接 `stop('turn_budget')`，不会多给一轮只能 `send` 的收尾回合。这个字段在 schema 里还被限制在 1–100，管理员没法调得更高。

同一批 Harness 字段里，有些上限是 runtime 真正依赖的，删掉会出 bug：

- `context.max_wall_clock_seconds` 和 `context.idle_grace_seconds` 会变成 Node 定时器。超过 2^31−1 ms（约 24.8 天）时，`AbortSignal.timeout` 会退化成 1 ms，每次运行一启动就超时。本机用 node 验证过：设 30 天，1 ms 就 abort。
- `context_stop_ratio` 和 `context.hard_token_ratio` 是相对 context window 的比例。
- `proactive_reply.base_probability` 和 `increment` 是概率。
- `send_max_text_length` 的 4096 是 Telegram 单条消息的上限。

其余六个字段的上限没有技术依据。用户决定只放开这六个，不在意设置的值是否合理，也不另加 `MAX_SAFE_INTEGER` 一类的上限。

## 主要变更

### 1. 配置 schema 只保留下限

`src/platform/config/schema-sections.ts` 去掉了六个字段的 `maximum`：

```ts
// src/platform/config/schema-sections.ts
    hard_pity: Type.Optional(Type.Integer({ minimum: 1 })),
// ...
    ref_ttl_hours: Type.Optional(Type.Integer({ minimum: 1 })),
    idle_grace_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 3_600 })),
    max_wall_clock_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400 })),
    agent_cache_size: Type.Optional(Type.Integer({ minimum: 1 })),
// ...
    sends_per_window: Type.Optional(Type.Integer({ minimum: 1 })),
    window_seconds: Type.Optional(Type.Integer({ minimum: 1 })),
    turns_per_injection: Type.Optional(Type.Integer({ minimum: 1 })),
```

Harness 后端（`src/ingress/admin/harness.ts`）没有自己的范围，逐字段复用这些 schema，所以它跟着放开。`config.jsonc` 的加载校验和生成的配置字段文档也一起放开。`ProactiveReplySchema` 同时用于全局 `telegram.proactive_reply` 和 `chats[].proactive_reply`，`hard_pity` 在这两处都不再有上限。

### 2. Chat 主动回复端点与对话框

`PUT /chats/:id/proactive-reply` 的 `custom` 请求体在 `src/ingress/admin/chats.ts` 有一份独立的 TypeBox schema，这次同步改成 `hard_pity: Type.Integer({ minimum: 1 })`。不改的话，配置文件里能存 `hard_pity: 500`，Chats 页却会把它拒掉。

前端 `apps/admin-next/src/components/chats/proactive-reply-dialog.tsx` 删掉了 `hardPity > 100` 判断，也删掉了次数输入框的 `max={100}`。四个语言的 `pages.chats.proactiveInvalid` 文案从「1–100 的整数」改成「不小于 1 的整数」。

### 3. Harness 表单

`apps/admin-next/src/lib/harness.ts` 的 `HARNESS_GROUPS` 删掉了这六个字段的 `max`。其余字段的 `max` 保持不变，包括两个比例、`send_max_text_length`、`idle_grace_seconds`、`max_wall_clock_seconds` 和两个概率。

### 4. 文档

`agent-doc/admin-panel.md`、`apps/docs/content/{en,zh}/docs/developer/http/configuration.md` 原来写着 `hard_pity` 为 1–100，现在改成不小于 1。其他文档没有写这几个字段的上限。

### 5. 测试

先写测试，确认它们在旧代码上失败（两个端点返回 400，前端草稿报 `max`），再改代码：

- `test/admin/harness.test.ts`：六个字段同时设成旧上限以上的值，例如 `turns_per_injection: 500`、`hard_pity: 1_000`。断言端点返回 200、`apply.applied` 列出这些路径、`saved` 等于 `active`、运行时配置已经生效，并且写出的文件能被 `loadConfig` 重新加载。拒绝表里新增四个字段取 0 的用例，钉住下限。
- `test/admin/chats-proactive.test.ts`：`hard_pity: 1_000` 的 custom 写入返回 200，saved/active 的 `effective_proactive_reply` 一致，文件重新加载后值不变。
- `apps/admin-next/src/lib/harness.test.ts`（新文件）：`parseDraft` 接受六个字段的大值，取 0 时报 `{ key: 'min', limit: 1 }`；`context.max_wall_clock_seconds` 填 86401 时仍报 `max`，证明有依据的上限还在。

## 验证

```bash
pnpm exec vitest run test/admin/harness.test.ts test/admin/chats-proactive.test.ts apps/admin-next/src/lib/harness.test.ts
# 改代码前：3 failed | 38 passed；改代码后：Test Files 3 passed, Tests 41 passed

git diff --check
# 无输出

pnpm run check
# 通过（tsc、cli:check、admin-next check、docs:check）

biome lint . && biome format .
# 第一次 format 报 test/admin/harness.test.ts 两处格式问题，用 biome format --write 修复后：No fixes applied
# 注：本机 pnpm run lint 外面套了一层输出解析，只显示「ESLint output (JSON parse failed…)」，所以直接调用 node_modules/.bin/biome

pnpm test
# Test Files 504 passed (504), Tests 2686 passed (2686), exit=0

DOCS_BASE_PATH=/ pnpm run docs:build && DOCS_BASE_PATH=/ pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && DOCS_BASE_PATH=/surowan/ pnpm run docs:verify
# 两次都是 Verified 148 HTML/Markdown pages ... (base / 与 base /surowan/)；构建后没有新增的跟踪改动

pnpm run admin:build
# ✓ built
pnpm run admin:test:e2e
# 47 passed
```

未执行：真实 Telegram 环境验收，也没有拍界面截图。界面上只是输入框少了上限、一条校验文案换了措辞，布局没有变化。

## 提交

```txt
ae274ffe Drop arbitrary upper bounds from harness rate limits and caches
```
