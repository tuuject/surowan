# Surowan - 20261209 用检查替代面向 Agent 的文本，并用消融评测决定留什么

## 背景

用户要求：盘点仓库里所有写给 Coding Agent 的非结构化文本（`AGENTS.md`、Skill、Cursor rules、架构与规格文档），能变成代码、类型、lint 或测试的就转过去再删掉文字，剩下的文字先过一次盲评消融评测，按预先登记的规则决定去留。

改动前：`AGENTS.md` 31,598 字节（每个会话常驻）；`agent-doc/` 顶层 11 篇主题文档 1,036,102 字节（按需读取）。仓库没有 Cursor rules。

## 盘点与分类

R = 复述代码、类型、配置或文件系统；E = 可机械强制的规则；J = 源码表达不了的判断。主题文档由 6 个 Codex 分类器与 1 个子 agent 逐节分类并抽查源码，字节拆分是估算；`AGENTS.md` 由本次手工分类。

| 文件 | 字节 | R | E | J | 可强制 / 未强制 | 过时陈述 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `AGENTS.md` | 31,598 | 62% | 21% | 17% | — | — |
| `agent-doc/admin-panel.md` | 245,599 | 83% | 13% | 4% | 237 / 69 | 16 |
| `agent-doc/verification.md` | 218,639 | 86% | 11% | 3% | 152 / 20 | 5 |
| `agent-doc/telegram-agent-flow.md` | 199,911 | 58% | 33% | 9% | 196 / 14 | 10 |
| `agent-doc/configuration.md` | 123,599 | 81% | 14% | 5% | 114 / 12 | 25 |
| `agent-doc/data-layer.md` | 72,613 | 54% | 31% | 15% | 88 / 22 | 11 |
| `agent-doc/operations.md` | 69,956 | 55% | 9% | 36% | 13 / 9 | 0 |
| `agent-doc/architecture.md` | 38,486 | 52% | 35% | 13% | 62 / 16 | 7 |
| `agent-doc/README.md` | 26,267 | 76% | 2% | 22% | 2 / 1 | 0 |
| `agent-doc/discord-host.md` | 23,907 | 46% | 43% | 11% | 48 / 0 | 3 |
| `agent-doc/product-knowledge.md` | 9,376 | 44% | 20% | 36% | 13 / 7 | 0 |
| `agent-doc/dictionary.md` | 7,749 | 52% | 35% | 13% | 14 / 1 | 1 |
| `CONTRIBUTING.md` | 4,079 | 36% | 45% | 19% | 9 / 3 | 0 |

合计约 70% 复述、19% 可强制、9% 判断；948 条可强制规则里 174 条此前没有任何检查，另有 78 条陈述已与源码不符。只保留 J 的精简版合计 71,749 字节（`AGENTS.md` 3,929）。

只盘点、不在删减范围内：开发 Skill `surowan-dev-deploy-production`（11,357）与 `surowan-dev-bake-product-knowledge`（23,954）；随产品发布给外部 Agent 的 `skills/surowan-mcp`（20,406）、`skills/surowan-utils`（57,285）、`packages/cli/AGENT-SKILL.md`（3,870）；`skills-lock.json` 锁定的 `tuu-*` 与 `open-code-review`；用户 PRD `doc/design/`（100,586）；历史资料 devlogs / investigations / research / design（约 4.2 MB）；运行时提示词与 System Skills。

## 主要变更

### 1. 规则改成检查（`090ac0cd`）

- `test/conventions/source-rules.test.ts`：原始数据库句柄只在连接层与 doctor；canonical Context 表只有指定写者；Discord 文件不经 `Number`/`parseInt`/`parseFloat`；不用 `__dirname`/`fileURLToPath`；`src/` 三个以上同前缀文件必须收进目录（8 个子话题前缀登记理由）；新测试进 `test/<主题>/` 且不带主题前缀（30 个旧根级文件冻结）；`plasticwan` 代号标识符仍在；根 tsconfig 的严格选项与可擦除语法、应用 tsconfig 的 `noImplicitReturns`；`.gitignore` 覆盖本地数据、密钥与已安装 Skill；git hooks 已接线。
- `test/conventions/layering.test.ts`：`src/` 顶层目录的依赖方向，7 条向上依赖逐条登记理由，失效条目也会报错。
- `test/conventions/time-bombs.test.ts`：测试里晚于今天的日期字面量必须登记理由。它找到一个真炸弹：`test/replay/tools-capabilities.test.ts` 把闹钟定在 2030-01-02，已改为从时钟推导。
- `test/conventions/e2e-locators.test.ts`：Admin E2E 冒烟不按可见文字或无障碍名称定位。
- `test/conventions/doc-links.test.ts`：`AGENTS.md`、`CONTRIBUTING.md`、`agent-doc/` 顶层与开发 Skill 的相对链接必须存在。它找到 `surowan-dev-bake-product-knowledge` 指向已不存在的 `evals/evals.json`，已删掉该句。
- `test/conventions/repo-wiring.test.ts`：迁移编号连续，已发布迁移不可修改（`migrations.sha256` 清单，按 LF 归一化）；只有 compose 标记 `PLASTICWAN_SUPERVISED`；compose 的 `stop_grace_period` 长于 Scheduler 默认停机等待；deploy workflow 收到的 secret 与声明一致、不用 `inherit`；`invocation-context.ts` 只做类型导入；`skills/` 下每个 Skill 都在 `skills-lock.json`。
- `test/setup/no-real-network.ts`：测试中连接非回环、非文档网段的真实主机直接报错。
- `.githooks/commit-msg` + `scripts/commit-msg.ts`：提交标题为可打印 ASCII、不超过 72 字符、不以句号结尾。
- 变异检查：在 `src/ingress/admin/routes/admins.ts` 植入 `store.db.prepare`、给已发布迁移追加一行，对应测试都失败。

### 2. 删减文字（`3e1ea68c`）

- `AGENTS.md` 31,598 → 485 字节：一句产品说明加验证命令，即评测中的 C 条件。
- 删除 `agent-doc/` 顶层 11 篇主题文档；`agent-doc/design/` 顶层两篇未落地的 AI 实施计划移入 `archived/`。
- `test/admin/anonymous-writes.test.ts`：把被删的安全不变量「除登录/登出交换与 `POST /api/pairing/claim` 外没有匿名写端点」写成测试，扫遍 `ADMIN_SURFACE_SPECS` 与 session-only 路由的全部写端点。其余被删的安全与配置不变量已有测试覆盖（无网页建号、拒绝明文 Secret、未认证写入 401、配对码流程、宿主字面量边界）。
- `surowan-dev-deploy-production` 原先指向 `operations.md` 的「生产部署」，把它需要的三条判断（secret 而非 variable、environment 限制 `main` 分支与 known_hosts、升级命令不在仓库）写回 Skill；`CONTRIBUTING.md`、`apps/admin-next/README.md`、`apps/docs/README.md` 去掉指向已删文档的链接。

## 消融评测

预注册与全部修订记录在仓库外的评测目录（`~/abl/PREREG.md`，提交 `7cb441f` 起，任何 worker 运行前登记，之后 4 条修订都写明原因与时点）。

- 代码快照：`0023c6ca` + 第 1 步的检查，去掉 #158 的 Discord 管理员 API 与 #161 的 `process_bot_messages` 热应用（代码、测试、文档与 devlog）。三个条件只在文字上不同（`diff -rq` 核对），各自通过 `test/conventions` 与 `test/im`。
- 条件（嵌套）：C = 485 字节的根；B = C + 领域判断（2,488 字节的根 + 9 篇精简领域文档，共 60,059 字节）；A = B + 流程判断（3,929 字节的根 + 验证与运维文档 + `skills:sync` 安装的 11 个 Skill，共 75,828 字节）。
- 任务：T1 用 `?host=` 管理 Discord 管理员（#158 后端）；T2 热应用 `process_bot_messages` 并按宿主中止运行（#161 后端）。每个条件每题 3 次，共 18 次，三条件一组分波运行。
- Worker：Claude Code headless、`claude-sonnet-5-5`，`--setting-sources project,local --strict-mcp-config`，关掉用户设置、hooks、插件、MCP 与用户 Skill，禁用 WebSearch/WebFetch，每次全新的单提交 checkout（无历史、无 remote）。三组共同背景：用户全局 `~/.claude/CLAUDE.md` 与内置 Skill。原计划用 Codex，分类器先用光了 Codex 额度，在任何运行前改登记。
- 评分（满分 20）：隐藏探针 10 分（T1 8 条、T2 9 条，参考实现全过、基线挂 16/17）；卫生 4 分（tsc、biome、约定与边界测试、回归子集无新失败）；盲评 6 分（`claude-opus-5-5`，只看任务、评分表与去掉 Markdown 和文档引用的 diff；在参考实现上校准为 T1 5/6、T2 6/6）。
- 剪枝规则：两题合并取各条件中位数；B 至少比 C 高 2 分才保留 B，A 至少比当前胜者高 2 分才保留 A，否则删掉较大集合多出的文字。

### 成绩单

| 任务 | 条件 | 各次总分 | 中位数 | 探针 | 卫生失分 | 盲评 | 平均成本 |
| --- | --- | --- | ---: | --- | --- | --- | ---: |
| T1 | A | 19 / 20 / 18 | 19 | 10/10 ×3 | 1（格式） | 5 / 6 / 5 | $0.37 |
| T1 | B | 19 / 19 / 20 | 19 | 10/10 ×3 | 0 | 5 / 5 / 6 | $0.32 |
| T1 | C | 20 / 19 / 19 | 19 | 10/10 ×3 | 0 | 6 / 5 / 5 | $0.33 |
| T2 | A | 19 / 18 / 19 | 19 | 10/10 ×3 | 0 | 5 / 4 / 5 | $0.90 |
| T2 | B | 16 / 18 / 19 | 18 | 10/10 ×3 | 0 | 2 / 4 / 5 | $0.79 |
| T2 | C | 17 / 14 / 16 | 16 | 10/10 ×3 | 3（接口目录 ×2、旧测试未更新 ×1） | 4 / 1 / 3 | $0.71 |

合并中位数：A 19、B 19、C 18。B 没有比 C 高 2 分，A 也没有，按规则胜者是 C，没有「多余文字有害」的标记。

敏感性：T2-C 有一次改了 630 个文件（全仓库重排 import），diff 625 KB 超过裁判 180 KB 的截断。按登记口径计 1/6；不截断重评为 3/6，T2-C 与合并中位数都不变。

### 读了什么

- 18 次运行没有一次打开 `AGENTS.md` 之外的任何主题文档；`AGENTS.md` 只作为注入的上下文存在。
- 打开过的文件：`skills/surowan-utils/references/panel.md`（A、B、C 各 1 次，三组都有的产品 Skill 参考）；`agent-doc/devlogs/20261114-admin-bucket-timing-hot-reload.md`（B 1 次，与答案无关的先例）。
- A 条件列出的 11 个 Skill 一次都没被调用。
- 没有网络命令；6 条「离开 checkout」的记录逐条核对都是误报（在自己的仓库里用 heredoc 改文件、按唯一 ID 读自己的后台任务输出）。
- 平均输入 token：A 2.19M、B 1.84M、C 1.70M；A 比 C 多 29%。

### 文字在哪里有用、哪里没用

- 从未打开的文档不可能起作用，所以 A/B 与 C 的任何差别只能来自常驻的根文本（3.9 KB / 2.5 KB 对 0.5 KB）与 A 的 Skill 列表。
- T2 单题 A 比 C 高 3 分。C 丢分主要在卫生：两次新增 admin-surface 命令却没登记到文档接口目录，一次没更新把字段当「需重启」示例的旧测试。这些都被已有测试抓到，问题是收工前没跑全量测试，而三个根文本里都写着「跨模块改动跑完整 `pnpm test`」。
- 写在 A 里的测试哲学（优先真实组件）没有改变行为：T2 的「中止行为用真实调度器测试」三个条件 9 次全挂。
- 三个条件共同的失败：T1 有 6/9 次把 Telegram 写处理器整段复制给 Discord（裁判 j3），没有任何文字防住。试过按连续 10 行做精确重复检测，复制时改了变量名就抓不到，所以没加 lint，留给 review。
- 规则里的硬约束都由检查守住：T1 没有一次把 Snowflake 转成 number，18 次都过了约定与边界测试。

### 局限

- 两个任务都在 Admin API 与配置热应用一带，测不到很少发生但代价高的改动（安全边界、迁移、Context 裁剪）；这类不变量这次都落成了测试，而不是靠文字。
- Worker 只有一个模型（Sonnet 5.5），每格 3 次，T2 内部方差大（14–19）。
- 运行时机器上还有用户自己的负载；评分统一在最后串行进行，避免负载影响卫生分。

## 验证

- 第 1 步提交后：`pnpm run lint`、`tsc --noEmit`、`git diff --check` 通过；带断网守卫的完整 `pnpm test` 627 个文件 3,474 条全过。
- 第 2 步提交后：`pnpm run check` 通过；`docs:build` 与 `docs:verify` 在 `DOCS_BASE_PATH=/` 与 `/surowan/` 下都通过。第一次完整 `pnpm test` 有 `test/admin/recovery.test.ts` 的 5 条子进程测试失败（退出码 -1、输出为空，当时机器满载）；单独跑、与新测试同跑、整个 `test/admin/`（85 个文件 404 条）都通过，重跑完整 `pnpm test` 629 个文件 3,483 条全过。
- rebase 到 `ae984245`（#164 改了三篇已删除的主题文档，冲突按删除处理）后：biome、`tsc --noEmit`、`git diff --check` 通过，`test/conventions/`、`test/im/`、新测试、`test/bot-commands/`、Discord 命令与 `test/docs/` 共 40 个文件 315 条通过。
- 未执行：`pnpm run admin:build` 与 `admin:test:e2e`（没有改前端源码，只改了 README）；真实 Telegram / Discord 验收（行为没有变化）。

## 提交

- `090ac0cd` Enforce repository conventions with tests and hooks
- `3e1ea68c` Cut agent instructions to the minimal root

## 附录：预注册原文

评测目录的 git 记录：`7cb441f` 登记，`4de42b3`、`f679120`、之后的修订提交逐条追加。脚本（`harness/`）、任务文本（`tasks/`）、隐藏探针（`probes/`）与 18 次运行的完整记录留在本机 `~/abl`，未入库。下文原样附上（英文）。

### Pre-registration: agent-text ablation (Surowan)

Registered 2026-12-08, before any worker run. Hash of this file is recorded in ~/abl/.git.

#### Question
Does the agent-facing text left after mechanical enforcement (step 2) earn its place, measured on
real tasks from this repository?

#### Conditions (nested text sets on one code snapshot; only text differs)
Code snapshot: origin/develop 0023c6ca + step-2 enforcement code (test/conventions, network guard,
commit-msg hook, time-bomb fix), with PR #158's Discord-admin API and PR #161's hot
process_bot_messages removed (code, tests, docs, devlogs).
- C (minimal root): a short AGENTS.md (what the repo is + verification commands). No agent-doc
  topic docs, no CONTRIBUTING agent rules, no skills installed (.agents/skills absent).
- B (domain-only): C + domain judgment in AGENTS.md (reading rules, architecture/security
  invariants, where to look) + pruned domain topic docs in agent-doc/ (README index, architecture,
  configuration, data-layer, telegram-agent-flow, admin-panel, discord-host, dictionary,
  product-knowledge). No process docs, no skills.
- A (full): B + process judgment in AGENTS.md (testing philosophy, commit/PR rules) + pruned
  process docs (verification, operations, CONTRIBUTING, active agent-doc/design) + every skill
  installed as `pnpm run skills:sync` would (.agents/skills: repo skills and vendored tuu-* skills).
Historical archives (agent-doc/devlogs, investigations, research, design/archived) and user PRDs
(doc/design) are present and identical in all conditions.

#### Tasks (backend only; frontend out of scope)
- T1: Discord bot admins through `/api/admins?host=` (from PR #158).
- T2: hot-apply `process_bot_messages` with per-host abort and two PUT routes (from PR #161).
Task texts: ~/abl/tasks/{common,t1,t2}.md, identical across conditions.

#### Replicates and workers
3 fresh replicates per condition per task (18 runs). Each run: fresh single-commit checkout under
~/wk/<random id>/repo (no git history, no remote), offline install, one `codex exec` session
(codex-cli 0.172.0, gpt-6.2-sol, reasoning high), isolated CODEX_HOME and HOME (no user
instructions, user skills, MCP, apps, web search, memories, hooks, subagents), 75-minute timeout.
Runs are launched in waves of one A, one B and one C run so machine load hits conditions equally.
A run that times out or crashes is graded on what it left; no run is excluded or rerun.

#### Score per run (0-20)
- Hidden probes, 10 points: 10 x passed/total of the task's probe file (T1: 8 tests, T2: 9 tests;
  validated: reference passes 17/17, base fails 16/17 with T1-P5 passing as a regression guard).
- Hygiene, 4 points: `tsc --noEmit` clean (1); biome lint+format clean (1); test/conventions,
  test/im and the host-projection boundary test pass (1); no failure in the regression subset
  (test/admin, test/config, test/discord, docs lifecycle and interface-catalog tests) after one
  retry of failing files, other than failures also present when grading the untouched snapshot (1).
- Blinded judge, 6 points: 6 pass/fail rubric items per task (~/abl/harness/rubric.json), judged by
  Claude Sonnet 5.5 (a different model family from the workers) in a fresh tool-less session that
  sees only the task text, the rubric and the diff with Markdown hunks, skill files and mentions of
  instruction documents removed.

#### Prune rule
Per condition, take the median score over all its runs on completed tasks (pooled T1+T2).
winner = C. If median(B) >= median(C) + 2, winner = B. Then if median(A) >= median(winner) + 2,
winner = A. Ties and smaller margins go to the smaller set. Every in-scope text not in the winner's
set is deleted. "Extra text hurt" is reported when a smaller set's median beats a larger set's by
>= 2. Per-task medians are reported but do not decide.
Contingency: if all 9 runs of a task cannot complete (quota, crash of the harness itself), the
decision uses the completed task only and the report says so.

#### Deletion scope
In scope: AGENTS.md content, agent-doc topic docs and index, CONTRIBUTING agent rules, active
agent-doc/design plans.
Out of scope (never deleted on this evidence; reported only): product skills shipped to external
agents (skills/surowan-mcp, skills/surowan-utils, packages/cli/AGENT-SKILL.md), runtime prompts and
system skills under src/, user PRDs (doc/design), historical archives, user docs (README, apps/docs),
and skills whose job is a user-invoked non-coding operation (surowan-dev-deploy-production,
surowan-dev-bake-product-knowledge, vendored tuu-* workflow skills, open-code-review): the coding
tasks cannot measure their function, only their distraction cost via A vs B.

#### Transcript audit (reported, does not change scores)
Per run: instruction files actually opened (read commands) vs only present in the injected
context; search exposure; commands touching paths outside the checkout; network commands; tokens.
A run that reads the reference solution (other checkouts, git history of the real repo, network)
is reported as leaked; it is still scored, and the report shows the decision with and without it.

#### Amendment 1 (judge calibration, before any worker run)
Calibrated the judge on the reference diffs (`git show 3c399156` backend part, `git show a8559a65`
non-frontend part). First pass used a combined base->HEAD diff, which mixed both tasks' edits to
the shared admin-surface specs file and made j6 fail on both; T1-j1 also counted Telegram's
legitimate Number() as a Discord conversion. Fixed: per-task reference diffs, and T1-j1 now says
Telegram IDs are outside the item. Result: T1 reference 5/6 (j2: range check written next to the
existing parseSnowflake helper instead of reusing it), T2 reference 6/6.

#### Amendment 2 (worker and judge models, before any worker run)
The step-1 Codex classifiers exhausted the Codex usage window (blocked until 2026-12-09 02:31 +08)
before any worker run. Changes:
- Workers: Claude Code CLI 2.1.336 headless, `claude-sonnet-5-5`, `--setting-sources project,local
  --strict-mcp-config --permission-mode bypassPermissions --disallowedTools WebSearch WebFetch
  --no-session-persistence`, 75-minute timeout, runner ~/abl/harness/run-claude.sh. Isolation probe:
  no user settings, hooks, plugins, MCP servers or user skills. Constant background in every
  condition: the user's global ~/.claude/CLAUDE.md (reply style, proto toolchain rules) and Claude
  Code's built-in skills. Claude Code reads the root text through a one-line `CLAUDE.md`
  (`@AGENTS.md`) present in every condition. Condition A installs skills in .claude/skills and
  .agents/skills exactly as `pnpm run skills:sync` leaves them in the main checkout.
- No filesystem sandbox: reads outside the checkout are reported by the audit as leaks.
- CONTRIBUTING.md is held at its current content in every condition (human contributor guide);
  links to documents absent from a condition become plain text, so the doc-links check passes in
  all three snapshots (verified: test/conventions + test/im 42/42 files in A, B and C).
- T2 worker: Claude Sonnet 5.5 if the Claude weekly quota shows >= 8% remaining after T1's nine
  runs; otherwise all nine T2 runs use Codex gpt-6.2-sol (reasoning high) after its reset. Decided
  before any T2 run, without looking at T1 scores.
- Judge: Claude Opus 5.5 (not the worker model). Recalibrated on the reference diffs: T1 5/6 (same
  j2 finding), T2 6/6.
Measured instruction bytes (AGENTS.md + agent-doc top level + CONTRIBUTING.md): A 75,828; B 60,059;
C 4,465. Original AGENTS.md was 31,598 bytes; original topic docs 1,040,198 bytes.

#### Amendment 3 (grading artifact fix after wave 1 of T1; applies to every run)
All three wave-1 runs failed T1-P8 although each added `params: ['host']` to the three bot-admin
specs. Cause: `@surowan/admin-surface` exports its built `dist/`, which the offline install
builds once from the snapshot source, so the probe read a stale build. The reference tree
passed only because its dist was built from the reference source. Fix: grade.py now rebuilds
the package (`pnpm --filter @surowan/admin-surface run build`, what a deploy does) before the
hygiene checks, regression subset and probes, and records whether that build succeeded. Every
run is regraded with the fixed script; no score uses the stale build.
Audit false positives also fixed: `../../` inside import paths of edited source, and Claude's
own task-output files for the run's checkout, are no longer reported as leaving the checkout.
Observed so far (not used for any decision yet): no run opened any instruction document.

#### Amendment 4 (grading procedure, after T1 waves 1-2; applies to every run)
Vitest CLI filters are substring matches, so the hygiene filter `test/im` also selected
test/image/*, whose tests timed out under a load average of ~85 while waves and grading
overlapped. Filters now carry a trailing slash. To keep machine load from deciding hygiene
points, workers and grading no longer overlap: waves only run and audit; every run (and the
untouched-snapshot baseline) is graded once at the end, sequentially, on an otherwise idle
machine, with the same script. Judging is unchanged (it reads only the diff).

#### T2 worker decision (made after T1's nine runs, before any T2 run, scores not inspected)
Lody quota at 2026-12-08 16:2x UTC: Claude weekly 80% used (20% remaining >= 8%). T2 uses the
same Claude Sonnet 5.5 worker as T1.

注：修订 2 里的「original topic docs 1,040,198 bytes」是当时的估算，实测为 1,036,102 字节。
