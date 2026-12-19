# Surowan - 20261220 提示词编辑器快速插入模板变量

## 背景

面板反馈（`/prompts` 页「全局提示词」标题处）：需要一个快速插入配置项模板片段的入口。

提示词模板引擎 `src/platform/prompt-template.ts` 只认六个变量：`agent.nickname`、`agent.provider`、`agent.model`、`vision.provider`、`vision.model`、`timezone`，写错名字保存时会被拒绝。全局提示词和会话提示词都按这套变量渲染（`src/platform/agent-prompt.ts`）。在这次改动之前，变量名只写在手册 `guides/first-persona.md` 和 `configuration/agent.md` 里，编辑器旁边没有任何提示，管理员只能凭记忆手敲。

## 主要变更

### 1. 「插入变量」菜单

编辑器所在 Panel 的 `action` 位（标题行右侧）新增 `TemplateVariableMenu`（`apps/admin-next/src/components/prompts/template-variable-menu.tsx`）。全局和会话两种范围共用；文件还在加载或加载失败时按钮禁用。

- 菜单用 Koi `Menu` 的分组：主模型 / 图片识别模型 / 其他，组名沿用模型页的角色叫法。每项显示等宽的 `{{ key }}`（`dir="ltr"`，阿拉伯语界面也保持左到右）和一句说明。`vision.*` 在没有配置图片识别模型时渲染为空串，说明里写明了。
- 插入的写法和手册一致，括号内带空格：`{{ agent.nickname }}`。
- `textValue` 用不带括号的变量名。Base UI 的键盘首字母跳转从这段文本开头匹配，如果用 token，每项都以 `{{ ` 开头，就跳不过去。

页面用 `useRef<MarkdownInsertHandle>` 拿到插入句柄，经 `PromptEditor` 透传给 `MarkdownInput`，和生图工作台的写法相同。`PromptEditor` 按已应用版本加 key，保存或恢复后会重挂载，句柄跟着重新赋值。

### 2. 焦点

目标：选中变量后焦点留在编辑器里，可以接着打字；点别处关闭菜单时，焦点留在点到的地方；按 Esc 回到触发按钮。

- 菜单设为 `modal={false}`，不传 `finalFocus`。Base UI 1.9 里只要 `finalFocus` 是函数，就算显式指定（`FloatingFocusManager.mjs` 的 `hasExplicitReturnFocus = explicitReturnFocusRef.current ?? typeof returnFocusValueOrFn !== 'boolean'`），关闭时一定会把焦点拉回去。第一版用回调加标记实现，结果点备注框关菜单时焦点被拽回按钮，于是去掉了。
- 不传 `finalFocus` 时还有一个问题：菜单项在 `onSelect` 返回后会同步聚焦自己。所以 `insertAtCursor` 除了同步调用 `view.focus()`，还在 microtask 里再聚焦一次（`apps/admin-next/src/components/prompts/markdown-input.tsx`）。
- 两种插入事务都带 `scrollIntoView: true`。编辑器从没获得过焦点时，插入会追加到末尾，长提示词的末尾可能在 640px 可视区以外。这一条对生图工作台的引用插入同样生效。

```ts
if (touched || view.hasFocus) {
  view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true });
} else {
  // ...
}
view.focus();
queueMicrotask(() => view.focus());
```

### 3. 变量表防漂移

面板不能引用服务端代码，所以变量表在 `apps/admin-next/src/components/prompts/template-variables.ts` 里单独维护一份。`prompt-template.ts` 新增导出 `PROMPT_TEMPLATE_KEYS`（`Object.keys(TEMPLATE_VALUES)`，行为不变）。`test/prompts/admin-template-variables-parity.test.ts` 检查两边的键集合一致、面板侧没有重复，并且每个插入的 token 都能通过 `validatePromptTemplate`。以后服务端加变量而面板没跟上，这个测试会失败。

### 4. 文案与文档

- 四种语言（en、zh-CN、de-DE、ar）的 `pages/prompts.ts` 各加了 10 个键。
- `guides/first-persona.md` 中英文各补一句「点编辑器右上角的插入变量」。产品自知 `2-product-knowledge.md` 里没有提到模板变量，不需要重新烘焙。
- 重拍了文档截图 `first-persona/prompt-editor` 的中英文两张（新按钮出现在截图里），`manifest.json` 没动。
- `pages/prompts.tsx` 加上菜单后超过了单文件 5,000 token 的提交上限，所以菜单拆成了独立组件，页面只剩一行引用。

### 5. 本地验收脚本

新增 `apps/admin-next/docs-screenshots/prompts-qa.mjs`，用法登记在同目录 README 的「Local Prompts page comparisons」一节。它对着 `admin:dev:mock` 拍 `/prompts` 页：全局范围和第一个会话的整页，390px 宽的全局范围，亮暗两套；另有两个只在 after 阶段拍的场景，一个是菜单展开，一个是在文本开头插入 `{{ agent.nickname }}` 之后（token 没落在光标处，或者编辑器丢了焦点，这个场景就会失败）。`compare` 把改前改后拼成对比图。产物放在 `~/.cache/surowan-qa/prompt-template-insert/`，不进仓库。

### 6. 实现方式与评审

这次的实现交给了 Lody 里的 pi 子会话（Pi 配置，thinking high），主会话负责定方案、评审和收尾。

- pi 第一轮按 brief 完成了菜单、透传、变量表、对齐测试、文案、文档和截图场景。
- open-code-review 第一轮 4 条：两条 medium 是 `finalFocus` 回调的焦点问题（对照 Base UI 源码核实属实），两条 low 是首字母跳转和截图场景断言太松。全部交给 pi 修。pi 发现去掉 `finalFocus` 后菜单项会抢回焦点，于是加了 microtask 再聚焦。
- 主会话自己改了文案：「主模型使用的模型」改成「主模型的模型 ID」，两个 `vision.*` 补上「未配置时为空」。
- open-code-review 第二轮 6 条（1 medium、5 low），主会话直接修：截图场景把光标放到文本开头并断言整段内容；中文和阿拉伯语的模型角色名对齐模型页；德语改成 `ohne Spitznamen`；插入时滚动到光标处。
- 主会话另外用一段 Playwright 脚本在全局和会话两种范围下各验了 5 项：光标在中间时插入并继续输入、点备注框关闭菜单、Esc 回到按钮、纯键盘打开菜单加首字母跳转再回车插入、没有路由错误。两次运行都是 10/10。

没有做的：

- 菜单里不显示变量当前解析出的值（需要额外读运行配置，超出这次范围）；
- 没有录交互视频，交付的是菜单展开和插入后的静态截图，加上上面那段脚本的结果；
- de-DE、ar 只有 pi 拍过一轮 after 截图，最终版只拍了 zh-CN 和 en。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome lint 2060 个文件、format 2057 个文件，无问题
pnpm run check
# tsc（CLI、server、admin-next）与 docs check 通过
pnpm exec vitest run test/prompts apps/admin-next/src/locales test/file-token-limit.test.ts
# Test Files 11 passed (11)；Tests 53 passed (53)
pnpm exec vitest run test/docs
# Test Files 12 passed (12)；Tests 134 passed (134)
pnpm test   # 全量，最终代码（第二轮修复和拆出菜单组件之前也跑过一次，结果相同）
# Test Files 646 passed (646)；Tests 3572 passed | 2 skipped (3574)
pnpm run admin:test:e2e
# 53 passed（第一次跑时本地 mock 占着 5273，30-dev-mock 用例端口冲突；停掉 mock 后重跑全部通过）
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), …
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "first-persona/prompt-editor"
# 2 passed；只拷了 first-persona/prompt-editor 的中英文两张
node apps/admin-next/docs-screenshots/prompts-qa.mjs before|after|compare …
# before 12 张、after 20 张、compare 12 张，逐张看过
```

未执行：完整的 `pnpm run docs:screenshots`；真实部署环境验收。

## 提交

```txt
944b1a33 chore: add prompts page capture script
12f668a2 Insert prompt template variables from the prompts editor
c4addc48 chore: capture the prompt variable menu in the prompts QA script
1d69c20f docs: reshoot the prompt editor screenshot with the variable menu
ae77f3b1 chore: document the prompts QA script
```
