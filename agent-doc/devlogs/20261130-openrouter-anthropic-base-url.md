# Surowan - 20261130 Anthropic Messages base URL 双重版本号兜底

## 背景

排查生产 Invocation `12156` 时看到：运行状态为 `failed` / `model_error`，唯一的 agent 模型调用在 OpenRouter 上以 `404 {"error":{"message":"Not Found","code":404}}` 结束；没有 token 用量、没有工具调用、没有 Telegram 发送。它是 `12155` 的恢复运行，而 `12155` 以相同错误失败，说明不是单次上游抖动。

该模型 `anthropic/claude-haiku-5.5` 在 OpenRouter 公开模型目录中存在。继续核对请求形状与依赖行为后定位到路径拼接问题：

- Pi 的 OpenRouter catalog 把这个模型分派到 `anthropic-messages` adapter。
- Anthropic SDK 会在 `baseURL` 后自行追加 `/v1/messages`。
- OpenRouter 的 Anthropic 兼容端点要求 base URL 写成 `https://openrouter.ai/api`；如果使用 OpenAI 风格根路径 `https://openrouter.ai/api/v1`，最终会得到 `/api/v1/v1/messages` 并返回 404。
- Surowan 注册 builtin 配置模型时统一使用 Provider 级 `baseUrl`，OpenRouter 这个值正是 `https://openrouter.ai/api/v1`。

用户确认要在 Surowan 侧做兜底，防止这类双重 `v1` 再次出现。约束是：不改变其它 adapter 的 base URL 语义，不向真实 Provider 发计费请求验证，测试必须使用本地 fixture。

## 主要变更

### 1. 注册 Anthropic Messages 模型时剥掉末尾的版本路径

`src/platform/providers.ts:347-380` 现在先求出每个配置模型实际使用的 adapter，再注册模型：

```ts
const api = apiFor(model);
const built: Model<Api> = {
  // ...
  api,
  provider: alias,
  baseUrl: normalizeModelBaseUrl(api, baseUrl),
  // ...
};
```

`normalizeModelBaseUrl` 只处理 `anthropic-messages`；其它 adapter 原样返回。对 Anthropic Messages，它剥掉末尾连续的 `/v1`（允许末尾 `/`），因为 Anthropic SDK 会补回一个 `/v1/messages`：

```ts
function normalizeModelBaseUrl(api: Api, baseUrl: string): string {
  if (api !== 'anthropic-messages') {
    return baseUrl;
  }
  return baseUrl.replace(/(?:\/v1)+\/?$/, '');
}
```

这样 OpenRouter builtin Provider 的 `https://openrouter.ai/api/v1` 在 Anthropic Messages 模型上会变成 `https://openrouter.ai/api`，最终请求 `/api/v1/messages`；custom Provider 管理员习惯写 `/v1` 时也同样被兜底。

`agent-doc/configuration.md:440` 同步记录了这条当前行为，并明确它不影响其它 adapter。

### 2. 用本地 HTTP fixture 钉住真实请求路径

`test/providers.test.ts:161-229` 新增回归测试。测试把 Pi 的 builtin OpenRouter Provider 临时指向本地 fixture 的 `/v1`，配置 `anthropic/claude-haiku-5.5`，经真实 `buildModelRegistry` 与 `completeSimple` 发请求，并记录 fixture 看到的 URL path。

实现前先运行该测试，实际观察到：

```text
expected '/v1/v1/messages' to be '/v1/messages'
```

实现后 fixture 看到 `/v1/messages`，响应完成且 `message.errorMessage` 为空。测试结束后恢复 Pi catalog 的全局 `baseUrl`，避免污染同进程其它测试。

## 验证

```bash
git diff --check
# 无输出

pnpm test test/providers.test.ts
# Test Files 1 passed (1)
# Tests 11 passed (11)

pnpm test test/providers.test.ts test/token-usage.test.ts
# Test Files 2 passed (2)
# Tests 17 passed (17)

pnpm run lint
# biome lint 与 biome format 均退出码 0

pnpm run check
# tsc、packages/cli、admin-next、docs typecheck 均退出码 0

pnpm test
# Test Files 496 passed (496)
# Tests 2639 passed (2639)
```

未运行：真实 OpenRouter 调用与 Invocation replay（会产生外部请求与计费，且本次未获得授权）；`pnpm run admin:build` / `admin:test:e2e`（无前端改动）；`docs:build` / `docs:verify`（未改 `apps/docs/`、`scripts/docs/`、生成文档用 Schema 或示例）。

## 提交

```txt
67bd5b09 Prevent doubled Anthropic Messages version paths
```
