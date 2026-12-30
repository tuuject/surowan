---
title: Interface catalog, Help Center and display
description: Discover the available API at runtime, search the packed manual, and ask the server to render a response as human-readable blocks instead of JSON.
---

# Interface catalog, Help Center and display

Three things live on this page, and all three exist for one reason: a thin client must be able to learn what this server offers, read the manual that ships with it, and show a human something readable, without a per-command implementation of its own.

The exhaustive route list is in the generated [interface endpoint catalog](endpoints-interface.md).

## The server protocol version

Every `/api` answer carries the version as an integer in the `x-surowan-protocol-version` response header, including the `401` the credential gate answers, the `403` a permission refusal produces, the `405` of an unsupported method and the `400` of an unusable argument. The Admin server stamps it in one place outside the route dispatch, so a client finds out the version is wrong on **any** request it makes. A successful catalog answer repeats the same number in its body as `protocol_version`; a refusal carries no such field, only the header. Read the header: it is the one place a client can learn the version without parsing a field or a sentence.

It covers every primitive the client depends on: the catalog's answer shape, the Help Center routes, the display document and its negotiation, the programmatic credential auth (an API key and the paired-client signature format), the shape of an error answer, and the execution conventions such as `If-Match` and confirmation.

Adding a route, an optional field, a display declaration or a catalog group does not raise it: an older client still parses the answer. Only a change that makes an existing client parse the answer wrongly raises it — a renamed or reinterpreted field, a different negotiation, a different signature canonical string.

It is a protocol version, not the server version. The CLI is released on its own schedule: a server may ship at any time without raising the protocol version, and raises it only when the primitives break. As long as the protocol version matches, the CLI works in full. A client should refuse a protocol version it does not understand rather than guess, because a newer server may add fields but never repurposes one.

## Catalog

The catalog is the Admin surface restricted to the routes a programmatic credential can actually reach. Account, credential and API-key routes are absent for the same reason an API key is refused there — the credential gate answers 403 before the route runs. A route the caller lacks the grant for is still listed, with `allowed: false`, so a client can explain the permission instead of failing with a 403.

Browse is two steps, so the first answer stays small:

`GET /api/catalog` lists the groups, each with the number of routes it holds:

```json
{
  "protocol_version": 1,
  "groups": [
    { "id": "invocations", "page": "audit", "title": "Invocations and resume", "description": "Invocation listings, one invocation's detail, its media and its replay.", "count": 9 }
  ]
}
```

`GET /api/catalog/groups?group=invocations` lists that group's commands:

```json
{
  "protocol_version": 1,
  "group": { "id": "invocations", "page": "audit", "title": "Invocations and resume", "description": "…" },
  "total": 9,
  "commands": [
    { "command": "invocation show", "method": "GET", "path": "/api/invocations/:id", "summary": "…", "access": "read", "allowed": true, "confirm": null, "revision": null, "has_display": true }
  ]
}
```

An unknown `group` answers `404 not_found`. A missing `group` answers `400 invalid_query`.

`GET /api/catalog/search?query=replay&offset=0&limit=10` ranks the catalog by keyword: the command name weighs most, then its spaced form, then the summary and the path. An empty `query` lists everything. `limit` is 1–50 and defaults to 10; `next_offset` is `null` on the last page. `query` is at most 200 characters.

`GET /api/catalog/command?method=GET&path=/api/invocations/:id` is the detail view. `path` accepts the declared template (`/api/invocations/:id`) and a filled path (`/api/invocations/42`), with or without the `/api` prefix and without the query string. A route two commands share answers both, which is why the answer is always an array:

```json
{
  "protocol_version": 1,
  "method": "PUT",
  "path": "/api/telegram",
  "commands": [
    {
      "command": "telegram token clear",
      "method": "PUT",
      "path": "/api/telegram",
      "summary": "Delete the Bot Token from the configuration; …",
      "access": "write",
      "allowed": false,
      "confirm": "destructive",
      "revision": "config",
      "has_display": false,
      "positional": [],
      "query": [],
      "body": { "kind": "required", "file_field": null, "fixed": { "token": null } },
      "response": "json",
      "revision_detail": {
        "kind": "config",
        "automatic": true,
        "header": "If-Match",
        "value_field": "revision",
        "reads": [
          { "method": "GET", "path": "/api/providers", "query": [], "fields": ["revision"] }
        ],
        "hint": "Send it in `If-Match`. The route answers `400 revision_required` without it and never reads the revision for you."
      },
      "documentation": {
        "group": "telegram",
        "pages": [
          { "kind": "reference", "locale": "zh", "id": "manual/zh/developer/http/configuration.md", "section": "Telegram 与贴纸集" },
          { "kind": "route-table", "locale": "zh", "id": "manual/zh/developer/http/endpoints-configuration.md", "section": "Telegram" },
          { "kind": "reference", "locale": "en", "id": "manual/en/developer/http/configuration.md", "section": "Telegram and sticker sets" },
          { "kind": "route-table", "locale": "en", "id": "manual/en/developer/http/endpoints-configuration.md", "section": "Telegram" }
        ]
      },
      "origin": false
    }
  ]
}
```

- `programmatic_only` marks the two routes only the programmatic dispatch serves (`GET /api/key` and `POST /api/invocations/:id/replay`). A panel session holds every grant and still cannot call them, so a session sees `allowed: false` on those two rows; a programmatic credential sees the grant's own answer.
- `positional` names every path parameter with its kind (`decimal`, `enum`, `text`), its `values` for an enum and whether it is optional.
- `query` names every query key with a one-line description.
- `body.kind` is `none`, `optional` or `required`. `file_field` is the key a whole-document body is stored under for the prompt editors. `fixed` is the body the route's dedicated command always sends (`{ "token": null }` for `telegram token clear`); an HTTP caller that has no such command supplies it itself.
- `response` is `json`, `binary` or `text`.
- `revision_detail` says where the `If-Match` value comes from: `config` is the `revision` of `GET /api/providers`, `prompt` is a prompt content hash, and `entry` is the target row's own revision, which only the caller's last read knows.
- `documentation` points into the manual that ships with this server, one entry per locale, and each entry names the kind of page it is:
  - `reference` is the hand-written page for the route's group. It carries the request-body fields, the enums and the error codes, which the surface table deliberately does not model field by field, so **this is the entry to read before writing a request**. It comes first for each locale. `section` is a heading of that page, or `null` when the group has no section of its own.
  - `route-table` is the generated page for the route's page: the exhaustive list of the page's routes, sectioned by group. Read it to see what else the page offers.
  A group can have several `reference` entries (a group whose routes span two sections), and a section title is checked against the packed manual at build time, so a pointer never names a heading that is not there. The `interface` group's references include the sections that define this header and the display form.
- `origin` is `true` for the passkey and password routes, which require `Origin` to equal `admin.public_url` exactly.
- `null_cleared_by` names the body fields whose `null` clears data that another command removes behind a confirmation, with that command, its method and its path. The HTTP route itself accepts the null and writes it atomically with the rest of the body — this is not a server-side refusal. It is the client's cue that the value is destructive: obtain explicit approval first, then either send the null as part of the update or switch to the named command, which carries the confirmation.
- `revision_detail` says where the `If-Match` value comes from, as the request that produces it: `header`, `value_field`, the ordered `reads` (each with its method, path, query and the `fields` to take from the answer) and a `hint`. The server never reads a revision for a raw caller — a write without it answers `400 revision_required` — so a client performs those reads itself. For `entry` there are no reads: only the caller's last read of that row knows the value.
- `confirm` is `destructive` or `paid`, `null` otherwise. Like the MCP server, the server does not enforce it: the client shows the confirmation and only then sends the request.

A method that is not one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE` answers `400 invalid_query`, a missing `path` too. A path nothing matches answers `200` with an empty `commands` array. That answer does not distinguish "no such route" from "a route this credential cannot reach" — both are outside the caller's catalog, so the client asks the same follow-up: `/api/catalog/search?query=…`. The display form of an empty answer says exactly that instead of showing an empty document.

## Help Center

The Help Center is the bilingual manual packed with the running server, plus the Markdown of the standard MCP skill (`mcp/skill` and `mcp/tools`), which is what the `/mcp` endpoint publishes. The `/mcp/minimal` endpoint keeps its own shorter skill and is not what these routes serve.

Its three routes mirror the MCP tools `surowan_docs_index`, `surowan_docs_search` and `surowan_docs_read`, and answer exactly what those tools answer, from the same cached catalog:

- `GET /api/docs?parent=manual/en/guides` — categories, or the documents and subcategories of one category. Omit `parent` to list categories.
- `GET /api/docs/search?query=replay&locale=zh&limit=8` — ranked hits with a snippet. `locale` is `zh`, `en` or `all` (the default); skill documents are always included. `limit` is 1–20, default 8.
- `GET /api/docs/read?id=manual/en/developer/http/index.md&section=…&offset=0&limit=32768&full=true` — one document or section, with UTF-8 byte pagination. `next_offset` continues a page, `complete` says there is nothing left.

`offset` and `limit` are byte counts, not characters. An unknown id, category or section answers `404 not_found`; an unusable argument, a repeated scalar parameter, or a page parameter that is not a plain decimal (`0x10`, `1e1`) answers `400 invalid_query`.

`dry_run` is the only parameter the tools accept that these routes do not: they are read-only GETs with nothing to preview, so `?dry_run=true` is refused as an unknown parameter rather than echoing the arguments. Everything else is the tool's argument set, its limits and its error messages.

## Human-readable output

A caller that wants blocks sends one request header:

```
Accept: application/vnd.surowan.display+json
```

The media type anywhere in `Accept` selects the display form. Without it, every route answers exactly the JSON it always answered, byte for byte; an error answer is never rewritten, so a client can treat a non-display `Content-Type` as "this is the ordinary body".

A response in display form is `application/vnd.surowan.display+json` and carries `{ "blocks": […] }`. Each block is one of four shapes, and every cell, value and paragraph is already a formatted string — dates, numbers, booleans and truncation are done on the server, so the client never interprets a business field:

```json
{ "blocks": [ { "format": "table", "columns": ["id", "state"], "rows": [["42", "completed"]] } ] }
```

- `{ "format": "text", "text": "…" }` — one paragraph.
- `{ "format": "table", "columns": ["…"], "rows": [["…"]] }` — every row has one cell per column.
- `{ "format": "key-value", "items": [{ "key": "…", "value": "…" }] }` — a labelled list.
- `{ "format": "markdown", "markdown": "…" }` — a Markdown document; `docs read` answers one of these.

Any block may carry a `title`. A block may also be a page note such as `Showing 1–10 of 42; continue with offset=10` or `Showing bytes 0–1500 of 2498`, because a display answer shows one page and the client has to know how to ask for the next.

The server protocol version is not a block: it is the `x-surowan-protocol-version` response header described above, which is present in both forms.

The server decides both what to show and how; a route without a declaration keeps answering its JSON even when the header is present. The client picks one of the four formatters, and a data shape with no suitable formatter is shown as JSON — for such a route the display and JSON answers are the same.

A declaration is registered by command name, not by route: two commands can share one route, and the client calls them through `exec <method> <path>`, so the command name is the only thing that tells them apart.

## MCP

These routes are deliberately not MCP tools. The minimal endpoint already publishes the same content through `surowan_help` and `surowan_docs_*`, so a second set of tools would duplicate them; the routes exist for a client that speaks HTTP. Both MCP endpoints keep the tool catalog and behaviour they had.
