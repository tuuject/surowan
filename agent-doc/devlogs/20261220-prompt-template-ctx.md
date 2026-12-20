# Surowan - 20261220 提示词模板的 ctx 对象

## 背景

PR #184 给提示词编辑器加了「插入变量」菜单之后，用户提出：需要一个 `ctx` 对象，带上当前聊天平台、群组名称和群组 id，这样系统提示词里的片段可以按场景生效。mustache 没有相等比较，所以每个字段都要有可以直接判断的布尔值，比如有 `platform` 就要有 `is_telegram`、`is_discord`。

和用户确认后的取舍：

- 只给类型布尔：`ctx.is_telegram`、`ctx.is_discord`、`ctx.is_playground`、`ctx.is_private`、`ctx.is_group`，加上字符串 `ctx.platform`；
- 不提供群 id，因为针对某个群的内容本来就该写进这个群自己的会话提示词；
- `ctx.group_name` 保留，但只作为字符串，不做布尔版本；
- 开新 PR，叠在 #184 上。

要支持 `{{#…}}` 区块，模板引擎必须换成 mustache 语法，也就是 slim-system-prompt 设计里的 Phase 1：关闭 HTML 转义，未知名字渲染为空并在面板里告警，语法错误仍然拒绝保存。

## 主要变更

### 1. 模板引擎

`src/platform/prompt-template.ts` 按目录布局规则（同前缀三个以上文件要建目录）移到 `src/platform/prompt/`：`template.ts` 放类型和 `EMPTY_PROMPT_TEMPLATE_CONTEXT`，`template-engine.ts` 放引擎，`prompt-markdown.ts` 改名为 `prompt/markdown.ts`。

- 解析用 `Mustache.parse`，并关闭 `Mustache.templateCache`（replay 覆盖最长 65,536 字符，不该常驻进程级缓存）。
- 渲染不用 `Mustache.render`，改为自己遍历 token。名字只按白名单解析（`PROMPT_TEMPLATE_KEYS` 加上 `agent`、`vision`、`ctx` 三个容器），未知变量检查共用同一个 `resolveName` 和帧栈，所以渲染和告警的判断不会分叉。
- 区块语义按 mustache.js 来：布尔为真时不压帧（区块里的 `{{.}}` 指向外层对象，会被报告为未知）；字符串非空时压入值帧（`{{#ctx.group_name}}{{.}}{{/ctx.group_name}}` 输出群名）；容器区块压入对象帧；`{{^…}}` 不压帧，容器上的反向区块永远不渲染；partial 输出空。
- 只解析一次：先校验嵌套深度（超过 32 层拒绝），再渲染同一批 token。空的标签名（`{{ }}`、`{{# }}` 等）按语法错误处理，空注释仍然合法。解析器报错会折叠空白并截断到 160 个码点。
- 只含变量的旧模板渲染结果逐字节不变，稳定系统提示词的缓存和会话保留的历史不受影响。

为什么不直接用 `Mustache.render`：第二轮评审指出，用探针脚本也复现了三个会让整个调用失败的问题：

```text
"{{{ctx}}}"                        THROWS Cannot convert object to primitive value
"{{& agent}}"                      THROWS 同上（三重括号和 & 绕过 escape 回调）
"{{hasOwnProperty}}{{timezone}}"   THROWS cache.hasOwnProperty is not a function
```

此外 `{{agent.model.length}}` 会渲染出字符串长度，而告警说它是未知变量。`test/prompts/template.test.ts` 里有一组对拍测试，用同一批模板（独立成行的区块、注释、改分隔符、嵌套、反向区块、所有变量）分别跑自写渲染器和 `Mustache.render`，要求输出一致，保证独立行空白处理和规范相同。

### 2. ctx 的取值

- `src/context/builder/index.ts` 在查询里多取 `c.title AS chat_title`，由 `ContextIdentity.chatTitle` 构造 `ctx`。群名会把控制字符和换行折叠成空格、去掉首尾空白，再按码点截断到 128 个（不会切开 emoji 的代理对）。
- 平台布尔来自 `src/platform/im-host/identity.ts` 的 `hostKindFlags`。Playground 房间在库里存为 `group`，所以 `ctx.is_group` 为真。
- 没有会话的提示词（mouthpiece、doctor）用 `EMPTY_PROMPT_TEMPLATE_CONTEXT`：平台为空，布尔全是假。
- replay 的 `template_values` 带上 `ctx`，预览能看到当时的取值。

### 3. 未知变量告警

- 未知名字不再拒绝配置或面板保存。`src/platform/config/prompt-template-warnings.ts` 汇总全局层和每个已配置会话层的未知名字，供两处使用：配置加载时追加到 `loaded.warnings`（`check-config` 和启动日志能看到），以及常驻告警 `prompt_template_unknown_variable`（`src/platform/warning-catalog.ts`，分类 `config`）。
- 解析结果按 `RawConfig` 对象用 `WeakMap` 缓存。配置重载会整体替换这个对象，不会原地修改，所以首页每 10 秒轮询一次告警，也不会每次重新解析所有提示词。
- 缓存的是未截断的原始名字。每次输出时先用当前的 `SecretStore` 脱敏，再截断到 64 个码点：`SecretStore` 已知的密钥值会在运行中增多，不能把脱敏后的结果缓存下来；先截断再脱敏，又可能把密钥切成两半而匹配不上。启动日志 `config_warnings` 也会再脱敏一次。
- 面板告警卡片：全局层受影响时链到全局编辑器；只有一个 Telegram 会话受影响时，直接链到这个会话的编辑器（`/prompts?chat=<id>`）；详情里每个 Telegram 会话都能点进去，会话 id 用 `TechText` 包住，阿拉伯语界面里负号不会跑到数字另一侧。Discord 频道提示改为「编辑 `instructions_file` 所指向的 Markdown 文件」。

### 4. 编辑器菜单

- 「插入变量」菜单新增「会话」组。字符串项照旧插入 `{{ ctx.platform }}`；布尔项用选区包成 `{{#ctx.is_group}}…{{/ctx.is_group}}`，没有选区时插入一对标签，光标停在中间。
- `MarkdownInsertHandle` 新增 `wrapSelection`，用 `changeByRange` 支持多选区。插入和包裹都可以传 `{ bracePadding: true }`，只有模板菜单会传：插入点紧挨着字面 `{` 或 `}` 时补一个空格，避免和标签拼成 `{{{…}}}`（选中 `{"x":1}` 里的 `"x":1` 再包裹就会出这个问题）。生图工作台的引用插入不受影响。
- `PromptEditor` 的 key 加上 `file.content_hash`：保存冲突导致文件内容被重新拉取、而已应用版本没变时，编辑器也会重挂载，不再沿用旧的光标历史。

### 5. 文档与文案

- `configuration/agent.md` 中英文补上 `ctx` 各字段、区块写法、未知变量的行为（区块名未知时 `{{#…}}` 跳过、`{{^…}}` 总是包含），以及群改名会让下一次运行重新渲染、并重建一次保留的上下文。`guides/first-persona.md` 同步了菜单的说明。
- 四种语言的 `pages/prompts.ts` 和 `pages/warnings.ts` 补了新键。阿拉伯语的 Playground 统一用导航里的 `الملعب`，告警正文里的 `{{#…}}` 和 `{{^…}}` 两侧加了 U+2066/U+2069 方向隔离符。
- `packages/cli/REFERENCE.md` 和 `skills/surowan-utils/references/replay.md` 更新了 replay 里 `template_values` 的形状，`skills-lock.json` 的哈希随之变化。
- 文档截图 `first-persona/prompt-editor` 重拍后，和已发布的版本只差时间戳那一小块（截图里菜单是收起的），所以没有替换。

### 6. 本地验收脚本

`apps/admin-next/docs-screenshots/prompts-qa.mjs` 新增两个只在 after 阶段拍的场景：`wrapped-global`（全选后选 `ctx.is_group`，断言整段被包住，并且焦点还在编辑器）和最后执行的 `warning-unknown`（保存带 `{{ agent.nick }}` 的全局提示词，到「警告」页按完整名字断言后拍整页，然后在 `finally` 里恢复原文）。每次运行都会通过 mock 新增提示词版本，所以 README 写明了第二次运行前要重启 mock。before 组直接复用了 #184 的 after 组（20 张），after 组 28 张，产物在 `~/.cache/surowan-qa/prompt-template-ctx/`。

### 7. 实现方式与评审

实现仍然交给 Lody 里的 pi 子会话（Pi 配置，thinking high），主会话负责定方案、核实评审意见、拍截图和收尾。

- open-code-review 第一轮 14 条，修了 12 条：上下文帧栈、反向区块不压帧、`{{.}}` 的已知范围、Discord 告警不该链到提示词页、`overflowWrap`、测试夹具等。另有 3 点按设计不改，见下文。
- 第二轮 21 条，其中 2 条 high、多条 medium，就是上面那三个崩溃，加上渲染和告警判断不一致。主会话用探针复现后，让 pi 改为自写渲染器，同时处理名字限长、按配置快照缓存、按码点截断、校验报错原文透传、括号补空格、按会话跳转、RTL 和文案。
- 第三轮 20 条，主要修了：括号补空格改为只有模板菜单启用（否则会改动生图工作台的插入）、包裹的内侧边界、空标签名、解析报错限长、告警名脱敏、目录 catalog 缺 `<chat>` 标签导致 `TechText` 没生效、阿拉伯语方向隔离、中文提示语。主会话自己改了验收脚本（`finally` 恢复、完整名字断言、README 说明）。
- pi 第一版脱敏把 `redact` 一路传进了配置加载和重载，还按 redactor 缓存脱敏结果。主会话核实后发现：启动时 `SecretStore` 还是空的，重载产生的 `loaded.warnings` 没有任何地方使用，而缓存会在后来认识的密钥上过期。于是收窄为现在的做法：原始名字按配置缓存，每次输出时先脱敏再截断。

按设计不改：

- 字面上落单的 `}}`：mustache 把它当普通文本；
- 菜单不跟踪 `{{=<% %>=}}` 改过的分隔符；
- 交叉的区块标签由保存时的语法校验拦下；
- `{{#.}}` 写在根上时什么都不渲染，并会被报告为未知（和 mustache.js 不同，因为根对象不在白名单里）；
- 提示词文件是符号链接时面板保存不了，这是改动前就有的限制，保存时的报错会说明；
- `ctx.group_name` 由群管理员设定，可能被用来写提示词注入：要运营者自己写进模板才会出现，文档写明了来源以及清理和截断规则，没有另外加不可信数据的包装。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome：Checked 2063 files / 2060 files，No fixes applied
pnpm run check
# tsc（CLI、server、admin-next）与 docs check 通过
pnpm test
# Test Files 647 passed (647)；Tests 3593 passed | 2 skipped (3595)
pnpm --filter surowan-admin-next run build && pnpm run admin:test:e2e
# 53 passed（第一次漏了 build，global-setup 找不到 dist/index.html；构建后重跑通过）
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), …
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "first-persona/prompt-editor"
# 2 passed；和已发布截图只有时间戳区域不同，未替换
pnpm install --frozen-lockfile
# Lockfile is up to date
node apps/admin-next/docs-screenshots/prompts-qa.mjs after|compare …
# after 28 张、compare 20 张，看过菜单、包裹、告警页
```

未执行：完整的 `pnpm run docs:screenshots`；真实部署环境验收。

## 提交

```txt
c924954f Add a ctx object to prompt templates for per-platform sections
3bf9e8ee chore: add section wrap and warning scenes to the prompts QA script
```
