# Surowan - 20261216 修复两个失效的文档截图用例

## 背景

做导航重新分组（PR #176）时完整跑了一次 `pnpm run docs:screenshots`，有 4 个用例失败，也就是两个场景的中英文两份：`chats/mcp-binding` 和 `tuning/bucket-timing`。两者都和导航改动无关，在 `origin/develop` 上就已经坏了。只要有一个用例失败，teardown 就不会发布任何截图，所以这两处不修好，以后谁都没法用完整运行刷新文档截图。

## 主要变更

### 1. `chats/mcp-binding`：菜单项名字过期

6513ba39（Polish the Chats table rows and row menu）把会话行菜单里的「MCP 服务器」改成了「编辑 MCP 服务器」，英文从 MCP servers 改成了 Edit MCP servers，和同一菜单里的「编辑活跃时间」等项保持一致。截图用例的标签没有跟着改，`getByRole('menuitem', { name: labels.chats.editMcp })` 一直等到超时。

按 `docs-screenshots/labels.ts` 的约定，标签是从 locale 目录原样抄过来的，所以这次只把 `labels-zh.ts` 和 `labels-en.ts` 的 `chats.editMcp` 改成和 `src/locales/*/pages/chats.ts` 一样的值。

### 2. `tuning/bucket-timing`：页面上有两个「保存并应用」

a8559a65（Hot-apply process_bot_messages from the admin panel）在 Telegram 设置页加了「其他机器人」卡片，这张卡片有自己的「保存并应用」按钮。用例在整个页面里找这个按钮，严格模式命中了两个元素。

`apps/admin-next/docs-screenshots/tuning.shot.ts:49` 改成在已经取到的「消息批次」region 里找按钮：

```ts
  // The other cards on the page (Other bots) carry a save button of the same name.
  await batches.getByRole('button', { name: labels.telegram.bucketSave, exact: true }).click();
```

### 3. 截图

两个场景的中英文截图都重新拍了：

- `bucket-timing` 现在带的是新的侧栏分组，下方还能看到「其他机器人」卡片；
- `mcp-binding` 对话框内容没变，只有背景里的页面有细微差别。

完整运行发布时会重写全部 PNG 和 `manifest.json`（generator 的 commit 和 platform）。其他图都只是实时数值的变化，按以往的做法撤回了，只提交这 4 张。

## 验证

```bash
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "bucket-timing|mcp-binding"
# 4 passed
pnpm run docs:screenshots
# 76 passed，teardown 正常发布
git diff --check
# 无输出
pnpm run lint
# biome lint 2029 个文件、format 2026 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
pnpm exec vitest run test/docs test/manual-links.test.ts
# Test Files 13 passed；Tests 141 passed
```

新旧截图的对比图在本地 `/tmp/fixshots-qa/compare/`，没有进仓库。

未执行：全量 `pnpm test`。这次只改了截图用例的标签、一个定位器和 4 张 PNG，不涉及运行时代码。

## 提交

```txt
a70ceb37 Fix the two broken docs screenshot specs
```
