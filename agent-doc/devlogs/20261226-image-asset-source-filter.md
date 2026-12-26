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

需求只提了三种。`tool` 是另加的：这些图既不是谁手动上传的，也不一定是 AI 生成的，放进哪一类都不对。它们不进参考图区。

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
- 新组件 `apps/admin-next/src/components/image-gallery/source-filter.tsx`，「更多」弹窗与「生图素材」的图片页签共用，默认「全部来源」。
- 列表视图的「来源」列从原始枚举值改为文案，列宽 112 改为 128，否则英文 “Panel upload” 会被截断。
- 弹窗里换来源时，输入框里还没提交的搜索词一起生效。
- 「生图素材」页筛着别的来源时上传图片，筛选回到「全部来源」，刚传的图看得到。
- 顺带修复：手机宽度下，弹窗的「搜索」按钮原先被挤出弹窗。

### 5. 截图场景

`apps/admin-next/docs-screenshots/ui-capture-image-assets.mjs`，用 `UI_CAPTURE_ONLY=image-assets` 单独运行。

## 验证

```bash
pnpm test
# Test Files 704 passed (704)，Tests 3911 passed | 2 skipped (3913)
pnpm run check
# 退出码 0
pnpm exec biome check .
# Checked 2156 files，No fixes applied.
pnpm run admin:test:e2e
# 70 passed
pnpm run docs:build && pnpm run docs:verify
# 退出码 0
git diff --check
# 无输出
```

独立 QA 在带真实图片服务（上游为假）的 fixture 上走了上传、生成、刷新、筛选，参考图区只剩上传的图，各来源的条数与接口一致。

QA 提出但没有改的两处：390×844 下弹窗多了一行筛选，翻页器要往下滚 36px 才完整露出；手机列表视图的空态文案居中在 880px 宽的表格里，落在屏幕外（表格布局原本如此）。

未执行：线上数据库副本上的迁移 079；真实 Telegram / Discord 会话里的入库（来源判定由测试覆盖）；真机浏览器。

## 提交

`1a2501d1` 的标题写的是 devlog，实际包含第 1–4 节的全部代码、测试、文档与本文：原定的代码提交因标题超过 72 字符被 `commit-msg` 钩子拒绝，已暂存的改动随 devlog 一起提交并推送了。

```txt
1a2501d1 docs: add image asset source filter devlog
8e626b3c Add image library scenes to the UI captures
```
