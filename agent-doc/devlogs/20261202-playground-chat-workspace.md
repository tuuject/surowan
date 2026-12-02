# Surowan - 20261202 虚拟群聊页面重做成聊天工作区

## 背景

虚拟群聊（`/playground`）功能上没有问题，但页面很难用：房间列表和身份列表各带分页，时间线一次只显示一页、最新的在上，输入框埋在时间线下面，「运行」卡片里套着两层分页和一排「放行详情 #1」按钮。用户画了一张草图，要求推掉重做：左栏房间与群聊成员，中间聊天记录与输入框，右栏「运行检查器」。

开工前确认的两件事：

- 草图顶栏有一个绿色的「自动处理」状态和「暂存消息」按钮，但后端没有自动模式：每条新消息都会进入暂存，只有显式放行才运行，`PUT /hold` 实际上几乎不起作用。用户选择保持语义、去掉暂存按钮，状态点显示真实状态（运行中 / 排队中 / N 条待放行 / 空闲），顶栏只保留「放行」。
- 看过 QA 截图后，用户要求去掉工作区最外层的卡片，让聊天界面直接贴满视图。

后端的写入语义不变，只补了检查器需要的只读字段。

## 主要变更

### 1. 页面结构

`apps/admin-next/src/pages/playground.tsx` 只负责把 URL 接到工作区；工作区拆成 `apps/admin-next/src/components/playground/` 下的 `workspace.tsx`、`workspace-header.tsx`、`room-rail.tsx`、`timeline.tsx`、`message.tsx`、`composer.tsx`、`inspector.tsx`、`run-details.tsx`、`dialogs.tsx` 等文件，旧的 `room-cards.tsx`、`runs-card.tsx`、`composer-card.tsx`、`rows.tsx`、`room-workspace.tsx` 删除。

工作区不再有外框。应用外壳新增按路由声明的贴边开关：路由写 `staticData: { fullBleed: true }`（`apps/admin-next/src/routes/playground.tsx:8`），`AppShell` 用 `useMatches` 读取（`apps/admin-next/src/components/app-shell/AppShell.tsx:54`），贴边的 `<main>` 不加内容边距、不受横向导航的最大宽度限制，只保留安全区，高度正好是顶栏以下的视口，整页不滚动。其他路由的渲染不变。

≥1280px 三栏；1024–1279px 检查器收进右侧抽屉；<1024px 房间与成员也收进左侧抽屉。

### 2. 时间线与输入框

时间线直接用 `useInfiniteQuery` 合并所有已加载页，按 `seq` 升序排列。滚动容器是 `column-reverse`，里面只有一个按时间顺序排列的列表，这样新消息落在底部、自动贴底，DOM 顺序也和视觉顺序一致（键盘与读屏从旧到新），「加载更早的消息」在最上方。消息只在需要留意时显示徽标（待放行、已过期、发送中、发送失败、结果未知），「回复」「查看运行」放在消息的名字行末尾，悬停或聚焦时出现，触屏上常显。

输入框保留了原来的幂等逻辑：`usePayloadKey`、`outcomeUnknown` 与响应丢失后锁定原载荷的「未确认」状态都没有改。新建房间的请求键放在页面组件里，添加成员的请求键放在按房间重建的工作区里，都不随对话框每次打开而重置，对话框在请求进行中也不能关闭。每个房间的草稿与回复对象在本次会话内保留（`workspace.tsx:42` 的 `roomDrafts`），切走再切回来还在。

图片一次选多张或粘贴多张时作为一批上传（`use-attachments.ts`），整批结束前「发送」不可用；服务端按内容去重会对同一张图返回同一个 asset id，重复的直接忽略。粘贴只接受 PNG / JPEG / WebP，输入框锁定时不接受附件。

### 3. 运行检查器

检查器显示哪次运行由 URL 的 `?run=` 决定；没有它时跟随房间最新的一次运行。下拉框列出最近 50 次运行，超过 50 次时可以翻页；固定到某次运行时出现「回到最新」。消息上的「查看运行」：Bot 的回复直接打开发送它的运行，已放行的用户消息打开那次放行最新的一次尝试。异步查到结果时，如果用户已经切到别的房间，就不再改 URL。

`处理过程` 分三段，每段带一个状态词：

- 消息放行：放行时间、覆盖到第几条、带了几条消息（来自后端的 `input_count`）。
- Agent 运行：开始与结束时间、完成原因与错误码（为空或与状态重复时不显示）；失败或中止的运行默认展开，直接看到「重试这次运行」。
- 回复发送：每条发送的类型、状态与「跳到消息」。

「查看完整运行记录」改用路由感知的 `AppLink`，不再整页刷新。URL 里的房间与运行 ID 超出 int64 时会被去掉（`apps/admin-next/src/lib/playground-id.ts`）。

### 4. 只读接口字段

- `GET /rooms/:id` 的 participant 增加 `is_bot`。Bot 自己发消息用的身份也是房间成员，旧页面把它放进了发送身份下拉框，选中后提交会被拒绝为 `unknown_sender`；新页面据此把它排除在外。
- 时间线条目增加 `invocation_id`（发布这条 Bot 输出的运行）与 `release_id`（封住这条输入的放行），在同一页查询里用子查询取得。
- 所有发送行增加 `message_seq`。`GET /rooms/:id/invocations/:invocationId` 改为返回 `{ invocation, sends }`，不是由放行触发的运行（闹钟、任务回执）也能看到发送。
- 放行详情增加 `input_count`，按 `playground_inputs.release_id` 计数（`src/store/playground/queries.ts:151`）。保留清理只把仍暂存的输入标成过期，不删已放行的输入行，所以计数不会变。

`agent-doc/admin-panel.md` 的 Playground 端点表同步了这些字段。

### 5. 文案与多语言

四种 locale（zh-CN、en、de-DE、ar）逐键对齐，删除不再使用的键。en 和 de-DE 补上单复数形式，阿拉伯语里的时长、ID 和时间用 `bdi` / `TechText` 隔离，运行下拉框的选项文字改用 locale 模板拼。日常操作（发送、添加成员、放行、改设置）的结果本来就显示在页面上，不再弹成功提示，免得提示挡住输入框；错误提示保留。

### 6. 文档、截图与验收脚本

`apps/docs/content/{zh,en}/docs/guides/playground.md` 与 `first-persona.md` 按新界面改写。文档截图场景（`apps/admin-next/docs-screenshots/playground.shot.ts`、`persona.shot.ts` 与 labels）改为新页面，场景 ID 不变，重新生成了 `playground/hold-pending`、`playground/release-result`、`first-persona/playground-scene` 六张图。全量生成时其余 69 张图只因左下角版本号和「生成于」时间戳不同而变化，按以往提交的做法恢复为原样，只保留这六张和 `manifest.json`。

新增 `apps/admin-next/docs-screenshots/playground-qa.mjs`：对本地 `admin:dev:mock` 夹具拍改前改后的截图矩阵（1440×1000 与 390×844，亮色与暗色），或把主流程录成视频；用法写在 `apps/admin-next/docs-screenshots/README.md`，`AGENTS.md` 里登记了入口。

### 7. Review 与 QA

第一版实现跑了一轮 OCR review，52 条意见逐条核对后，确认成立的 23 条都修了。其中两条高优先级：多张图片并发上传时「发送」提前可用；异步回调在用户切换房间后把页面带回原房间。没有改的：嵌套三元（纯风格）、头像使用色阶（Koi 允许装饰性元素使用色阶）、没有运行的空放行无法单独查看、有暂存但没有待放行消息时「放行」不可用（产品决定）。

独立的 QA worker 录了 29 段流程，报告 1 个主要问题（成功提示挡住输入框）和若干小问题，均已修复；贴边版本上复测的 26 段流程没有新问题。

## 验证

变基到 `origin/develop`（`0361fe8b`）后，在最终提交上运行：

```bash
pnpm run lint                    # 通过，1776 个文件无改动
pnpm run check                   # 通过
pnpm exec vitest run test/admin/playground test/docs apps/admin-next/src/locales test/cli/panel test/im
                                 # 55 个文件、326 个用例全部通过
pnpm run admin:build             # 通过
pnpm run admin:test:e2e          # 48 passed
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify
                                 # 两次都通过：148 个页面、39 张截图、538 个 HTTP 资源；构建后 git status 无新文件
git diff --check                 # 通过
pnpm test                        # 见下
```

`pnpm test`：517 个文件，2715 条通过，10 条失败，9 条跳过。失败都与本改动无关：

- 9 条在 `test/admin/live-invocations.test.ts` 与 `test/admin/live-invocations-lifecycle.test.ts`，都是 `afterThisTest` / `trackTempDirectory` 的 hook 超时。在未改动的 develop（`fd28877d`）上单独跑 `live-invocations-lifecycle.test.ts` 同样失败，是本机原有的问题。
- 1 条是 `test/group-memory/store.test.ts` 的「a keyword search reaches an entry older than thousands of non-matching ones」，全量运行时超过 5 秒超时，单独重跑 9 条全部通过。

`test/admin/playground-inspector.test.ts` 新增三个用例，驱动真实 `AdminServer` 与 `SqliteStore`：时间线把输入关联到放行、把 Bot 输出关联到运行，房间成员里 Bot 的 `is_bot` 为 `true`；单次运行只列出自己的发送，放行触发与回执触发的运行都覆盖；放行详情的 `input_count` 统计它封住的全部输入，而不是已加载的那一页。

界面验收：改前截图取自 develop 上已提交的文档截图；改后截图、`playground-qa.mjs` 的截图矩阵与录屏，以及独立 QA 的录屏都保存在仓库外。

未执行：真实 Telegram 与真实 Provider；「运行中 / 排队中」状态没能在界面上看到（夹具模型几十毫秒就跑完，状态轮询间隔是 2 秒）；超过 50 次运行的下拉翻页没有端到端跑过；失败运行默认展开在贴边版本上只核对了源码（QA 复测时夹具后端中途停了），重试本身在上一轮 QA 里端到端验证过；真实输入法与真机触屏没有测试，输入法只用 CDP 模拟了组字。

## 提交

```txt
d7738626 Rebuild the Playground page as a chat workspace
b91cf180 Add a Playground UI capture script
```
