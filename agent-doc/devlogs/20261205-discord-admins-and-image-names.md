# Surowan - 20261205 Discord 机器人管理员页与发图文件名

## 背景

Discord 宿主第一版上线后的三条反馈：

- Chats 页（`/chats?host=discord`）的状态徽章没有垂直居中：表格按 `rowAlign="top"` 让所有格子从顶端开始，22px 的徽章贴在格子顶部，比同一行 36px 的编辑/更多按钮的中线高出约 7px，两行高的行里看起来就是「没居中」。
- 面板只能编辑 `telegram.admins`，`discord.admins` 只能手改配置文件；需要一个和 Telegram 一样的管理员页。
- 线上 Invocation 12606（Discord 频道）用 `send kind:image` 发出的生图在 Discord 里显示成没有扩展名的文件下载。审计：`telegram_sends` 21760 成功，`request_json` 带 `generation_id` 与 `asset_ids`；生图服务把输出命名为 `${model.name} 输出 ${n}`（`packages/image-service/src/worker/generation.ts:288`），`kind:file` 的路径一直用 `fileNameFor` 补扩展名，`kind:image` 却原样把这个名字交给宿主。Telegram 的 `sendPhoto` 不看文件名，Discord 只在附件名以图片扩展名结尾时内联显示。测试替身的 `generation()` 一直给 `image-1.png`，所以从没暴露。

## 主要变更

### 1. 发图补扩展名

- `src/capabilities/send/files.ts` 新增 `namedByType`：按真实 MIME 给文件名补扩展名（复用 `fileNameFor`，已有扩展名不重复加）。
- `src/capabilities/send/deliver.ts` 在 `kind:image` 解析生图输出后逐张套用；`kind:file` 的 `generationFiles` 改用同一个函数。补名发生在发送管线里，三个宿主都受益，不改生图素材在面板里的名字。

### 2. `/api/admins?host=discord`

- `src/ingress/admin/routes/admins.ts` 改成按宿主取白名单描述（穷举 `switch`）：缺省或 `?host=telegram` 维持原契约（body `{ telegram_user_id }` 正安全整数，响应项 `telegram_user_id` 字符串，错误码 `invalid_telegram_user_id`）；`?host=discord` 写 `discord.admins`，body `{ discord_user_id }` 与路径 `:id` 都必须是 Snowflake 字符串（JSON 数字、位数不对或超出 int64 一律 400 `invalid_discord_user_id`）；`?host=playground` 返回 400 `invalid_host`。添加幂等、删除不存在返回 404 的规则两边一致；写入走同一个 `ConfigReloader`，`discord.admins` 本来就是热字段。
- `packages/admin-surface/src/specs/settings.ts` 三条 `bot-admin` 规格加 `params: ['host']`，CLI 与 MCP 工具因此都能带 `host`。

### 3. 面板

- `pages/admins.tsx` 按 `?host=` 切换，有 Discord 段（或已在 Discord 标签上）时显示与 Chats 页同款的 `HostTabs`；列名、输入提示、校验与说明按宿主切换，Discord 用户 ID 只当字符串处理（`lib/host.ts` 抽出 `snowflakeValid`，`chatIdValid` 复用它）。宿主是页面标签不是筛选条件：搜索框只管 `search`，搜索和重置都保留当前宿主。
- `lib/api/admin.ts` 把两种响应项统一成 `{ ids, revision }`；`adminsQuery(host)` 按宿主分 key，失败时按 `ADMINS_KEY` 前缀一起失效。
- `nav.ts` 在 Discord 分组加 `/admins?host=discord`（标签与 Telegram 分组的「机器人管理员」同名）。
- 文案：`pages.admins` 把随宿主变化的三条（校验提示、添加说明、占位）收进 `telegram` / `discord` 两组，列名与字段名改用已有的 `common.telegramUserId` / `common.discordUserId`；按面板文案规则不写「服务器角色不算数」这类机制说明。四种语言同步。
- `components/chats/chat-table.tsx`：状态列的徽章放进 `minHeight: control-md` 的居中容器，与操作按钮落在同一条中线上；其余组合格仍顶端对齐，高行不会散。
- `Breadcrumbs.tsx`：`SEGMENT_TO_NAV` 用 `Object.fromEntries` 建表，同一路径后出现的 Discord「频道」行覆盖了 Telegram 的「会话」，Telegram 的 `/chats` 面包屑一直显示 “Channels”。带 `search` 的导航行不再参与路径到名字的映射，Discord 标签仍由原来的显式分支命名。

### 4. 文档

`agent-doc/admin-panel.md`（API 白名单表、总述与 Bot 管理员一节）、`agent-doc/discord-host.md`，用户文档 `configuration/discord.md`、`developer/http/configuration.md`、`guides/admin.md`（中英）同步。

## 验证

```bash
pnpm exec vitest run test/discord/send-media.test.ts -t "without an extension"
# 修复前失败：Discord 收到 "Google: Nano Banana 2.1 输出 1"（kind:image），kind:file 已带 .png；
# 修复后通过：png 与 webp 两张图在 image 与 file 两种发送里都带上对应扩展名，host_sends 两行 success。

pnpm exec vitest run test/admin/admins-discord.test.ts
# 修复前 3 个全失败；修复后通过。真实 AdminServer + SqliteStore + ConfigReloader：
# GET 两个宿主各自的形状、playground 400；POST 2^53 以上的 Snowflake 原样写进文件并热应用到
# hostIntakeSettings(config, 'discord').admins；幂等添加 applied 为空；删除与 404；
# JSON 数字、短 ID、超 int64、Telegram 字段与 Telegram 形状的路径 ID 都被拒且文件字节不变。

pnpm test             # 612 files / 3376 tests passed
pnpm run check        # exit 0
pnpm run lint         # exit 0
git diff --check      # 无输出
pnpm run admin:build  # exit 0
pnpm run admin:test:e2e  # 49 passed
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify          # exit 0，154 页
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify  # exit 0，154 页；构建后 git status 只有本次源文件改动
```

界面：`E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock` 下在 1864×909 走查：Discord 标签列出 fixture 管理员，经弹窗添加 `1122334455667788993` 后列表与 `/__e2e/config-text` 里都是原样字符串；Telegram 标签与侧栏高亮正常；Chats 页两行的徽章中线与按钮中线相同（478/478、543/543）；Telegram `/chats` 面包屑显示 “Chats”。

未执行：真实 Discord 上发图的显示验收与 slash 命令的管理员门验收、生产部署。

## 提交

```txt
3c399156 Manage Discord bot admins in the panel and name sent images by type
```
