# Surowan - 20261217 面板编辑触发关键词，关键词与时段门控解耦

## 背景

`participation.trigger_keywords` 早就有了：消息里出现关键词，效果和 @ Bot 一样。但它只能手改配置文件，面板里看不到也改不了。而且关键词和时段门控绑在一起：只要写了 `trigger_keywords`，这个 Chat（或全局）就算「有时段规则」，没有活跃时段时只剩显式触发能开桶。想让 Bot 照常聊天、再加几个唤醒词，配置文件里做不到。

需求：

- 面板里能编辑关键词，保存后热生效，不重启；
- 每个 Chat 能单独配，Telegram 页和 Discord 页各有一份全局列表；
- 关键词独立于时段：只配关键词不再打开时段门控；在 ask_only / at_only 以外的模式里，关键词命中都和 @ 一样，跳过主动回复采样和 Decisions 入口闸门。

## 主要变更

### 1. 运行时语义

`src/platform/participation.ts` 的 `ParticipationRule` 新增 `gated`。只有 `active_windows`（包括 `[]`）、`attention_window_seconds` 或一个空的 `participation: {}` 才算门控，`trigger_keywords` 不再算。只配关键词的规则照样编译出来，让直接触发判断（`bucketDirectTriggerKind`，主动回复采样和入口闸门都走它）能看到关键词，但 `gated` 为 false。

- `evaluateParticipation` 遇到不门控的规则直接放行，不记注意力窗口。全局配了关键词以后每个 Chat 都有规则，这条是常走的路径，所以放在暂停查询之前；暂停在批处理时还会再查一次。
- `isConversationActive` 对不门控的规则返回 true，补跑（catch-up）不会把只配关键词的 Chat 当成静默。
- `/status` 对不门控的规则不输出「互动」一行，免得把不受限制的 Chat 报成「静默」。
- ask_only / at_only 的规则发布空关键词。热切换到显式模式时，已经在收集的批次不会因为旧关键词绕过采样和闸门。

这是一个语义变化：原来只配关键词的 Chat 是「只响应触发」，现在是「不限制，关键词等同 @」。手册里相关的描述都按新语义改了。

### 2. 管理 API

- `PUT /api/chats/:id/participation` 的请求体新增 `trigger_keywords`（数组或 `null`），`null` 和 `[]` 都表示去掉这个 Chat 自己的关键词，回到只继承全局。
- 新增 `PUT /api/{telegram,discord}/trigger-keywords`，请求体只能是 `{ trigger_keywords: string[] | null }`，带 `If-Match` revision。值没变时不写文件也不重载，照实返回当前的 saved / active 和 `restart_required`。
- `GET /api/{telegram,discord}` 返回 `trigger_keywords: { saved, active }`。
- 关键词统一在 `src/ingress/admin/participation-keywords.ts` 规范化：去掉首尾空白，拒绝空串，按大小写不敏感去重并保留第一次的写法。写进去的值一定能通过 `check-config`。
- 两条写入路由的请求体上限是 64 KiB（`PARTICIPATION_BODY_MAX_BYTES`）。

写入时保住已有的门控。空的 `participation: {}` 本身会把 Chat 变成只响应触发，往里加关键词如果只写 `trigger_keywords`，块不再为空，门控就悄悄没了：

- 全局：往 `{}` 里加关键词时一起写 `active_windows: []`；
- Chat：往 `{}` 里加关键词时，只有全局本身不门控、这次没有打开显式开关、也没有发 `active_windows: null` 时才补 `active_windows: []`。全局已经门控时不补，否则面板上的「不限制」就去不掉这个 `[]` 了；
- Chat 的 `{}` 收到 `active_windows: null`（面板的「不限制」）时删掉整个块；
- 清空关键词只删 `trigger_keywords` 字段。只有真的删了字段、块变空时才删整个块，原本就是 `{}` 的块不动。

`src/ingress/admin/host-connection.ts` 超过单文件 token 上限，把 bucket 时间和 token 两部分拆到了 `connection-bucket.ts`、`connection-token.ts`。

### 3. 面板

- 新的共用编辑器 `apps/admin-next/src/components/trigger-keywords.tsx`：输入框回车或点「添加」加一个关键词，去掉首尾空白，大小写不敏感的重复项忽略；输入法组字时的回车不算；关键词用可删除的标签显示，长串会折行。输入框里还没按回车的内容，保存时也算进去。
- 会话的参与设置对话框改名为「编辑活跃时间与关键词」，加了关键词一节，下面只读列出继承的全局关键词，提示到本平台（Telegram 或 Discord）页去改。对话框只发用户改过的字段（`participation-patch.ts`），什么都没改就直接关掉，不发请求。
- 初始模式只看这个 Chat 自己的块（`active-hours.ts`），不看合并后的结果；否则继承了全局门控的 Discord 频道，保存「不限制」后再打开会显示成「无固定活跃时段」。「不限制」下面的提示分三种：默认行为、继承全局时段、继承全局门控。
- Telegram 页和 Discord 页新增「触发关键词」面板（`components/telegram/trigger-keywords.tsx`），显示保存值和生效值。草稿未保存时，后台轮询不会覆盖它；草稿固定在开始编辑时的 revision 上，期间文件被别处改过，保存会得到 409，不会把别人的改动盖掉，提示也会告诉用户先点「放弃修改」载入最新值。保存成功后，父组件还没刷新的旧 props 不会把表单拉回去；输入框里有字时轮询不会清空它。脏检查比较的是规范化以后的列表。
- 会话列表展开行里的事实合并全局和 Chat 的关键词，大小写不敏感去重；只有 Chat 自己加了新词时才标成 Chat 的配置。
- 手机宽度下工具栏不再撑出横向滚动，「添加」按钮的文字不会竖排。
- 四种语言（zh-CN、en、de-DE、ar）的文案都补齐了，Discord 页的说明按 Discord 的说法写（@ 提及，没有 `/ask`）。

### 4. 文档

- 手册：`configuration/{telegram,discord,lifecycle}.md`、`guides/{chats,troubleshooting}.md` 按新语义改写，`developer/http/configuration.md` 和 `developer/mcp-server.md` 补了新接口和字段。中英文各一份。
- `README.md`、`skills/surowan-mcp/references/tools.md`、`skills/surowan-utils/references/panel.md`、`packages/admin-surface` 的接口规格、`scripts/docs/interface-catalog/pages.ts` 一起更新。
- 产品自知 `src/platform/prompts/2-product-knowledge.md` 和它的来源记录同步改了。
- 对话框标题变了，`docs-screenshots/labels-{zh,en}.ts` 跟着改，重拍了 `chats/active-hours-ask-only` 的中英文两张图，`manifest.json` 没动。其他 chats 截图只有背景像素不同，没有拷。

### 5. 本地验收脚本

`apps/admin-next/docs-screenshots/` 下新增两个脚本，用法写在同目录 README 的「Local trigger keyword comparisons and QA recordings」一节，产物不进仓库：

- `keyword-flows.mjs`：对着 Discord 版 docs fixture，按场景各拍一张静态图（两个平台页、Telegram 会话列表、群组对话框、Discord `releases` 频道对话框），改前改后按文件名配对；
- `keyword-qa.mjs` 和 `keyword-qa/`：每个流程录一段视频，覆盖 Chat 关键词、显式模式、全局面板、冲突保存和边界情况（超长、很多关键词、390 px 宽、取消、连点保存），结束时还原种子数据。

### 6. 评审与 QA

用 open-code-review 跑了三轮，由 pi 子会话修复：

- 第一轮 40 条。最严重的是往 `{}` 里加关键词会去掉门控；另外修了初始模式、文案、手机布局等问题；
- 第二轮 23 条，修了 R1–R8：全局草稿固定 revision、去掉无变化保存时的重载、对话框只发改过的字段、`{}` + `null` 删块、长标签折行、64 KiB 上限、事实去重、规范化脏检查；
- 第三轮 4 条，修了 3 条：弹窗从别的模式切回时不再因为残留的时段草稿多发 `active_windows`；全局面板保存成功后，父组件还没刷新的旧 props 不会把草稿回滚；轮询不会清掉输入框里还没按回车的内容。第 4 条（事实区生效侧用文件里的全局关键词）是原有设计，列入未修。

另外由 QA 子会话用 `keyword-qa.mjs` 录了四轮：

- 第一轮报的手机宽度横向溢出、「添加」按钮文字竖排、Discord 页说明提到 caption，都修了；「需要重启」提示是 fixture 的 `admin.port` 不一致造成的，不是问题；
- 第二、三轮复核初始模式和三种「不限制」提示；
- 第四轮复核只发改过的字段、冲突保存、大小写重复输入和 300 字符的关键词，都通过。只报了冲突时显示原始英文错误码，改成了四种语言的本地化提示，补录 `tg-global-keywords` 确认。顺手把继承提示里写死的「Telegram / Discord」改成只提当前平台。

没有修、在 PR 里列出的：

- 草稿同步用渲染期调整状态的写法。仓库禁止直接用 `useEffect`，React 文档也认可这种写法；
- Decisions 闸门进行中的调用不会因为刚加的关键词重新判断；
- 已有配置里首尾带空白的关键词，经面板保存后会被去掉空白；
- 会话事实的两侧都读文件里的全局设置，这是原有设计，活跃时段一栏也是这样；全局关键词改了还没生效时，可能掩盖运行中的差异；
- Chat 自己的 `attention_window_seconds` 没有反映到「不限制」的提示里；
- 「无固定活跃时段」和继承全局门控的提示只列了 @、回复和关键词，没提 Telegram 的 `/ask`，而 `/ask` 在这些模式下也能开桶。

## 验证

```bash
git diff --check dd3d7ac5 HEAD
# 无输出
pnpm run lint
# biome lint 2048 个文件、format 2045 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
pnpm test   # 全量
# Test Files 640 passed (640)；Tests 3550 passed | 2 skipped (3552)
pnpm run admin:test:e2e
# 51 passed
pnpm run admin:build
# 通过（只有原有的 chunk 体积提示）
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), …
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts docs-screenshots/chats.shot.ts
# 6 passed；只拷了 chats/active-hours-ask-only 的中英文两张
node apps/admin-next/docs-screenshots/keyword-flows.mjs … before|after
# 6 个场景的改前、改后各一张，逐张看过
node apps/admin-next/docs-screenshots/keyword-qa.mjs …
# 5 个流程全部 EXIT=0（qa4），冲突文案修好后补录 tg-global-keywords 通过（qa5）
```

改前改后截图在本地 `/tmp/surowan-admin-trigger-keywords/shots/{before,after}/`，QA 录屏在 `/tmp/surowan-admin-trigger-keywords/qa4/flows/` 和 `qa5/flows/`，都没有进仓库。

未执行：完整的 `pnpm run docs:screenshots`（`tuning/bucket-timing` 和 `chats/mcp-binding` 在 develop 上就已经失败）；de-DE 和 ar 的界面截图。

## 提交

```txt
ced74a7b Add local capture scripts for the trigger keyword panels
151dcd2a Edit trigger keywords in the admin panel and decouple them from gating
```
