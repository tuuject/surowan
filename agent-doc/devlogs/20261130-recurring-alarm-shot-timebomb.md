# Surowan - 20261130 修复循环闹钟文档截图的时间炸弹

## 背景

在 PR #136 重拍文档截图时，`pnpm run docs:screenshots` 只有 `tools/recurring-alarm` 一个场景在中英两种语言下都失败了：

```text
Locator: getByRole('dialog', { name: '新建循环闹钟', exact: true }).getByLabel('接下来的触发时间', { exact: true }).locator('li').first()
Expected substring: "周一"
Received string:    "周二 2026-12-01 09:30"
```

这个场景在「新建循环闹钟」对话框里填入 Cron `30 9 * * 1-5`，预览列出服务端 cron 引擎按**当前真实时钟**算出的接下来 5 次触发。断言却写死了「第一条是周一、第五条是周五」：

```ts
// apps/admin-next/docs-screenshots/tools.shot.ts（改前）
  await expect(preview.locator('li').first()).toContainText(labels.alarms.firstWeekday);
  await expect(preview.locator('li').nth(4)).toContainText(labels.alarms.lastWeekday);
```

这只在本地时间周五 09:30 到周一 09:30 之间成立。截图流水线又是全有或全无：只要有一个场景失败就一张都不发布，所以一周里的其余时间都没法重拍任何文档截图。这违反了 AGENTS.md 的时间基准规则：数据从当前时钟推导，断言却依赖一个固定的星期几。

## 主要变更

### 1. 断言不再依赖运行时刻

数据仍然从当前时钟推导，不冻结时钟，也不改产品代码。断言换成任何时刻都成立、同时仍能证明预览正确的条件：

- 5 行，每行都包含 `09:30`；
- 每行恰好写出一个工作日；
- 时间戳严格递增；
- 5 行恰好覆盖周一到周五各一次（Mon–Fri 规则连续触发 5 次必然如此）。

```ts
// apps/admin-next/docs-screenshots/tools.shot.ts
  const weekdays = labels.alarms.weekdays;
  const covered = new Set<string>();
  let previous = '';
  for (const run of await preview.locator('li').allInnerTexts()) {
    // Each run names exactly one weekday, and comes after the one before it.
    const named = weekdays.filter((weekday) => run.includes(weekday));
    expect(named, `${run} names one weekday`).toHaveLength(1);
    for (const weekday of named) {
      covered.add(weekday);
    }
    const stamp = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.exec(run)?.[0] ?? '';
    expect(stamp > previous, `${run} follows ${previous}`).toBe(true);
    previous = stamp;
  }
  // Five consecutive firings of a Mon–Fri cron cover Monday to Friday once.
  expect([...covered].sort()).toEqual([...weekdays].sort());
```

`allInnerTexts` 不会重试，所以读取之前保留了逐行等待 `09:30` 的循环：预览在输入规则时会重新查询，新结果返回之前仍显示旧行。

### 2. 标签

`labels.ts` 中的 `firstWeekday` / `lastWeekday` 换成 `weekdays`，即五个工作日名称。取值与面板实际渲染的 `Intl.DateTimeFormat(language, { weekday: 'short' })` 输出一致：`labels-zh.ts` 是 `['周一', '周二', '周三', '周四', '周五']`，`labels-en.ts` 是 `['Mon', 'Tue', 'Wed', 'Thu', 'Fri']`。

`scenarios.ts` 的 `target` 和已发布的 `manifest.json` 只写了「接下来的五次触发」，没有提到具体星期几，所以不用改。

### 3. 同类问题排查

在 `apps/admin-next/docs-screenshots/*.shot.ts` 和 `apps/admin-next/e2e/*.ts` 里搜索「把按当前时间算出的日期断言为某个固定的星期几、月份或年份」这类写法，没有发现第二处。e2e 夹具里写死的时间戳都是永远处于过去、只用于展示的值，没有测试依赖它们；`e2e/server-hooks.ts` 里已过期的 memo 则是从 `Date.now()` 推导的。

## 验证

```bash
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "tools/recurring-alarm"
# 改前（2026-11-30 23:26 +08，周一 09:30 之后）：zh-CN、en 都失败
#   zh-CN: Expected substring "周一", Received "周二 2026-12-01 09:30"
#   en:    Expected substring "Mon",  Received "Tue 2026-12-01 09:30"
# 改后（23:31、23:34 +08 各跑一次）：两种语言都通过

pnpm --filter surowan-admin-next run check && pnpm run lint && git diff --check
# 退出码 0
```

- 用一个一次性脚本驱动真实的 `CronerScheduleEngine`，按新逻辑在 7 个星期几 × 5 个时刻 × 2 种语言共 70 个起点上检查，全部通过，其中也包括原先失败的「周二到下周一」顺序。脚本用完即删，没有入库。
- open-code-review 审了 4 个文件，没有意见。
- 聚焦运行不发布截图，所以已发布的 PNG 没有改动。

未运行：完整的 `pnpm run docs:screenshots`。整套截图上一轮是在 Windows 上拍的，在本机 macOS 上跑会让每张 PNG 都产生像素差异，与本次修复无关。

## 提交

```txt
d0afaa87 Fix the recurring-alarm docs screenshot time bomb
```
