# Surowan - 20261222 OPT-7c 分步开启测试并行：本地 737s → 158s

## 背景

`agent-doc/design/20261222 第一性原理优化实施计划.md` 的 OPT-7c。后面三十多个重构 PR 每个都要等完整测试，OPT-7a 先量了基线（本地墙钟中位数 737.213s），OPT-7b 清点并修掉了跨进程共享资源（端口 helper、墙钟界、convention test），OPT-7c 才把 vitest 从「所有文件在一个 worker 里串行」改成文件级并行。

目标是本地墙钟不超过基线的 40%，也就是 ≤ 294.9s。稳定优先：一套快但偶尔红的测试比慢的更糟。不改测试语义，不删、不跳过任何测试。

改动前的配置只有两个 project：`isolated`（`isolate: true`）和 `shared`（`isolate: false`），根配置 `fileParallelism: false`。`vitest.config.ts` 里当时的注释给出的串行理由是「fixtures 假定确定性的单进程顺序」，但 `pool: 'forks'` 下每个 worker 是独立进程，`process.env`、chdir、console/stdin spy、假定时器、模块级状态都不跨 worker，真正跨进程共享的只有端口、文件系统和 CPU 时间。

## 主要变更

### 1. 根配置：文件级并行

```ts
// vitest.config.ts
pool: 'forks',
maxWorkers: '50%',
```

去掉 `fileParallelism: false`。`pool: 'forks'` 是默认值，写出来是为了让「worker 是独立进程」这个前提显式。

### 2. `serial` project 与空清单

新增第三个 project，按 project 关掉文件并行，并排在另外两个之后：

```ts
{
  test: {
    name: 'serial',
    include: SERIAL_PATHS,
    fileParallelism: false,
    sequence: { groupOrder: 1 },
  },
},
```

清单放在 `test/support/serial-files.ts`，配置和 convention test 都从那里读。**清单是空的**：7b 把 4 处 `freePort` 换成了 `reservePort`/`withPortRetry`，9 个真正监听端口的文件全是 `listen(0)` 并保持打开，所有 fixture 写各自的 `mkdtemp` 目录，子进程是独立进程，跨进程没有已知的共享冲突。计划里的初始清单（7b 没修完的文件 + 子进程 + only-serve）在实测里没有一个是必需的。

`isolated` 的 include 同时排除了串行路径：

```ts
const ISOLATED_PATHS = ISOLATED_FILES.filter((file) => !SERIAL_PATHS.includes(file));
```

否则一个既在 `ISOLATED_FILES` 又在串行清单里的文件会跑两次：先在并行的 `isolated` 里跑一次，`groupOrder` 只是把第二次推迟到 `serial`。`serial` 的 `isolate` 默认是 `true`（`node_modules/vitest/dist/chunks/defaults.D2ip7f-X.js:52`），所以第二次是干净的，但重复跑没有意义。

### 3. convention test：数量上限棘轮

`test/conventions/serial-files.test.ts` 守住三件事：

```ts
const MAX_SERIAL_FILES = 0;
...
expect(SERIAL_FILES.filter((file) => !TEST_FILES.has(file.path)).map((file) => file.path)).toEqual([]);
expect(SERIAL_FILES.filter((file) => file.reason.trim().length < 20).map((file) => file.path)).toEqual([]);
expect(SERIAL_FILES.length, 'raise MAX_SERIAL_FILES in this file in the same change, or fix the conflict')
  .toBeLessThanOrEqual(MAX_SERIAL_FILES);
```

加条目必须在同一次改动里调高上限（review 里看得见），删条目调低。清单只允许缩短。

### 4. 每周单 worker shuffle

`.github/workflows/test-shuffle.yml` 每周一 06:00 UTC 用 `--sequence.shuffle --sequence.seed=$GITHUB_RUN_NUMBER` 跑一次。**用单 worker**（`--maxWorkers=1`）：`shared` 是 `isolate: false`，两个文件只有在落到同一个 worker 时才共享模块注册表；6 个 worker 时这取决于哪个 worker 先空闲，同一个 seed 重跑很可能把泄漏方和受害方分到不同 worker 而通过。单 worker 下所有 `shared` 文件在一个注册表里按 shuffle 后的顺序跑，失败可以本地复现：

```
pnpm test --sequence.shuffle --sequence.seed=<run_number> --maxWorkers=1
```

CPU 争用由每个 PR 的 `verify` 覆盖，这个 job 不需要管，代价是它跑串行的时长。

### 5. sleep 改动

`test/context/hot-inject-long-lived-rounds.test.ts` 里 3 处 `await sleep(50)` 换成 `until(...)` 轮询：测试 1 等两个 bucket 都到 `completed`（调度器的终态事务在 `run` 返回后才落库），测试 2、3 等 `injectedAt > 0`（回调里 25ms 的轮询记录注入时间）。固定 50ms 在 CPU 争用下可能被撑过断言。

其余 4 个 sleep 最多的文件没动，理由见「与计划的出入」。

### 6. `test/support/port.test.ts` 容忍端口被抢

「`reservePort` 返回的端口能被绑定」那条在释放和绑定之间没有重试，别的 worker 抢先就失败。改成 `reserveAndListen()`：`reservePort` 后绑定，遇 `isPortTaken` 重试（最多 5 次）。两条制造冲突的测试里，blocker 那步的 `listen` 也容忍 `EADDRINUSE`——被别人占了和 blocker 占了，对下一次绑定一样都是冲突。

## 配置项在 vitest 5.0.3 的确认位置

| 项 | 位置 | 结论 |
| --- | --- | --- |
| `pool: 'forks'` | `node_modules/vitest/dist/chunks/plugin.d.BsjqSb4-.d.ts:3625` | `pool?: Exclude<Pool,"browser">`，`@default 'forks'` |
| `maxWorkers: '50%'` | `plugin.d...d.ts:3634`；百分比解析 `dist/chunks/index.DpLw24bj.js:7526` | `getWorkersCountByPercentage` = `round(50/100 × availableParallelism())` |
| project 级 `fileParallelism` | `plugin.d...d.ts:4482`（`ProjectConfig`）+ `:4457`（`NonProjectOptions`） | `NonProjectOptions` 不含它 → 允许；设 `false` 时 `index...js:14438` 强制 `maxWorkers=1` |
| `sequence.groupOrder` | `plugin.d...d.ts:3395`；project 允许见 `:4484` | group 按序号升序，`executeTests` 逐组 `await Promise.allSettled`（`index...js:~11782`） |
| `sequence.shuffle` | `plugin.d...d.ts:3400`（根允许 `files`）；`:4484-4487`（project 只允许 `tests`）；CLI `cac.DfDGTQ9W.js:968` | `files` 只能在根或 CLI 设 |
| `isolate` 默认 `true` | `dist/chunks/defaults.D2ip7f-X.js:52` | `serial` 没写 `isolate` 就是逐文件隔离 |

## 结果

### 本地

改动前（7a，`b3f05ac2`，12 核）：

| run | 开跑前 load | 墙钟 | `Duration` |
| --- | --- | --- | --- |
| 1 | `1.86 1.14 0.57` | 739.145s | 738.69s |
| 2 | `1.63 1.26 0.97` | 737.213s | 736.77s |
| 3 | `1.32 1.36 1.16` | 735.079s | 734.63s |

中位数墙钟 737.213s。

改动后，3 次测量（严格串行，无并发重活）：

| run | 开跑前 load | 墙钟 | `Duration` |
| --- | --- | --- | --- |
| 1 | `4.18 3.90 3.06` | 158s | 157.01s |
| 2 | `6.58 5.14 3.67` | 158s | 157.47s |
| 3 | `6.66 5.79 4.15` | 157s | 157.06s |

中位数墙钟 158s，是基线 737.213s 的 21.4%，达到 ≤ 294.9s 的目标线。run 1 开跑前 load 4.18 是被 kill 的上一轮还没散尽的负载；run 2 起的 before-load 是上一轮并行自身的负载。

10 次稳定性（逐次，全部 exit 0，每次 673 文件 / 3706 测试）：

```
run 1  158s   run 6  158s
run 2  158s   run 7  157s
run 3  157s   run 8  157s
run 4  158s   run 9  158s
run 5  158s   run 10 158s
```

峰值内存（整进程树，250ms 采样）：

| | 峰值 RSS | 墙钟 |
| --- | --- | --- |
| 改动前串行（原配置，672 文件） | 1,956,096 KB ≈ 1.87 GiB | 741s |
| 改动后并行（673 文件） | 4,535,656 KB ≈ 4.22 GiB | 158s |

约 2.3 倍，30 GB 机器上够用。

各文件耗时之和（`endTime - startTime`，中位数）：串行 722.7s（12m 2.7s），并行 901.8s（15m 2.8s），约 +25%。6 个 worker 争用的代价。

并行下变慢最多的文件（中位数，秒）：

```
+7.4  36.8 -> 44.2  test/pairing/pairing-flow.test.ts
+5.8  27.3 -> 33.1  test/pairing/web-login.test.ts
+3.6  15.7 -> 19.3  test/discord/send-media-fit.test.ts
+3.5  11.4 -> 14.9  test/send/photo-delivery.test.ts
+3.4  12.0 -> 15.4  test/send/photo-fit.test.ts
+3.1   9.6 -> 12.7  test/pairing/regressions-cli.test.ts
+3.1  23.5 -> 26.5  test/admin/recovery.test.ts
+2.3   9.8 -> 12.1  test/discord/only-serve.test.ts
```

落在 CPU 密集的 pairing/send/discord-media/admin 上；`test/context/hot-inject-long-lived-rounds.test.ts` 只 +0.1s。没有一个因此失败。

本地同时在跑的文件数（按每个文件的起止时间算）：最多 6 个、平均 5.77，对应 `maxWorkers: '50%'` 在 12 核上的 6 个 worker。

### CI

改动前（7a，`7b17a972`，run 51009187365 的 attempt 1–3）：

| attempt | `Duration` | Tests step | `verify` job |
| --- | --- | --- | --- |
| 1 | 1006.99s | 1008s | 1101s |
| 2 | 876.38s | 877s | 964s |
| 3 | 1048.09s | 1048s | 1149s |

中位数 `Duration` 1006.99s，`verify` job 1101s。各文件耗时之和中位数 16m 21.8s。

改动后（`537b9c92`，run 51044779141 的 attempt 1–3，三次 success）：

| attempt | `Duration` | Tests step | `verify` job | 文件 / 测试 |
| --- | --- | --- | --- | --- |
| 1 | 598.28s | 599s | 703s | 673 passed / 3704 passed, 2 skipped |
| 2 | 607.91s | 608s | 706s | 同上 |
| 3 | 702.86s | 704s | 800s | 同上 |

中位数 `Duration` 607.91s，是基线 1006.99s 的 60.4%；`verify` job 706s，是基线 1101s 的 64%。各文件耗时之和中位数 19m 39.2s（基线 16m 21.8s，约 +20%）。

CI 上最慢的文件：

| 文件 | 改动后 | 改动前 |
| --- | --- | --- |
| `test/pairing/pairing-flow.test.ts` | 1m 9.9s | 53.1s |
| `test/pairing/web-login.test.ts` | 52.5s | 40.0s |

CI 上同时在跑的文件数：最多 2 个、平均 1.95。这是从每个文件的起止时间推出来的，不是从 runner 文档查的：`maxWorkers: '50%'` 解析成 2，说明 runner 的 `availableParallelism()` 是 4，也就是 4 个可用核。

**本地 21%、CI 60% 的差距来自 worker 数**：本地 12 核拿到 6 个 worker，CI runner 只有 2 个。计划的 40% 目标线说的是本地，CI 没有目标线。`maxWorkers` 在 CI 上取别的值会怎样没有测过。

## 实测验证

### `serial` 的顺序与串行

临时加了 4 个探针（每个 sleep 1.5s，写 start/end 时间戳到日志），跑完删掉。默认配置（`maxWorkers: '50%'`）下：

```
isolated,start,094556   shared,start,094557
isolated,end,  096058   shared,end,  096058
serial-b,start,096159   serial-b,end,097661
serial-a,start,097759   serial-a,end,099261
```

`isolated` 与 `shared` 同时跑（groupOrder 0），`serial` 在两者都结束后才开始，`serial` 内部 a/b 不重叠。

### `--maxWorkers=1` 下 project 的执行顺序

同样 4 个探针，加 `--maxWorkers=1`：

```
shared,start,391737  shared,end,393237
serial-a,start,393337  serial-a,end,394839
serial-b,start,394943  serial-b,end,396444
isolated,start,396545  isolated,end,398047
```

无重叠。顺序是 shared → serial → isolated：`--maxWorkers=1` 时 `groupSpecs`（`index...js:11901`）把 `isolate:true` 的 `isolated` 文件收进 `sequential` 桶并 push 到 groups 末尾。对复现没有影响：`shared` 的文件全部在一个 worker、一个注册表里按 shuffle 后的顺序跑。

### 同 seed 复现

`test/group-memory` 子集，`--maxWorkers=1 --sequence.shuffle`：seed 99 跑两次，22 个文件的顺序逐行相同；seed 100 顺序不同（首文件从 `member-messages-query` 变成 `member-messages-tokens`）。

### shuffle seeds

并行（`--maxWorkers: '50%'`）：seed 1（179s）、2（165s）、3（163s）、7（169s）、42（165s）、2026（186s），全部 673 文件 / 3706 测试零失败。

单 worker：seed 777，736s，673 文件 / 3706 测试零失败。

### convention test 三条各自会失败

用临时条目跑 `test/conventions/serial-files.test.ts`，跑完还原：

| 场景 | 临时条目 | 结果 |
| --- | --- | --- |
| 指向不存在的文件 | `test/nope-does-not-exist.test.ts` | `every serial entry points at a file the suite runs` 失败 |
| 理由太短 | `reason: 'too short'` | `every serial entry names the resource it holds` 失败 |
| 超过上限 | 合法路径 + 长理由 | `the serial list stays within its ceiling` 失败：`expected 1 to be less than or equal to 0` |

### `isolated` 与 `serial` 重叠时只跑一次

把本来在 `ISOLATED_FILES` 里的 `test/tui-secret-ref.test.ts` 临时加进串行清单，跑它：

```
 ✓ |serial| test/tui-secret-ref.test.ts (2 tests) 49ms
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

只跑一次、跑在 `serial`。

## 过程中失败过的一次

最早一版把 `test/config/reload-live-run.test.ts` 的 `await sleep(1_200)` 换成轮询 bucket 的 `deadline_at <= now`，在第一次稳定性运行的 run 1 失败：

```
FAIL |shared| test/config/reload-live-run.test.ts > a bucket attached to a long-lived invocation keeps its snapshot
Error: Timed out waiting for the second batch window to close
```

那个窗口是 **round-end 锚定**的（`src/orchestration/invocation-queue/due.ts:278` 的 `deferBucket`，run 进行中会把 collecting bucket 的 deadline 推到 `now + window_seconds`），`release()` 之前 deadline 一直在未来，轮询永远不会成功。`sleep(1_200)` 等的是调度器的真实计时，不是可注入事件。回退该文件，失败日志留在 `.vitest/prefix-failure/`，10 次计数从回退后重新开始。

## 与计划的出入

- **串行清单是空的**，不是计划的「7b 没修完 + 子进程 + only-serve」。7b 修完端口、fixture 目录唯一、子进程无共享资源；空清单下 10 次全量 + 6 个 seed 全绿。
- **每周 shuffle 用单 worker**，不是计划隐含的并行配置。原因见「主要变更 4」：并行下同一个 seed 不能复现跨文件泄漏。
- **5 个 sleep 最多的文件只改了 1 个**：
  - `test/context/hot-inject-long-lived-rounds.test.ts`：3 处 `sleep(50)` → `until`。
  - `test/config/reload-live-run.test.ts`：没动。`sleep(1_200)` 等调度器的真实计时（round-end 锚定），见上。
  - `test/fixtures/mcp-skills-server.ts`：没动。`delay(1_500)` 撑住 stdio 读，让客户端的 debounce + re-list 留在 discovery 内，真实 I/O。
  - `test/admin/live-invocations-lifecycle.test.ts`：没动。等真实 `setInterval` tick 和静默期，是计时语义本身。
  - `test/operations.test.ts`：没动。`sleep(500/600)` 等 `fs.watch` 清扫过期 stop 文件，真实文件系统时序。
- **`--sequence.shuffle` 也打乱文件内测试顺序**，不只是文件。计划原文就是这个 flag。

## 还没有被确认的默认

- `maxWorkers: '50%'`：本机 12 核解析成 6，CI runner 解析成 2。没有在其他取值上测过。
- 每周一次：计划里写的，没有实测过别的频率。

## 没有验证的事

- 每周 shuffle 连跑四周不出新失败（要四周）。
- `maxWorkers` 在 CI 上取别的值（比如固定 1、固定 4、`'75%'`）的耗时与稳定性。
- CI 上的峰值内存。

## 验证

```bash
pnpm run lint
# 通过（Checked 2039 files，无 fixes）

pnpm run check
# 通过（tsc / cli:check / admin check / docs:check，exit 0）

pnpm exec vitest run test/conventions/serial-files.test.ts test/context/hot-inject-long-lived-rounds.test.ts
# Test Files 2 passed (2)；Tests 7 passed (7)

pnpm exec vitest run test/support/port.test.ts test/conventions/serial-files.test.ts
# Test Files 2 passed (2)；Tests 10 passed (10)

# 本地三次测量（严格串行）
pnpm exec vitest run --reporter=default --reporter=json --outputFile.json=.vitest/stability-<n>.json
# 三次均 673 passed / 3704 passed, 2 skipped

# 10 次稳定性
pnpm exec vitest run ...
# 10/10 exit 0

# 本地单 worker shuffle
pnpm exec vitest run --sequence.shuffle --sequence.seed=777 --maxWorkers=1 \
  --reporter=default --reporter=json --outputFile.json=.vitest/single-worker-shuffle.json
# 673 passed / 3704 passed, 2 skipped；Duration 735.78s

# CI：verify job 在 537b9c92 上重跑三次（run 51044779141 的 attempt 1–3）
# 三次 success
```

未执行：

- 没有跑 `pnpm run admin:test:e2e`（CI 本来就不跑这一层，本工作包不涉及前端）。
- devlog 提交后没有重跑完整 `pnpm test`：devlog 只改 Markdown，不影响测试。
- `maxWorkers: '50%'` 与每周一次都是计划里的「需要用户确认的默认」，**尚未确认**。

## 提交

```txt
313eb585 Run the suite file-parallel with a serial project
18fda044 Guard the serial file list with a convention test
9f988548 Shuffle the test file order weekly
faba2348 Wait for scheduler state instead of fixed sleeps
4bbf43e1 Guard the serial list with a length ceiling
42fd3d8d Keep serial files out of the isolated project
e5b2c82e Reproduce the weekly shuffle with one worker
537b9c92 Let the port tests survive a stolen port
```
