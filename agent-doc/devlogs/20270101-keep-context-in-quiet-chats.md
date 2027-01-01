# Surowan - 20270101 安静会话裁剪时保留放得下的历史

## 背景

对照 Hugging Face 的 [Oppi 文章](https://huggingface.co/blog/harness-hub/introducing-oppi-a-pi-plugin-optimized-for-the-har)检查 Surowan 会不会在裁剪上下文时丢掉历史里的 reasoning。结论是保留下来的消息不会被改动，但 `planContextGc`（`src/context/gc.ts`）在一种情况下裁得太多：

- 裁剪由 token 压力触发；
- 历史里的 `send` 少于 `retained_sends_target`（默认 20），没有哪个 checkpoint 能保住这么多次 `send`。

这时会退到 token 判据，取软预算以内**最新**的 checkpoint，也就是保留最少的那个。很少发言的 Bot 正好落在这里。用默认参数模拟 40 批、每批 3k token、只发言一次的历史：裁剪前 120k，软预算 96k，裁剪后只剩 3k（一批）。

[20260926 的日志](20260926-gc-token-pressure.md)记录了「取最新」这个选择，当时只考虑了保留的 `send` 会少于目标，没有提到历史会塌到一批。

## 主要变更

### 1. 取放得下的最旧 checkpoint

```ts
    checkpoints.find((candidate) => tokensFrom(rows, candidate.seq) <= budget) ??
```

按 `send` 数挑候选的规则不变，发言够多的会话不受影响。

### 2. 预算先扣掉输出上限和固定开销

只改第 1 点会引出新问题。触发条件是「估算输入 + 输出上限 ≥ 硬阈值」，而原来的软预算（硬阈值 × 0.8）没有扣输出上限和工具定义。原来总是裁到一批，这个差别显不出来；改成尽量多留之后，裁完可能立刻又满足触发条件。

用脚本模拟 400 批的安静会话（窗口 200k，工具定义 10k），统计裁剪次数和紧挨着上一批又裁的次数：

| 输出上限 | 规则 | 裁剪次数 | 连续裁剪 | 平均保留 |
| --- | --- | --- | --- | --- |
| 32k | 原规则（最新） | 15 | 0 | 3k |
| 32k | 只换成最旧 | 375 | 374 | 75k |
| 32k | 最旧，并扣除开销 | 47 | 0 | 54k |

所以预算改成：

```ts
  const softLimit = options.contextWindow * options.hardTokenRatio * TOKEN_TARGET_FRACTION;
  // ...
  const overheadTokens = Math.max(0, options.estimatedInputTokens - sumTokens(rows));
  const budget = softLimit - options.maxOutputTokens - overheadTokens;
```

`overheadTokens` 是估算输入里不属于保留历史的部分：工具定义，以及 provider 实际计数高出本地估算的量。有 token 压力时，按 `send` 数选出的候选也用这个预算判断放不放得下。

### 3. 完全放不下时保持原行为

输出上限接近硬阈值时，扣完可能没有空间留给历史，怎么裁都解除不了压力。这时仍按原规则留最新一批，不让历史一直涨到 `context_stop_ratio`。

### 4. 测试与文档

- `test/context/gc.test.ts` 新增两个用例：安静会话留满预算，且裁完不会马上再次触发；输出上限过大时只留最新一批。
- `test/context/token-estimate.test.ts` 的 CJK 裁剪用例原来断言只剩最新一批，现在预算里还放得下一批 7,000 字的消息，断言改为保留它。
- 配置文档中英文的裁剪说明各补一句。

## 验证

```bash
pnpm vitest run test/context/gc.test.ts   # 换回旧 gc.ts：新用例失败，expected 3000 to be 54000
pnpm run lint                             # exit 0
pnpm exec tsc --noEmit                    # exit 0
pnpm --filter surowan-admin-next run check   # exit 0
pnpm run docs:check                       # exit 0
pnpm run docs:build                       # exit 0
pnpm run docs:verify                      # exit 0，158 个页面
pnpm vitest run --shard=1/2 --maxWorkers=4   # 两片同时跑，合计：
pnpm vitest run --shard=2/2 --maxWorkers=4   # 701 files，3968 passed，4 failed，2 skipped
# 4 个失败都是启动 serve 的用例超过 5 秒，所在的 4 个文件单独重跑：13 passed
```

未执行：没有在真实群聊里观察裁剪；没有重放线上会话。

同一次检查还发现两个没有在这里处理的问题：

- 用真实请求确认，Anthropic 官方 endpoint 对 Opus 5.5 拒绝 Surowan 现在发送的 `thinking.type: enabled` 和 `disabled`（400），Haiku 5.5 拒绝 `enabled`。
- 同样确认，这两个模型的历史被裁掉开头后，重放保留轮次的 thinking 会返回 400，带上 `prefix_mismatch_behavior: drop_block` 才成功。

## 提交

```txt
30dbd5e7 Keep history that fits when a quiet chat is trimmed
```
