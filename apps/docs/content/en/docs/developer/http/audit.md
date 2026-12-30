---
title: Audit, resume and export API
description: Read runs, usage, spending and warnings data, download media, resume a failed run for real, and know what an invocation query can filter on.
---

# Audit, resume and export API

These routes are how a program answers "what happened". They read the audit tables the runtime writes, and one of them — `POST /api/invocations/:id/resume` — starts a real run that may send Telegram messages and spend tokens.

The exhaustive route list is in the generated [audit endpoint catalog](endpoints-audit.md); this page documents what each route returns and what it refuses.

## Overview and usage

`GET /api/overview` is the panel's Overview page as JSON, without any filters:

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

`generated_at` is the server clock, so a caller can tell a stale cache from a live one. `runtime_status.sleep_until` is only set while the bot is sleeping; `paused_chats` lists the Chats paused from the panel.

`GET /api/usage?days=N` returns one point per UTC day, including days with no activity:

```json
{
  "days": 3,
  "series": [
    { "date": "2026-11-18", "model_tokens": 0, "vision_tokens": 0, "tool_calls": 0, "agent_invocations": 0 },
    { "date": "2026-11-19", "model_tokens": 120334, "vision_tokens": 4021, "tool_calls": 63, "agent_invocations": 21 }
  ]
}
```

`days` defaults to 7 and must be an integer from 1 to 90; anything else is `400 invalid_days`. Token counts come from the recorded daily usage, while `tool_calls` and `agent_invocations` are counted from the audit tables — they can therefore disagree with a `daily_usage` row for the same day.

## Configuration, prompt and model views

Three read-only views let a tool compare what is running with what is on disk. All three take `?source=active|file`, default `active`, and reject any other parameter with `400 invalid_query`.

- `GET /api/config/view` — the redacted configuration. `active` describes the running process (`generation`, `active_hash`, `file_hash`, `restart_required`); `file` re-reads `config.jsonc` (`file_hash`, and `422 config_invalid` when the file cannot be loaded safely). Credentials, SecretRefs and command argv never appear.
- `GET /api/prompts/global` — the global persona template.
- `GET /api/prompts/group?chat=<id>` — one Chat's group prompt; `chat` is required and must be a configured or migrated Telegram chat id, otherwise `400 invalid_chat` / `404`.

`GET /api/models` lists the text models of the active configuration (`{source, generation, models}`) and takes no query parameters. `GET /api/key` returns the calling credential's identity (see the [HTTP conventions](index.md)). `GET /api/version` returns `{version, channel}` and also rejects any query parameter.

These views are reads. Editing them is on the [configuration page](configuration.md).

## Invocations

`GET /api/invocations` is the list. Every filter is optional and they combine:

| Parameter | Meaning |
| --- | --- |
| `state` | exact invocation state, e.g. `failed`, `completed`, `running` |
| `host` | `telegram` or `playground` |
| `chat` | the Telegram Chat id; a room's invocation has no Telegram id, so this filter excludes Playground rows |
| `model` | the exact model id an **agent** call used; vision and auxiliary calls never match |
| `search` | text that must appear in a message of the Conversation |
| `at` | one minute/second window, resolved in the Chat or global timezone |
| `from` / `to` | inclusive lower and exclusive upper time bounds, same grammar as `at` |
| `limit` `offset` `as_of` | [snapshot pagination](index.md#snapshot-pagination) |

`at` cannot be combined with `from` or `to` (`400 invalid_time_range`), and a message filter must match at least one message. Rows carry the counters the runtime recorded (`sends_used`, `tool_calls_used`, `turns_used`, `tool_call_count`), the token total under the daily-budget definition (`total_tokens`, with `cache_read_tokens` / `cache_write_tokens` as a breakdown), `total_cost` when the provider reported one, and the Chat identity block (`host_kind`, `telegram_chat_id`, `chat_type`, `message_thread_id`).

`GET /api/invocations/:id` returns the detail: model calls, tool calls, sends, the retained Context messages of that run (a new message carries `source_bucket_id`, the batch it arrived in), and `buckets`: every batch the run took with `injected_at`, when the model read it (`null` while it waits, or when the run ended first). It also returns the resume verdict, so a client can offer the button only when the click would succeed:

```json
{ "…": "…", "resume": { "available": true, "reason": null } }
```

When it is not available, `reason` is the error code a resume would answer with (`resume_not_latest`, `resume_conversation_busy`, …).

`GET /api/invocations/:id/prompts` shows the template text a replay would use today — deliberately not the text the recorded run used. `GET /api/invocations/:id/replay-preflight` answers whether a replay is possible, and accepts at most one each of `before_send_id`, `provider`, `model` and `thinking_level`; it calls no model.

## Triaging a run that did not reply

"Silence" has two very different causes in the audit: the **model read the batch and chose not to send** (a normal outcome), or **it tried to send and failed**. Read the fields in this order and do not write the second when the first is what happened.

| Evidence | What to look at |
| --- | --- |
| Run state | `id`, `chat`, timestamps, `state`, `completion_reason`, `error_code`; the budget counters `turns_used` / `tool_calls_used` / `sends_used` are supporting only |
| Model calls | `model_calls[]`: `id` / `role` / `provider` / `model` / `attempt` / `state` / `error_code` / `error_detail`. Say which layer failed or retried, and keep vision calls out of it |
| Tools and input | `model_calls[].tools`, `tool_registry`, `context_messages[]`; parse `request_json` / `response_json` / `snapshot_json` when you need them, and mark "cannot be checked" when they are empty or `null`. Do not invent what the model saw |
| Tool execution | `tool_calls[]`: `id` / `tool_call_id` / `tool_name` / `state` / `error_code`, then `arguments_json` / `result_text` when needed. **A call you can see is not a call that succeeded** |
| Telegram sends | `telegram_sends[]`: `tool_call_id` / `state` / `telegram_message_id` / `error_code`, matched to the same tool call. A virtual room's send is here too, with an empty `telegram_message_id` and a `room_seq` instead. `agent_messages[]` is **not** a send record: ordinary assistant text is never published |
| Nudge and barrier | `agent_messages[].role = harness_nudge` and the calls and sends that follow support "still not sent after a nudge", but do not guess the model's intent. `tool_calls[].error_code = send_barrier` means the production send was stopped by the new-message gate, **not** a Telegram fault |
| Usage | `total_tokens` / `total_cost` and each `model_calls[]` entry. A missing cost is "unknown", not zero, and do not add a token total that already includes cache counts twice |

Report as **target → what was observed → inference and confidence → missing evidence → smallest next step**. With only "it did not send" as evidence, do not write "the model chose to stay silent".

Read-only checks that support the triage (no model call, no production write, no replay authorisation needed):

```bash
surowan-client exec get /api/config/view --json                 # the redacted projection; --query source=file compares the file
surowan-client exec get /api/prompts/global --query source=file --json
surowan-client exec get /api/invocations/12345/prompts --json   # the two template layers this scene would use
surowan-client exec get /api/invocations/12345/replay-preflight --json
```

`GET /api/invocations/:id/media` downloads only the media the run's frozen snapshot authorizes: evidence of what it could see, not proof of what it sent. Each file is at most 20 MiB, one run totals at most 100 MiB, and a list is at most 32 items.

## Media and exports

The Telegram bytes stay on the server; a caller can only name media the snapshot authorises.

- `GET /api/invocations/:id/media` lists the media of one run.
- `GET /api/invocations/:id/media/:media_id/content?variant=original|preview` returns the bytes, with `content-disposition: attachment`, `cache-control: private, no-store` and `x-plasticwan-media-variant`. `variant` defaults to `original`; anything but `original`/`preview` is `400 invalid_variant`. A snapshot whose authorization check no longer matches answers `409` instead of serving the file.
- `GET /api/invocations/:id/tools/:tool_call_id/images/:asset_id` and `GET /api/contexts/:conversation_id/messages/:seq/images/:asset_id` serve images a tool produced or a retained message carried.

There is no bulk audit export endpoint: reviews are exported by the panel from browser-local data, and everything else is these reads plus whatever your own script writes. `dictionary/export` on the [data page](data.md) is the one server-side text export.

## Messages, Contexts and stickers

`GET /api/messages?chat=&search=&limit=&offset=&as_of=` lists stored Telegram messages (newest first, snapshot paged). `GET /api/messages/:id` returns one message with **every revision** and its media, including the edit history and the sender as recorded at that revision. It is the only audit surface that keeps pre-edit text; every other view resolves the latest revision.

`GET /api/contexts?chat=` lists Conversation Contexts, one row per conversation, with the retained-message count and the active pointer; `GET /api/contexts/:id` returns the retained messages and the references the model may still read. A Context is not a transcript of the Chat: it is the canonical history the agent sees, trimmed by the GC rules the [guides](../../guides/tuning.md) explain.

`GET /api/stickers?set=&state=&search=` lists the sticker vision index (the `set` parameter takes the configured alias).

## Costs

The cost routes read the permanent spending ledger (`cost_entries`). A charge is booked in the same transaction that writes the cost onto its own record: agent, vision, tool-model, diagnostic and mouthpiece model calls, Decisions gate requests, invocation replays an administrator starts, and every image generation attempt whose provider reported a price. Calls with a cost above zero are booked, and so are free calls whose cost is zero as long as at least one token field is above zero (free calls from before migration 076 are not backfilled); a NULL or negative cost, or a zero cost with no tokens, records nothing. `retention.online_days` never purges the ledger. The invocations it links to keep their own retention, so after a purge the ledger row stays and only its link goes dead. Spending from before this feature shipped was never recorded.

`GET /api/costs?role=&billing=&model=&host=&chat=&from=&to=&limit=&offset=&as_of=` is newest first and snapshot paged, with one field beyond the usual page: `total_cost`, the cost of **every** snapshot row matching the filters, not just this page:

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

- `source` is what was billed: `model_call`, `decision`, `replay` or `image_attempt`. `role` is the purpose: a model call's role (`agent`, `vision_chat`, `vision_sticker`, `tool`, `doctor`, `mouthpiece`), or `decision`, `replay`, `image_generation`. The `role` filter accepts exactly these values; anything else is `400 invalid_role`.
- `billing` filters by whether a booking was paid: `paid` keeps rows with cost above zero, `free` keeps rows with cost zero, and omitting it returns both; anything else is `400 invalid_billing`. `total_cost` still sums the filtered snapshot only (free rows contribute zero).
- `cost` is in US dollars, computed when the charge settled from the model's configured price (for images, the price the provider reported). Changing a price later does not rewrite the ledger. Costs above zero are booked, and so are free calls with cost zero as long as at least one token field is above zero; a NULL or negative cost, or a zero cost with no tokens, records nothing.
- `invocation.available` is `true` only while an invocation with the same id and the same creation time still exists: one the retention sweep purged, or whose id a newer row reused, is `false`. `image_generation.available` works the same way and turns `false` once the generation record is deleted. Decisions gate requests and image attempts have no invocation.
- `chat` is a snapshot taken when the charge was booked, so renaming or deleting the Chat later does not change it. A model call takes it from its invocation, a replay from the replayed invocation as it was when the replay started, and an image attempt from the agent conversation that submitted it; costs with no Chat (diagnostics, mouthpiece drafts, sticker indexing) have `null`. `host` and `chat` filter as on the invocation list, and `model` is an exact match.
- `from`/`to` bound the booking time, inclusive and exclusive. A timestamp without an offset reads in the global timezone; a malformed one is `400 invalid_from` / `invalid_to`, and a `from` not before `to` is `400 invalid_time_range`.

`GET /api/costs/summary?range=24h|7d|14d|30d&timezone=<IANA>` feeds the panel chart. `range` defaults to `7d`; `24h` gives 24 hourly buckets and the others 7, 14 or 30 daily ones. Buckets follow the wall clock of `timezone` (the panel sends the browser's; the global timezone is the default). The last bucket is the current, unfinished hour or day, and a bucket without spending is present with zeros:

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

Everything counted was booked from `from` up to, but not including, `to` (the moment of the request), so a charge stamped later than the server's clock (one that ran ahead when it settled) is left out for now. Any other `range` is `400 invalid_range`, and an unknown zone is `400 invalid_timezone`. `by_role` and `by_model` are sorted by cost, highest first.

`entry_count` includes free entries, and `free_entry_count` counts the rows among them with cost zero. `tokens`, and the four token fields on every `by_role` and `by_model` row, sum input, output, cache read and cache write tokens with NULL counted as zero. A cache hit rate is `cache_read_tokens / (input_tokens + cache_read_tokens + cache_write_tokens)` (pi-ai normalizes `input_tokens` to exclude cache reads and writes), and is `null` when the denominator is zero; it is also `null` when every `cache_read_tokens` and `cache_write_tokens` value in the group is `NULL` (the role never reports cache fields, such as the entry gate), rather than a misleading 0%. `by_role[].cache_hit_rate` uses that purpose's sums, while the top-level `agent_cache_hit_rate` uses only `role = 'agent'` rows across the range. `by_model[].agent_cache_hit_rate` likewise uses only `role = 'agent'` rows for that provider and model, returning `null` when there are no agent rows, the denominator is zero, or none of them reported cache fields, so roles without prompt caching cannot dilute it. The same row's `agent_input_tokens`, `agent_cache_read_tokens` and `agent_cache_write_tokens` are those agent-only sums, and `agent_cache_reported` says whether any of those agent rows reported cache fields; when a client folds several rows together it sums those three token fields, decides `null` from whether any row reported cache fields, and applies the same formula, never averaging the rates.

## Resume a failed run

`POST /api/invocations/:id/resume` starts a **real** run of the latest failed invocation's conversation, with the configuration that is active now. It needs `write+paid`: it can send Telegram messages and it spends tokens.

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

The response body is the *new* invocation; the resumed-from id lets a client follow the chain. Refusals are explicit:

| Code | Status | Meaning |
| --- | --- | --- |
| `not_found` | 404 | no invocation with that id |
| `resume_not_failed` | 409 | only `failed`, `aborted` or an unknown-outcome run can be resumed |
| `resume_not_latest` | 409 | a later invocation exists in the same conversation |
| `resume_conversation_busy` | 409 | the conversation already has a queued or running invocation |
| `resume_unsupported_host` | 409 | Playground runs retry through their Release instead |
| `resume_host_unavailable` | 409 | Telegram is disabled or not connected |
| `resume_sleeping` | 409 | the bot is sleeping for its daily budget |
| `resume_chat_removed`, `resume_topic_removed` | 409 | the Chat or Topic is no longer allowed |
| `resume_chat_paused` | 409 | the Chat is paused |
| `resume_agent_unconfigured` | 409 | the Chat has no complete agent model |

A resume carries no body and ignores any it receives. Because the run happens asynchronously, poll the returned `invocation_id` (or the live stream) to see how it ended; the resume itself is logged as an admin action.

Replay is the sibling operation with different guarantees: `POST /api/invocations/:id/replay` re-runs a recorded invocation with editable templates and model overrides, is billed, and deliberately does not send. It needs the `paid` grant and its body accepts only `before_send_id`, `provider` + `model` together, `thinking_level`, and the two prompt templates (at most 65 536 characters each); anything else is `400 invalid_body`. Use [Invocation preflight and replay](../replay.md) to understand the fidelity limits.

## Runtime controls on this page

- `POST /api/cancel-ongoing-sessions` aborts every running and queued invocation, expires their buckets, and answers `{canceled_buckets, canceled_invocations}` (running invocations are included in the second count). It is destructive: the batches those runs were answering get no reply.
- `POST /api/wake` clears the persisted sleep state and wakes the scheduler; `was_sleeping` tells you whether it did anything.
- `POST /api/restart` answers `202 {status: "restarting"}` and exits with the restart code. It only exists when the deployment declares a supervisor (`PLASTICWAN_SUPERVISED=1`); otherwise `409 restart_unsupported`.
