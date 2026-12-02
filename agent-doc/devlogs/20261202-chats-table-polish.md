# Surowan - 20261202 会话白名单表格细节打磨

## 背景

用户在 Admin Panel `/chats`（1456×808）用 Agentation 提了六条反馈：

1. 行首「展开或收起行详情」按钮的 focus 涟漪被裁切，所在单元格完全没有 padding。
2. 另一个同样没有 padding 的单元格也要补上（即操作列）。
3. 会话策略里的 `dl`，标签与值外观上缺乏区分。
4. 一个单元格文字不协调、没有层次（按位置判断为主模型列）。
5. 会话类型「超级群组」应该用 Badge。
6. 「更多操作」菜单的「MCP 服务器」改成「编辑 MCP 服务器」，并去掉它上方的分割线。

第 2、4 条的定位选择器与第 1 条的单元格相同（`tbody > tr > td`），分别按「同需要 padding」与「文字层次」推断为操作列和主模型列。

## 主要变更

### 1. 顶对齐表格的按钮留白

根因：`TableShell` 是 `layout="fixed"`，Koi 给固定布局的每个单元格 `overflow: hidden`；展开列 `paddingBlock="none"`、宽 52px、左右 16px 内边距，36px 按钮的右沿正好贴着单元格右沿，会话表又整体 `verticalAlign: top`，按钮上沿离行顶只有 0.5px。按下时 6px 的 box-shadow 涟漪和 2px+2px 的焦点环在上、右两侧被切掉。

- `TableShell` 展开列改为左右 8px 内边距，按钮在 52px 列里两侧各留 8px（所有带展开的表都受益，居中行的 48px 行高不变）。
- 新增 `rowAlign?: 'middle' | 'top'`。`top` 时 `TableShell` 自己给 `tbody td` 顶对齐，展开列保留默认 8px 上下内边距；会话表改用 `rowAlign="top"`，删掉原来的 `tableClass`。
- 会话表操作列去掉 `paddingBlock: 'none'`。结果是展开按钮、操作按钮、状态 Badge 与各列首行文字共用 8px 顶线，按钮四周至少 8px，涟漪与焦点环完整。

### 2. 文字层次

- 会话策略 `FactRows` 的 `dt` 用 `label`（14px 粗体）+ `text-muted`。原来标签与继承值同为 `text-muted` 常规字重，现在靠字重区分；按 Koi 规则不降到 12px。标签列宽靠 `::after` 伪元素按全部标签撑开，伪元素同步改成 `label`，否则粗体标签会超出按常规字重算出的列宽、各行值的起点错开。
- 主模型列的模型名始终用正文色，继承时只有「（继承）」标记是 `text-muted`；次行 Provider 与 thinking 仍是 `small` `text-muted`。原来继承时整格都是灰色，没有首行可读。会话策略与展开详情仍沿用「继承值变浅」的约定。
- 会话列的类型改用中性 `ToneBadge`，宽表与窄屏列表共用。

### 3. 行菜单

「编辑 MCP 服务器」并入「会话设置」组：群组先列四个群专属编辑项再列它，私聊的「会话设置」组只有它一项；原来群组设置组后的分割线去掉，删除项前的分割线保留。四种语言的 `editMcp` 文案同步改为动宾结构。

### 4. 文档

用户手册 `guides/chats.md`、`guides/mcp.md`（中英）更新菜单位置与「继承值变浅只在会话策略里」的描述；`agent-doc/admin-panel.md` 与 `apps/admin-next/README.md` 记录 `rowAlign`、展开列留白、模型名例外与新的菜单结构。

## 验证

Windows 11、Node 26.5.0：

```bash
pnpm run lint
pnpm run check
git diff --check
# 均通过

pnpm exec vitest run apps/admin-next/src test/docs
# 23 个文件，194 条通过（含 locale 目录一致性）

pnpm run admin:build
pnpm run admin:test:e2e
# 构建通过；45 条通过，1 条失败、2 条未运行：
# 30-dev-mock「an occupied Vite port fails clearly and shuts down the fixture」单独重跑仍超时。
# 该用例只驱动 dev-mock.ts 启动器与端口占用，本次未改动相关文件；首轮还有一次 /image-assets 偶发失败，重跑通过。

DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify
# 两个部署路径均通过，148 页、538 个 HTTP 资源；构建后无多余改动
```

本地用 `admin:dev:mock` 造了四个会话（超级群组、带话题与两段时段的群、私聊、自定义模型与三条策略的群），在 1456×808 下走查中英文、亮暗两色、展开行、群与私聊两种菜单，以及 400px 宽的窄屏列表。用 DOM 量得展开按钮在单元格内四周各 8px、操作按钮上 8px 右 8px，键盘聚焦时焦点环完整；两行带策略的会话值列起点一致（132.3px）。截图未入库。

未执行：完整 `pnpm test`（只动了前端与文档）；`pnpm run docs:screenshots`，`first-bot/chat-allowlist` 等文档截图仍是旧样式；真实 Telegram 验收。

已知未处理：展开行使用 `action-subtle` 选中底色，状态列 primary 色的「生效中」Badge 在这一行里与底色融在一起（Koi Table 规范不建议在可选中行放 primary Badge），本次反馈未涉及，保持原样。

## 提交

```txt
6513ba3945a3b2347874b1bc5e088a6b13d9a5fb Polish the Chats table rows and row menu
```
