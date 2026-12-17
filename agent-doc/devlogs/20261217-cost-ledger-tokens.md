# Surowan - 20261217 费用账本记录免费调用与缓存命中率

## 背景

费用页原来只能看到实际花了钱（`cost > 0`）的条目，数据库里 `cost_entries` 还有 `CHECK (cost > 0)`。没配价格或免费的模型调用虽然用掉了 Token，却完全不会进账本，于是面板既看不到它们的用量，也算不出真实的缓存命中率。

这次要解决三件事：

- 免费调用（`cost = 0` 但上报了 Token）也进入永久账本；
- 费用明细和汇总能看到 Token 与缓存命中率，缓存读/写分开显示；
- 明细能按付费/免费筛选，免费行明确标识。

用户已经拍板的决定：

- 免费调用入账：`cost = 0` 且至少一个 Token 字段大于 0 时记录；`cost` 为 NULL/负数，或零费用且没有任何 Token 的失败调用不记录；
- 历史 `cost = 0` 的调用不回填，从 076 迁移之后开始记；
- 明细支持 `billing=paid|free`（省略为全部），免费行显示“免费”，当前页合计仍按筛选后的快照求和。

另外核实到的约束：pi-ai 已把各家 usage 归一，`input` 不含缓存读写，因此缓存命中率用 `cache_read / (input + cache_read + cache_write)`；只有 `role = 'agent'` 的调用开启 prompt caching，按模型的命中率只用 agent 行计算；入场闸门只记 input tokens，生图没有缓存字段。

## 主要变更

### 1. Migration 076 与免费调用入账

`src/store/migrations/076_cost_ledger_free_calls.sql` 重建 `cost_entries`，把 `CHECK (cost > 0)` 放宽为 `CHECK (cost >= 0)`，保留全部行、唯一索引 `cost_entries_source_unique`、`cost_entries_occurred_idx`，并在 `DROP` 前把 `sqlite_sequence` 的 AUTOINCREMENT 计数复制给新表，避免已发出过的 id 被复用（`INSERT … ON CONFLICT DO UPDATE` 也会推进计数）。

`src/store/cost-ledger.ts` 的四个写入方统一资格判断：

- `recordModelCallCharge` / `recordDecisionCharge`：`cost > 0`，或 `cost = 0` 且对应 Token 字段 > 0；
- `recordImageAttemptCharge`：先要求 `json_type(usage.cost)` 为 integer/real，零费用时 `prompt_tokens`、`completion_tokens` 或 `total_tokens` 大于 0 才入账，但 `total_tokens` 不会写进 input/output 列；
- `recordReplayCharge`：同样接受零费用但有 Token 的调用，重复写入仍由唯一键保持幂等。

`src/store/schema/cost.ts` 同步 `cost >= 0`。

### 2. 费用 API

`GET /api/costs` 新增 `billing=paid|free` 过滤，其他值返回 `400 invalid_billing`；省略时两者都返回，`total_cost` 照旧对筛选后的快照求和。

`GET /api/costs/summary` 新增：

- 顶层 `tokens`（input / output / cache read / cache write 合计）、`agent_cache_hit_rate`、`free_entry_count`；
- `by_role` / `by_model` 每行的四个 Token 合计与命中率；
- `by_model` 每行额外的 `agent_input_tokens`、`agent_cache_read_tokens`、`agent_cache_write_tokens`、`agent_cache_reported` 与 `agent_cache_hit_rate`，供前端折叠多行时按同一公式加权计算，而不是对比率取平均。

命中率规则：分母为 0 时为 `null`；如果分组里 `cache_read_tokens` 和 `cache_write_tokens` 全部为 NULL（例如入场闸门根本没有上报缓存字段），命中率同样是 `null`，界面显示 `—` 而不是 0%。NULL 的 Token 在合计里仍按 0 处理。

### 3. Admin Panel「费用」页

- 明细：新增计费筛选（全部 / 付费 / 免费），选项由 `COST_BILLING` 生成；URL 里非法的 `billing`/`role` 先被忽略，既不显示成已选也不发 400 请求。缓存拆成“缓存读 / 缓存写”两行，免费行显示“免费”标识；表头写明 Token（输入 / 输出）。
- 概况：新增 Token 合计与 Agent 缓存命中率两个指标卡；计费笔数改成中性的条目数。
- 分项：改成带 `scope` 列头的语义表格，表头和行共享列轨道；首列（用途/模型）横向滚动时保持 sticky，窄屏可横向滚动且名称仍可读；装饰用进度条行从读屏隐藏；免费行不画 1% 的最小条。折叠的“其他模型”用 agent Token 合计加权计算命中率。
- 四种语言同步文案，de-DE 的 `billingPaid` 改为 `Kostenpflichtig`。
- `apps/admin-next/e2e/server-costs.ts` 增加一条免费调用夹具；`costs-qa.mjs` 只在 after 拍 billing 场景并断言请求参数和返回行，翻页时等待对应响应、当前页与 `aria-busy` 清空。

### 4. 文档与测试

- zh/en `developer/http/audit.md` 补了 `billing`、免费入账规则、Token 字段、`agent_cache_reported` 与到达 NULL 规则的命中率定义；`configuration/storage.md` 和 `guides/admin.md` 同步说明。
- 新增 `test/costs/ledger-free.test.ts`、`test/schema/migrations-cost-ledger.test.ts` 与 `apps/admin-next/src/components/costs/fold.test.ts`，覆盖四个写入方的免费规则、零 Token/负费用跳过、幂等、迁移保数据与 AUTOINCREMENT 计数、折叠加权计算。
- 既有 summary / admin costs / replay / mouthpiece 等测试按新行为更新。

### 5. 两轮 open-code-review

第一轮（`b80326d7..61b9e7f5`，18 条）：

- 采纳并修了 11 条：breakdown 列对齐、折叠模型命中率加权、免费生图只看 `total_tokens` 的漏记、URL 非法筛选值、QA billing 场景断言、076 的 AUTOINCREMENT 计数、免费行 1% 条、Token 表头丢失输入/输出标识、de-DE 文案、`COST_BILLING` 复用、把“费用/笔”改成中性条目计数。
- 驳回了 3 条：`before` 阶段打开 `/costs` 会失败不成立（develop 本来就有费用页）；decision 的 `output_tokens` 没进账本属于本次范围外；手机视口横向滚动截图不改。

第二轮（`61b9e7f5..13aa1a97`，5+1 条）：

- 全部采纳并修了：未上报缓存的角色不再显示 0%、breakdown 首列表头跟着 sticky、进度条行对读屏隐藏、折叠加权计算抽出纯函数并补单测、QA billing 断言检查 `items.length`、QA 翻页等待分页器稳定。

### 6. 窄屏分项卡片

面积宽度按 breakdown 卡片自身而不是视口判断：`containerType: 'inline-size'` 的容器在 `< 480px` 时隐藏语义表格、显示带可见标签的卡片列表，`>= 480px` 时相反。桌面两栏并排（容器约 520px）保持原来的四列表格不变；390px 手机上每个用途/模型是一张卡片，第一行右侧是醒目的费用，下面用 `<dl>` 列出 Token（输入 / 输出）、缓存读、缓存写和命中率（模型栏为「Agent 缓存命中率」），最后是花费条（免费行为 0%，对读屏隐藏）。两套布局各自 `display: none` 切换，不改变 `<table>/<tr>/<td>` 的 display，也不给读屏重复内容；窄屏没有横向滚动或 sticky 首列。E2E 新增 390px 断言：两个 breakdown 的 `scrollWidth <= clientWidth`，每张卡片费用可见。

评审后（`78352051`）补强：E2E 改为逐张卡片检查唯一且可见的费用、断言 breakdown 不超出视口且窄屏下 `table` 隐藏，并新增 de-DE + 7 位大合计数在 480px 容器下费用列无需滚动的断言；宽表在 `>519px` 保持单行表头与 Token 对不变，`480–519px` 允许表头换行、Token 对在斜杠处断行而数字不断开；卡片指标抽成 `BreakdownMetric`，卡片 `ul` 保留 `role="list"` 以保住 Safari 的列表语义。

## 验证

```bash
pnpm run lint
# biome lint 2052 个文件、format 2049 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
git diff --check
# 无输出
pnpm test   # 全量
# Test Files 643 passed (643)；Tests 3558 passed | 2 skipped (3560)
pnpm exec vitest run apps/admin-next/src/components/costs/fold.test.ts
# 3 passed（admin-next 没有独立 test 脚本，单测由根 pnpm test 统一跑）
pnpm --filter surowan-admin-next run check
pnpm --filter surowan-admin-next run build
pnpm --filter surowan-admin-next run test:e2e
# 53 passed（含 390px 窄屏断言与 480px 临界点德语大合计数断言）
pnpm run docs:build
# 通过
node apps/admin-next/docs-screenshots/costs-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:<fixture> ~/.cache/surowan-qa/costs zh-CN
# SCRIPT_EXIT=0；重拍 ~/.cache/surowan-qa/costs/after/，before/ 不动
```

改前/改后截图在本地 `~/.cache/surowan-qa/costs/{before,after}/`，没有进仓库。未执行：真实 Telegram / Discord 部署与付费供应商上的入账观察。

## 提交

```txt
9a386ace Book free calls in the spending ledger
f2346673 Expose billing filter, token sums and cache hit rates in cost APIs
bb1c5c6c Show billing filters, cache columns and token metrics on Costs page
e17f28d4 Document free bookings and cost token metrics
61b9e7f5 Address Costs page review findings
13aa1a97 Refine cache hit rates, breakdown accessibility and QA checks
2c4d11ab Stack cost breakdowns as cards in narrow containers
78352051 Harden breakdown card checks and 480px table wrapping
```
