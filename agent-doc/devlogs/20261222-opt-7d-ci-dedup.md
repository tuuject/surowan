# Surowan - 20261222 OPT-7d CI 去重与 main 跳过复跑

## 背景

`agent-doc/design/20261222 第一性原理优化实施计划.md` 的 OPT-7d。计划列了四项：

1. `image-smoke` 从 `docs.yml` 移进 `docker.yml`，只在 `pull_request` 时运行；
2. `docs.yml` 每路只保留 install、`docs:build`、`docs:verify`、artifact，删掉 `check`、`lint` 和逐个列出的 `test/docs/*.test.ts`，并加 `paths` 过滤；
3. `main` 上的 `verify` 先查询：同一个 SHA 在 `develop` 的 push 上七天内已有成功的 `docker.yml` run 且其中 `verify` 成功，就跳过后面的步骤，job 仍成功，`build` 的 `needs` 不变；API 报错、查不到、超过 7 天一律照常运行；job 需要 `actions: read`；
4. 分片（`--shard`）只在 OPT-7c 之后 PR 上的墙钟仍超过 10 分钟时才做。

约束：这是门控合并与生产部署的 CI，「不能让任何原本被检查的东西变成没人检查」，后者比省时间重要。`develop` 和 `main` 都没有 branch protection，仓库也没有 ruleset（计划写作时未核实，本工作包开工前用 `gh api` 查过，两个分支都是 404、rulesets 为 `[]`）。

OPT-7a/7b/7c 已合入。本工作包基于 `origin/develop` 的 `efc8ffda`，六个提交，改动 6 个文件（+629/−89）。

## 改动前后的事件与 job

按实际的 workflow 文件写；`docs.yml` 的两路 matrix 记作 `verify`×2。

| 事件 | 改动前（`efc8ffda`） | 改动后（HEAD） |
| --- | --- | --- |
| PR | Docker `verify`；Documentation `verify`×2、`image-smoke` | Docker `verify`、`image-smoke`；Documentation `verify`×2（**`paths` 过滤**） |
| develop push | Docker `verify`、`docker-check`；Documentation `verify`×2、`image-smoke` | Docker `verify`、`docker-check`；Documentation `verify`×2（**不过滤**） |
| main push | Docker `verify`→`build`→`deploy`/`prune-next`；Documentation `verify`×2、`image-smoke`；npm `publish`、`build-server`、`publish-server` | Docker `verify`（**可跳过**）→`build`→`deploy`/`prune-next`；Documentation `verify`×2（**不过滤**）；npm 同上 |

tag push 前后都是 Docker `verify`、`build` 与 npm，Documentation 不触发（`docs.yml` 的 `push.branches` 只有 `main`/`develop`）；改动后 tag 上的 `verify` 一定真跑，不参与跳过。

## 主要变更

### 1. `scripts/ci/skip-verify.ts`：判定与查询

新增 239 行，导出纯判定 `decideSkip`（`scripts/ci/skip-verify.ts:91`）与唯一访问 GitHub 的 `lookupVerifiedRun`（`:173`），CLI 入口是 `run`（`:200`）。

`decideSkip` 逐条检查：

- `input.error` 已设置（查询失败）→ 不跳过；
- `isMainPush`：`GITHUB_EVENT_NAME === 'push'` 且 `GITHUB_REF === 'refs/heads/main'`，否则不跳过；
- `sha` 必须是完整 40 位十六进制；
- 按 `created_at` 从新到旧遍历 run，每条都要求：`head_sha` 全等、`event === 'push'`、`head_branch === 'develop'`、`status === 'completed'` 且 `conclusion === 'success'`、`run_attempt` 是 ≥1 的整数、`created_at` 在窗口内、该 run 的 jobs 里有名为 `verify` 且 `conclusion === 'success'` 的 job。

默认窗口 `MAX_VERIFICATION_AGE_DAYS = 7`（`:30`），从 run 的 `created_at` 算起。`run_attempt` 不是正整数的 run 直接跳过，因为 jobs 无法锁定到某一次 attempt。

查询用两个 API：

- `GET /repos/{repo}/actions/workflows/docker.yml/runs?head_sha=<sha>&branch=develop&event=push&status=success&per_page=100`
- `GET /repos/{repo}/actions/runs/{id}/attempts/{run_attempt}/jobs?per_page=100`

第二个 URL 带 attempt（`:186`）：run id 在重跑后不变，默认的 jobs 接口返回最新 attempt，两次请求之间有人重跑就会取到另一个 attempt 的 `verify`。

每次 `gh api` 调用带 `timeout: min(15s, 剩余预算)`（`:156`），整个查询有 45 秒总预算（`API_TIMEOUT_MS = 15_000`、`LOOKUP_BUDGET_MS = 45_000`，`:33`/`:35`）。超时或超预算抛出的错误被 `run()` 接住，写成 `skip=false` 并正常退出，不向 workflow 抛错。

`run()` 在任何失败下都返回 `skip=false`：查询抛错、`GITHUB_REPOSITORY` 缺失、SHA 不是完整 40 位。日志固定一行 `[skip-verify] …`，跳过时带 run id、`created_at` 和 run 链接。

`test/scripts/skip-verify.test.ts` 23 个测试覆盖 `decideSkip` 的每一种「不该跳过」：PR run、别的 SHA、别的分支、cancelled/failure/timed_out/skipped、未完成、超窗、窗口边界（正好 7 天跳、多 1ms 不跳）、自定义窗口、`verify` 被 skipped、只有别的 job 成功、无 jobs、`run_attempt` 为 0、非 main、tag、短 SHA、查询报错、新 run 不合格时取旧 run、取最新合格 run；以及 `run()` 的输出写入、非 main 只打 would-skip、查询抛错不抛、缺 `GITHUB_REPOSITORY`。

### 2. `docker.yml`：verify job 的步骤与权限

`verify` job（`.github/workflows/docker.yml:30`）加了 job 级 `permissions: {contents: read, actions: read}`（`:33`）。job 级权限会替换 workflow 级，所以 `contents: read` 要一起写；其余 job 不受影响。

步骤顺序（改动后）：

1. checkout；
2. Setup pnpm；
3. Setup Node（查询在它之后，用固定版本 Node 跑 `.ts`，不依赖 runner 镜像默认版本）；
4. `Check whether develop already verified this commit`（`id: lookup`，`continue-on-error: true`，`:52`）；
5. `Surface a broken lookup`（`if: steps.lookup.outcome != 'success'`，`:66`）：PR 上 `exit 1` 让 job 失败，其他事件打 `::warning::` 后继续；
6. `Decide whether to skip verify`（`id: decision`，`:81`）：只有 `steps.lookup.outcome == 'success'` 且 `steps.lookup.outputs.skip == 'true'` 才输出 `skip=true`；
7. Install dependencies、Lint、TypeScript check、Tests、Build admin panel，各自 `if: steps.decision.outputs.skip != 'true'`；
8. `Upload test timings`：`if: always() && steps.decision.outputs.skip != 'true'`（`:123`），保留「测试失败也上传」，跳过时不跑。

`continue-on-error` 是必要的：runner 仍会处理崩溃前写进 `$GITHUB_OUTPUT` 的内容，若只看 `outputs.skip`，一次「写了 `skip=true` 然后崩了」会让验证被跳过。汇总步骤同时要求 `outcome == 'success'` 才认输出。

### 3. `docs.yml`：瘦身与 `paths`

`verify` job 删掉了 `pnpm run check`、`pnpm run lint` 和 11 个 `pnpm test test/docs/<file>.test.ts`，只留 install、`docs:build`（`:62`）、`docs:verify`（`:63`）、artifact，并保留原有的 `Ensure generated files stay ignored`（`:66`）——它是唯一没有别处覆盖的检查。删掉的 `check`/`lint` 由 `docker.yml` 的 `verify` 覆盖；11 个单文件测试由同一个 `pnpm test` 全量覆盖（`test/docs/` 下共 17 个文件，计划写作时列了 11 个）。

`pull_request` 的 `paths`（`.github/workflows/docs.yml:11`）：

```yaml
      - '.gitignore'
      - 'apps/admin-next/docs-screenshots/**'
      - 'apps/docs/**'
      - 'docker-compose.yml'
      - 'package.json'
      - 'packages/**'
      - 'patches/**'
      - 'pnpm-lock.yaml'
      - 'pnpm-workspace.yaml'
      - 'scripts/docs/**'
      - 'src/**'
      - '.github/workflows/docs.yml'
```

`push` 只有 `branches: [main, develop]`，不带 `paths`。理由写在 workflow 注释里：PR 上过滤是省 reviewer 等待；GitHub 对 `paths` 只看一次变更的前 300 个文件，很大的 PR 可能把文档输入挤到 300 之后，两路构建都被跳过且没有提示；push 不过滤，所以漏掉的 PR 一合并就立刻被抓到，而 develop 上的那次没有人在等。`workflow_dispatch` 也忽略 `paths`。

### 4. `image-smoke` 移入 Docker

`image-smoke` 从 `docs.yml` 原样搬进 `docker.yml`（`.github/workflows/docker.yml:145`），只加了一行 `if: github.event_name == 'pull_request'`，job 内容逐字未改。`docker-check` 上方原来「Pull requests already build the image in docs.yml's image-smoke job」的注释改成指向现在的 `image-smoke`。

### 5. 部署 skill 与 skills-lock

`skills/surowan-dev-deploy-production/SKILL.md` 同步了三处：`verify` 可能是「跳过但 job 成功」；`image-smoke` 现在在 Docker workflow、只在 `pull_request` 上跑、main 上没有这个 job；Documentation 每次 push 都跑、只有 PR 按路径过滤。`verify` 的失败处理一行改成「`verify` 里的步骤显示 skipped 不是失败：job 结论是 success」。

改 skill 的流程：`skills/` 是 canonical 源，`.agents/skills/` 与 `.claude/skills/` 是 `.gitignore` 的生成副本；改完跑 `pnpm run skills:sync`（`skills add ./skills -y -a universal claude-code && skills sync -y --agent claude-code --include .`），它重算 `skills-lock.json` 的 `computedHash`。本工作包只提交了 `surowan-dev-deploy-production` 那条：

```txt
"computedHash": "ef1219526817ba4400255f34e64b7ac2fba1848693321600f467e5851e7f96df"
```

工作区里 `skills-lock.json` 另外两条 `surowan-dev-bake-product-knowledge{,-zh}` 的哈希是装依赖后既有的 dirty，未提交。

## 与计划的差异

- **`paths` 清单比计划多。** 计划列的是 `apps/docs/**`、`scripts/docs/**`、`packages/admin-surface/**`、`src/**`、`pnpm-lock.yaml`；实际按 `docs:build`/`docs:verify` 的真实 import 图补到上表 12 项：`packages/admin-surface/**` 换成 `packages/**`（`src/` 的 import 图同时到达 `@surowan/admin-surface` 和 `@surowan/image-service`），另加 `.gitignore`、`apps/admin-next/docs-screenshots/**`（`verify.ts` import `DOCS_SCENARIOS`）、`docker-compose.yml`（`exampleSource()` 读根目录这份）、`package.json`、`patches/**`（`@rspress/core` 的 patch）、`pnpm-workspace.yaml`、`.github/workflows/docs.yml`。
- **`paths` 只加在 `pull_request`。** 计划的结果图里 develop 的 docs 没有「按路径触发」这个限定，本工作包据此让 push 不过滤。
- **`docs.yml` 保留了 `Ensure generated files stay ignored`。** 计划说每路只保留四样；这一步检查的是 `.gitignore` 是否盖住 `docs:build` 生成的文件，没有别处覆盖，删掉就是漏检。
- **验收「每个 PR 少 2 次完整 install 和 check」只做到一半。** `docs:build` 必须自己 `pnpm install`，两路 matrix 的 install 去不掉。实际省的是每 PR 2×`check`、2×`lint`、22 次单文件 `pnpm test`。
- **计划行号对不上。** 计划写 `build` 的 `needs: verify` 在 `docker.yml:83`；`efc8ffda` 上 `build` 在 105 行、`needs: verify` 在 108 行。`docs.yml:15-56`、`docs.yml:67`、`SKILL.md:14` 对得上。
- **计划说 `docs.yml` 列了 11 个 test**，实际确实列了 11 个，但 `test/docs/` 下有 17 个测试文件；未列的 6 个本来就一直只由 `docker.yml` 的全量测试覆盖。

## 没做的事

- **分片没做。** 计划的前置条件是「OPT-7c 之后 PR 上的墙钟仍超过 10 分钟」。7c 之后 PR 上 `verify` job 的墙钟：703、706、800 秒（#203，run 51044779141 的 attempt 1–3）、496 秒（#203，run 51054852865）、634 秒（#204，run 51068576222）。数据跨在 600 秒上下，没有做分片。
- **七天窗口是计划里的未确认默认值**，实现从 run 的 `created_at` 算起；计划只说「该 run 在 7 天内」，没指定用哪个时间戳。
- **`image-smoke` 没有加 job timeout。** 计划没要求；这个 job 是原样搬过来的，本次没有顺手改。
- **没有加 workflow YAML 的约定测试。** 仓库里没有声明 YAML 解析依赖（`yaml` 只是 vite 的 optional peer，root 无法 `require.resolve`），按「没有现成依赖就不新增」处理；6 个 workflow 用 `python3 -c "import yaml; yaml.safe_load(...)"` 逐个解析验证。

## 验证

### 本地

```bash
pnpm run lint
# biome lint Checked 2041 files、format Checked 2038 files，无 fixes

pnpm run check
# tsc / cli:check / admin check / docs:check 全 exit 0

pnpm test
# Test Files 674 passed (674)；Tests 3727 passed | 2 skipped (3729)；Duration 155.72s

pnpm exec vitest run test/scripts/skip-verify.test.ts
# 23 passed

pnpm exec vitest run test/scripts/skip-verify.test.ts test/conventions/
# Test Files 10 passed (10)；Tests 59 passed (59)

# 两种 base 各一次（按 docs.yml 的 DOCS_SITE_ORIGIN / DOCS_BASE_PATH）
DOCS_SITE_ORIGIN=https://docs.example.com DOCS_BASE_PATH=/ pnpm run docs:build && ... docs:verify
# Verified 154 HTML/Markdown pages … 556 HTTP resources … (base /)
DOCS_SITE_ORIGIN=https://docs.example.com DOCS_BASE_PATH=/surowan/ pnpm run docs:build && ... docs:verify
# Verified 154 HTML/Markdown pages … 556 HTTP resources … (base /surowan/)
# 构建后 git status 无预期外的生成文件
```

跳过脚本用真实数据在本地跑：

```bash
GITHUB_SHA=efc8ffda7fce12603d87b74656966734f39031ba GITHUB_REPOSITORY=tuuject/surowan \
  GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main node scripts/ci/skip-verify.ts
# [skip-verify] skip=true: docker.yml run 51056843627 attempt 1 verified efc8ffda… on develop at 2026-12-22T12:25:09Z
#   (https://github.com/tuuject/surowan/actions/runs/51056843627)

GITHUB_SHA=4efc996567e468b1f722f7b25341752e8dae0935 …   # 只有 PR run
# [skip-verify] skip=false: no successful develop push run …

GITHUB_SHA=2222222222222222222222222222222222222222 …   # 不存在的 SHA
# [skip-verify] skip=false: no successful develop push run …

# tag push：日志会打 would skip=true，输出仍是 skip=false
GITHUB_SHA=efc8ffda… GITHUB_REF=refs/tags/v1.2.3 …
# [skip-verify] not main, would skip=true: …
# 输出 skip=false，run_id 为空

# 超时模拟：PATH 里放一个 sleep 60 的假 gh
# 15.14s 后 [skip-verify] skip=false: lookup failed, running verify: spawnSync gh ETIMEDOUT，exit 0
```

### Actions：PR #204，head `da0483d8`

- Docker workflow run `51068576222` 成功，Documentation workflow run `51068576207` 成功，都是 `pull_request`、attempt 1。
- `verify` 634 秒（13:23:50→13:34:24）通过；`image-smoke` 102 秒（13:23:52→13:25:34）通过，位于 Docker workflow；`docker-check`、`build`、`deploy`、`prune-next` 跳过。
- Documentation：`verify (root, /)` 53 秒、`verify (subpath, /surowan/)` 41 秒，均通过。
- `verify` 的步骤结果：`Check whether develop already verified this commit` 成功，`Surface a broken lookup` 跳过，`Decide whether to skip verify` 成功，Install dependencies、Lint、TypeScript check、Tests、Upload test timings、Build admin panel 成功。
- 查询步骤日志原文：

```txt
[skip-verify] not main, would skip=false: no successful develop push run of a0fff7122ecaa583460158f7131afc2848a4c10c with a passing verify job in the last 7 days
```

这里的 SHA 是 PR 的合并提交 `a0fff712…`，不是 head `da0483d8`；PR 事件上查询照常执行，只是结果不生效。

## 未能验证

- main 上真正跳过 `verify` 的路径要到下一次发布才会执行；本地只能用真实 SHA 跑脚本，无法触发 Actions 的 `if` 与 `$GITHUB_OUTPUT` 语义。
- `Surface a broken lookup` 在 PR 上让 job 失败、在其他事件上发 warning，只在真实 Actions 里走得到；本地只推了 YAML 逻辑。
- `paths` 让不碰文档输入的 PR 不触发 Documentation，这一点在 #204 上观察不到：PR 的过滤看的是整个 PR 的 diff，而 #204 自己改了 `.github/workflows/docs.yml`，所以每次 push 都触发（只加 devlog 的那次 push 也跑了 Documentation，run 51072080558）。要等下一个不碰清单内路径的 PR。
- `paths` 的 300 文件边界没有实测。

## 提交

```txt
b8c6567a Decide when develop already verified a commit
2180a5b0 Dedup the docs workflow and skip verified main runs
9b4edf08 Document the skipped verify in the deploy skill
037fa1ba Pin the skip lookup to one attempt and a clock
4df78cfe Filter docs on pull requests only and gate the skip lookup
da0483d8 Describe the current docs and skip behavior in the deploy skill
```
