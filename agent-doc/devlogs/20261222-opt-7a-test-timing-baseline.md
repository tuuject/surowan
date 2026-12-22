# Surowan - 20261222 OPT-7a 测试耗时基线：本地与 CI 各三次

## 背景

`agent-doc/design/20261222 第一性原理优化实施计划.md` 的 OPT-7 是「测试并行化与 CI 去重」，后面三十多个重构 PR 每个都要等测试，所以 OPT-7a 先做基线测量，给后续工作包提供对照数据。写作时全仓只有一份 20261117 的旧数据（408 个文件约 12 分钟），当前耗时没有实测，CI 也不保存耗时。

OPT-7a 的范围是只读测量，不改任何测试、`vitest.config.ts` 或配置语义。产出是 `scripts/test-timing.ts`、`verify` job 的 json artifact，以及本地与 CI 各三次的原始数字。

本地三次在 `b3f05ac2` 上跑，CI 三次在 `7b17a972` 上跑；两者差 7 个测试（`test/scripts/test-timing.test.ts` 从 10 个加到 17 个），下面会单独说明。

## 主要变更

### 1. `scripts/test-timing.ts`（只读）

读入一个或多个 vitest `--reporter=json` 的输出，打印最慢的 top N（默认 30，`--top`）和按目录的耗时汇总（`--depth`，默认 2）。多份报告按文件中位数合并，单次噪声不会移动数字。

- 单文件耗时取 `testResults[].endTime - startTime`，即该文件测试占用的跨度；不含 transform/import，那两项只有 default reporter 的 `Duration` 汇总里有。
- 占比分母是**全部文件**的中位数耗时之和，不是 top N 自己的合计。
- vitest 的 json 没有 root 字段，所以聚合前用该报告所有文件名的公共目录前缀推出 checkout 根，把文件名规整成仓库相对路径；这样本地和 CI runner 上的同一份套件能合并成一行。推不出根（单文件、或只跑了 `test/**` 这类深目录）时直接报错要求 `--root`，不静默猜。
- 纯函数不依赖 `process.cwd()`；入口守卫用 `process.argv[1]` 与 `import.meta.url` 比较（`import.meta.main` 要 Node 24.2，`engines` 是 `>=24.0.0`）。

### 2. CI 的 `verify` job

```yaml
      - name: Tests
        run: >-
          pnpm test
          --reporter=default
          --reporter=github-actions
          --reporter=json
          --outputFile.json=.vitest/timing.json

      - name: Upload test timings
        if: always()
        continue-on-error: true
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7
        with:
          include-hidden-files: true
          name: vitest-timing-${{ github.run_attempt }}-${{ github.sha }}
          path: .vitest/timing.json
          if-no-files-found: warn
          retention-days: 30
```

- `pnpm test` 是 `vitest run`，额外参数透传；`test` 脚本仍是唯一定义。
- vitest 5 在 `GITHUB_ACTIONS=true` 时默认带 `github-actions` reporter，显式列 `--reporter` 会替换掉整个默认集合，所以把 `github-actions` 列上，CI 注解不少。
- `.vitest` 以点开头的目录，`upload-artifact` 默认跳过；`include-hidden-files: true` 才收得到。
- `if: always()` 让失败那次的耗时也上传；`continue-on-error: true` 让 artifact 服务抖动不拦住 `verify`（它门控着 main 的 build 与部署）。
- 名字带 `run_attempt`，同一次 run 的重跑能区分。

### 3. 忽略项

`.gitignore` 加 `.vitest/`；`biome.json` 的 `files.includes` 加 `!!**/.vitest`，否则三次 json 各 1.2 MiB 会让 `pnpm run lint` 刷 maxSize warning。

## 基线数据

### 原始数字

本地（`b3f05ac2`，12 核，Node v26.14.0，pnpm 12.11.2，vitest 5.0.3）：

| run | load（前 → 后） | 墙钟 | vitest `Duration` | file-time 合计 | 文件 | 测试 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `1.86 1.14 0.57` → `1.63 1.26 0.97` | 739.145s | 738.69s | 12m 0.3s | 670 passed | 3686 passed, 2 skipped (3688) |
| 2 | `1.63 1.26 0.97` → `1.32 1.36 1.16` | 737.213s | 736.77s | 11m 58.5s | 670 passed | 3686 passed, 2 skipped (3688) |
| 3 | `1.32 1.36 1.16` → `1.17 1.22 1.18` | 735.079s | 734.63s | 11m 56.2s | 670 passed | 3686 passed, 2 skipped (3688) |

CI（`7b17a972`，GitHub 托管 `ubuntu-latest`，镜像 `ubuntu-26.04` 20261214.36.1，Node v24.24.0）：

| attempt | vitest `Duration` | Tests step | `verify` job 全程 | file-time 合计 | 文件 | 测试 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1006.99s | 1008s | 1101s | 16m 21.8s | 670 passed | 3693 passed, 2 skipped (3695) |
| 2 | 876.38s | 877s | 964s | 14m 13.3s | 670 passed | 3693 passed, 2 skipped (3695) |
| 3 | 1048.09s | 1048s | 1149s | 17m 0.7s | 670 passed | 3693 passed, 2 skipped (3695) |

中位数：

| | 本地 | CI | CI/本地 |
| --- | --- | --- | --- |
| vitest `Duration` | 736.77s | 1006.99s | 1.37 |
| 墙钟（Tests step） | 737.213s | 1008s | 1.37 |
| `verify` job 全程 | — | 1101s | — |

### Duration 分项

本地与 CI 的三次完全一致：`tests 98%, import 1%, transform 1%`。

### 最慢的文件（本地与 CI 并排）

下表是本地 top 30 与 CI top 30 的并集（32 个文件），按 CI 中位数降序。占比分母是各自全部 670 个文件的中位数之和。

| 文件 | 本地 | CI | CI/本地 |
| --- | --- | --- | --- |
| `test/pairing/pairing-flow.test.ts` | 36.3s | 53.1s | 1.46 |
| `test/pairing/web-login.test.ts` | 27.5s | 40.0s | 1.45 |
| `test/admin/recovery.test.ts` | 23.5s | 29.4s | 1.25 |
| `test/context/hot-inject-long-lived-rounds.test.ts` | 23.0s | 23.3s | 1.01 |
| `test/pairing/security.test.ts` | 14.2s | 20.8s | 1.46 |
| `test/mcp/availability-recovery.test.ts` | 18.9s | 19.8s | 1.05 |
| `test/discord/send-media-fit.test.ts` | 15.7s | 17.2s | 1.10 |
| `test/discord/only-serve.test.ts` | 9.5s | 14.1s | 1.47 |
| `test/pairing/regressions-cli.test.ts` | 9.5s | 13.9s | 1.46 |
| `test/send/photo-fit.test.ts` | 11.8s | 13.4s | 1.14 |
| `test/send/photo-delivery.test.ts` | 11.4s | 13.1s | 1.14 |
| `test/context/hot-inject-send-barrier.test.ts` | 11.4s | 11.9s | 1.04 |
| `test/playground/only-serve.test.ts` | 6.4s | 9.5s | 1.49 |
| `test/mcp/skills.test.ts` | 5.9s | 8.5s | 1.45 |
| `test/playground/image-photo-budget.test.ts` | 7.5s | 8.1s | 1.08 |
| `test/cli/panel/writes.test.ts` | 5.7s | 8.1s | 1.42 |
| `test/context/hot-inject-long-lived-typing.test.ts` | 7.6s | 8.0s | 1.05 |
| `test/invocations/cli.test.ts` | 5.0s | 7.5s | 1.49 |
| `test/config/reload-live-run.test.ts` | 6.8s | 7.1s | 1.05 |
| `test/admin/harness.test.ts` | 5.3s | 6.8s | 1.29 |
| `test/mcp/image-limits.test.ts` | 4.9s | 6.4s | 1.31 |
| `test/mcp/images.test.ts` | 4.3s | 5.8s | 1.33 |
| `test/cli/inspection-guards.test.ts` | 3.8s | 5.8s | 1.50 |
| `test/decision-gate/races.test.ts` | 4.8s | 5.5s | 1.14 |
| `test/discord/connection-races.test.ts` | 4.0s | 5.4s | 1.34 |
| `test/mcp/abort.test.ts` | 5.0s | 5.3s | 1.05 |
| `test/mcp/progressive.test.ts` | 2.8s | 5.2s | 1.86 |
| `test/docs/manual-pack-structure.test.ts` | 5.3s | 5.0s | 0.94 |
| `test/context/hot-inject-long-lived-steering.test.ts` | 4.5s | 4.8s | 1.07 |
| `test/mcp/progressive-limits.test.ts` | 3.8s | 4.8s | 1.25 |
| `test/media/fit-image.test.ts` | 4.6s | 4.6s | 1.00 |
| `test/manual-pack.test.ts` | 4.1s | 3.9s | 0.97 |

只在本地 top 30、不在 CI top 30：`test/media/fit-image.test.ts`、`test/manual-pack.test.ts`。只在 CI top 30、不在本地 top 30：`test/mcp/progressive.test.ts`、`test/mcp/progressive-limits.test.ts`。

前 30 合计占比：本地 **308.5s / 716.6s = 43.1%**，CI **387.5s / 973.0s = 39.8%**。CI 的耗时更分散，前 30 的集中度反而低。

### 按目录汇总（中位数，depth 2）

| 目录 | 本地 | 本地% | CI | CI% | CI/本地 |
| --- | --- | --- | --- | --- | --- |
| `test/admin` | 117.6s | 16.4% | 149.9s | 15.3% | 1.27 |
| `test/pairing` | 88.1s | 12.3% | 128.7s | 13.2% | 1.46 |
| `test/discord` | 75.0s | 10.5% | 104.8s | 10.7% | 1.40 |
| `test/mcp` | 58.9s | 8.2% | 73.0s | 7.5% | 1.24 |
| `test/context` | 54.9s | 7.6% | 60.2s | 6.2% | 1.10 |
| `test/cli` | 27.0s | 3.8% | 37.5s | 3.8% | 1.39 |
| `test/send` | 29.7s | 4.1% | 36.7s | 3.8% | 1.24 |
| `test/playground` | 25.8s | 3.6% | 35.9s | 3.7% | 1.39 |
| `test/image` | 18.3s | 2.6% | 26.9s | 2.8% | 1.47 |
| `test` | 19.9s | 2.8% | 25.7s | 2.6% | 1.29 |
| `test/invocations` | 16.1s | 2.2% | 23.3s | 2.4% | 1.45 |
| `test/config` | 16.4s | 2.3% | 22.4s | 2.3% | 1.37 |
| `test/cut` | 14.1s | 2.0% | 20.9s | 2.1% | 1.49 |
| `test/group-memory` | 11.0s | 1.5% | 17.6s | 1.8% | 1.59 |
| `test/tasks` | 13.1s | 1.8% | 17.3s | 1.8% | 1.32 |
| `test/decision-gate` | 12.9s | 1.8% | 17.3s | 1.8% | 1.34 |
| `test/replay` | 10.1s | 1.4% | 15.7s | 1.6% | 1.56 |
| `test/telegram` | 9.9s | 1.4% | 15.2s | 1.6% | 1.53 |
| `test/bot-commands` | 8.7s | 1.2% | 13.8s | 1.4% | 1.59 |
| `test/memo` | 6.8s | 1.0% | 11.4s | 1.2% | 1.67 |
| `test/docs` | 8.7s | 1.2% | 9.2s | 0.9% | 1.06 |
| `test/schema` | 3.4s | 0.5% | 8.5s | 0.9% | 2.53 |
| `test/media` | 7.5s | 1.0% | 7.9s | 0.8% | 1.05 |
| `test/dictionary` | 5.2s | 0.7% | 7.8s | 0.8% | 1.50 |
| `test/alarm` | 4.9s | 0.7% | 7.7s | 0.8% | 1.59 |
| `test/participation` | 4.8s | 0.7% | 7.6s | 0.8% | 1.57 |
| `test/scene` | 4.6s | 0.6% | 7.6s | 0.8% | 1.65 |
| `test/agent` | 4.8s | 0.7% | 7.2s | 0.7% | 1.52 |
| `test/web-fetch` | 3.9s | 0.5% | 6.0s | 0.6% | 1.55 |
| `test/scheduler` | 3.7s | 0.5% | 5.9s | 0.6% | 1.58 |
| `test/prompts` | 3.5s | 0.5% | 5.2s | 0.5% | 1.49 |
| `test/recurring-alarms` | 3.2s | 0.4% | 4.7s | 0.5% | 1.45 |
| `test/mouthpiece` | 3.2s | 0.4% | 4.1s | 0.4% | 1.30 |
| `test/runtime` | 2.5s | 0.3% | 3.9s | 0.4% | 1.57 |
| `test/scripts` | 2.0s | 0.3% | 3.6s | 0.4% | 1.78 |
| `test/proactive` | 2.3s | 0.3% | 3.6s | 0.4% | 1.56 |
| `test/web-search` | 2.6s | 0.4% | 3.4s | 0.3% | 1.30 |
| `test/startup` | 2.1s | 0.3% | 3.3s | 0.3% | 1.59 |
| `packages/image-service` | 3.0s | 0.4% | 3.2s | 0.3% | 1.08 |
| `test/im` | 2.0s | 0.3% | 3.0s | 0.3% | 1.52 |
| `test/costs` | 1.4s | 0.2% | 2.4s | 0.2% | 1.73 |
| `test/chat` | 1.3s | 0.2% | 2.0s | 0.2% | 1.59 |
| `test/intake` | 0.9s | 0.1% | 1.5s | 0.2% | 1.62 |
| `test/skills` | 0.5s | 0.1% | 0.8s | 0.1% | 1.61 |
| `test/foundation` | 0.5s | 0.1% | 0.7s | 0.1% | 1.55 |
| `test/optional` | 0.4s | 0.1% | 0.7s | 0.1% | 1.52 |
| `test/keychain` | 0.2s | 0.0% | 0.4s | 0.0% | 1.68 |
| `test/conventions` | 0.3s | 0.0% | 0.3s | 0.0% | 1.01 |
| `apps/admin-next` | 0.1s | 0.0% | 0.1s | 0.0% | 1.19 |
| `test/models` | 0.1s | 0.0% | 0.1s | 0.0% | 1.57 |
| `test/doctor` | 0.1s | 0.0% | 0.1s | 0.0% | 1.24 |

本地目录合计 717.8s，CI 976.7s。

## 读数据时要知道的限制

- **default reporter 不打印 0.5% 以下的分项**。三次本地和三次 CI 都只有 `tests 98%, import 1%, transform 1%`；`setup`、`environment`、`worker` 低于阈值，没有输出。占比分母是各阶段追踪时间之和，不是墙钟。
- **CI 单次数字不可比，要看中位数**。本地三次墙钟相差 4.1 秒（735.1–739.1s），CI 三次 `Duration` 相差约 172 秒（876.4–1048.1s）。波动的原因没有查；单看某一次会得出错误结论。
- **本地与 CI 的 commit 差 7 个测试**。本地在 `b3f05ac2`（`test/scripts/test-timing.test.ts` 10 个测试，共 3688），CI 在 `7b17a972`（该文件 17 个，共 3695）。多出的 7 个都在 `test/scripts`，本地 2.0s、CI 3.6s，对总量影响可忽略，但严格对照时要记得这个差。
- **单文件耗时是 `endTime - startTime`**，不含 transform/import，和 default reporter 的 `Duration` 分项不是一回事。
- **环境**：本地 12 核、Node v26.14.0、pnpm 12.11.2、vitest 5.0.3；CI 是 GitHub 托管 `ubuntu-latest`（镜像 `ubuntu-26.04` 20261214.36.1）、Node v24.24.0。CI runner 的 vCPU 数在 job 日志里没有记录。
- **小目录的比值噪声大**。`test/schema` 的 2.53 倍、`test/memo` 的 1.67 倍这类小目录只有几秒，三次中位数仍受单次波动影响；大目录（`test/admin` 1.27、`test/pairing` 1.46、`test/discord` 1.40）更可信。

CI 整体比本地慢约 1.37 倍，但慢得不成比例的文件不多：`test/mcp/progressive.test.ts` 1.86 倍最突出，`test/cli/inspection-guards.test.ts` 1.50 倍、`test/invocations/cli.test.ts` 1.49 倍、`test/playground/only-serve.test.ts` 1.49 倍。`test/pairing/*` 稳定在 1.45–1.47 倍。反过来，`test/context/hot-inject-long-lived-rounds.test.ts`（1.01）、`test/mcp/availability-recovery.test.ts`（1.05）、`test/docs/manual-pack-structure.test.ts`（0.94）在 CI 上没有变慢。

## OPT-7c 的目标线

计划要求「墙钟时间对比 OPT-7a 的基线，目标是本地不超过基线的 40%」。按本地墙钟中位数 737.213s 算，**OPT-7c 完成后本地墙钟要 ≤ 294.9s（约 4m 55s）**。

## 与计划描述的出入

- 计划写「现在有 669 个测试文件」，实测 670 个。多出的 1 个是本工作包新增的 `test/scripts/test-timing.test.ts`；测量在提交之后跑，所以基线含这 10 个测试（CI 含 17 个）。
- 计划引用的是 `agent-doc/devlogs/20261117-faster-vitest-suite.md` 的旧数据（408 个文件约 12 分钟）。那份 devlog 里改成 `isolate: false` 之后的三次是 408 个文件、713.51–722.12s；本次 670 个文件、中位数 736.77s。文件数多了约 64%，`Duration` 只多了约 3%。两次测量是否在同一台机器上没有核实，这里不解释原因。
- 计划要求记录 `Duration` 的 transform、setup、import、tests、environment 五项；vitest 5 只打印 ≥ 0.5% 的项，setup 与 environment 没有输出。

## 验证

```bash
pnpm run lint
# 通过（Checked 2034 files，无 error/warning）

pnpm run check
# 通过（tsc / cli:check / admin / docs:check，约 54s）

pnpm exec vitest run test/scripts/test-timing.test.ts
# 17 passed

pnpm exec vitest run test/conventions/doc-links.test.ts
# 通过

# 本地三次（严格串行，测量期间没有并发重活）
pnpm exec vitest run --reporter=default --reporter=json --outputFile.json=.vitest/local-<n>.json
# 三次均 670 passed / 3686 passed, 2 skipped

# CI：verify job 在 7b17a972 上重跑三次（run 51009187365 的 attempt 1–3）
# 三次 success，artifact vitest-timing-<attempt>-<sha> 上传正常
```

未执行：

- 没有跑 `pnpm run admin:test:e2e`（CI 本来就不跑这一层，本工作包不涉及前端）。
- devlog 提交后没有重跑完整 `pnpm test`：devlog 只改 Markdown，不影响测试；完整测试已由本地三次与 CI 三次覆盖。
- artifact 保留 30 天是计划里「需要用户确认的默认」，**尚未确认**，当前按 30 天实现。

## 提交

```txt
b3f05ac2 Add test timing baseline script and CI upload
7b17a972 Fix test timing shares, root handling and CI upload
```
