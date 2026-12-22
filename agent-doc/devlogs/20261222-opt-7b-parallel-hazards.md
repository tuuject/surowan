# Surowan - 20261222 OPT-7b 跨进程共享资源清点与端口/计时修复

## 背景

`agent-doc/design/20261222 第一性原理优化实施计划.md` 的 OPT-7b。OPT-7c 要把 vitest 从全串行改成文件级并行；`pool: 'forks'` 下每个 worker 是独立进程，`process.env`、console spy、fake timers、模块级状态都不跨 worker，真正跨进程共享的只有端口、文件系统和 CPU 时间。OPT-7b 清点这三类隐患、修掉能修的，并用一条 convention test 防止回退；它本身不开并行。

约束：只动测试；不改 `vitest.config.ts`；不删、不跳过任何测试或断言；`pnpm test` 通过且断言数不变。

## 主要变更

### 1. 端口 helper 与四处调用点

新增 `test/support/port.ts`：

- `reservePort()`：`net.createServer().listen(0, '127.0.0.1')` 取端口后释放；
- `isPortTaken(error, port)`：判断一个错误是不是「本次端口被占」；
- `withPortRetry(attempt)`：预留端口、跑 `attempt`，只在本次端口被占时换一个新端口重试一次，别的错误原样抛出。

`isPortTaken` 的最终实现（`test/support/port.ts:42`）：

```ts
export function isPortTaken(error: unknown, port: number): boolean {
  const message = error instanceof Error ? error.message : String(error);
  for (const match of message.matchAll(/listen EADDRINUSE/g)) {
    const rest = message.slice((match.index ?? 0) + match[0].length);
    const end = rest.search(/["\r\n]/);
    const diagnostic = end === -1 ? rest : rest.slice(0, end);
    const reported = [...diagnostic.matchAll(/:(\d+)\b/g)].at(-1)?.[1];
    if (reported !== undefined && Number(reported) === port) {
      return true;
    }
  }
  return false;
}
```

只认文本：`serve` 会脱敏并抛一个全新的 `Error`，子进程把输出交给父进程，两条路径都带 Node 自己的 `listen EADDRINUSE` 诊断（子进程把它包在 JSON 里）。端口从**同一条**诊断里取（截到行尾或收尾引号），不从输出的别处拼凑——否则一条 `listen EADDRINUSE ... :9999` 后面跟一行提到 `:8080` 的无关日志，会被当成 8080 冲突而重试，盖住原本的启动失败。

换成 helper 的四处（计划列的 4 处 `freePort`）：

- `test/image/startup.test.ts`（进程内 `serve()`）
- `test/discord/only-serve.test.ts`（子进程）
- `test/playground/only-serve.test.ts`（子进程）
- `test/playground/only.test.ts`（进程内 `serve()`，原来 import `test/playground/only-fixtures.ts` 的 `freePort`）

`test/playground/only-fixtures.ts` 里导出的 `freePort` 一并删除。

### 2. 十三处墙钟界

计划说「用 `performance.now()` 或 `Date.now() - start` 计时的有 11 个文件；`toBeLessThan(<3 位以上数字>)` 有 23 个文件」。重扫：计时文件 13 个；3 位以上数字的 `toBeLessThan` 只有 4 个（计划的 23 应是更宽的匹配）。逐个判断后，没有一处改成注入时钟——这些断言测的是生产代码里用 `Date.now()` / `AbortSignal.timeout` 实现的真实 deadline（decision-gate 的 budget、Discord connector 的 connect deadline、MCP 的 attempt timeout），生产侧没有覆盖被测量路径的可注入时钟点，OPT-7b 范围是「小」，不为测试改生产计时。因此一律放宽阈值，并保持阈值仍低于「错误行为会等到的时长」。

| 文件:行 | 改前 → 改后 | 理由 |
| --- | --- | --- |
| `test/context/hot-inject-long-lived-pause.test.ts:57` | `< 1500` → `< 1900` | idle grace 2s，界仍低于它 |
| `test/context/hot-inject-long-lived-rounds.test.ts:335,336` | `< 1500` → `< 2500` | idle grace 3s，界仍低于它 |
| `test/decision-gate/budget.test.ts:96` | `< 2000` → `< 3000` | budget 500ms；没触发会撞测试自身 5s 上限 |
| `test/decision-gate/client.test.ts:278` | `< timeoutMs+1500` → `< timeoutMs+2500` | 150ms budget 的余量 |
| `test/decision-gate/client.test.ts:291` | `< 1000` → `< 2000` | 20ms 后 abort，仍低于 5s timeout |
| `test/decision-gate/failures.test.ts:150` | `< 2500` → `< 2900` | 仍低于 3s 的慢命令（错误行为会等它） |
| `test/discord/connection-races.test.ts:205` | `< 1500` → `< 4000`，race 的 `pause(2000)` → `pause(5000)` | 100ms deadline，仍远低于 15s REST timeout |
| `test/discord/connection-races.test.ts:230` | `< 480` → `< 3000`，整体 300/200ms → 2000/1500ms | 正确路径 ~2s，错误路径 ~3.5s，界落在中间 |
| `test/discord/connection-stop.test.ts:341` | `< 1500` → `< 1900` | abort grace 2s，界仍低于它 |
| `test/discord/sdk-adapter.test.ts:101` | `< 2000` → `< 2500` | Retry-After 3s，界仍低于它 |
| `test/mcp/availability-recovery.test.ts:26` | `< 5000` → `< 8000` | attempt timeout 30s |
| `test/mcp/availability.test.ts:79` | `< 5000` → `< 8000` | attempt timeout 30s |
| `test/mcp/skills-race.test.ts:81` | `< 5000` → `< 8000` | request timeout 10s |
| `test/web-search/tool.test.ts:110` | `< 1000` → `< 2000` | ReDoS 灾难性回归守卫：回溯引擎永远跑不完，2s 仍抓得到 |

不动的：`test/cut/mcp-cutover/waiting.test.ts:80`（inline wait 只有 20ms，界已是 100x）；`test/decision-gate/client.test.ts:277` 与 `packages/image-service/test/execution.test.ts:76` 是下界，并行只会更慢；其余 `toBeLessThan` 断言的是计数、字节数、indexOf 顺序、`nextDelayMilliseconds()`、`Date.parse(...) - now`，不是墙钟。

### 3. convention test

`test/conventions/parallel-hazards.test.ts`：除 `test/support/port.ts` 外，出现 `freePort` 或「绑定→读取地址→关闭→返回端口」的写法即失败。它在未修代码上会失败（临时还原一处 `freePort` 验证过），修完后通过。

### 4. helper 的行为测试

`test/support/port.test.ts`（7 个，纯 `net`，~200ms）：

- `reservePort()` 返回的端口能被真实 listener 绑定；
- 真实占用端口后的绑定冲突被认出，且只认本次端口；
- 真实冲突下 `withPortRetry` 重试一次并成功；
- 第二次仍冲突则抛出（不无限重试）；
- 非端口错误只调一次、原样抛出；
- 只有命名本次端口的诊断算冲突（诊断里是别的端口、别处提到本次端口不算）；
- 子进程 JSON 行里的诊断也能认。

## 清点结果

以下是 `.vitest/parallel-hazards-inventory.md` 的内容（那个文件不入库，devlog 是它唯一的落脚处）。扫描范围是 vitest 实际会跑的测试文件：`test/**/*.ts`、`apps/admin-next/src/**/*.test.ts`、`packages/image-service/test/**/*.ts`，排除 `test/conventions/`，共 793 个文件。计划里的数字取自写作时的 `develop`（`ea686b8f`），本 worktree 基于 `78dec05d`。

### 数量与计划对照

| 项 | 计划 | 实测 | 说明 |
| --- | --- | --- | --- |
| `freePort` 定义 | 4 | 4（test 内）+1（`scripts/npm-server-smoke/process.ts:190`，计划漏了） | 4 处都是 `listen(0)` 取端口后释放，再把端口号交给稍后才绑定的 `serve`，竞争窗口在释放与绑定之间，与计划的描述一致 |
| 计时文件 | 11 | 13 | |
| `toBeLessThan(<3 位)` | 23 | 4 | 计划应含 2 位数/非耗时断言 |
| 子进程 | 19 | 17（含 `spawnSync`/`execFileSync`）；严格 `spawn\|execFile\|fork(` 是 12 | |
| `mkdtemp` | 186 | 181 | |
| `process.env` 写入 | 12 | 10 | |
| console/stdio spy | 30 | 30 | ✓ |
| `useFakeTimers` | 12 | 12 | ✓ |
| 模块级可变状态 | 144 | 439 | 宽匹配（`^let`/`= new Set(`/`= new Map(`/`= []`） |
| `vi.mock` | 8 | 8 | ✓ |
| `port: 8899` | 28 | 28 | ✓ |
| `ISOLATED_FILES` | 9 | 9 | ✓ |

### `port: 8899` 核实

28 个文件里**没有任何一个真正绑定 8899**。只有 4 个文件会真正启动 AdminServer 的监听：`test/cli/login-http.test.ts`、`test/pairing/fixtures.ts`、`test/replay/http-fixtures.ts`（都在 `loadConfig` 后 `admin.port = 0`，注释写明「schema 要求 port >= 1，0 让 OS 分配」）、`test/cli/panel/fixtures.ts`（另一个 `listen(0)` 的裸 http server）。其余 24 个构造 `AdminServer` 后直接调 `handle()` 处理内存 `Request`，URL 里的 8899 只是主机名。另有 `test/keychain/update.test.ts` 的 `port: 1`，同样只是配置值。

### 真正监听端口的文件（9 个）

- `test/cli/harness.ts`
- `test/cli/login-fixtures.ts`
- `test/cli/panel/fixtures.ts`
- `test/decision-gate/client.test.ts`
- `test/dictionary/dictionary.test.ts`
- `test/discord/sdk-lifecycle.test.ts`
- `test/helpers.ts`
- `test/invocations/cli-fixtures.ts`
- `test/support/port.ts`

`test/helpers.ts` 的 `startFixtureServer` 是共享 fixture server；其余各自起一个**保持打开**的 loopback server，端口由 OS 分配，不存在释放后被人抢的窗口。

### 会起子进程的文件（17 个）

- `test/admin/recovery.test.ts`
- `test/cli/harness.ts`
- `test/cli/login-fixtures.ts`
- `test/cli/panel/fixtures.ts`
- `test/discord/only-serve.test.ts`
- `test/file-token-limit.test.ts`
- `test/invocations/cli-fixtures.ts`
- `test/mcp/live-vision.ts`
- `test/media/image.test.ts`
- `test/npm-release.test.ts`
- `test/pairing/fixtures.ts`
- `test/playground/only-serve.test.ts`
- `test/replay/http-fixtures.ts`
- `test/runtime/retention.test.ts`
- `test/scripts/seed-dev-data.test.ts`
- `test/serve-signals.test.ts`
- `test/version.test.ts`

### 有墙钟断言的文件（13 个）

- `packages/image-service/test/execution.test.ts`
- `test/context/hot-inject-long-lived-pause.test.ts`
- `test/cut/mcp-cutover/waiting.test.ts`
- `test/decision-gate/budget.test.ts`
- `test/decision-gate/client.test.ts`
- `test/decision-gate/failures.test.ts`
- `test/discord/connection-races.test.ts`
- `test/discord/connection-stop.test.ts`
- `test/discord/sdk-adapter.test.ts`
- `test/mcp/availability-recovery.test.ts`
- `test/mcp/availability.test.ts`
- `test/mcp/skills-race.test.ts`
- `test/web-search/tool.test.ts`

### 临时目录

计划 186 个文件用 `mkdtemp`，实测 181 个。固定路径只出现在 `test/cli/credentials.test.ts`，且只做路径计算、不写盘（与计划一致）。

### 进程内状态（不阻碍并行，只记录）

- `process.env` 写入（10）：`test/admin/connection-patch-review.test.ts`、`test/admin/providers-models.test.ts`、`test/cli/credentials.test.ts`、`test/config/reload-key-rotation.test.ts`、`test/decision-gate/budget.test.ts`、`test/doctor-discord.test.ts`、`test/doctor-telegram.test.ts`、`test/load-env.test.ts`、`test/pairing/web-login.test.ts`、`test/playground/only.test.ts`
- console/stdio spy（30）：`test/admin/api-keys-replay.test.ts`、`test/admin/chats-apply.test.ts`、`test/admin/decision-gate-secrets.test.ts`、`test/agent/runtime-tool-call-ids.test.ts`、`test/alarm/context-canonical.test.ts`、`test/cli/login-fixtures.ts`、`test/config/reload-fixtures.ts`、`test/context/token-estimate.test.ts`、`test/cut/mcp-cutover/shared.ts`、`test/decision-gate/eligibility.test.ts`、`test/decision-gate/fail-open.test.ts`、`test/decision-gate/failures.test.ts`、`test/decision-gate/flow.test.ts`、`test/decision-gate/inflight.test.ts`、`test/decision-gate/races.test.ts`、`test/decision-gate/request.test.ts`、`test/decision-gate/retention.test.ts`、`test/dictionary/runtime.test.ts`、`test/discord/connection-fixtures.ts`、`test/image/startup.test.ts`、`test/playground/only.test.ts`、`test/proactive/reply-sampling.test.ts`、`test/proactive/reply-state.test.ts`、`test/proactive/reply.test.ts`、`test/replay/scene-safety.test.ts`、`test/runtime/catch-up.test.ts`、`test/runtime/connection-shutdown.test.ts`、`test/runtime/retention.test.ts`、`test/startup/catch-up-commands.test.ts`、`test/telegram/connection-fixtures.ts`
- `useFakeTimers`（12）：`apps/admin-next/src/lib/connection-query.test.ts`、`test/admin/invocation-media-limits.test.ts`、`test/admin/invocation-media-read-window.test.ts`、`test/admin/providers-health-limits.test.ts`、`test/memo/write-contracts.test.ts`、`test/mouthpiece/model-failures.test.ts`、`test/replay/memory.test.ts`、`test/replay/tools-memory.test.ts`、`test/runtime/retention.test.ts`、`test/scheduler/bucket-timing-reload.test.ts`、`test/scheduler/bucket-timing.test.ts`、`test/typing.test.ts`
- 模块级可变状态（宽匹配 439 个）：计划的 144 应是更窄的匹配；扫描是一次性做的，清单没有保存，这里不逐条列出。
- `vi.mock`（8）：`test/admin/invocation-media-failures.test.ts`、`test/admin/invocation-media-read-window.test.ts`、`test/image/startup.test.ts`、`test/media/bounded-body.test.ts`、`test/media/image.test.ts`、`test/memo/blobs.test.ts`、`test/memo/image.test.ts`、`test/playground/only.test.ts`。`vitest.config.ts` 的 `ISOLATED_FILES` 列了 9 项，其中 8 项与上表重合。

### 给 OPT-7c 的初始串行隔离清单建议

跨进程真正会互相干扰的是端口和文件系统；子进程文件另需隔离（它们探测临时端口、可能读全局状态）。建议 `serial` project 的初始清单至少包含：

1. 真正监听端口的文件（9 个）——它们用 `listen(0)`，其实可以并行，但为稳妥先串行；
2. 会起子进程的文件（17 个）；
3. `only-serve` 一类（`test/discord/only-serve.test.ts`、`test/playground/only-serve.test.ts`、`test/playground/only.test.ts`、`test/image/startup.test.ts`）——它们已由 OPT-7b 加了端口重试，但仍是整进程启动，先串行。

进程内状态不跨 worker，不需要进 `serial`。

## 与计划的出入

- 四处 `freePort` 都走了「reserve + 重试一次」，而不是让被测 server 自己 `listen(0)`：被测的 `serve` 必须先拿到具体端口号才能写进配置，而配置 schema 要求 `admin.port >= 1`（实测 `port: 0` 会被 `loadConfig` 拒绝），所以只能先占再释放，用重试兜住释放到绑定之间的窗口。
- 没有一处改成注入时钟：被测量的 deadline 在生产代码里写死为 `Date.now()` / `AbortSignal.timeout`，没有可注入的时钟点，OPT-7b 范围是「小」。
- 计划漏了 `scripts/npm-server-smoke/process.ts:190` 的同款 `freePort()`；它不在 vitest 范围内，未改。

## 撤回的生产代码改动

中途为了读结构化 `EADDRINUSE` 给 `serve()` 的异常挂过 `cause`，已撤回：那会把未脱敏的原始错误重新带出 `serve` 的脱敏边界，而 `isPortTaken` 的文本分支本来就能从脱敏后的 message 里认出诊断。`git diff 78dec05d HEAD -- src` 为空。

## 真实端口冲突的验证

用一次性测试（已删，未留在仓库）先 `net.createServer().listen(0)` 占住端口，把该端口写进配置再走启动路径：

- **进程内 `serve`**：错误原文 `listen EADDRINUSE: address already in use 127.0.0.1:<port>`（`code`/`cause` 都是 undefined），`isPortTaken` 只靠文本分支判为真；换空闲端口第二次 `serve` 到 `admin_started` 并正常停止，锁、数据库、后台连接都清干净了。
- **`test/discord/only-serve.test.ts` 子进程**：exit=1，stderr `{"status":"error","error":"listen EADDRINUSE: address already in use 127.0.0.1:<port>"}`，`isPortTaken` 判为真；换端口第二次到 `serve_started` 并 exit 0。
- **`test/playground/only-serve.test.ts` 子进程**：同上。

## 验证

```bash
pnpm run lint
# biome lint 2035 个文件、format 2032 个文件，无问题
pnpm run check
# tsc（CLI、server、admin-next）与 docs check 通过
pnpm exec vitest run test/support/port.test.ts test/image/startup.test.ts test/playground/only.test.ts \
  test/discord/only-serve.test.ts test/playground/only-serve.test.ts test/conventions/
# Test Files 13 passed (13)；Tests 55 passed (55)
pnpm test
# 在 d9c20ca8 上跑的：Test Files 671 passed (671)；Tests 3684 passed | 2 skipped (3686)
# 之后的 e0ea6efa 只改 test/support/port.ts 与它的测试，没有重跑完整测试，跑的是上面那组
```

未验证：第一次 `reservePort()` 因临时端口耗尽而失败的路径没法稳定造出来，只做了「第一次 reserve 移出 `try`」的代码改动；真实冲突的三条验证是用一次性测试做的，没有留在仓库里。

## 提交

```txt
83fbd863 Reserve test ports through one retrying helper
4f83bb1b Widen wall-clock test bounds for parallel workers
ae483e27 Verify and tighten the test port retry
b84ee0a0 Explain wall-clock bounds without their history
d9c20ca8 Do not leak the raw serve error as cause
e0ea6efa Match the port inside one EADDRINUSE diagnostic
```
