# Surowan - 20261205 生图原始报文录制

## 背景

Developer 页的「记录原始请求报文以便调试」（`developer.record_model_payloads`）此前只覆盖模型调用：`model_calls.request_json` / `response_json` 在开关打开期间保存请求快照与 HTTP 状态。图片生成走的是私有包 `packages/image-service` 自己的 worker 与 OpenRouter adapter，上游返回非 2xx 时 adapter 只抛 `上游返回 HTTP <status>`，响应正文从不读取，生图任务详情里看不到上游到底说了什么，排查只能靠猜。用户希望生图也能在同一个开关下保存原始报文。

约束：

- 复用同一个开关与同一套审计格式，不新增配置字段；关闭时行为与以前完全一致。
- 图片字节不能进库：请求里的参考图是 data URL，成功响应的 `data[].b64_json` 是整张输出图。
- 凭据不能进库，任务自己的 `SafeError` 仍只写我们自己的文字，不转述上游原文。
- 图片包不认识宿主：不能 import 宿主模块，也不读 `config.developer`。
- Agent 读取生图结果的路径（`core.generations.get` 经 bridge 生成回执）不能带上报文。

## 主要变更

### 1. 包内接缝：adapter 报告往返，worker 决定是否落库

- `packages/image-service/src/provider.ts` 新增三个类型：`ProviderInvocation.capture?: ProviderExchangeCapture`（`request(body)` 与 `response({ status, body })`，`body` 读不出时为 `null`）与宿主注入的 `ProviderPayloadAudit`（`enabled()`、`serializeRequest`、`serializeResponse`）。
- OpenRouter adapter（`packages/image-service/src/openrouter.ts:143`）在 fetch 前报告请求 body；非 2xx 只在 `capture` 存在时才读错误正文；成功路径改为先读文本、报告、再 `JSON.parse`，行为与原来的 `response.json()` 等价，解析失败仍是 `provider_protocol_error`。凭据只在 header 里，从不报告。
- worker 的 `payloadCapture`（`packages/image-service/src/worker/generation.ts:232`）在调用开始时读一次 `enabled()`，每次写前再读一次，所以中途关闭开关会停写这次调用尚未写的列；每列 `isNull` 条件下至多写一次；序列化结果过一遍 worker 的 `Redactor`，上游回显的 API Key 变成 `[redacted]`；序列化或写入失败只记 worker 警告，不影响尝试结果。`ImageCoreOptions.payloadAudit` 缺省即永不录制。

### 2. 数据层：迁移 074 与只读路径隔离

- `src/store/migrations/074_image_attempt_payloads.sql` 给 `image_generation_attempts` 加可空的 `request_json` / `response_json`，包内 Drizzle 定义与包测试的 DDL（`packages/image-service/test/helpers.ts`）同步。
- `AttemptRow` 改为去掉两列的类型，`attemptsFor` 与 `attemptsForRound` 用显式的 `attemptColumns` 选列（`packages/image-service/src/generations.ts:35`）：列表一页会给每个 generation 都加载 attempts，不能把错误正文一起拖出来。只有新增的 `payloadsFor(id, actor)`（`packages/image-service/src/generations.ts:208`）读这两列，可见性与 `get` 相同；`GenerationAttempt` 公共契约不变，Agent 路径看不到报文。

### 3. 宿主：序列化格式与开关接线

- `src/image/payload-audit.ts` 复用 `serializeModelRequestForAudit`：请求的 data URL 换成与 `model_calls` 同款的 `__surowan_audit_omission__` 摘要；响应存成 `{ status, body }`，非 JSON 正文（代理的 HTML 错误页）存成 `{ status, body_text, body_text_length? }` 并截到 64 KiB。
- `src/platform/models/request-audit.ts:37` 的 scrubber 新增 OpenAI 兼容图片结果的规则：带 `b64_json` 字符串的对象把它换成摘要，MIME 取同级 `media_type`，缺省 `image/unknown`。
- `createImageService` 新增 `recordPayloads?: () => boolean`；`serve.ts` 把模型注册表与 `RuntimeConfigurationStore` 的构建挪到图片服务之前（`src/adapters/local-monolith/runtime/serve.ts:125`），传入读运行值的闭包。不挪的话，worker 在启动的 await 窗口里就可能执行排队任务，闭包会碰到尚未初始化的 `const`。

### 4. Admin API、Developer 清除与面板

- `GET /image/generations/:id` 经 `generationDetail`（`src/ingress/admin/image.ts:166`）给每个 attempt 补上 `requestJson` / `responseJson`；列表端点不带。CLI `image generation show` 与对应 MCP 工具因此也能看到，与 Invocation 详情暴露 `request_json` 的权限一致。
- `DELETE /developer/model-payloads` 改走 `clearDebugPayloads`（`src/ingress/admin/developer.ts:67`）：模型调用照旧分批清，随后一条语句清空 `image_generation_attempts` 的两列（每行是一次付费出图，表很小）；响应加 `cleared_image_attempts`。
- 任务详情的「尝试记录」每项下用 `JsonViewer`（默认折叠、可下载）显示「上游请求内容」与「上游响应状态与内容」；所有尝试都没有快照时，面板说明提示去开发者页打开录制。Developer 页、常态警告的文案在四种语言里改为同时提到生图，清除结果在生图条数大于 0 时多显示一行（阿拉伯语补齐六个复数形式）。
- 文档：`agent-doc/data-layer.md`、`agent-doc/admin-panel.md`、`agent-doc/configuration.md`，用户文档 `configuration/developer.md` 新增「生图报文」一节（中英），HTTP 配置页、`packages/admin-surface` 两条摘要与 `skills/surowan-utils/references/panel.md` 同步。

## 验证

```bash
pnpm exec vitest run test/image/admin-server-payloads.test.ts
# 1 passed。真实 AdminServer + SqliteStore + ConfigReloader + 假 OpenRouter 传输：
# 默认关闭不留快照；PUT /developer 打开后，400（正文回显 key）、502 HTML（>64 KiB 截断）、
# 成功（b64_json 摘要）三种响应与参考图摘要逐项断言；fetch 途中关闭开关只留请求快照；
# 列表不含报文；库内无凭据、无参考图与输出图 base64；清除返回 { cleared_model_calls: 0, cleared_image_attempts: 4 }。

pnpm exec vitest run test/image test/admin/developer.test.ts test/foundation test/schema test/replay packages/image-service apps/admin-next/src/locales test/warnings.test.ts test/admin/warnings.test.ts test/playground/image-reconciliation.test.ts
# 80 files, 349 passed

pnpm test
# 607 passed / 3 failed / 1 skipped files；3352 passed / 11 failed tests
# test/tasks/migration-upgrades.test.ts 的 3 个是最新迁移版本断言（73n → 74n），修正后单独重跑通过；
# test/admin/live-invocations*.test.ts 的 8 个 Windows hook 超时在 d286542e 的 git archive
# 干净副本（pnpm install --frozen-lockfile）上同样失败 8 个，非本次引入。

pnpm run check        # exit 0
pnpm run lint         # exit 0
git diff --check      # 无输出
pnpm run admin:build  # exit 0
pnpm run admin:test:e2e  # 49 passed
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify          # exit 0，154 页
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify  # exit 0，154 页；构建后 git status 只有本次源文件改动
```

界面：用 `apps/admin-next/docs-screenshots/image-admin-qa.mjs` 对 `E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock`（本地临时让 mock 的图片服务 `recordPayloads: () => true`，未提交）截了任务详情，另拍「尝试记录」展开后的桌面浅色与手机深色，排版正常。截图在本机临时目录，未入库。

未执行：真实 OpenRouter 的失败与成功调用验收、生产实例上的开关切换。

## 提交

```txt
5c775931 Record raw image generation payloads for debugging
```
