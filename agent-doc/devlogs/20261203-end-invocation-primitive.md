# Surowan - 20261203 end_invocation：让模型自己结束运行

## 背景

`agent.context.idle_grace_seconds > 0` 时，一次 Invocation 是一个运行窗口：空闲等待期间到期的 Bucket 都会 attach 进来并注入同一个运行，而 attach 的批次不再经过参与闸门、主动回复概率与 Decisions（它们沿用这次运行已经拿到的机会）。模型在长运行里退化以后，结果就是每一批都接话，群友嫌话多也停不下来。

用户的要求：给 agent 加一个叫 `end_invocation` 的原语 Tool，模型觉得该闭嘴了、或被群友嫌话痨时自己把 Invocation 结束，用来规避模型退化带来的问题；默认关闭（不对模型暴露），在 Admin Panel 的 Harness 页提供开关。

## 主要变更

### 1. 配置字段

新增可选字段 `agent.end_invocation_enabled`（`src/platform/config/schema-sections.ts`，`AgentRuntimeConfig` 同步加类型），缺省即关闭。它进了热更新白名单（`src/platform/config/diff-merge.ts:35`）：运行中的 Invocation 用启动时的配置快照，下一次 Invocation 与场景重放使用新值。`GET /api/config` 的检视视图也带上它。

### 2. 原语 Tool

`src/capabilities/end-invocation-tool.ts` 定义 `end_invocation`，参数是空对象。工具本身只做两件事：写一行 `tool_calls`（`success`、`side_effect = 0`），回调把 `RunState.endRequested` 置位。真正结束运行的是 turn 边界：

```ts
// src/orchestration/agent-runtime/run-turns.ts
    if (!bypassDailyBudget() && isDailyTokenBudgetReached(dailyBudget())) {
      return stop('budget');
    }
    // The model closed its own run. Checked before anything that could extend
    // it (the nudge, an injection, the idle grace): a batch that collected
    // meanwhile stays collecting and goes back through the scheduler's gates.
    if (state.endRequested) {
      return stop('end_invocation');
    }
```

这样定的几个取舍：

- 同一条回复里的其他 Tool Call 照常执行（包括 `end_invocation` 之后的 `send`），这一轮结束才停。没有照 `zzz` 那样拦后续调用：`zzz` 拦是因为 Bot 已进入全局睡眠，这里只是结束本次运行，按顺序拦反而会吞掉模型同时发出的告别。
- 判定放在睡眠与每日预算之后、send nudge、注入与空闲等待之前，所以不会再被下一批或 grace 续命。`stop()` 把 Conversation 标为 closing，运行期间到期的 Bucket 留在 `collecting`，运行结束后由 Scheduler 按正常入场路径决定是否开新 Invocation。
- 只结束运行，不碰 Conversation Context，下一次 Invocation 接着同一份 canonical history。
- `StopReason` 新增 `end_invocation`，Invocation 以 `completed` / `completion_reason = end_invocation` 收尾。

注册由 `buildTools` 按快照配置决定（`src/orchestration/agent-runtime/support.ts:266` 的 `endInvocationTools`），放在 `zzz` 之前，`zzz` 中途出现或消失都不会挪动它；`validateAdditionalTools` 的注册表体积检查在开启时也算上它。`end_invocation` 加进 `EXECUTE_PRIMITIVES`，`execute` 不能注册或 dispatch 同名能力。收尾模式的 send-only 轮不带它。

### 3. 场景重放

场景重放的工具定义来自当前配置，开启后会带上 `end_invocation`。`src/orchestration/replay/tools-capabilities.ts` 新增 `replayEndInvocationTool`：按 Schema 校验、记一条 `synthetic` dispatch、返回与线上相同的结果文本（`END_INVOCATION_RESULT`）；`src/orchestration/replay/run.ts` 的 `finishTurn` 看到成功的调用就以 `completion_reason = end_invocation` 结束，同轮的 `send` 仍计入输出。

### 4. Harness 页

后端在 `HARNESS_FIELDS` 加一项（`src/ingress/admin/harness.ts:56`，缺省值 `false`）；前端放进「发送行为」分组，排在「等待新消息」之后（`apps/admin-next/src/lib/harness.ts`），四种 locale 都补了标题与说明，中文是「允许模型结束运行」。

### 5. 测试

按项目要求先写测试再实现，三处新用例实现前全部失败：

- `test/agent/runtime-end-invocation.test.ts`：缺省配置下 `tools_json` 与 `tool_registry_json` 都没有 `end_invocation`；开启后用真实 `BucketScheduler`、`idle_grace_seconds = 2`，模型在同一条回复里 `send` + `end_invocation`，期间补进一条消息。断言第一次 Invocation 只有一次模型调用、`turns_used = 1`、`completion_reason = end_invocation`，`tool_calls` 依次是 `send` 成功（`side_effect = 1`）与 `end_invocation` 成功（`side_effect = 0`），`host_sends` 一行，补进的消息没有进它的 `invocation_buckets`，而是开了第二次 Invocation；第二次的请求里能读到上一轮的回复，`context_messages` 保留 `end_invocation` 的 toolResult。
- `test/replay/scene-safety.test.ts`：重放在调用它的那一轮结束，同轮 `send` 计入，dispatch 记为 `synthetic`，数据库零写入。
- Harness 写入：缺省为关、开启后热应用、`null` 删除字段、非布尔值以 `invalid_harness_value` 拒绝。

新用例让 `test/admin/harness.test.ts` 超过了 pre-commit 的 5,000 token 上限，按钩子的要求拆分：共享 fixture 搬到 `test/admin/harness-fixtures.ts`（改用 `afterThisTest` 按测试清理），发送行为分组的用例搬到 `test/admin/harness-send.test.ts`，拆分前后都是 32 个用例。

### 6. 文档与截图脚本

`agent-doc/telegram-agent-flow.md` 在「长活 Invocation 与热注入」下新增「模型主动结束运行」一节，原语清单与结束判定顺序同步；`agent-doc/configuration.md`、`agent-doc/verification.md`、`AGENTS.md` 的原语清单，以及文档站的配置参考、调优指南（「话多、收不住」）、扩展与重放页都补了这个字段或工具。

新增 `apps/admin-next/docs-screenshots/harness-qa.mjs`：对本地 `admin:dev:mock` 夹具拍 Harness 页每个分组的元素截图（1440×1000 与 390×844，亮色与暗色），可选地拨动一个布尔开关、不保存，多拍一张 `<分组>-toggled`。用法写在 `apps/admin-next/docs-screenshots/README.md`，`AGENTS.md` 登记了入口。本次用它在 `develop`（`b8db9188`）的临时 worktree 上拍改前、在本分支拍改后，「发送行为」分组多出一行开关，其他分组不变。

## 验证

全量验证在拆分 Harness 测试之前的工作区上运行；拆分之后（即 `c57b33e0`）重跑了 lint、根 tsc 与 Harness 两个测试文件：

```bash
git diff --check                 # 通过
pnpm run lint                    # 通过，1779 个文件无改动
pnpm run check                   # 通过（含 admin-next 与 docs 的 tsc）
pnpm vitest run test/agent/runtime-end-invocation.test.ts test/replay/scene-safety.test.ts test/admin/harness.test.ts
                                 # 3 个文件、46 个用例全部通过
pnpm vitest run test/admin/harness.test.ts test/admin/harness-send.test.ts
                                 # 拆分后 32 个用例全部通过
pnpm test                        # 2721 passed / 9 failed / 9 skipped
pnpm run admin:build             # 通过
pnpm run admin:test:e2e          # 48 passed
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify          # 通过
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify  # 通过，构建后无新增未跟踪文件
```

`pnpm test` 的 9 个失败与本次改动无关：

- `test/admin/live-invocations.test.ts` 与 `live-invocations-lifecycle.test.ts` 的 8 个 SSE 用例在本机 teardown 钩子 10 秒超时。在 `develop`（`b8db9188`）的干净 worktree 上同样是 8 failed / 4 passed，与本分支一致。
- `test/group-memory/store.test.ts` 的「a keyword search reaches an entry older than thousands of non-matching ones」在全量负载下超过 5 秒；单独运行时两边各跑两次都通过。

未执行：真实 Telegram 群里的人工验收（开启开关后让 Bot 少说话，确认 `completion_reason = end_invocation` 且之后的群消息另开 Invocation 或被闸门挡下）。

## 提交

```txt
c57b33e0 Add an end_invocation primitive behind a harness switch
16d01888 Add a Harness page UI capture script
```
