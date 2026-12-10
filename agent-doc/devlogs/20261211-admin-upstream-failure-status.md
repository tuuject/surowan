# Surowan - 20261211 上游失败改用 424，404 的模型列表提示检查 base URL

## 背景

在 Admin Panel 里把 Ollama Cloud 添加成自定义 Provider 时，发现模型这一步一直失败。从公网打开面板，只能看到 `502`。在服务器本机直接请求 `POST /api/providers/discover`，返回的是：

```json
{"error":"provider_discovery_failed","message":"Models endpoint https://ollama.com/api/models returned 404 Not Found: {\"error\":\"path \\\"/api/models\\\" not found\"}"}
```

这里有两个问题：

1. **配置填错了**：`base_url` 填的是 Ollama 原生 API 的 `https://ollama.com/api`。`openai-completions` 会在它后面拼 `/models`，而 Ollama 的 OpenAI 兼容端点在 `https://ollama.com/v1`。用 `/v1` 加同一把 key 在本地试过：列出 27 个模型，元数据都能补齐；带 `:` 的 id（如 `gpt-oss:20b`）走完 `buildModelRegistry` + `completeSimple` 也能正常回复。所以 Surowan 并不缺对 Ollama Cloud 的支持，缺的是一条能让人看出该怎么改的报错。
2. **报错被吞了**：上游失败时，应用自己返回 `502`（`src/ingress/admin/routes/providers.ts` 的 `provider_discovery_failed`）。公网访问时，面板前面的反向代理可能把这种 `502` 当成自己的网关错误，用错误页替换掉 JSON 正文。面板的 `call()`（`apps/admin-next/src/lib/api/core.ts`）解析不了，只能显示 "Admin API returned a non-JSON response"，上游的原话就丢了。

用同样方式回 `502` / `504` 的，还有辞典合并、MCP 描述起草、图片素材提取、OpenRouter 图片目录、嘴替起草，以及 Invocation 媒体下载。

## 主要变更

### 1. 上游失败统一回 424

`src/ingress/admin/audit/shared.ts:90` 新增常量：

```ts
/**
 * The status of a failure that belongs to a dependency rather than to the
 * request or this server: a provider, the tool model, a platform download or
 * an upstream catalog that failed or timed out. Never 502 or 504: a reverse
 * proxy in front of the panel may take those for its own gateway errors and
 * replace the JSON body with an error page, hiding what the upstream said.
 */
export const UPSTREAM_FAILURE_STATUS = 424;
```

以下错误原来回 `502` 或 `504`，现在都回这个常量：

- `src/ingress/admin/routes/providers.ts`：`provider_discovery_failed`（discover 和 models.dev 元数据查询共用这条路径）
- `src/ingress/admin/routes/dictionary.ts`：`tool_model_unavailable`、`merge_failed`
- `src/ingress/admin/routes/mcp-servers.ts`：`tool_model_unavailable`
- `src/ingress/admin/routes/image-extract.ts`：`tool_model_unavailable`、`extraction_failed`
- `src/ingress/admin/routes/image.ts`：`image_discovery_failed`
- `src/ingress/admin/mouthpiece.ts`：`mouthpiece_model_error`、`mouthpiece_truncated`、`mouthpiece_unfinished`、`mouthpiece_empty_output`、`mouthpiece_timeout`
- `src/ingress/admin/invocation-media.ts`：`media_download_failed`、`media_timeout`

超时也一起改了：`504` 同样会被代理当成网关错误，两种情况靠错误码区分。`503`（功能没接线、服务正在停止）是本进程自己的状态，不在这次范围内。

改之前确认了三件事：

- 面板的 `outcomeUnknown`（`apps/admin-next/src/components/playground/shared.tsx`）把 5xx 当成"写入结果未知"。用到它的 Playground 建房、加成员、发消息三个写请求都不调上游，也不回 `502`，所以不受影响。
- 面板的 query 默认 `retry: false`，状态码从 5xx 变成 4xx 不会改变重试行为。
- Admin 的图片、Playground 路由会透传内部 handler 的状态码，但这些 handler 只会产生 400/404/409/500。所以改完以后，Admin API 自己不会再回 `502` / `504`。

### 2. 模型列表 404 时提示检查 base URL

`src/platform/provider-models.ts:229`：只在第一页返回 404 时，在错误信息后面补一句提示：

```ts
      const hint = page === 0 && response.status === 404 ? baseUrlHint(request, plan) : null;
```

`baseUrlHint`（`src/platform/provider-models.ts:268`）只处理自定义 Provider，因为 builtin 的 base URL 来自 Pi，不是用户填的。判断依据是 base URL 末尾的路径有没有版本段（`/v1`、`/v1beta` 这类）：

- 拼 `/models` 的适配器（`openai-*`、`google-generative-ai`），base URL 末尾没有版本段时，提示通常要以版本路径结尾，例如 `/v1`（Gemini 举例 `/v1beta`）。
- 拼 `/v1/models` 的适配器（`anthropic-messages`、Vercel 网关），base URL 末尾带了版本段时，提示不要以 `/v1` 结尾。
- 其余情况不猜。

Ollama 那次的报错会变成：

```txt
Models endpoint https://ollama.com/api/models returned 404 Not Found: {"error":"path \"/api/models\" not found"} Check the base URL: the model list is read from it plus "/models", so it usually ends with the API version path, such as /v1.
```

### 3. 文档与测试

- `apps/docs/content/{en,zh}/docs/developer/http/index.md`：状态码表删掉 `502` 行，新增 `424` 行列出上述错误码；并说明 API 自己不会回 `502` / `504`，调用方收到的这两个状态码来自代理。`playground-images.md` 和 `configuration.md` 里的 `502` 也同步改了。
- 10 个测试文件里断言 `502` / `504` 的地方改成 `424`。上游图片服务原样返回的 `502`（`test/image/admin-server-payloads.test.ts`），以及 Discord 的 HTTP 错误分类测试，都是在断言上游自己的状态码，不改。
- `test/models/metadata.test.ts:165` 新增测试：完整比对 Ollama 式 `/api` 的报错原文；分别检查 Gemini 和 Anthropic 的提示；版本路径看起来正确的 base URL、不带版本段的 Anthropic base URL、builtin Provider 都不加提示。

## 验证

```bash
pnpm vitest run test/models/metadata.test.ts test/admin test/mouthpiece test/image/asset-extract.test.ts test/image/admin-server.test.ts test/image/admin-server-payloads.test.ts
# Test Files 93 passed (93), Tests 440 passed (440)（新增 404 提示测试之前跑的）
pnpm vitest run test/models/metadata.test.ts
# Test Files 1 passed (1), Tests 8 passed (8)
git diff --check
# exit 0
pnpm run lint
# exit 0
pnpm run check
# exit 0
pnpm test
# Test Files 629 passed (629), Tests 3485 passed (3485)
```

另外，在修改之前，用临时脚本（未入库）拿真实的 Ollama Cloud key 验证过：`https://ollama.com/v1` + `openai-completions` 能完成发现、元数据解析和一次 `gpt-oss:20b` 对话。

未执行：部署后从公网面板复现原来的 `502`、确认新的 `424` 正文能完整穿过线上反向代理；也没有确认线上代理当时的具体行为。

## 提交

```txt
f53eb573 Answer upstream failures with 424 and hint at a 404 base URL
```
