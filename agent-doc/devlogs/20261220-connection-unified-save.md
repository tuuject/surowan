# Surowan - 20261220 Telegram / Discord 页改为整页一个表单、一个保存栏

## 背景

面板的 **Telegram** 页和 **Discord** 页原来是一列卡片：Bot Token、消息批次、触发关键词、其他机器人，每张卡片各有一套「保存 / 放弃修改 / 状态」，各自调一个 `PUT` 接口、各带一次 `If-Match`。同时改两三项就要点两三次保存，每次都会弹一个 toast，中途失败还会只留下一半改动。**Harness** 页早就是另一种做法：左侧分区目录标出改过或待修正的分区，整页一个表单，底部一个悬浮保存栏。

需求：把这两页的全部设置项改成 Harness 的布局和交互。

## 主要变更

### 1. 管理 API：`PATCH /api/{telegram,discord}`

- `src/ingress/admin/host-connection.ts` 新增 `PATCH`，请求体 `{ token?, bucket_timing?, trigger_keywords?, process_bot_messages? }`，键都可选但至少一个，未知键或类型不对是 `400 invalid_body`。
- 每一部分的校验都和单项路由共用同一个函数：`connection/patch.ts` 负责解析请求体并汇总编辑，`connection/token-write.ts` 是从原来的 `PUT` 里抽出来的 Token 写入计划（Keychain 分配、原地轮换、修复、`config_error` 重试），`PUT` 和 `PATCH` 都走它。
- 先校验全部字段，再做一次版本检查，最后把所有编辑合并成一次 reloader 调用：带非空 Token 时用 `writeSecretsAndApply`，否则用 `writeAndApply`。校验失败或版本冲突时，文件和 Keychain 都不动。
- `token: null` 改回 `writeAndApply`，`PUT` 和 `PATCH` 都是。`writeSecretsAndApply` 即使没有要写的密钥也会读 Keychain，`key.json` 坏了就清不掉 Token、停不了 Bot。
- 写进去了但没应用成功时，错误 JSON 会带 `file_written: true`，消息开头是 `Connection settings were saved but not applied:`，改成和存储无关的说法，因为纯 Keychain 轮换时 `config.jsonc` 本身没变。只有真的写了文件或 Keychain 才标 `file_written`，只是重连失败不算。`publish_incomplete` 的文案不再前后矛盾。
- Token 轮换或修复和其他字段一起保存时，reloader 的 diff 里看不到 Token 路径，所以手动把 `<host>.token` 补进 `apply.applied`（去重）。
- 什么都没变时（值和文件一致，或者在健康连接上重新提交当前条目）不写也不应用。返回前在锁外再读一次 revision，变了就返回 409；读失败映射成 `config_invalid`。
- 请求体上限是 `CONNECTION_PATCH_BODY_MAX_BYTES`，在关键词的 64 KiB 上再加 32 KiB，4096 个字符的 Token 即使每个字符都写成 `\u00xx` 转义也放得下。
- `AdminServer` 放行 `PATCH`，Origin 检查也把它算在内。API Key 和配对客户端按 admin-surface 规格判定权限，`PATCH` 默认算 `write`。
- `packages/admin-surface` 新增 `telegram update` / `discord update`（`nullClearedBy.token` 指向 `token clear`）；CLI 客户端、接口目录（`scripts/docs/interface-catalog`）同步。原有单项 `PUT` 都保留，CLI 和 MCP 还在用。

### 2. 面板：整页表单

- 新组件 `components/connection/connection-form.tsx`（分区内容在 `connection-sections.tsx`，只读连接状态在 `connection-status.tsx`）。页面宽度 960px，`SectionNavigation` 左侧目录，五个分区：连接（只读，不打标记，Discord 的状态说明和「管理 Discord 频道」链接也放这里）、Bot Token、消息批次、触发关键词、其他机器人。底部是唯一的 `FormActionBar`：状态（无修改 / N 项未保存 / 有待修正项）、错误、放弃修改、保存并应用。
- 删掉了 `components/telegram/{token-panel,bucket-timing,trigger-keywords,bot-messages}.tsx` 和前端不再用到的单项 `PUT` 客户端。
- 纯逻辑放在 `lib/connection-form.ts`：草稿 diff 出 PATCH 请求体、字段校验、每个分区的 changed / invalid、基线是否跟随轮询。

### 3. 草稿、轮询和冲突

GET 每 10 秒轮询一次，而 revision 是整个配置文件共用的，别处随便改一项都会变。所以没有照搬 Harness「revision 一变就重新挂载表单」的做法：

- 表单记一份基线 `{values, revision}`。没有原始改动时跟随新快照；有改动时保留基线和草稿，保存用基线的 revision 做 `If-Match`。「有没有改动」看原始输入，不只看能不能生成请求：只填了条目名、数字后面多了空格，也不会被轮询冲掉。
- 409 时草稿保留，保存栏给出整页的冲突提示。这时点放弃，会先取消正在进行的请求、重新拉一份最新快照，再重置；拉取失败就保留草稿并提示读取失败。
- 保存成功后，用响应里的视图重置基线，并忽略保存前就发出、晚到的旧快照（按提交时记下的 revision 判断）。
- `file_written`：恢复读取作为保存的一部分来等待，读回之前表单一直锁着。读回成功就用落盘的值和 revision 重置；读回失败就进入「需要重新加载」状态，禁止保存，「放弃修改」换成「重新加载」。读取有 15 秒超时，走 React Query（`lib/connection-query.ts`），与轮询共享请求和缓存，登出时一起取消。
- 保存 mutation 设了 `networkMode: 'always'`、`retry: false`、`gcTime: 0`。明文 Token 通过 ref 交给 `mutationFn`，不进 mutation 的 variables，离线时也不会排队等联网后再发。防重复提交的锁由 hook 管理，在 mutation 级别的 `onSettled` 释放。

### 4. Token 分区

- 填新值或选另一个 Keychain 条目算一项改动。选中当前条目只有在 `config_error` 时才算（重试）。来源是环境变量或命令时不算改动。
- 「清空 Token」挪到分区标题栏右侧，点了以后是草稿状态：显示警告 Alert「保存后会将 Token 移除」，可以撤销。保存时先弹确认框；同时还有其他改动的话，确认框会写「同时会移除 Token 并保存其余 N 项改动」，原来的断开连接、不可撤销警告保留。
- 前端校验与服务端对齐：空白和控制字符、`__proto__` / `constructor` / `prototype` 保留名。选中的 Keychain 条目已经被删掉时，只有这次真的要发送这个条目才标错，并提供重新拉取列表的按钮。错误都通过 `Field` 的 `error` 和控件关联（`SecretField` 新增 `valueError` / `nameError` / `entryError`）。

### 5. 文案与文档

- 新增 `connection` 文案目录，zh-CN、en、de-DE、ar 四种语言都补齐了（阿拉伯语带双数），旧的分卡片 key 删掉。
- 手册 `configuration/{telegram,discord}.md`、`guides/{first-bot,tuning}.md`、`developer/http/configuration.md`、`developer/mcp-server.md` 中英文各一份，按整页保存和新接口改写；HTTP 文档写清楚了：校验失败或冲突时什么都不写，写入后应用失败时以 `file_written` 报告。`skills/surowan-utils/references/panel.md`、`apps/admin-next/README.md` 同步。
- 重新生成 `first-bot/telegram-connected`、`first-bot/telegram-token-empty`、`tuning/bucket-timing` 的中英文截图，以及 manifest 里的场景文案。

### 6. 截图与 QA 脚本

- `first-bot.shot.ts`、`tuning.shot.ts`：点保存前就挂上 PATCH 响应的 waiter，和点击一起 await，断言请求成功，不再靠匹配 toast 文字（英文 mock 里 `admin.port` 不一致，会弹「已保存，需要重启」）。first-bot 用一个独立的条目名，并断言读回的 `token_source`。
- `discord-flows/connection.mjs`：新增 `mixed-save` 流程（同时改 Token 和批次时间，断言只发一次 PATCH、请求体两项都有、读回两项都生效，结束后恢复种子数据、删掉测试条目）；token / token-edge / intent-resave 都在 `finally` 里恢复。
- `keyword-qa/`：断言精确的 saved / active 列表；冲突用例新增「慢 GET 时放弃」；新增 `file-written.mjs`（`tg-file-written`：PATCH 写入但应用失败，恢复 GET 卡住期间所有控件禁用，放行后用落盘的值）。`server-hooks.ts` 新增 `/__e2e/clear-fail-next-config-apply`。

### 7. 评审

pi 子会话实现，open-code-review 跑了三轮，由 pi 修复：

- 第一轮 46 条。按要求修了 23 项。主要是：清空 Token 回归（需要能读 Keychain）、混合保存时漏报 Token 轮换、健康连接上的 no-op 也会应用整个文件、Token 规划在 Keychain 错误边界之外、请求体上限、「原子」措辞不准、草稿被轮询冲掉、冲突后放弃会重置成旧数据、`file_written` 之后必定 409、明文留在 mutation variables 里、已删除的 Keychain 条目会挡住整页保存、确认框文案，以及视觉（清空按钮的位置、移除提示）和截图脚本；
- 第二轮 44 条。修了两条 high（`file_written` 的恢复读取不在保存流程里、读取失败后没有任何恢复）和十几条 medium：恢复读取会复用旧请求、离线时会排队、防重复提交的锁可能释放不掉、只是重连失败也被标成 `file_written`、no-op 绕过了版本检查、请求体余量不够，以及无障碍关联、文案、QA 脚本；
- 第三轮 9 条。修了 4 项：恢复读取回到 React Query 里（不再和轮询打架、登出后不会写回缓存、15 秒超时）、恢复提示只指向「重新加载」、no-op 复查 revision 出错时映射成 422，以及 QA 脚本的清理。

没有修、在 PR 里列出的（都是原来单项 `PUT` 就有的行为）：

- 提交以后在锁外读回视图，期间另一个写入者提交，可能把已经成功的保存报成冲突；
- `token-write.ts` 沿用旧的固定引用表判断是否原地轮换，没有用 Keychain 快照里真实的引用；
- 复用已有条目时，不在写锁里复查条目还在不在；
- CLI 的 `--dry-run` 和 MCP 的 `dry_run` 会原样打印请求体，带明文 Token 的预览会进终端日志或工具记录，原来的 `token` 命令也是这样；
- 同一个 Token 原样重新提交，同时改了其他字段时，`apply.applied` 里也会出现 Token 路径。

## 验证

```bash
git diff --check origin/develop HEAD
# 无输出
pnpm run lint
# biome lint 2076 个文件、format 2073 个文件，无问题
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
pnpm test   # 全量，rebase 到 ae169fd0 之后
# Test Files 651 passed (651)；Tests 3624 passed | 2 skipped (3626)
pnpm run admin:build
# 通过（只有原有的 chunk 体积提示）
pnpm run admin:test:e2e
# 53 passed
pnpm run docs:screenshots   # pi 在 rebase 前跑的全量
# 76 passed；之后改动截图脚本再跑 first-bot、tuning/bucket-timing、tools/search-settings 中英文 8 passed
node apps/admin-next/docs-screenshots/discord-flows.mjs …   # token、token-edge、intent-resave、bucket-timing、mixed-save
node apps/admin-next/docs-screenshots/keyword-qa.mjs …      # tg-global-keywords、discord-keywords、edge-cases、tg-file-written
# 全部通过
```

改前改后对比截图在本地 `~/.cache/surowan-qa/connection-unified-save/{before,after,compare}/`，PR 里贴了上传后的图；pi 的 QA 产物在 `~/.cache/surowan-qa/connection-unified-save/pi/`。都没有进仓库。

## 提交

```txt
94c43cd1 Unify Telegram and Discord connection page saves
9a2cee2b Fix connection save review findings
379bb7c1 Harden connection save recovery and QA coverage
75f1c649 Move connection recovery reads into the query cache
```
