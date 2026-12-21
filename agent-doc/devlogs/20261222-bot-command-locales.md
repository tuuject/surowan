# Surowan - 20261222 Bot 命令按会话选择语言，内置手册与产品知识分中英两套

## 背景

Bot 命令的文案（`/help`、`/status`、`/model` 等的回复、Telegram 命令菜单、权限拒绝提示）一直是硬编码的简体中文，在用其他语言交流的群里不好用。运行时只打包英文手册（`scripts/manual-prepare.ts` 只读 `apps/docs/content/en/docs`），烘焙进 system prompt 的产品知识也只有一份英文。

这次让管理员在 Admin Panel 的会话设置里给每个会话选语言，只支持 `ar`、`en-US`、`de`、`fr`、`es`、`ru`、`ko`、`ja`、`zh-CN`、`zh-HK`、`zh-TW` 这 11 个。与用户确认的约束：

- 未设置时保持 `zh-CN`，已有部署的输出除冒号外逐字不变（见第 5 节）；不加全局默认设置。
- zh-* 的会话读中文手册和中文产品知识，其他语言读英文。zh-HK / zh-TW 也读简体手册，因为文档站还没有繁体版。
- Telegram 全局菜单仍是 zh-CN，语言不同的会话用 `BotCommandScopeChat` 设置本地化菜单。Discord 的斜杠命令描述没法按频道区分，保持默认语言。
- 烘焙产品知识的 skill 拆成英文版和中文版。

实现由 pi（Lody session）完成，前后经过两轮 ocr 审阅修正。

## 主要变更

### 1. 会话语言字段与消息目录

`src/platform/chat-language.ts` 是唯一的语言白名单，配置 schema（`src/platform/config/schema-sections.ts`）的 union 从它派生，Telegram chat 和 Discord channel 都有可选的 `language` 字段：

```ts
// src/platform/chat-language.ts
export const CHAT_LANGUAGES = ['ar', 'en-US', 'de', 'fr', 'es', 'ru', 'ko', 'ja', 'zh-CN', 'zh-HK', 'zh-TW'] as const;
// ...
export const DEFAULT_CHAT_LANGUAGE: ChatLanguage = 'zh-CN';
// ...
export function documentationLocale(language: ChatLanguage): DocumentationLocale {
  return usesChineseDocumentation(language) ? 'zh' : 'en';
}
```

命令文案搬进 `src/orchestration/bot-commands/messages/`，每个 locale 导出一个 `BotCommandMessages` 对象，少一个 key 或参数列表变了都会让 `tsc` 失败。命令代码不按语言分支，只读当前会话的消息对象。`zhCN.ts` 保留原文（只把冒号统一成全角，见第 5 节）；zh-HK、zh-TW 按各自地区用词写，不是简繁转换。`HostCommandWording` 改成与语言无关的语义键，由消息目录本地化。阿拉伯语的命令示例用 U+2066…U+2069 包成 LTR isolate。

`src/orchestration/bot-commands/format.ts` 按会话语言格式化数字和百分比。zh-CN（含未设置）沿用 develop 的 bigint 拼接，超预算时显示 `1000.00%`，不会变成 `1,000.00%`。`/status` 和 `/model` 的回复按 Telegram 4096、Discord 2000 字符的预算截断：`/model` 每页固定 20 项、单条 label 截短，不丢行；Telegram 发送层再做一次 UTF-16 安全的兜底截断。

Playground 房间没有会话级配置，固定走 zh-CN。

### 2. Telegram 本地化菜单：按 bot 单飞对账

`src/adapters/local-monolith/telegram/command-sync-queue.ts` 按 bot id 维护单飞队列：同一个 bot 同时只跑一轮对账，期间进来的请求（配置 apply、群迁移、重试）只置 dirty。`command-scopes.ts` 在每次调 Telegram 之前检查 config generation，变了就从最新配置重新规划。

- 对账在后台进行：配置 apply 和连接建立都不等它，失败只记 `telegram_command_scope_failed` 日志。
- 各 scope 的状态按 bot id 存进 `app_state`，取值是 `set`（带语言和菜单内容指纹）、`unknown`、`delete-pending`、`parked`。重启后照样能清理 bot 离线期间被删掉的会话；以后命令文案改了，指纹对不上，菜单也会重写。
- 有 `unknown` / `delete-pending` 时安排一次合并后的退避重试，遵守 `retry_after`，实例停止时取消。
- 会话 ID 沿 `chat_migrations` 解析到当前的超级群 ID，再用和命令回复相同的 `resolveChatConfig` 求有效语言。ingestion 记录到新的迁移映射时会触发一次对账。

`src/platform/runtime-config.ts` 的 `publish` 改为在展开 `next` 之后再写 `generation`，保证 generation 每次一定递增。

### 3. 中英双语手册与产品知识

`pnpm run manual:prepare` 现在产出 `src/manual/en/` 和 `src/manual/zh/`，两套的包内路径一致，space id 仍是 `manual`，所以产品知识里的链接对两种语言都成立。两个 locale 先在内存里构建、校验，全部成功后才删除旧包、写入新包。`FileSystemDocSpaces` 按 `DocAccessContext.language` 选目录，只缺一个 locale 时另一个照样可读，缺失的那个记进诊断信息。

产品知识拆成 `src/platform/prompts/2-product-knowledge.en.md` 和 `2-product-knowledge.zh.md`，由 `productKnowledgeFor(language)` 选择，`hostPromptLayers(host, language)` 按会话语言拼 prompt。invocation 解析出的语言写进 `InvocationContext`，system prompt 和文档工具共用这个值（run 和 replay 都是）。调用中途改了语言，这次 invocation 仍保持一致，下一次才切换。

烘焙 skill 保留原名 `skills/surowan-dev-bake-product-knowledge` 作英文版，新增 `skills/surowan-dev-bake-product-knowledge-zh`（中文 SKILL.md，读 `apps/docs/content/zh/docs`），各带一份 provenance ledger，已用 `pnpm run skills:sync` 同步。保留原名是为了不动锁文件里的旧条目和已有的调用路径。中文分区由 pi 按中文 skill 实际烘焙了一次。

Dockerfile、`.dockerignore`、`.github/workflows/docs.yml` 的 image smoke 和 `scripts/npm-server-smoke/probes.ts` 都改成检查两套手册，并分别读出各自语言的 index 标题。

### 4. Admin Panel 与文档

`apps/admin-next/src/components/chats/chat-dialog.tsx` 在会话对话框里加了「Bot 命令语言」下拉框，选项是各语言的自称（العربية、English (US)、…、繁體中文（台灣）），另有「默认（简体中文）」表示不设置。原生 `<option>` 只能放纯文本，所以每个选项用纯文本加 `dir="auto"`。提示文字写明三种中文各用各的回复语言，但共用简体中文手册和产品知识。Admin API 接受可选的 `language`：省略表示保持原值，`null` 表示清除。`diff-merge.ts` 把语言路径归为 hot，改完立即生效。

中英两套用户手册（`guides/chats.md`、Telegram / Discord 命令页、配置页、`guides/installation.md` 等）都补了这个设置的说明。新增 `apps/admin-next/e2e/03-chats-language.e2e.ts` 和 QA 截图脚本 `apps/admin-next/docs-screenshots/chat-language-qa.mjs`。

### 5. 中文文案冒号统一为全角

PR 开出后用户要求中文文案的冒号统一用全角 `：`。`zhCN.ts`、`zhHK.ts`、`zhTW.ts` 各改 28 处：作为中文标点的 `: ` 换成 `：` 并去掉后面的空格，行尾的 `）:` 换成 `）：`。时间、URL、`provider:model` 这类技术写法里的冒号不动。所以 zh-CN 的回复会和 develop 有差别，但只差在冒号上。

```ts
// src/orchestration/bot-commands/messages/zhCN.ts
  menuModelLine: (label) => `本群模型：${label}`,
```

断言这些输出的测试和中英手册里引用的回复（`developer/telegram-commands.md`、`developer/discord-commands.md`）同步更新。新增守卫测试 `test/bot-commands/chinese-colons.test.ts`：扫描三份中文目录，中文字符或 `）】」》` 后面出现半角冒号就失败。

## 验证

pi 在 HEAD `38114fcd` 上实际运行：

```bash
pnpm run lint
# 通过：2031 files lint / 2028 files format，无修复
pnpm run check
# 通过：tsc、cli check、admin check、docs check
pnpm test
# 通过：668 files，3674 passed / 2 skipped
pnpm run manual:prepare
# Packed 158 manual documents（src/manual/en、src/manual/zh）
pnpm run docs:build && pnpm run docs:verify
# 通过：154 pages in two locales，39 screenshots，556 HTTP resources，Markdown negotiation 通过
pnpm --filter surowan-admin-next run build && pnpm run admin:test:e2e
# 通过：54 passed
```

冒号提交 `03db6a06` 之后又跑了一遍：lint、check 通过；完整 `pnpm test` 669 files，3676 passed / 2 skipped；manual:prepare、docs:build + docs:verify 通过。

两份产品知识分区的实测体积（`estimateTextTokens` 是 GC 式估算，不是模型 tokenizer）：

```txt
en { chars: 11964, bytes: 12040, gc_estimated_tokens: 3020 }
zh { chars: 7200,  bytes: 12270, gc_estimated_tokens: 3702 }
```

两份都超过 skill 定的 2000 token 目标，英文版在本次改动之前就已超出，已记入各自的 provenance。

ocr 审阅两轮：第一轮审 `origin/develop..8d125722`，57 条；第二轮只审修复提交 `8d125722..bf72ee01`，44 条。属实的都已修复。`#51`（配置写入失败时回复里带原始英文诊断）和 `#52`（非 `CommandConfigFailure` 的执行错误不回复 Telegram）在 develop 上就已存在，不在本次范围。

## 提交

```txt
0ade5fd7 Add per-chat bot command language and message catalog
f4e9eb97 Localize Telegram menus and Discord command replies
d0e0815a Pack bilingual manuals and select docs by chat language
ee90e48b Add bot command language to the Admin chats form
8d125722 Document per-chat bot command language
03f105f7 Harden Telegram command-scope reconciliation
fe98ba6e Thread invocation language through document tools
44083324 Fix command-language validation and manual packaging
46a053a4 Bound, format and correct localized bot command replies
bf72ee01 Fix Admin chat language control and review copy
f92a6685 Run Telegram scope reconciliation as a per-bot single flight
6250a8e7 Fit command reply budgets and fix status totals
fee2103f Correct localized copy and Admin chat language guidance
38114fcd Harden documentation locales and smoke verification
03db6a06 Use full-width colons in Chinese command copy
```
