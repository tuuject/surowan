---
title: 审计、续跑与导出接口
description: 读取运行、用量、费用与警告数据，下载媒体，真实续跑一次失败的运行，并弄清 Invocation 查询能过滤什么。
---

# 审计、续跑与导出接口

这一组接口回答「刚才发生了什么」。它们读运行期写下的审计表，其中只有 `POST /api/invocations/:id/resume` 会真的发动一次运行，可能发 Telegram 消息，也会花 Token。

逐条的接口清单在生成的[审计接口目录](endpoints-audit.md)里，本页说明每个接口返回什么、拒绝什么。

## 概览与用量

`GET /api/overview` 就是面板「概览」页的 JSON，不带过滤：

```json
{
  "generated_at": "2026-11-20T09:12:44.501Z",
  "invocation_states": [{ "label": "completed", "count": 812 }],
  "sticker_index_states": [{ "label": "indexed", "count": 240 }],
  "top_tools": [{ "label": "send", "count": 904 }],
  "daily_usage": [{ "resource": "agent", "metric": "model_tokens", "scope": "global", "amount": 812300 }],
  "runtime_status": { "sleeping": false, "sleep_until": null, "paused_chats": [] },
  "message_count": 24011,
  "cached_analysis_count": 118
}
```

`generated_at` 是服务器时钟，调用方据此分辨缓存与实时。`runtime_status.sleep_until` 只在睡眠期间有值，`paused_chats` 是面板里被暂停的 Chat。

`GET /api/usage?days=N` 每个 UTC 日返回一个点，没有活动的日子也在：

```json
{
  "days": 3,
  "series": [
    { "date": "2026-11-18", "model_tokens": 0, "vision_tokens": 0, "tool_calls": 0, "agent_invocations": 0 },
    { "date": "2026-11-19", "model_tokens": 120334, "vision_tokens": 4021, "tool_calls": 63, "agent_invocations": 21 }
  ]
}
```

`days` 默认 7，取值 1–90 的整数，其余是 `400 invalid_days`。Token 数来自每日用量记录，而 `tool_calls` 与 `agent_invocations` 是数审计表算出来的，所以它们和同一天的 `daily_usage` 行不一定对得上。

## 配置、Prompt 与模型视图

有三个只读视图，用来比对「正在跑的」和「磁盘上的」。三者都接受 `?source=active|file`，默认 `active`，其他参数一律 `400 invalid_query`。

- `GET /api/config/view`：脱敏后的配置。`active` 描述运行中的进程（`generation`、`active_hash`、`file_hash`、`restart_required`），`file` 重新读 `config.jsonc`（`file_hash`，文件无法安全加载时 `422 config_invalid`）。凭据、SecretRef 与命令 argv 永不出现。
- `GET /api/prompts/global`：全局人设模板。
- `GET /api/prompts/group?chat=<id>`：某个 Chat 的群指令。`chat` 必填，必须是已配置或已迁移的 Telegram Chat ID，否则 `400 invalid_chat` / `404`。

`GET /api/models` 列出活动配置里的文本模型（`{source, generation, models}`），不接受任何查询参数。`GET /api/key` 返回调用凭据自己的身份（见 [HTTP 公共约定](index.md)）。`GET /api/version` 返回 `{version, channel}`，同样拒绝查询参数。

这些都只是读。要改，去[配置接口页](configuration.md)。

## Invocation

`GET /api/invocations` 是列表接口。所有过滤条件都可选，且可以叠加：

| 参数 | 含义 |
| --- | --- |
| `state` | 精确的运行状态，例如 `failed`、`completed`、`running` |
| `host` | `telegram` 或 `playground` |
| `chat` | Telegram Chat ID；房间里的运行没有 Telegram ID，所以这个过滤会排除虚拟群聊的行 |
| `model` | **Agent** 调用实际用过的模型 ID；Vision 与辅助调用不参与匹配 |
| `search` | 必须出现在该会话某条消息里的文字 |
| `at` | 某一分钟/秒的时间窗口，按 Chat 或全局时区解析 |
| `from` / `to` | 下界（含）与上界（不含），语法同 `at` |
| `limit` `offset` `as_of` | [快照分页](index.md#快照分页) |

`at` 不能与 `from` 或 `to` 同时出现（`400 invalid_time_range`），消息过滤必须至少命中一条消息。每行带着运行期记下的计数（`sends_used`、`tool_calls_used`、`turns_used`、`tool_call_count`）、按日预算口径算出的 `total_tokens`（`cache_read_tokens` / `cache_write_tokens` 是它的拆分）、Provider 报告过的 `total_cost`，以及 Chat 身份块（`host_kind`、`telegram_chat_id`、`chat_type`、`message_thread_id`）。

`GET /api/invocations/:id` 返回详情：模型调用、工具调用、发送、这次运行保留的 Context 消息（新消息带 `source_bucket_id`，标明属于哪一批），以及 `buckets`：这次运行收下的每一批消息与模型读到它的时间 `injected_at`（还没读到或运行先结束时为 `null`）。它还带续跑判定，客户端据此只在点下去能成功时才显示按钮：

```json
{ "…": "…", "resume": { "available": true, "reason": null } }
```

不可续跑时，`reason` 就是续跑会返回的错误码（`resume_not_latest`、`resume_conversation_busy` 等）。

`GET /api/invocations/:id/prompts` 显示今天重放会用到的模板文本，特意不是当时那次运行用的文本。`GET /api/invocations/:id/replay-preflight` 回答能否重放，最多接受一个 `before_send_id`、一个 `provider`、一个 `model` 与一个 `thinking_level`，且不调用模型。

## 排查一次没回复的运行

「它没回话」在审计里有两种完全不同的成因：**模型读完之后选择沉默**（正常结果），或者**它尝试发送但失败了**。按下面的顺序读字段，不要把前者写成后者。

| 证据 | 看什么 |
| --- | --- |
| 运行状态 | `id`、`chat`、时间戳、`state`、`completion_reason`、`error_code`；预算计数 `turns_used` / `tool_calls_used` / `sends_used` 只作辅助 |
| 模型调用 | `model_calls[]` 的 `id` / `role` / `provider` / `model` / `attempt` / `state` / `error_code` / `error_detail`；失败或重试发生在哪一层要看清，不要和视觉调用混在一起 |
| 可用工具与输入 | `model_calls[].tools`、`tool_registry`、`context_messages[]`；按需解析 `request_json` / `response_json` / `snapshot_json`，为空或 `null` 就标记「无法核对」，不要据此推断模型看到了什么 |
| 工具执行 | `tool_calls[]` 的 `id` / `tool_call_id` / `tool_name` / `state` / `error_code`；需要时再看 `arguments_json` / `result_text`。**只看到一次调用不等于它成功** |
| Telegram 发送 | `telegram_sends[]` 的 `tool_call_id` / `state` / `telegram_message_id` / `error_code`，与同一条工具调用关联起来看。虚拟群聊的发送也在这里，`telegram_message_id` 为空，改看 `room_seq`。`agent_messages[]` **不是**发送记录：普通的助手文本不会直接发布 |
| 发送提醒与阻拦 | `agent_messages[].role = harness_nudge` 及其后的调用与发送状态，可以支撑「提醒之后仍然没有成功发送」，但不要猜测模型意图。`tool_calls[].error_code = send_barrier` 表示生产发送被新消息闸门拦下，**不是** Telegram 故障 |
| 用量 | `total_tokens` / `total_cost` 与逐次 `model_calls[]`；缺失的成本是「未知」而不是零，也不要把已含缓存计数的 token 总量重复相加 |

按「目标 → 观察到的事实 → 推断及置信度 → 缺失证据 → 最小下一步」报告。只有「没有成功发送」的证据时，不要把它写成「模型主动沉默」。

排查过程中可以用的只读检查（都不调用模型、不写生产状态，也不需要重放授权）：

```bash
surowan-client exec get /api/config/view --json                 # 运行中配置的脱敏投影；--query source=file 对比磁盘
surowan-client exec get /api/prompts/global --query source=file --json
surowan-client exec get /api/invocations/12345/prompts --json   # 该场景当前会用的两层模板
surowan-client exec get /api/invocations/12345/replay-preflight --json
```

`GET /api/invocations/:id/media` 只下载该次运行冻结快照显式授权的媒体，是「它当时看得见什么」的证据，不是「模型实际发了什么」的证明；每个文件不超过 20 MiB、单次合计不超过 100 MiB、最多 32 项。

## 媒体与导出

Telegram 的字节留在服务器上，调用方只能点出快照授权的那些媒体。

- `GET /api/invocations/:id/media` 列出一次运行的媒体。
- `GET /api/invocations/:id/media/:media_id/content?variant=original|preview` 返回字节，带 `content-disposition: attachment`、`cache-control: private, no-store` 与 `x-plasticwan-media-variant`。`variant` 默认 `original`，除 `original`/`preview` 之外都是 `400 invalid_variant`。快照的授权核对已不成立时返回 `409`，而不是把文件发出去。
- `GET /api/invocations/:id/tools/:tool_call_id/images/:asset_id` 与 `GET /api/contexts/:conversation_id/messages/:seq/images/:asset_id` 提供工具产出或保留消息携带的图片。

没有批量审计导出接口，批改由面板从浏览器本地数据导出，其余就是这些读接口加上你自己脚本写的东西。[数据接口页](data.md)里的 `dictionary/export` 是唯一一个服务端文本导出。

## 消息、Context 与 Sticker

`GET /api/messages?chat=&search=&limit=&offset=&as_of=` 列出已入库的 Telegram 消息（新的在前，快照分页）。`GET /api/messages/:id` 返回一条消息的**全部修订**与媒体，包括编辑历史与那次修订记录的发送者。这是唯一保留编辑前文本的审计面，其他视图一律解析最新修订。

`GET /api/contexts?chat=` 列出会话 Context，一行一个会话，带保留消息数与活动指针。`GET /api/contexts/:id` 返回保留的消息与模型仍可读取的引用。Context 保存的是 Agent 实际看到的 canonical history（区别于 Chat 的原始聊天记录），按[调优指南](../../guides/tuning.md)里的 GC 规则裁剪。

`GET /api/stickers?set=&state=&search=` 列出 Sticker 视觉索引（`set` 用配置里的别名）。

## 费用

费用接口读的是永久保存的支出账本（`cost_entries`）。每笔费用在它所属的记录写下成本时同步入账：Agent、视觉、工具模型、诊断与代笔的模型调用，入场闸门（Decisions）请求，管理员发起的 Invocation 重放，以及生图服务商报了价的每一次生图尝试。成本大于 0 的调用入账；成本为 0 但至少有一个 Token 字段大于 0 的免费调用也入账（076 迁移之前的免费调用没有回填）；成本为空、为负，或成本为 0 且没有任何 Token 的调用不记录。账本不受 `retention.online_days` 清理；它关联的 Invocation 仍按原策略清理，清理后账本行还在，只是链接失效。这个功能上线之前花的钱没有记录。

`GET /api/costs?role=&billing=&model=&host=&chat=&from=&to=&limit=&offset=&as_of=` 新的在前、快照分页，比普通分页多一个 `total_cost`，是快照内**所有**匹配行（不只是这一页）的费用合计：

```json
{
  "items": [
    {
      "id": "812",
      "occurred_at": "2026-12-15T08:00:02.000Z",
      "source": "model_call",
      "role": "agent",
      "provider": "openai",
      "model": "gpt-4.1-mini",
      "input_tokens": 1200,
      "output_tokens": 80,
      "cache_read_tokens": 900,
      "cache_write_tokens": 0,
      "cost": 0.0016,
      "invocation": { "id": "4001", "available": false },
      "image_generation": null,
      "chat": { "host_kind": "telegram", "telegram_chat_id": "123456789", "room_id": null, "type": "supergroup", "title": "Test Group", "username": null, "message_thread_id": 0 }
    }
  ],
  "total": 1,
  "limit": 25,
  "offset": 0,
  "as_of": "812",
  "new_count": 0,
  "total_cost": 0.0016
}
```

- `source` 是被计费的记录：`model_call`、`decision`、`replay`、`image_attempt`。`role` 是用途：模型调用的角色（`agent`、`vision_chat`、`vision_sticker`、`tool`、`doctor`、`mouthpiece`），或 `decision`、`replay`、`image_generation`。`role` 过滤只认这些值，其他是 `400 invalid_role`。
- `billing` 按是否付费筛选：`paid` 只看成本大于 0 的行，`free` 只看成本为 0 的免费行，省略时两者都返回；其他值返回 `400 invalid_billing`。`total_cost` 照旧只对筛选后的快照求和（免费行贡献 0）。
- `cost` 单位是美元，是计费那一刻按模型配置的价格（生图则是服务商报的价）算出来的，之后改价格不会回改账本。成本大于 0 的调用入账；成本为 0 且至少有一个 Token 字段大于 0 的免费调用也入账；成本为空、为负，或成本为 0 且没有任何 Token 的调用不记录。
- `invocation.available` 只有在同一 ID、同一创建时间的 Invocation 还存在时才是 `true`；被保留策略清理掉的、或 ID 被新行复用的都是 `false`。`image_generation.available` 同理，生图记录被删后为 `false`。决策门请求没有 Invocation，生图尝试也没有。
- `chat` 是入账时的快照（Chat 后来改名或被删都不影响），模型调用来自它的 Invocation，重放来自重放开始时的源 Invocation，生图来自提交它的 Agent 会话；诊断、代笔、Sticker 索引之类没有 Chat 的费用为 `null`。`host`/`chat` 过滤规则和 Invocation 列表一样，`model` 是精确匹配。
- `from`/`to` 是入账时间的闭开区间，不带时区的时间戳按全局时区解析，格式错误分别是 `400 invalid_from` / `invalid_to`，`from` 不早于 `to` 是 `400 invalid_time_range`。

`GET /api/costs/summary?range=24h|7d|14d|30d&timezone=<IANA>` 是面板图表的数据。`range` 默认 `7d`；`24h` 按小时分 24 桶，其余按天分 7、14、30 桶。分桶按 `timezone` 的墙上时间切（面板传浏览器时区，缺省用全局时区），最后一桶是当前还没过完的小时或日，没有费用的桶也在，值为 0：

```json
{
  "range": "7d",
  "timezone": "Asia/Shanghai",
  "bucket": "day",
  "from": "2026-12-08T16:00:00.000Z",
  "to": "2026-12-15T10:00:00.000Z",
  "total_cost": 1.27,
  "entry_count": 318,
  "free_entry_count": 24,
  "tokens": {
    "input_tokens": 123400,
    "output_tokens": 5678,
    "cache_read_tokens": 45600,
    "cache_write_tokens": 1200
  },
  "agent_cache_hit_rate": 0.41,
  "series": [{ "start": "2026-12-08T16:00:00.000Z", "cost": 0.18, "entries": 41, "roles": { "agent": 0.15, "decision": 0.03 } }],
  "by_role": [{
    "role": "agent",
    "cost": 1.02,
    "entries": 240,
    "input_tokens": 120000,
    "output_tokens": 5500,
    "cache_read_tokens": 45000,
    "cache_write_tokens": 1200,
    "cache_hit_rate": 0.27
  }],
  "by_model": [{
    "provider": "openai",
    "model": "gpt-4.1-mini",
    "cost": 0.98,
    "entries": 230,
    "input_tokens": 110000,
    "output_tokens": 5000,
    "cache_read_tokens": 45000,
    "cache_write_tokens": 1200,
    "agent_input_tokens": 100000,
    "agent_cache_read_tokens": 45000,
    "agent_cache_write_tokens": 1200,
    "agent_cache_reported": true,
    "agent_cache_hit_rate": 0.29
  }]
}
```

统计范围是 `from` 起、`to`（即请求时刻）止，不含 `to`：入账时间晚于服务器当前时间的明细（比如入账时时钟偏快）暂不计入。`range` 取其他值是 `400 invalid_range`，不认识的时区是 `400 invalid_timezone`。`by_role` 与 `by_model` 都按费用从高到低排列。

`entry_count` 包含免费条目，`free_entry_count` 是其中成本为 0 的条数。`tokens` 以及 `by_role`、`by_model` 每行的四个 Token 字段分别是输入、输出、缓存读与缓存写的合计，NULL 按 0 求和。缓存命中率按 `cache_read_tokens / (input_tokens + cache_read_tokens + cache_write_tokens)` 计算（pi-ai 归一后的 `input_tokens` 不含缓存读写），分母为 0 时为 `null`；如果分组里 `cache_read_tokens` 与 `cache_write_tokens` 全部为 `NULL`（该角色根本没有上报缓存字段，例如入场闸门），命中率同样是 `null` 而不是 0%。`by_role[].cache_hit_rate` 用该用途的合计，顶层的 `agent_cache_hit_rate` 只用整个区间 `role = 'agent'` 的行。`by_model[].agent_cache_hit_rate` 同样只用该 provider 与 model 下 `role = 'agent'` 的行计算，没有 agent 行、分母为 0 或都没有上报缓存字段时为 `null`，避免被不开缓存的角色稀释；同一行的 `agent_input_tokens`、`agent_cache_read_tokens`、`agent_cache_write_tokens` 是与它同源的 agent 行合计，`agent_cache_reported` 表示这些 agent 行里是否至少有一行上报了缓存字段；客户端折叠多行时先分别求和、按是否有上报决定是否为 `null`，再用同一公式计算，不要对比率取平均。

## 续跑一次失败的运行

`POST /api/invocations/:id/resume` 用**当前**生效的配置，真实重跑该会话最近一次失败的运行。它需要 `write+paid`，可能发 Telegram 消息，也会花 Token。

```bash
curl -sS -X POST http://127.0.0.1:8787/api/invocations/912/resume \
  -H "Authorization: Bearer $SUROWAN_API_KEY"
```

```http
202 Accepted

{
  "invocation_id": "913",
  "bucket_id": "1402",
  "resumed_from_invocation_id": "912"
}
```

响应体指向**新的**运行，`resumed_from_invocation_id` 让客户端接上链条。拒绝原因写得很直白：

| 错误码 | 状态 | 含义 |
| --- | --- | --- |
| `not_found` | 404 | 没有这个 ID 的运行 |
| `resume_not_failed` | 409 | 只有 `failed`、`aborted` 或结果未知的运行能续跑 |
| `resume_not_latest` | 409 | 同一会话里已有更晚的运行 |
| `resume_conversation_busy` | 409 | 该会话已有排队或运行中的 Invocation |
| `resume_unsupported_host` | 409 | 虚拟群聊的运行走它自己的 Release 重试 |
| `resume_host_unavailable` | 409 | Telegram 已停用或未连接 |
| `resume_sleeping` | 409 | Bot 因为日预算在睡眠 |
| `resume_chat_removed`、`resume_topic_removed` | 409 | 该 Chat 或 Topic 已不在允许范围 |
| `resume_chat_paused` | 409 | 该 Chat 已暂停 |
| `resume_agent_unconfigured` | 409 | 该 Chat 没有完整的 Agent 模型配置 |

续跑不接受请求体，收到也忽略。运行是异步发生的，所以要轮询返回的 `invocation_id`（或用实时流）看它怎么结束。续跑本身会记一条管理员操作日志。

重放是同一家族的另一个操作，保证不同。`POST /api/invocations/:id/replay` 用可编辑的模板与模型覆盖重跑一次记录下来的 Invocation，计费，并且刻意不发送。它需要 `paid` 授权，请求体只接受 `before_send_id`、成对出现的 `provider` + `model`、`thinking_level`，以及两个 Prompt 模板（各最多 65536 字符），其他字段是 `400 invalid_body`。保真限制见 [Invocation 预检与重放](../replay.md)。

## 本页的运行控制

- `POST /api/cancel-ongoing-sessions` 中止所有运行中与排队的 Invocation，让它们的 Bucket 过期，返回 `{canceled_buckets, canceled_invocations}`（运行中的也计入后一个数）。这是破坏性操作，那些运行正在回答的批次不会得到回复。
- `POST /api/wake` 清除持久化的睡眠状态并唤醒调度器，`was_sleeping` 告诉你它到底做没做事。
- `POST /api/restart` 返回 `202 {status: "restarting"}` 并以重启码退出。只有部署声明了 supervisor（`PLASTICWAN_SUPERVISED=1`）时才存在，否则 `409 restart_unsupported`。
