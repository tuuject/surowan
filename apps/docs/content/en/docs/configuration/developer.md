---
title: Developer settings
description: The two debug recording switches and the Agentation UI review toolbar — defaults, what each records, the bulk clear, how changes apply and where the security boundary lies.
---

# Developer settings

The `developer` section holds three independent switches, all optional and off when omitted:

- `record_model_payloads` and `record_agent_thinking` record extra detail while you investigate a problem; the sections from **Fields** to **Example** are about them.
- `agentation` adds a UI review toolbar to the panel; see [UI review toolbar](#ui-review-toolbar-agentation).

```jsonc
{
  "developer": {
    "record_model_payloads": true,
    "record_agent_thinking": true
  }
}
```

## Fields

| Field | Default | What it records |
| --- | --- | --- |
| `record_model_payloads` | `false` | The raw request payload of every model call plus the HTTP response status; for every upstream image generation call, the request payload plus the response status and body (see [Image generation payloads](#image-generation-payloads)). Inline image bytes inside the payloads are replaced by a summary; the bytes are never stored. |
| `record_agent_thinking` | `false` | The assistant message's thinking text (CoT), kept apart from the reply text and expandable in the transcript and the timeline. |

Both switches only affect **later** records: calls made before you enabled them have nothing to backfill, and turning them off keeps what is already stored — nothing is deleted automatically.

Turning them off never loses the regular audit trail: Invocations, model and tool calls, token and cache usage, cost, states and errors are recorded either way.

## How it takes effect

The section is hot, and both values are read at the moment they are used:

- `record_model_payloads` is read before each model call and each upstream image generation call;
- `record_agent_thinking` is read when each assistant message is stored.

So the next model call and the next assistant reply after the apply follow the new value — no restart, and no rewriting of records already written. If the panel shows that the file setting differs from the running state, the configuration has not been applied yet; use **Apply config file** on the **Settings** page.

## Bulk clear

**Clear payloads** on the panel's **Developer** page deletes the saved model and image generation request and response snapshots (`DELETE /api/developer/model-payloads`):

- only the `request_json` / `response_json` columns are cleared; the model call and image generation attempt rows, their relations, usage and statistics stay;
- the sweep works in batches of 100 and yields the write lock between batches, so the bot never stalls for long; if it fails midway the completed batches stay committed and you can run it again;
- the range is bounded by the highest call id at the moment it starts, so payloads recorded while it runs are not swallowed;
- once the model calls are done, image generation attempt payloads are cleared in one statement, and the result reports how many of each were cleared;
- affected invocations can **no longer be replayed**, because their raw payloads are gone;
- if a switch is still on, new payloads keep being recorded.

The clear does not run `VACUUM`; the database file does not necessarily shrink immediately, and the freed pages get reused by later writes.

## Scope

Both recording switches are global: every chat, both hosts (Telegram and the Playground) and every model. There is no per-chat version, and the payloads never enter a Conversation Context — they are audit data that only appears in the panel's tool session detail and image generation detail.

## Image generation payloads

While `record_model_payloads` is on, every upstream image generation call (one per output item) adds two expandable, downloadable JSON blocks under **Attempt log** on the generation's detail page (panel **Image generations**):

- **Upstream request payload**: the request body sent to the image service — model, final prompt, ratio, quality and the other parameters. Reference images become a summary (MIME, character count, byte count, SHA-256); the API key travels in a header and is never recorded.
- **Upstream response status and body**: the status code plus the response body, like `{ "status": 400, "body": { … } }`. When the upstream rejects a call, the reason is here — the generation's own error only says something fixed like "upstream returned HTTP 400" and never repeats the vendor's text. Returned images become a summary as well; a body that is not JSON (say, a proxy's HTML error page) is kept as `body_text`, cut at 64 KiB with the original length noted. An API key the upstream echoes back is replaced by `[redacted]`.

The switch is read before the call starts and again before each write: turn it off mid-call and the request already written stays while the response is not written. Generations submitted before you turned it on have nothing to backfill, and neither the generation list nor the agent's view of generation results carries these payloads.

Thinking text stored by `record_agent_thinking` belongs to its Invocation's agent transcript and is pruned with that Invocation under `retention.online_days` (see [Data paths and retention](storage.md)).

## Example

Turn it on to reproduce one strange problem, then turn it off again:

```jsonc
{
  "developer": {
    "record_model_payloads": true
  }
}
```

This enables payload recording only; `record_agent_thinking` keeps its default, off.

## UI review toolbar (Agentation)

With `agentation` on, a signed-in administrator sees the [Agentation](https://agentation.com) toolbar in a corner of every panel page: pick page elements, write what should change, then copy everything as structured Markdown and paste it to a coding agent. It ships in the production build, so you can review the UI/UX of a live instance directly, without a local dev server.

```jsonc
{
  "developer": {
    "agentation": true
  }
}
```

### How it takes effect

Like the other switches it is hot: the **UI review** switch on the panel's **Developer** page writes the file and applies it at once, and the toolbar appears or goes away without reloading the page. After a hand edit, apply the file on the **Settings** page. Other open panel tabs catch up once you reload them.

### Who sees it and where the data goes

- Only signed-in administrators load it. The sign-in page never learns the switch and never downloads the toolbar code; with the switch off, no browser requests that code at all.
- Notes live in this browser's `localStorage` (per page path, kept for 7 days by the toolbar). They are never written to the Surowan database or sent to any server. Signing out does not remove them; use **Clear all** in the toolbar when you are done.
- The only way a note leaves the browser is when you copy it. The copied text carries the page path, element selectors, nearby text and some computed styles; if the page shows chat content or configuration, that can end up on your clipboard too, so look it over before pasting it elsewhere.
- Webhooks and MCP sync in the toolbar's settings do not work: the panel CSP only allows same-origin connections, so the browser refuses any address entered there.

### Limits

- A production build has no React component names or source locations, so the copied notes locate elements by page path, selector and text; a coding agent usually finds the component by searching for the visible copy first.
- The toolbar's **Pause animations** takes over the page's timers for a while; leave that mode when you are done. Turning the switch off also restores the timers before the toolbar unmounts.

### License

Agentation is not open source. It is licensed under PolyForm Shield 1.0.0: free to use, modify and distribute, but not to provide a product or service that competes with Agentation itself. The panel build ships its full license text (`licenses/agentation.txt`). The toolbar is a separate chunk of the panel build that browsers never load while the switch is off.

## Interactions

- The lower half of the panel's **Developer** page edits `models_dev.api_url`, which is not part of this section; see [Model metadata catalog](models-dev.md).
- Payloads add noticeable database size; capacity and backup size are covered in [Data paths and retention](storage.md).
- How replay uses these payloads: [Invocation preflight and replay](../developer/replay.md).

Types: [Developer settings field reference](fields-developer.md).
