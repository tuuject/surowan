# Surowan - 20261221 管理面板移除德语与阿拉伯语

## 背景

德语和阿拉伯语是 2026-11-14 加进管理面板的（`agent-doc/devlogs/20261114-admin-de-ar-i18n-stress.md`），用来给 Koi 组件库做压力测试：德语测长文案，阿拉伯语测 RTL 布局和 CLDR 六种复数。现在这件事由 Koi UI 项目自己承担。面板这边留着四套 catalog，每加一条可见文案就要同步四份，阿拉伯语还得补 `_zero`/`_two`/`_few`/`_many`，开发时白白多花 token。

本次只保留 English 与中文。约束：之前在浏览器里选过德语或阿拉伯语的用户要回退到英文，不能跟着浏览器语言走。

## 主要变更

### 1. 删除两套 catalog 与语言入口

删掉 `apps/admin-next/src/locales/de-DE/` 和 `apps/admin-next/src/locales/ar/`，`resources.ts` 只组装 `en` 与 `zhCN`。`apps/admin-next/src/lib/i18n.ts` 里 `AppLanguage` 缩成 `'en' | 'zh-CN'`，`LANGUAGES`、`LANGUAGE_LABELS` 跟着收窄。头部语言菜单和面板偏好页都读这两个常量，所以只剩两项。

### 2. 旧偏好回退到英文

`localStorage['admin-language']` 里存的 `de-DE` / `ar` 不再落进「无法识别的值 → 跟随浏览器语言」这条路，直接解析成英文：

```ts
// apps/admin-next/src/lib/i18n.ts
const RETIRED_LANGUAGES: readonly string[] = ['de-DE', 'ar'];
// ...
    if (stored !== null && RETIRED_LANGUAGES.includes(stored)) {
      return 'en';
    }
```

这里不改写存储，用户下次手动选语言时自然覆盖。浏览器语言以 `de`、`ar` 开头的，现在也落到英文；其他未识别的存储值（例如 `de-AT`）仍按原样忽略、跟随浏览器语言。

### 3. 去掉按语言切换方向的那一层

没有 RTL 界面语言以后，这些都成了死代码，一并删除：

- `i18n.ts` 里的 `TextDirection`、`LANGUAGE_DIRECTIONS`、`directionFor`，以及对 `<html dir>` 的写入（现在只写 `lang` 和标题）。
- `apps/admin-next/src/components/app-direction.tsx`（`useTextDirection` 和包 Koi `DirectionProvider` 的 `AppDirectionProvider`），`main.tsx` 不再包这一层。Koi 在没有 provider 时默认 `ltr`。
- Playground 的房间标题去掉 `dir={direction}`，输入框改成 `dir={draft.length === 0 ? 'ltr' : 'auto'}`，和原来在中英文下的行为一致。
- `icons.tsx` 的 `icon()` 去掉 `mirrored` 参数（只有 `LogoutIcon` 用过），两处折叠箭头删掉 `[dir="rtl"]` 的反向旋转。
- 费用图和 `ChartCard` 上为「阿拉伯语界面下时间轴仍 LTR」加的 `dir="ltr"` 隔离去掉。

技术字符串的 bidi 隔离留着：`TechText`、`TimeText`、输入框上的 `dir="ltr"`、自由文本的 `dir="auto"`、Prompt 编辑器的 `perLineTextDirection`。界面语言不再有 RTL，但 Chat 标题、成员名、Prompt 里仍可能是阿拉伯语或希伯来语。几处注释从「阿拉伯语界面」改成「右到左的自由文本」。

### 4. Catalog 类型与测试

`apps/admin-next/src/locales/catalog.ts` 只剩一个纯结构的 `Catalog<T>`。`CompleteCatalog` 和可选 CLDR 变体键都是给阿拉伯语用的，删掉了。`catalog.test.ts` 去掉德语、阿拉伯语和「阿拉伯语六种复数齐全」那条用例，以及只服务它的 `MANUAL_PAIR_KEYS`。键集合、插值变量、标签和复数渲染这几项检查仍对中文执行。`i18n.test.ts` 改为断言存储的 `de-DE` / `ar` 和德语、阿拉伯语浏览器都得到 `en`，删掉方向用例。

### 5. QA 脚本、e2e 与文档

- `docs-screenshots/*-qa.mjs`、`discord-flows` 的语言列表和报错文案只剩 `zh-CN`、`en`，`playground-qa.mjs` 删掉德语、阿拉伯语的示例文案。
- `e2e/01-routes.e2e.ts` 的「德语表头 + 七位数总额」用例去掉德语初始化，改名为只测七位数总额，480px 容器边界的覆盖还在。
- 两份用户手册 `guides/admin.md` 第 12 节改为两种语言，并写明选过德语或阿拉伯语的浏览器会显示英文。
- 新增 `docs-screenshots/language-qa.mjs`：拍头部语言菜单（每种界面语言一张）和存储了已下线语言的首页，用 `nav-qa.mjs compare` 配对，在 `docs-screenshots/README.md` 登记。单独一个 chore 提交。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome lint 1992 files / format 1989 files，No fixes applied.
pnpm run check
# root tsc、cli、admin-next、docs check 全部通过
pnpm test
# Test Files 651 passed (651)；Tests 3614 passed | 2 skipped (3616)，退出码 0
pnpm exec vitest run apps/admin-next/src/lib/i18n.test.ts apps/admin-next/src/locales/catalog.test.ts
# Test Files 2 passed；Tests 13 passed（最后几处注释改动之后重跑）
pnpm run admin:build
# 构建成功
pnpm run admin:test:e2e
# 53 passed，退出码 0（含改名后的 seven-digit totals 用例）
node apps/admin-next/docs-screenshots/language-qa.mjs before|after http://127.0.0.1:5273 http://127.0.0.1:<fixture> ~/.cache/surowan-qa/remove-de-ar-locales
node apps/admin-next/docs-screenshots/nav-qa.mjs compare ~/.cache/surowan-qa/remove-de-ar-locales
# before 对着 69542aa7 的 detached baseline worktree 的 mock，after 对着本分支的 mock：
# 语言菜单从四项变成两项；存储 ar 的浏览器从 RTL 阿拉伯语界面变成 LTR 英文界面，存储 de-DE 的从德语变成英文
```

未执行：真实部署环境里已存有 `de-DE` / `ar` 偏好的浏览器升级后的回退验收（本地用 mock 和 `localStorage` 预置模拟过）。

## 提交

```txt
ba925a36 Drop the German and Arabic admin panel languages
9e3bafce chore: add a language menu and stored-language QA script
```
