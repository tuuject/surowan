# Surowan - 20261216 面板导航重新分组与「钥匙链」改名

## 背景

改动前，面板导航有八组：监控（概览、警告、费用）、活动（运行记录、批改、上下文、消息、虚拟群聊、嘴替）、数据、媒体、机器人、Telegram、Discord、系统。「活动」一组里既有排查运行的页面，又有原始消息和两个交互工具，用途不一致。

需求：

- 运行记录、批改、上下文移到「监控」，「监控」改名为「观测」；
- 消息移到「数据」；
- 新建「工具」分组，放虚拟群聊和嘴替；
- 「媒体」改名为「图片生成」；
- 「系统」下的「密钥」改名为「钥匙链」。

## 主要变更

### 1. 导航定义

`apps/admin-next/src/nav.ts` 的 `NAV_GROUPS` 是侧栏、水平导航和手机抽屉共用的唯一来源。改后顺序：观测、数据、工具、图片生成、机器人、Telegram、Discord、系统。

- `monitor` 改名为 `observability`，在概览、警告、费用后面接上运行记录、批改、上下文；
- 「数据」组的第一项改为消息，后面是原有的记忆、群聊记忆、辞典、提醒、循环闹钟；
- 新的 `tools` 组用 `WrenchIcon`，放虚拟群聊和嘴替；
- `media` 改名为 `imageGeneration`，页面不变；
- `activity` 组清空后删掉。`ActivityIcon` 还在群聊记忆进度面板里用，图标本身保留。

分组键用在 `layout.navGroups.<key>` 文案和 `group:<key>` 菜单值上，菜单值不持久化，所以直接改名，不留旧键。路由和页面键都没变，书签和面包屑不受影响。

文档注释里「和 pre-Koi 侧栏的分组、顺序一致」这句已经不成立，删掉了。

### 2. 文案

四种语言的 `apps/admin-next/src/locales/*/layout.ts` 都换成了新的分组键：

| 键 | zh-CN | en | de-DE | ar |
| --- | --- | --- | --- | --- |
| `observability` | 观测 | Observability | Beobachtung | الرصد |
| `tools` | 工具 | Tools | Werkzeuge | الأدوات |
| `imageGeneration` | 图片生成 | Image generation | Bildgenerierung | توليد الصور |

中文的 Keychain 页从「密钥」改为「钥匙链」，侧栏的 `layout.nav.keychain` 和页面标题 `pages/keychain.ts` 的 `title` 一起改了。面包屑的约定是侧栏和页面标题用同一个名字，只改一处就会对不上。其他语言原本就叫 Keychain / سلسلة المفاتيح，没有动。「API 密钥」以及表单里泛指凭据的「密钥」不是这个页面，也没有改。

### 3. 文档与截图

- `apps/docs/content/{zh,en}/docs/guides/admin.md` 的任务地图按新分组重写。仍是八组、三十五页，「工具」一行写的是嘴替的实际用途：用 Bot 的口吻起草一段话，由人手动发出。
- 中文手册里所有指这个页面的「密钥」都改成了「钥匙链」：`guides/admin.md`、`mcp.md`、`image-generation.md`、`troubleshooting.md`、`tuning.md`、`web-search.md`、`configuration/secrets.md`。`packages/cli/README.md` 和 `skills/surowan-utils/references/panel.md` 里的「面板『密钥』页」也一起改了。
- 「媒体 → 图片设置」改为「图片生成 → 图片设置」，英文的 Monitor group 改为 Observability group。
- `apps/admin-next/docs-screenshots/labels-zh.ts` 的 `keychain.title` 改为「钥匙链」，否则 `admin/keychain` 截图找不到标题。

整视口截图都带着侧栏，所以完整跑了一次 `pnpm run docs:screenshots`。72 个用例通过，4 个失败，都和导航无关，在 `origin/develop` 上就已经坏了：

- `tuning/bucket-timing`：Telegram 页现在有两个「保存并应用」按钮，用例里的定位器命中了两个元素；
- `chats/mcp-binding`：会话行菜单里等不到「MCP 服务器」菜单项，超时。

因为有失败用例，teardown 拒绝发布。这次只从 staging 目录拷了带侧栏的 22 个场景（中英文各一份，共 44 张 PNG），`manifest.json` 没有动。`tuning/bucket-timing` 拍不出来，它在仓库里的旧图还是旧的侧栏。

### 4. 导航验收脚本

新增 `apps/admin-next/docs-screenshots/nav-qa.mjs`，用法写在同目录 README 的「Local navigation comparisons」一节。它对着 `pnpm run admin:dev:mock` 展开全部分组，在 1440 × 2000 视口下拍桌面侧栏，亮暗主题各一张，默认拍 zh-CN 和 en。`compare` 子命令把同名的改前、改后两张图左右拼在一起。产物写在系统临时目录，不进仓库。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome lint 2029 个文件、format 2026 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
pnpm test   # 全量
# Test Files 636 passed (636)；Tests 3510 passed | 2 skipped (3512)
pnpm run admin:test:e2e
# 51 passed
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references), …
pnpm run docs:screenshots
# 72 passed，4 failed（tuning/bucket-timing、chats/mcp-binding 的中英文两份，develop 上已有的问题，见上文）
node apps/admin-next/docs-screenshots/nav-qa.mjs before|after|compare …
# 拍了 zh-CN、en 的亮暗主题各 4 张，逐张看过对比图：分组、顺序和「钥匙链」都符合需求
```

对比图在本地 `/tmp/surowan-nav-qa/compare/`，没有进仓库。

未执行：de-DE 和 ar 的界面截图；上面两个和导航无关的截图用例没有修。

## 提交

```txt
49ba128b Add a local QA capture script for the navigation sidebar
da1cc1fd Regroup the admin panel navigation
```
