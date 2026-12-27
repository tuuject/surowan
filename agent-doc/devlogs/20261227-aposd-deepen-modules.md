# Surowan - 20261227 按 APoSD 加深几个浅模块

## 背景

按 *A Philosophy of Software Design* 的思路做一次重构：找出「改一处要动很多处」和「同一条知识写在多个文件里」的地方，把它们收进各自的模块。

`agent-doc/design/20261222 第一性原理优化实施计划.md` 已经排好了 OPT-1 到 OPT-6，其中配置热更新表（OPT-2h）、管理端路由分发（OPT-3）、Bucket / Invocation 状态写入（OPT-4d）和发送内容守卫（OPT-6）设计得更细，这次都没碰。那份计划写明「配置逐参传进 agent-runtime / replay」是编排层的事，留着没做，本次做的主要就是这一段。

改动前的状态：

- `agent.send_*` 到发送环境的映射写了 4 份（正式运行、注册表体检、重放、重放的默认注册表），限速在运行时之外又写了 4 份（`serve-run.ts` 三个 Host、`doctor`）。
- 给 `AgentRuntime` 加一个依赖要写 3 到 5 处：`AgentRuntimeOptions`、`RuntimeServices`、组装 `services` 的对象，多数还有私有字段和构造函数里的赋值。
- `agent-runtime/support.ts` 装着互不相关的帮助函数，其中 `buildTools` 有 11 个位置参数；注册表体检另抄了一份工具清单。
- `AdminServer` 持有 abort controller、两个 Promise 集合和一个清理任务槽，逐个传给路由，停机时还要知道每个是干什么的。

## 主要变更

### 1. 发送策略只有一处：`src/capabilities/send/policy.ts`

`sendPolicy(agent, onDuplicateRejected?)` 把 `config.agent` 变成 `SendPolicy`，配置键名和缺省值只在这个文件里出现。`SendToolEnvironment` 扩展 `SendPolicy`，`ReplayToolOptions` 扩展它去掉限速后的部分。只要限速的地方用 `sendRateLimit(agent)`。

### 2. 拆掉 `agent-runtime/support.ts`

- `toolset.ts`：私有的 `assembleTools` 是唯一的工具清单，正式运行、场景预览和注册表体检都从它出来。
- `tool-registry.ts`：工具定义的 token 估算、上限和审计记录。上下文窗口的 10% 只在 `toolRegistryTokenLimit` 里写一次，`run.ts` 之前自己又乘了一遍 `0.1`。
- `services.ts`：给宿主传进来的依赖补上默认值。

`RuntimeServices` 由 `AgentRuntimeOptions` 推导，新依赖只声明一次：

```ts
export interface RuntimeServices
  extends Omit<AgentRuntimeOptions, DefaultedOptions>,
    Required<Pick<AgentRuntimeOptions, DefaultedOptions>> {
  readonly contextBuilder: ContextBuilder;
  readonly contexts: ConversationContextStore;
  readonly refs: ContextRefStore;
}
```

没有调用方的 `AgentRuntime#recordAgentMessage` 删掉了。

### 3. 管理端进行中的工作归路由管：`src/ingress/admin/in-flight.ts`

`InFlightWork` 只有 `signal`、`track(work)` 和 `stop()`。并发上限留在各自的路由里，`AdminServer.stop()` 只调用 `routes.stop()`。

### 4. 重放错误只翻译一次

`serve-run-admin.ts` 里三段相同的 `catch` 换成 `asAdminError(operation)`。

### 5. 行为

对外行为不变。唯一的数值差异在重放的默认注册表：它的限速从写死的 `{1, 1}` 变成配置值，但这份注册表只取定义，从不执行。

### 6. 测试

- `test/send/policy.test.ts`：每个发送配置项都进到策略里，以及缺省值。
- `test/admin/in-flight.test.ts`：停机会中止信号并等待已开始的工作，失败的工作不影响停机。
- `test/agent/runtime-tool-limits.test.ts` 新增一条：场景注册的每个工具都被体检算进去。

## 验证

重构前后用一个临时测试导出工具定义和体检的临界窗口大小，共 12 组：3 个 Host × 默认 / 翻转的发送配置 × 有无 MCP Skill。两份输出用 `cmp` 比较，逐字节相同。临时测试没有入库。

```bash
pnpm run lint
# 退出码 0
pnpm run check                        # 四个部分分开并行跑
# 退出码均为 0
pnpm exec vitest run --shard=N/3 --maxWorkers=2   # N = 1、2、3，同时跑
# 退出码均为 0；合计 Test Files 708 passed，Tests 3922 passed | 2 skipped
git diff --check
# 无输出
```

在这之前的一次完整测试与类型检查同时跑，`test/docs/manual-pack-structure.test.ts` 和 `test/playground/only.test.ts` 各有一条测试超过 5 秒超时。两个文件单独跑都通过；后者在 develop 上用时 3.3 秒和 2.7 秒，在本分支上都是 2.8 秒。上面是不与类型检查抢 CPU 时重跑的结果。

未执行：真实的 Telegram、Discord 与模型供应商；admin 的 Playwright e2e（没有改前端）。

## 提交

```txt
85817562 Give send settings and run tools one place each
cabf2317 Let the admin routes own their in-flight work
d3744226 Translate replay errors for the admin API once
```
