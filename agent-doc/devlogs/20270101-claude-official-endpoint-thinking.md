# Surowan - 20270101 Claude 官方 endpoint 的思考参数

## 背景

[安静会话裁剪的日志](20270101-keep-context-in-quiet-chats.md)末尾留了两个问题，都只出现在直连 `api.anthropic.com` 的时候：

- Surowan 给 Claude 发 `thinking.type: enabled` 加 token 预算。4.7 及之后的模型只接受 `adaptive` 加 `output_config.effort`，直接返回 400。
- 较新的模型把思考块和它之前的全部内容绑定。上下文裁剪、改 Prompt、改工具列表之后再重放旧思考块，也会返回 400。

第一个问题的原因是：Pi 只对目录条目里带 `compat.forceAdaptiveThinking` 的模型发 effort，而 `providerModels()`（`src/platform/providers.ts`）只按配置构造模型，不带目录的 `compat`。OpenRouter 会自己换算预算写法，所以经它访问一直正常。

## 主要变更

### 1. 按模型 id 决定思考参数

新增 `src/platform/claude-thinking.ts`，用 `withClaudeThinking` 包住 `streamSimple`，内置 Provider 和 `anthropic-messages` 的 custom Provider 都经过它。只有主机是 `api.anthropic.com`、id 以 `claude-` 开头的请求会被改写，网关不变。

没有改成合并 Pi 目录的 `compat`，因为 custom Provider 没有目录条目，当前 Pi 1.1.0 的目录里也没有 Opus 5.6、Sonnet 5.6 和 Fable 5.2。模型分三类：

| 类别 | 判断 | 开启思考 | `off` |
| --- | --- | --- | --- |
| 4.5 及更早 | 封闭列表 | 预算，不变 | `disabled`，不变 |
| Opus 4.6–5、Sonnet 4.6–5、Haiku 5.5 | 封闭列表 | `adaptive` + effort | `disabled` |
| 其余，包括以后的新模型 | 默认 | `adaptive` + effort | 不能关闭，按 `low` |

Sonnet 5.5 另有 `between_tools` 可以关闭思考，但它不接受下面的 `block_binding`，而且只有这一个型号支持，所以也按 `low` 处理。

### 2. 对不上的旧思考块交给 API 丢弃

`adaptive` 请求都带 `block_binding.prefix_mismatch_behavior: drop_block` 和 beta `thinking-binding-controls-2026-08-01`。API 只丢掉对不上的块，没有裁剪过的历史照常保留思考。

`disabled` 不接受这个设置，而 Haiku 5.5 关闭思考时仍会检查旧块，所以这时由我们去掉历史里的思考块。

### 3. 没有用 Pi 的 `supportsMidConvoEffort`

Pi 1.1.0 打开这个开关也会带上 `drop_block`，但有两个问题：

- `off` 没有 effort 可传，会退回 `high`，Haiku 5.5 也关不掉思考。
- 它在历史里插入记录 effort 的 system 消息，需要给 codec 加字段保存每条回复的级别，否则重启后前文对不上。

实测 Opus 5.6 等模型中途改变顶层 effort 不影响旧思考块，所以用顶层 effort 就够了，数据库和 codec 都不用改。

### 4. 给思考留出输出空间

思考计入 `max_tokens`。工具模型等调用的上限只有 1,024，按回答长度定的。原来的预算写法由 Pi 在上限之外加上预算，这里用同一个函数保持一致，并且不超过模型自己的上限。

## 验证

```bash
pnpm vitest run test/models/claude-thinking.test.ts   # 17 passed；providers.ts 换回旧版：12 failed
pnpm run lint                                         # exit 0
pnpm exec tsc --noEmit                                # exit 0
pnpm --filter surowan-admin-next run check            # exit 0
pnpm run docs:check                                   # exit 0
pnpm run docs:build                                   # exit 0
pnpm run docs:verify                                  # exit 0，158 个页面
pnpm vitest run --shard=1/2 --maxWorkers=4            # 两片同时跑，合计：
pnpm vitest run --shard=2/2 --maxWorkers=4            # 702 files，3987 passed，2 failed，2 skipped
```

两个失败：新测试文件放在了 `test/` 根目录，已移到 `test/models/`；`test/playground/only.test.ts` 一个用例超过 5 秒。两处连同约定测试重跑，14 files、88 passed。

用真实 key 经 Surowan 的模型注册表请求 `api.anthropic.com`：

- 12 个模型（Haiku 4.5 到 Fable 5.2）各跑 `off`、`low`、`high` 和 `max`（Haiku 4.5 没有 `max`），47 个请求全部成功。
- Opus 5.6、Sonnet 5.6、Fable 5.2、Opus 5.5、Haiku 5.5 各跑 6 步，30 个请求全部成功。工具调用后经 codec 存取再继续，以及中途改级别，都没有丢弃思考块；裁掉开头和改 Prompt 后只丢弃对不上的块。

未执行：没有在真实群聊里运行；没有测试其他转发到 Anthropic 的中转服务，它们的请求没有改动。

## 提交

```txt
6623f869 Send Claude an effort on Anthropic's own endpoint
```
