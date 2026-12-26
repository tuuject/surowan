# Surowan - 20261226 图片素材按来源筛选

## 背景

「图片生成」页的参考图区列出素材库里最新的 8 张图。每次生成的输出都会自动入库，所以这一栏很快被 AI 生成的结果占满，管理员和群友自己传的图被挤到后面。需求是：

- 参考图区默认不显示生成结果，只显示手动上传的图。
- 「更多」弹窗与「生图素材」页增加来源筛选：AI 生成、群友上传、面板上传。

改动前 `image_assets.source` 只有 `upload` 和 `generation`。群友在聊天里交给生图的图、工具取回的图（头像、网页图片、MCP 图片）和面板上传的图都记成 `upload`，光加筛选分不出「群友」和「面板」。

## 主要变更

### 1. 素材来源扩成四种

`packages/image-service/src/contracts.ts` 的 `imageAssetSources`：

| 值 | 含义 | 面板文案 |
| --- | --- | --- |
| `upload` | 面板、API、CLI 或 MCP 上传 | 面板上传 |
| `chat` | 群友发的图被用作生图输入 | 群友上传 |
| `tool` | 工具返回的图被用作生图输入 | 工具获取 |
| `generation` | 模型生成 | AI 生成 |

需求只提了三种。`tool` 是另加的，用户看过后决定保留：这些图既不是谁手动上传的，也不一定是 AI 生成的，放进哪一类都不对。它们不进参考图区。

群友回复 Bot 发出的生成图、让它接着改时，这张图会作为新素材再次入库。它仍记为 `generation`：`src/plugins/image/conversations.ts` 的 `isGeneratedMedia` 读 `media.telegram_json` 里的 `generated` 标记，三个平台发送生成图时都会写这个标记。

### 2. 迁移 079

`source` 上有 CHECK 约束，SQLite 不能原地放宽，所以重建 `image_assets`（`@rebuild-tables`，与 076 同一做法）。存量 `upload` 行按桥接层自动取的名字恢复来源：

- `输入图 media-<id>`：对应的 media 行带 `generated` 标记就是 `generation`，否则（包括 media 行已被清理）是 `chat`。
- `输入图 tool-<id>`：`tool`。

素材可能已被改名，所以还会查历史生成快照里记录的名字。改过名又没有任何生成快照引用的素材认不出来，保持 `upload`。

### 3. 列表接口

`GET /api/image/images` 增加 `source`，接受一个或多个值，逗号分隔；空值不筛选，未知值返回 `400 invalid_query`。CLI 的 `image asset list --source` 与 MCP 的 `surowan_image_asset_list` 从同一份 spec 得到这个参数。

### 4. 面板

- 参考图区固定请求 `source=upload,chat`。
- 列表视图的「来源」列从原始枚举值改为文案，列宽 112 改为 128，否则英文 “Panel upload” 会被截断。
- 「更多」弹窗与「生图素材」的图片页签都用 `ImageAssetFilterForm`（`components/image-gallery/asset-filter.tsx`），里面就是其他列表页的 `ListSearchForm`：带标题的「筛选条件」卡片，文字与来源各有标签，点「搜索」或回车才生效，「重置」清空。

第一版在弹窗里把来源下拉框紧挨在搜索框右边，页面则放在工具栏。用户反馈两个条件挤在一起、看不出用途，要求两处都用列表页的常规筛选组件，于是改成现在这样。随之有几处变化：

- 「生图素材」页多了文字搜索（接口原本就支持 `q`）。
- 筛选卡片只属于图片页签，所以页签从工具栏移到卡片上方，并从两个按钮换成 Koi `Tabs`，顺序与「Bot 管理员」页一致。
- 页签与条件写进 URL（`tab`、`search`、`source`），刷新、后退和分享链接都保留；切换页签会清空条件。URL 里不认识的来源按「全部」处理。
- 弹窗的条件只存在本地，每次打开都是空的。
- 弹窗里用的是精简版（`ListSearchForm` 的 `compact`，同样来自用户反馈）：去掉卡片和「筛选条件」标题，输入框直接放在弹窗里，手机上常态展开；768px 起「搜索」「重置」变成第一行输入框右侧的圆角方形图标按钮，悬停有提示。筛选区高度从 206px 降到 62px。
- 弹窗的计数与翻页器移到底栏（`list-page.tsx` 的 `ListDialogFooter`），不随图片滚动。原先在 1864×905 下三排图正好填满，翻页器整个藏在下面，看不出还有下一页。翻页后内容滚回顶部。手机上翻页器单独占一行，只显示首页、当前页和末页。
- 上传图片后，会挡住新图的条件被清掉（只留「面板上传」）。上传按钮拆成 `components/image-assets/upload-button.tsx`，只在图片页签里挂载：上传途中切走页签或离开页面，完成后不会改写当前 URL。
- 手机上，页面的筛选卡片默认收起，与其他列表页相同。
- `ListSearchForm` 去掉行间距：按钮折到输入框下一行时，原先空 50px，现在 26px。所有使用它的页面在窄屏下都会变紧凑，一行放得下时没有变化。

### 5. 截图场景

`apps/admin-next/docs-screenshots/ui-capture-image-assets.mjs`，用 `UI_CAPTURE_ONLY=image-assets` 单独运行。

## 验证

```bash
pnpm test
# Test Files 704 passed (704)，Tests 3911 passed | 2 skipped (3913)
pnpm run check
# 退出码 0
pnpm run lint
# Checked 2157 files，No fixes applied.
pnpm run admin:test:e2e
# 70 passed
pnpm run docs:build && pnpm run docs:verify
# 退出码 0
git diff --check
# 无输出
```

以上是改用列表页筛选组件之后的结果。另用浏览器脚本检查了筛选：没点「搜索」不发请求；文字与来源一起生效；「重置」、回车、回到第 1 页、重开弹窗清空；页面刷新与后退；未知来源；上传途中切页签或离开页面。在 1864、1440、768、390、320 宽、中英文下，卡片内没有溢出。另用 200 张图、17 页的图库检查了弹窗翻页器。文档截图 `images/image-assets` 单独跑过，中英文都通过。

第一版的独立 QA 在带真实图片服务（上游为假）的 fixture 上走了上传、生成、刷新、筛选，参考图区只剩上传的图，各来源的条数与接口一致。

没有改的两处：390×844 下弹窗每页最后一排图要往下滚才看得到；320 宽时翻到中间页，页码会折成两行；手机列表视图的空态文案居中在 880px 宽的表格里，落在屏幕外（表格布局原本如此）。

未执行：线上数据库副本上的迁移 079；真实 Telegram / Discord 会话里的入库（来源判定由测试覆盖）；真机浏览器。

## 提交

`1a2501d1` 的标题写的是 devlog，实际包含第 1–4 节的全部代码、测试、文档与本文：原定的代码提交因标题超过 72 字符被 `commit-msg` 钩子拒绝，已暂存的改动随 devlog 一起提交并推送了。第 4 节的筛选卡片在 `b1fcb949`，弹窗的精简版在 `f4624f1e`，去掉卡片、固定翻页器在 `0b130082`。

```txt
1a2501d1 docs: add image asset source filter devlog
8e626b3c Add image library scenes to the UI captures
b1fcb949 Use the list search form to filter image assets
f4624f1e Add a compact list search form for dialogs
0b130082 Pin the image library's pager and open up its filter
```
