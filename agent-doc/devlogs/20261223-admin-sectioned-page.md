# Surowan - 20261223 设置页统一到 SectionedPage 页面骨架

## 背景

设计系统仓库 tuuject/design 的 PR #11 给 Admin 模板加了一个与表单库无关的「分区页面骨架」：`SectionedPage`（两栏布局，内容区窄于 720px 时导航变成粘性下拉）、`PageSection`（自注册的标题分区）、`ActionBar`（底部浮动玻璃栏）、`SectionNav`/`SectionMenu` 与 `PageOutline`（分区注册、scrollspy、跳转与聚焦）。PR #12 修了 review 发现的问题。本次以 design `origin/main` 的 `d047f4b` 为准移植。

改动前，`apps/admin-next` 里只有 Harness 页和 Telegram/Discord 连接页用这套骨架的前身：`src/components/section-navigation/`（`SectionNavigation` + `SectionOutline`，靠 `data-form-section` 识别分区），其余设置页各自拼 `Panel` + `FormActionBar`，没有分区导航，保存栏有的浮动、有的是页面底部的普通按钮（网络搜索）。

约束：

- 视觉延续现有 `Panel` 卡片，不照搬 design 的 card recipe 造成改版。
- 骨架尽量与 design 上游保持一致，方便以后同步；与上游不同的地方要在注释里说明。
- 不新增直接的 `useEffect`。

实现由 pi（Lody 会话）完成，open-code-review 跑了两轮，另起一个 pi 会话做独立 QA 并录屏，review 与 QA 发现的问题都已修复。

## 主要变更

### 1. 移植骨架：`src/components/sectioned-page/`

新增 `SectionedPage.tsx`、`PageSection.tsx`、`ActionBar.tsx`、`SectionNav.tsx`、`outline.ts`、`context.ts`、`index.ts`，`markers.tsx`（分区的「有改动 / 有错误」标记）从 `section-navigation/` 移过来，经 `SectionedPage` 的 `renderNavEnd` 传入。删除 `src/components/section-navigation/`，`data-form-section` 全部换成 `data-page-section`。常量与 `focusRing` 取自 `src/components/app-shell/shared.ts`。

`PageSection` 不画自己的卡片，而是在一层只负责注册的 `<div data-page-section>` 里渲染现有 `Panel`（`headingTabIndex={-1}`），分区就是那个 `role="region"` 的 Panel，没有 `<section>` 套 region 的重复 landmark。加了 `variant?: 'card' | 'plain'` 透传给 `Panel`（`src/components/sectioned-page/PageSection.tsx:16`），网络搜索的「搜索引擎」分区用 `plain`，避免它自带的筛选卡片嵌在分区卡片里。

`FormActionBar`（`src/components/business/form-action-bar.tsx`）改为在 `ActionBar` 上组装，props 不变。

文案：新增 `sectionedPage` 区域（`src/locales/{zh-CN,en}/sectioned-page.ts`，在 `src/locales/resources.ts` 注册），删掉被它取代的 `harness.sections.*` 和连接页里的同类键。

### 2. 相对 design 上游的有意偏离

- **无位移跳转的兜底**（`src/components/sectioned-page/outline.ts:353` `watchSettle`）：点击一个已经对齐的分区不会触发 `scrollend`，上游的 `programmatic` 标记会一直为真，之后拖滚动条或 Tab 引起的滚动都解不开高亮锁。旧的 `section-navigation/outline.ts` 有基于 `requestAnimationFrame` 的位置稳定判断，这次移植了回来，卸载时取消（`:154`）。
- **分区卸载时清锁**（`outline.ts:87`）：图片设置页跳到「图片模型」后关闭图片生成，该分区卸载，锁不清会让窄屏下拉的值不在选项里、宽屏导航没有高亮。
- **滚动留白覆盖分区内所有后代**（`SectionedPage.tsx:47`）：上游只给分区本身和 `[data-page-target]`（react-hook-form 层注册的字段）设 `scroll-margin`，Surowan 的页面不注册 target，Tab 聚焦输入框时浏览器滚动会被粘性下拉或浮栏挡住。旧 `SectionNavigation` 本来就是 `[data-form-section] *`。
- **浮栏留白按实际高度**：`ActionBar` 用 callback ref + `ResizeObserver` 把「自身高度 + sticky 底部偏移 + 16px」写成根节点上的 `--app-action-bar-clearance`（`context.ts:40`），`scrollMarginBottom` 用 `var(--app-action-bar-clearance, calc(100px + safe))` 兜底。QA 在 390×640 下发现手机上浮栏换成两行（约 96px）后，Telegram 页 Tab 到的输入框被压住约 12px；实测桌面算出 100px（与上游固定值一致），手机 128px。

scrollspy 的 `spy()`（`outline.ts:310`）与上游一致：页面末尾标记进入视口、起始标记离开视口时，最后一个分区成为当前分区，即使它短到永远到不了判定线。第一版实现曾把这条判断挪到「第一个可见分区」之后，等于让它失效，第一轮 review 时改回。

### 3. 迁移的页面

| 页面 | 分区 | 浮栏 |
| --- | --- | --- |
| `src/pages/harness.tsx` | 预算与并发 / 发送行为 / 限流 / 上下文 / 主动回复 | 统一保存 |
| Telegram / Discord（`src/components/connection/connection-form.tsx`、`connection-sections.tsx`） | 5 个分区 | 统一保存 |
| `src/components/decision-gate/settings-form.tsx` | 行为 / 连接 | 统一保存 |
| `src/pages/image-settings.tsx` | 启用与凭据 / 图片模型 | 统一保存 |
| `src/components/search-settings/settings-form.tsx` | 可用性 / 搜索引擎 / URL 过滤 | 统一保存（原来是页面底部按钮） |
| `src/pages/settings.tsx` | 管理员凭据 / 通行密钥 / 配置文件 | 无（各自独立操作） |
| `src/pages/developer.tsx` | 调试报文 / 模型参数来源 / 界面审查 / 历史报文 | 无 |

面板偏好只有一个分区，没有迁移。设置类页面的最大宽度统一为 960px；网络搜索不设最大宽度，因为引擎表格 `minWidth: 880`，放进 960 的两栏里内容列只剩 752px，表格会横向滚动。

顺带修的几处：

- 网络搜索的保存失败与冲突时的「重新加载」放进浮栏（`FormActionBar` 的 `error`），原来渲染在 URL 过滤下方，在页面顶部点保存时看不到。
- 入场闸门手机端横向溢出（截图宽 416px，迁移前就有）：`<fieldset>` 的默认 `min-width: min-content` 叠上连接区 grid 的隐式列把页面撑宽。fieldset 加 `minWidth: '0'`，两个 grid 窄屏用 `minmax(0, 1fr)`。
- Harness 填入非法值后「放弃修改」被禁用（迁移前就有）：原来按能解析的改动数判断。新增 `draftDiffers`（`src/lib/harness.ts`），逐字段比原始草稿，非法值也算改动；`src/lib/harness.test.ts` 加了两个用例。连接页、入场闸门本来就把非法值算进去，图片设置没有放弃按钮。

### 4. QA 脚本

- `apps/admin-next/docs-screenshots/sectioned-page-qa.mjs`：`before|after <vite> <backend> [out]` 与 `compare [out]`，拍 8 个页面的整页截图（1440×1000 与 390×844、亮暗、zh-CN）和 4 个状态场景（Harness 有改动、有错误、跳到末节、窄屏下拉展开）。每个路由等到数据加载出来的分区或字段再截图。
- `apps/admin-next/docs-screenshots/sectioned-page-flows.mjs` 与 `sectioned-page-flows/`：独立 QA 写的录屏流程（编辑与放弃、导航跳转与锁释放、短视口 Tab 遮挡、手机下拉、图片模型分区卸载、网络搜索保存与 500/409、独立面板、暗色巡检），支持 `FLOW_LOCALE`、`FLOW_THEME`、`FLOW_VIEWPORT`。
- 用法写在 `apps/admin-next/docs-screenshots/README.md`。`harness-qa.mjs` 同时认 `data-form-section` 和 `data-page-section`，仍能拍基线；`keyword-qa/file-written.mjs` 的保存按钮定位不再依赖 `<form>`（保存栏移到了表单外）。

文档站截图重拍了 7 组（`first-bot/telegram-connected`、`first-bot/telegram-token-empty`、`images/image-settings`、`tools/search-settings`、`tuning/bucket-timing`、`tuning/entry-gate`、`tuning/harness-budget`，中英各一）。`tuning/bucket-timing` 的画面主体是「消息批次」，但导航高亮的是「其他机器人」：这页剩余内容不到一屏，滚到「消息批次」时页面已经到底，按上游规则高亮最后一个分区，换哪种滚动位置都避不开。

## 验证

```bash
pnpm run lint
# Checked 2054 files … No fixes applied. / Checked 2051 files … No fixes applied.
pnpm run check
# 通过（root tsc、cli、admin-next tsc、docs check）
pnpm exec vitest run apps/admin-next/src
# Test Files 21 passed (21) / Tests 120 passed (120)
pnpm test
# Test Files 674 passed (674) / Tests 3727 passed | 2 skipped (3729)（加 draftDiffers 用例之前的提交上跑的）
pnpm --filter surowan-admin-next run build && pnpm --filter surowan-admin-next run test:e2e
# ✓ built / 54 passed
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references)
```

- `ocr review` 两轮：第一轮 21 条，修了 scrollspy 回退、无位移跳转、卸载清锁、后代留白、卡片嵌套、保存失败不可见、QA 脚本定位等；第二轮 13 条，修了截图脚本的等待与转义，`scrollsPage` 漏 `window`、`attach` 早于分区注册两条判定为误报（视口滚动的 scroll 事件 target 是 `document`；React 先挂子节点的 ref），其余与上游一致的细节留作后续。
- 截图：`sectioned-page-qa.mjs` 在 `origin/develop`（`ae42de59`）拍 before、在本分支拍 after，80 组对比图；卡片外观不变，多了左侧导航，手机上多了 52px 高的分区下拉。
- 独立 QA：8 个流程加边界用例，18 段录屏，英文与暗色下导航和浮栏文案无截断，各页手机端 `scrollWidth` 为 390，连点保存只发一次请求；修复后重录 `tab-clearance` 与 `harness-edit`，遮挡与放弃禁用都已消失。

未执行：真机与 Electron 下的手动验收。

后续（未做）：网络搜索保存栏没有「放弃修改」（需要先加脏状态跟踪）；与上游一致的 scrollspy 细节——末尾标记在浮栏上方，比真正滚到底早约 100px 切到末节；拖滚动条打断平滑跳转后锁不清；切换侧边栏布局改变顶栏高度时 observer 不重算；窄屏下拉选中后不把焦点交给分区标题。这些应先在 design 仓库修再同步。

## 提交

```txt
cd0e7f9f Add sectioned page capture and flow scripts to the admin QA scripts
e3a751b4 Move the settings pages onto a shared sectioned page skeleton
```
