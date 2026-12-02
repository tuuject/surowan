# Surowan - 20261202 生图网格与提示词素材共享

## 背景

用户在 Admin Panel 提出四条反馈：

1. `/image-assets` 不应只能给提示词素材改名，还要能改正文，并决定 Agent 能否使用。
2. 参考图库要有网格视图，以大图为主、名称为辅。
3. `/image-generations` 也要能按图片浏览生成记录。
4. 生成详情的面包屑改为「任务详情」，移除显示短 UUID 的页标题，把状态移入「概要」。

用户随后确认：参考图库和生图记录默认使用网格，仍保留表格选择。

## 主要变更

### 1. 提示词素材默认私有，管理员可按条共享

`src/store/migrations/069_image_prompt_agent_visible.sql` 给 `image_prompts` 增加 `agent_visible INTEGER NOT NULL DEFAULT 0`。新旧素材都默认私有。管理员可在提示词素材表点「编辑」，修改名称、正文或「Agent 可以使用这个素材」。保存只发改动字段；没改则直接关闭。每次打开都重新读入当前素材，保存后刷新工作台的提示词预览。

`PUT /api/image/prompts/:id` 接受 `agentVisible`。未归档的私有素材仍可用于管理员提交，但不能从 Agent 查询结果发现或通过 Agent 的 `{{prompt:<id>}}` 引用。

### 2. Agent 查找共享素材，提交时重新校验

只读能力 `search_prompt_assets` 走 `execute`，只列出共享且未归档的素材。搜索匹配完整正文、名称等字段，按字节预算分页；结果只显示正文前 600 字符以内的预览，并附原长度与是否截断。用素材 ID 引用时，仍展开完整正文。场景重放只在注册了该能力时加载素材快照，用同一结果格式模拟搜索，不执行真实生图。

提交时逐项校验 `{{prompt:<id>}}`。私有、已归档或未知素材以 `prompt_asset_unauthorized` 拒绝并审计。转换会话图片后仍会复查授权，所以转换期间撤回共享不会继续创建生成任务。

展开后的提示词最多 32,000 字符，管理员的解析预览与提交同样受限。越限以 `prompt_too_long` 拒绝；Agent 先做长度预检，超限时不转换会话图片。创建记录时再次检查，避免在等待图片转换时正文被改长。

### 3. 网格、任务详情与图片预览

参考图库和生图记录用 Koi 分段控件切换网格和表格。两页分别记住选择；提示词素材仍是表格。两种视图复用现有查询和分页。任务详情页用「任务详情」作面包屑，不再显示 UUID 标题；「概要」显示状态，重试仍在页顶。排队或执行中的生成记录仍每 3 秒刷新。

`GET /api/image/images/:id/content?variant=preview` 返回最长边 640 像素的 WebP，只缩小、不放大。预览采用 `Cache-Control: private, no-cache`、`Vary: Cookie, Authorization` 和强 `ETag`。命中 `If-None-Match` 也要重新验证身份并确认文件存在；验证通过才返回 `304`，不解码原图。服务端从磁盘路径异步解码，最多同时转换 4 张，每张解码上限 4,000 万像素；转换失败返回 `image_preview_failed`，缺文件仍返回 `404`。原图接口仍用 `private, no-store`，缩略图失败会尝试加载原图一次，详情始终保留打开原图的链接。

### 4. 两轮审阅与基线更新

- 第一轮：限制 Agent 搜索返回的正文大小，增加提示词展开上限及重放搜索，提供小尺寸预览，修复编辑时的输入锁与预览缓存，给重复的生成卡片补上可区分的无障碍名称，并改进截图脚本。
- 第二轮：撤回预览长时间免校验的缓存策略，加入 ETag 复验、转换并发及像素上限；区分转换失败和缺图；预览加载失败时回退原图。提示词超限在输入图转换前拒绝；重放按需加载素材，并同步线上搜索参数校验。截图按素材 ID 等待正确的图片。
- 交付时合并三次代码提交，确认合并前后提交树一致。随后变基到 `develop` 的 `da4a80a7`，保留上游运行时工具调用 ID 与 `ToolError` 行为。上游已用 `068` 增加 `provider_tool_call_id`，本功能的提示词迁移改用 `069`，并更新迁移测试和说明。按上游锁文件重装依赖；本功能没有新增依赖或配置项。

## 验证

定向回归测试先写后实现，覆盖迁移后的私有默认值、授权与审计、搜索分页及重放、长度边界、认证后的缓存复验、解码失败以及旧原图接口。变基后在 macOS、Node 26.13.1、pnpm 12.11.2 下重跑：

```bash
CI=true pnpm install --frozen-lockfile
pnpm --filter @surowan/image-service build
pnpm --filter @surowan/admin-surface build
pnpm run lint
pnpm run check
git diff --check origin/develop...HEAD
# 均通过

pnpm exec vitest run test/image test/admin test/replay test/schema test/foundation test/scene test/tasks packages/image-service/test --silent
# 164 个文件，754 条通过
pnpm test
# 测试进程用 caffeinate -di 保持唤醒；511 个文件，2715 条通过

pnpm run admin:build
pnpm run admin:test:e2e
# 构建通过；47 条浏览器冒烟通过

DOCS_BASE_PATH=/ pnpm run docs:build < /dev/null
DOCS_BASE_PATH=/ pnpm run docs:verify < /dev/null
DOCS_BASE_PATH=/surowan/ pnpm run docs:build < /dev/null
DOCS_BASE_PATH=/surowan/ pnpm run docs:verify < /dev/null
# 两个部署路径均通过，分别检查 148 页与 538 个 HTTP 资源
```

本地用 mock 前后对比桌面和手机、亮色和暗色，并走查提示词保存及视图切换。第二轮复拍时强制预览失败，确认网格显示原图而非空白。截图和录屏未入库。

未执行：真实 Telegram、真实生图 Provider 验收；完整的已发布文档截图套件 `pnpm run docs:screenshots`（只跑过相关生图文档场景）。

## 提交

```txt
52cd7bc20de581482c3494ad80c7fed71f989b30 Add image grids and prompt asset sharing
```
