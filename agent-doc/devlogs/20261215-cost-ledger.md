# Surowan - 20261215 永久支出账本与面板「费用」页

## 背景

在此之前，花了多少钱只能从审计行里算：`model_calls.cost`（每次模型调用）和 `bucket_decisions.cost`（入场闸门请求）。两者都会被保留清理删掉：`model_calls` 随 Invocation 级联删除，`bucket_decisions` 随 Bucket 删除，`retention.online_days` 建议值 30 天。`daily_usage` 只记 token，也按同一窗口清。所以超过窗口的支出查不到，面板上也没有地方看支出。

需求：

- 费用明细要永久详细保存，不跟 invocation 一起清理；
- admin panel 加一个页面看支出明细，关联的 invocation 照原策略清理，清理后详情链接禁用；
- 提供 24 小时、7 天、14 天、30 天的消费变化图表；
- 历史数据不补，接受旧支出没有记录。

还有两类真实支出原来就不在任何成本列里：

- Invocation 重放：`src/orchestration/replay/run.ts` 只在内存里累加 `usage.cost`，不写审计行；
- 生图：`image_generation_attempts.usage` 是 OpenRouter 返回的 usage JSON，里面带 `cost`，但没有任何汇总读它。

这次把这两类也记进账本。

## 主要变更

### 1. `cost_entries` 表（migration 075）

`src/store/migrations/075_cost_ledger.sql` 和 `src/store/schema/cost.ts` 新建 STRICT 表，主键 AUTOINCREMENT，行永不删除，所以不引用任何别的表：

- `source` / `source_ref` / `source_created_at`：被计费的记录。`source` 取 `model_call`、`decision`、`replay`、`image_attempt` 之一；`source_ref` 是记录 id 的文本形式，重放用 replay id，生图用 attempt 的 UUID。
- 唯一键是 `(source, source_ref, source_created_at)`。SQLite 会把被清掉的整数 id 分给新行，只靠 id 区分不了，创建时间可以。
- `invocation_id` + `invocation_created_at`：读取时只有同 id、同创建时间的 Invocation 还在，链接才算可用。
- `image_generation_id`：生图记录的链接。
- `chat_*` 列：入账时 Chat 的快照（host、host chat id、类型、标题、username、topic）。Chat 之后改名或被删，账本不变。
- `cost REAL NOT NULL CHECK (cost > 0)`：只记正的费用。

`role` 不设 CHECK。`model_calls.role` 每加一种都要重建表（034、070 都这么做过），账本没必要跟着一起重建。

### 2. 写入方式：显式调用，不用触发器

最初想用 `model_calls` / `bucket_decisions` 上的 AFTER UPDATE 触发器，这样所有写入方自动覆盖。用 better-sqlite3（SQLite 3.53.4）实测后放弃了：

- 触发器体里只要 join 了 `invocations` / `conversations` / `chats`，以后任何「建新表、拷数据、DROP 旧表、RENAME」形式的迁移，都会在 RENAME 时报 `error in trigger …: no such table`；
- 重建 `model_calls` 本身会把它身上的触发器一起删掉，而且没有任何提示。

所以改成 `src/store/cost-ledger.ts` 里的四个写入函数，由各个写成本的地方在同一个事务里调用：

```ts
/** Copies the charge of one settled `model_calls` row; the Chat comes from its invocation, if any. */
export function recordModelCallCharge(orm: Orm, modelCallId: bigint): void {
  insertCharge(
    orm,
    sql`SELECT 'model_call', CAST(mc.id AS TEXT), mc.created_at, COALESCE(mc.finished_at, mc.created_at), mc.role,
    // ...
     WHERE mc.id = ${modelCallId} AND mc.cost > 0`,
  );
}
```

费用从审计行自身复制，不用调用方手里的数字，账本和审计行就不会对不上。所有写入都是 `INSERT … ON CONFLICT DO UPDATE`，重复调用只刷新同一行，不会重复计费。

接入点：

- 模型调用（`recordModelCallCharge`）：
  - Agent：`src/orchestration/agent-runtime/observability.ts`
  - 视觉：`src/capabilities/media/vision-analysis.ts`
  - 工具模型：`src/image/asset-extraction.ts`、`src/capabilities/mcp/describe.ts`、`src/plugins/dictionary/merge.ts`、`src/context/group-memory/consolidate.ts`
  - 嘴替：`src/ingress/admin/mouthpiece.ts`
  - 面板健康检查：`src/ingress/admin/model-health.ts`
  - CLI doctor：`src/doctor/index.ts`

  原来不在事务里的更新都包进了 `transaction`。
- 入场闸门（`recordDecisionCharge`）：`src/orchestration/decision-gate/record.ts` 的 `settleDecision`。
- 重放（`recordReplayCharge`）：`src/orchestration/replay/run.ts:384`，在返回结果之前记一行，关联被重放的 Invocation。
- 生图（`recordImageAttemptCharge`）：`packages/image-service` 新增宿主回调 `attemptSettled`，沿 `ImageCoreOptions` → `GenerationWorkerDeps` → `GenerationExecution` 传下去。attempt 写入最终状态和 usage 的更新包进 `deps.db.transaction`，事务内调用回调（`packages/image-service/src/worker/generation.ts:161`）。宿主在 `src/adapters/local-monolith/runtime/serve.ts` 里接 `recordImageAttemptCharge`：读 `usage.cost` 和 `prompt_tokens` / `completion_tokens`，Agent 提交的生图从 actor id `agent:<conversation id>` 找到 Chat。

`test/conventions/source-rules.test.ts` 新增约定测试：`src/` 下每个文件里写 `cost` 的 `model_calls` / `bucket_decisions` 语句数，不能多于对应写入函数的调用次数。Drizzle 语句从 builder 调用算到 `.run(` / `.get(` / `.all(`，原生 SQL 按行算。另外断言生图 worker 会调用 `attemptSettled`。分别去掉 model-health、doctor、decision-gate 的调用试过，测试都会报出对应文件。

### 3. Admin API

`src/ingress/admin/audit/costs.ts` 和 `cost-summary.ts`，挂在 `src/ingress/admin/inspection.ts` 的只读 `list` 里：

- `GET /api/costs`：沿用 Invocation 列表的快照分页（`idSnapshot`），新的在前；过滤 `role` / `model` / `host` / `chat` / `from` / `to`。另返回 `total_cost`，是快照内全部匹配行的合计，不只当前页。每行的 `invocation.available` 用 `EXISTS (… i.id = ce.invocation_id AND i.created_at = ce.invocation_created_at)` 判断，`image_generation.available` 判断生图记录是否还在。
- `GET /api/costs/summary?range=24h|7d|14d|30d&timezone=`：24h 按小时分 24 桶，其余按天分 7、14、30 桶。分桶按 `timezone` 的墙上时间切：面板传浏览器时区，缺省用全局时区。最后一桶是当前没过完的小时或日。一次查询用 `CASE WHEN occurred_at < <桶起点> …` 把每行分到桶里，另返回 `by_role`、`by_model`。

本地时间转 UTC 的算法：

```ts
function wallToInstant(wallMs: number, timezone: string): number {
  const candidates = [wallMs - DAY_MS, wallMs + DAY_MS].map((probe) => wallMs - (wallAt(timezone, probe) - probe));
  const valid = candidates.filter((instant) => wallAt(timezone, instant) === wallMs);
  return valid.length > 0 ? Math.min(...valid) : Math.max(...candidates);
}
```

第一版用的是「猜一次偏移再修正一次」。在 America/Santiago 2026-09-06 上试出了问题：这一天 00:00 被夏令时跳过，第一版算出的桶起点是前一天 23:00。现在取前后一天的两个偏移作候选：能还原墙上时间的取最早那个（秋季回拨时一个时刻出现两次）；都还原不了，说明落在夏令时跳过的那段，取跳过之后的第一个时刻。小时桶的起点直接从 now 减去本地的分和秒，回拨那一小时不会和前一小时合并成一个桶。

`packages/admin-surface/src/specs/audit.ts` 加了 `cost list`、`cost summary` 两行，API key、MCP 工具（`surowan_cost_list` / `surowan_cost_summary`）和 surowan-utils 都由此生成。`packages/cli/src/args/` 补了 `--role`、`--range`、`--timezone` 三个选项（只给面板命令用）。接口目录 `scripts/docs/interface-catalog/` 在 audit 页加了 `costs` 分组。

### 4. 面板「费用」页

`apps/admin-next` 新增 `/costs`，导航放在「监控」组的「警告」之后：

- 页面上半部分：区间切换（24 小时 / 7 天 / 14 天 / 30 天，默认 7 天，存在 URL 的 `?range=` 里）、三个指标卡（支出合计、计费调用与模型数、单日或单小时最高）、按桶的单色柱状图（tooltip 里有按用途的拆分），以及按用途、按模型两张排行条形图（模型超过 6 个时，其余合并成「其他」）。
- 明细列表：`SnapshotList` + `TableShell`，按用途、来源、会话、模型筛选，列表底部的分页旁显示 `total_cost`（为此 `snapshot-list.tsx` 加了可选的 `footer`）。「关联记录」列显示「运行记录 #id」或「生图记录」的链接。记录已清理或已删除时，变成灰色的非链接文字，下面一行写「已清理」或「已删除」，tooltip 解释原因。
- 四种语言都加了文案，`common.roles` 补上 `decision`、`replay`、`image_generation`。
- `e2e/server-costs.ts` 给 mock server 种了约 30 天的数据，日期相对启动时间，包括一条重放和一条生图记录已删除的生图；`e2e/01-routes.e2e.ts` 加了 `/costs` 和 `/costs?range=24h`。
- `apps/admin-next/docs-screenshots/costs-qa.mjs` 是本地验收截图脚本，对着 `admin:dev:mock` 拍各个区间、已清理链接的 tooltip，以及侧栏的改前改后。

### 5. 测试夹具与文档

- `test/fixtures/admin-seed-costs.ts`：给面板夹具补上账本数据：已种模型调用的费用，以及一条 Invocation 已清理的 Agent 费用、一条闸门费用、一条生图记录已删除的生图费用。
- 迁移版本号写死成 74 的测试改成 75：`test/foundation/foundation.test.ts`、`test/schema/migrations-{mouthpiece,mcp-images}.test.ts`、`test/tasks/migration-upgrades.test.ts`。
- 手册：
  - `developer/http/audit.md`（中英）加了「费用」一节，写明接口和错误码；
  - `guides/admin.md` 加第 11 节「费用」，任务地图改成三十五页；
  - `guides/maintenance.md` 和 `configuration/storage.md` 的「不清理」列表加上支出账本。
- `skills/surowan-mcp`、`skills/surowan-utils` 的命令索引加上两个 cost 命令；`src/platform/prompts/2-product-knowledge.md` 里的 Admin Panel 一句提到费用页。

### 6. 没有做的

- 价格为 0 的调用不入账：费用明细只记真实花的钱。token 用量仍然看审计和 `daily_usage`。
- 调整模型价格不会回改账本：每笔费用按入账时的价格计算。
- 群聊记忆整理、辞典合并、嘴替这类不属于 Invocation 的调用，账本里没有 Chat；只有模型调用的 Invocation、闸门请求的会话和 Agent 提交的生图会带上 Chat。

## 验证

```bash
pnpm run lint
# biome lint 2025 个文件、format 2022 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
git diff --check
# 无输出
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), …
npx vitest run test/costs test/admin/costs.test.ts test/cli/panel/specs.test.ts test/conventions test/docs packages/image-service/test/generation-create.test.ts
# 全部通过（账本、分桶、HTTP、API key、CLI 转发、约定测试与接口目录）
pnpm test   # 全量
# Test Files 634 passed (634)；Tests 3500 passed | 2 skipped (3502)
pnpm vitest run apps/admin-next
# Test Files 13 passed (13)；Tests 91 passed (91)
pnpm --filter surowan-admin-next exec playwright test e2e/01-routes.e2e.ts
# 41 passed（含 /costs 与 /costs?range=24h）
pnpm --filter surowan-admin-next exec playwright test e2e/30-dev-mock.e2e.ts
# 4 passed
```

分桶测试（`test/costs/summary.test.ts`）覆盖了：Asia/Shanghai 的日界（`2026-12-14T15:59:59.999Z` 算 14 日，`16:00:00Z` 算 15 日）、Asia/Kolkata 的半小时偏移、America/New_York 秋季回拨那天有 25 小时、America/Santiago 被跳过的午夜。

界面截图由前端子任务对着 mock server 拍摄：中英文、亮暗主题、桌面和手机宽度，覆盖 24h/7d/30d 三个区间、图表 tooltip、已清理的运行记录、已删除的生图记录，以及侧栏的改前改后。截图在本地 `/tmp/claude-cost-shots/`，没有进仓库。没有找独立的 QA 录屏。

未执行：在真实的 Telegram / Discord 部署上观察入账，没有实际调用付费模型或生图服务商。

## 提交

```txt
7eb760f7 Keep a permanent cost ledger and show spending in the admin panel
2d0ff5fe Add a local QA capture script for the Costs page
```
