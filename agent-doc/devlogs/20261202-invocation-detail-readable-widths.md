# Surowan - 20261202 Invocation 详情页各宽度下的可读性

## 背景

用户在 1456×808 的视口下对 `/invocations/<id>` 提了三条反馈：

1. 概览标签在导航栏位于左侧时，聊天流应限宽到 768px，宽屏上一行消息的发送者、气泡与时间戳离得太远。`20261127-invocation-chat-full-width.md` 把它从 960px 改成铺满面板，这次按新的反馈收回成限宽，但只在侧栏布局下生效。
2. 概览以外的五个标签要在手机、1512px 与 1920px 下检查，文字被挤得不可读。
3. 冻结上下文的发送者单元格改成 `Hannes Gao (1479049443)` 一行，点文字直接复制 ID。

第二条的根因：`TableShell` 用 Koi 的 fixed 表格，单元格默认 `white-space: nowrap`，并带 `overflow: hidden; text-overflow: ellipsis`，余量在各列之间平分。左侧栏占掉约 250px，1456 视口下表格容器只有 1145px，而 `AuditRecords` 按 768px **视口**断点决定用表格还是记录列表，于是 14 列的模型调用表在 768–1920 之间一直是表格：表头逐字折行（`Provid er`），徽章折成 `Suc cee ded`，模型名和费用被省略号截断。Agent 记录与冻结上下文直接用 `TableShell`，手机上没有记录列表形态。

## 主要变更

实现由 Orca 派出的 pi worker 完成，协调会话评审；Open Code Review 在第一版上跑了一轮，8 条意见中 7 条确认属实并修掉，剩下一条见文末。

### 1. 概览限宽

`apps/admin-next/src/components/invocations/overview-tab.tsx:25`：

```ts
const cappedColumnClass = css({ md: { maxInlineSize: '768px' } });
```

只在 `navLayout === 'sidebar'` 时套上。`md`（768px）与 `apps/admin-next/src/components/app-shell/AppShell.tsx:39` 决定渲染 `Sidebar` 的 `(min-width: 768px)` 是同一个断点；水平导航布局和断点以下保持铺满。内容靠起始边，不居中。

### 2. 表格与记录列表按容器宽度切换

新增 `apps/admin-next/src/hooks/use-container-width.ts`：callback ref 加 `ResizeObserver`，返回量到的宽度，未测量时为 `null`。`AuditRecords` 改用它，并接受每个标签自己的 `minTableWidth`：

| 标签 | `minTableWidth` | 列的变化 |
| --- | --- | --- |
| 工具调用 | 970 | 7→6 列，错误码进展开详情 |
| 模型调用 | 1040 | 14→8 列，供应商并入模型单元格的第二行，缓存读取、缓存写入、总计、请求中的工具、错误码进展开详情 |
| 发送记录 | 960 | 列不变，固定内容的列给了宽度 |
| Agent 记录 | 820 | 改走 `AuditRecords`，窄屏直接铺正文 |
| 冻结上下文 | 900（默认值） | 6→5 列，修订 ID 进展开详情 |

宽度未知时只渲染带 ref 的空容器，不挂任何行。Koi 的 `Tabs` 不保留未激活的面板，初值若为 0，每次切标签都会先提交一遍记录列表再换成表格，冻结上下文还会把每行的 `snapshot_json` 多解析一遍。

模型调用去掉了 `isExpandable`：挪走的字段只在展开详情里，每一行都必须能展开。

### 3. 标识符换行而不是省略

本页的单元格给工具名、调用 ID、模型名、角色、错误码等加了 `whiteSpace: 'normal'`（配合 `overflowWrap: 'anywhere'`），不改 `MonoValue` / `TextValue` 的默认值。mock 数据的值都很短，看不出截断；阈值是用真实长度的值（`read_member_profile`、`toolu_01P3DSzCgGTa7wG9Ps8269xD`、`claude-sonnet-5-5-20260929`、德语的 `Bilderkennung im Chat` 等）在恰好等于阈值的容器宽度下量出来的，工具调用因此从 900 提到 970。

### 4. 发送者一行、点击复制 ID

新增 `apps/admin-next/src/components/business/copyable-identity.tsx`，导出两个组件：

- `CopyableIdentity`：`名字 (ID)` 整段是一个 `<button type="button">`，点击只把 ID 写进剪贴板。可见文字就是无障碍名称，复制动作通过 `aria-describedby` 指向一个视觉隐藏的描述；没有 ID 时退回纯文本，不提供控件。
- `IdentityText`：同样的排版，纯文本。

`CopyableValue` 未改，其它调用方的外观不变。

### 5. 记录列表的摘要行只放纯文本

`AuditRecords` 新增 `summaryText`：摘要行里用它给出的纯文本渲染，同一列的可交互版本留在展开后的字段列表里。冻结上下文的摘要行是原生 `<summary>`，本身就是一个展开控件，不能再嵌复制按钮和消息链接（`apps/admin-next/src/components/invocations/transcripts-tab.tsx:185`）：

```tsx
summaryText={{
  sender: (row) => <IdentityText name={senderName(row)} value={senderValue(row)} />,
  message: (row) => row.message_id,
}}
```

### 6. 重拍两张公开截图

文档站的 `troubleshooting/tool-calls` 与 `tuning/invocation-resume`（中英各一）拍的就是这个页面，用 `docs-screenshots` 的脚本重拍后从 staging 手动复制到 `apps/docs/content/public/screenshots/`。工具调用那张改前「创建时间」被截成 `2026-09-11 10:0...`，改后完整显示。

## 验证

在 `develop@fd28877d` 之上运行：

```bash
pnpm run lint
# 通过

pnpm --filter @surowan/admin-surface build && pnpm run check
# 通过。快进到 develop 后 admin-surface 的构建产物过期，不重建时 docs:check 报
# "Catalog page playground lists an unknown command: mouthpiece draft"，与本次改动无关

pnpm run admin:build
# 通过

cd apps/admin-next && pnpm exec playwright test e2e/00-auth.e2e.ts e2e/01-routes.e2e.ts e2e/02-agentation.e2e.ts
# 44 passed。第一次运行 /providers 一条因 Playwright trace 文件 ENOENT 失败，重跑通过

DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm exec playwright test --config playwright.docs.config.ts -g "troubleshooting/tool-calls|tuning/invocation-resume"
# 4 passed（en、zh-CN），看图确认后复制到公开目录

DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify
# 两遍均通过：148 页、39 张截图、538 个 HTTP 资源；构建后工作树只剩一处与本次无关的 skills-lock.json 改动

git diff --check
# 通过
```

渲染检查由 worker 用 chrome-devtools 完成，未入库：

- 390 / 1456 / 1512 / 1920 四个宽度 × 六个标签的改前改后截图；1512 下另看了暗色主题与英文、德语、阿拉伯语界面。
- 注入真实长度的值后，用脚本检查各表在阈值宽度与 1456 / 1512 下没有单元格 `scrollWidth > clientWidth`，也没有文本超过两行；德语界面下把五张表在各自阈值再扫了一遍。
- 页面在所有检查宽度下没有整页横向滚动。

未运行：

- `e2e/30-dev-mock.e2e.ts`。它要占用 5273 端口，本机该端口被另一个 worktree 的 dev-mock 占着。
- 全量 `pnpm test`（改动只在 `apps/admin-next/` 的界面组件）。
- 原生 1920 视口的截图：worker 的显示器逻辑宽度是 1512，1920 是把内容区固定成 1609px 模拟的。
- 房间成员引用只用 DOM 注入验证过，没有用真实的 Playground 房间 Invocation。

已知未处理：跨过表格与记录列表的阈值时（例如在 1280 宽度下收起侧栏），已展开的行会收起。修它要给共享的 `TableShell` 加受控的展开状态；改动前在 768px 视口断点也是同样行为。

## 提交

```txt
3037b4ee Make invocation detail tabs readable at every width
c8b560b7 Refresh the invocation detail screenshots for the reworked tabs
```
