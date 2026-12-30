---
title: 接口目录、Help Center 与展示约定
description: 在运行时发现可用 API，检索随服务打包的手册，并让服务端把响应渲染成人类可读的 blocks 而不是 JSON。
---

# 接口目录、Help Center 与展示约定

本页有三块内容，它们服务于同一个目的：精简客户端要能自己弄清这个 Server 提供什么、读到随 Server 打包的手册，并且能给人类展示可读内容，而不需要为每个命令单独实现一份逻辑。

逐条的接口清单在生成的[接口目录页](endpoints-interface.md)。

## 服务端协议版本

所有 `/api` 应答都在响应头 `x-surowan-protocol-version` 里带这个整数版本号，包括凭据闸门给出的 `401`、权限拒绝的 `403`、方法不支持的 `405` 与参数不可用的 `400`。这个头在 Admin 服务的最外层统一加上，不经过任何路由处理函数，所以客户端在**任何一次**请求上都能发现版本不对。接口目录成功响应体里的 `protocol_version` 重复同一个数字；失败的响应体里没有这个字段，只有响应头。请优先读响应头：这是客户端唯一不需要解析字段或句子就能知道版本号的地方。

它覆盖客户端依赖的全部原语：接口目录的应答结构、Help Center 路由、展示文档的结构与协商方式、程序化凭据的认证方式（API key 与已配对客户端的签名格式）、错误应答的基本结构，以及 `If-Match` 与确认这类执行约定。

新增路由、新增可选字段、新增展示声明、新增分组都不升版本：旧客户端仍然解析得出应答。只有会让旧客户端解析失败或行为出错的改动才升——字段改名或含义变化、协商方式变化、签名规范串变化。

这是协议版本，不是 Server 版本。CLI 的发布节奏不和 Server 绑定：Server 可以在不升协议版本的前提下任意发布，只有对原语部分做了 breaking change 才升。只要协议版本对齐，CLI 就能完整工作。客户端应当拒绝自己不认识的协议版本，而不是靠猜，因为新版本可以新增字段，但不会复用旧字段的含义。

## 接口目录

接口目录就是 Admin 接口表里「程序化凭据真的能到达」的那部分。账号、凭据与 API key 路由不在此列，原因与 API key 在这些路由上会被拒绝一致：凭据闸门在路由执行前就返回 403。调用方缺少授权的路由仍然会列出，只是 `allowed` 为 `false`，这样客户端可以解释权限问题，而不是抛出一次 403。

浏览分两步，所以第一次响应很小：

`GET /api/catalog` 列出分组，每组带自己的路由条数：

```json
{
  "protocol_version": 1,
  "groups": [
    { "id": "invocations", "page": "audit", "title": "Invocations and resume", "description": "Invocation listings, one invocation's detail, its media and its replay.", "count": 9 }
  ]
}
```

`GET /api/catalog/groups?group=invocations` 列出该分组的命令：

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

`group` 不存在时返回 `404 not_found`，缺 `group` 时返回 `400 invalid_query`。

`GET /api/catalog/search?query=replay&offset=0&limit=10` 按关键词排序检索：命令名权重最高，其次是把连字符换成空格的形式，再然后是说明与路径。`query` 为空表示列出全部。`limit` 为 1–50，默认 10；最后一页的 `next_offset` 是 `null`。`query` 最多 200 字符。

`GET /api/catalog/command?method=GET&path=/api/invocations/:id` 是详情视图。`path` 既接受声明的模板（`/api/invocations/:id`），也接受填好参数的具体路径（`/api/invocations/42`），可以带或不带 `/api` 前缀，查询串会被忽略。一条路由被两条命令共用时两条都会返回，所以答案始终是数组：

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

- `programmatic_only` 标出只有程序化分派才服务的两条路由（`GET /api/key` 与 `POST /api/invocations/:id/replay`）。面板 Session 拥有全部授权也调不到它们，所以 Session 看到的这两行 `allowed` 是 `false`；程序化凭据看到的则是自己授权等级的结果。
- `positional` 列出每个路径参数的名字、种类（`decimal`、`enum`、`text`）、枚举值 `values` 以及是否可选。
- `query` 列出每个查询参数的名字与一句话说明。
- `body.kind` 是 `none`、`optional` 或 `required`。`file_field` 是整段文本请求体存入的字段名（Prompt 编辑器那几条路由）。`fixed` 是这条路由的专用命令固定发送的请求体（例如 `telegram token clear` 的 `{ "token": null }`）；没有专用命令的 HTTP 调用方需要自己发送它。
- `response` 是 `json`、`binary` 或 `text`。
- `revision_detail` 说明 `If-Match` 从哪里读：`config` 是 `GET /api/providers` 的 `revision`，`prompt` 是 Prompt 的内容哈希，`entry` 是目标行自己的修订号，只有调用方最近一次读取知道。
- `documentation` 指向随 Server 打包的手册，按语言给出，每一项都标明页面种类：
  - `reference` 是该路由所属分组的手写参考页，里面写了请求体字段、枚举与错误码——接口表有意不逐字段描述请求体，所以**写请求前应该读的是这一项**。每种语言里它排在前面。`section` 是该页的章节标题；分组没有自己的章节时为 `null`。
  - `route-table` 是路由所属页面的生成页，按分组列出该页的全部路由。想知道这个页面还提供什么时读它。
  一个分组可能有多条 `reference`（路由横跨多个章节）；章节标题会在构建时对照打包手册校验，因此指针不会指向不存在的标题。`interface` 分组的 reference 里包含定义本响应头与展示形式的章节。
- `origin` 为 `true` 的是 Passkey 与密码路由：它们要求 `Origin` 必须精确等于 `admin.public_url`。
- `null_cleared_by` 列出请求体里 `null` 会清掉数据、而另一条命令带确认才清理的字段，并给出那条命令的命令名、方法与路径。HTTP 路由本身**接受**这个 `null`，并与其他字段一起原子写入——这不是服务端拒绝。它是给客户端的提示：这个值有破坏性，必须先取得明确确认；之后既可以把它作为更新的一部分发出去，也可以改走列出的那条命令（它带确认）。
- `revision_detail` 说明 `If-Match` 从哪里读，描述成能直接执行的请求：`header`、`value_field`、按顺序的 `reads`（每项含方法、路径、查询参数，以及要从响应里取的 `fields`）和一段 `hint`。服务端不会替裸调用方读版本——不带版本的写请求返回 `400 revision_required`——所以这些读取要由客户端自己做。`entry` 没有 `reads`：只有调用方上一次读到的行修订号知道该填什么。
- `confirm` 是 `destructive` 或 `paid`，否则为 `null`。与 MCP Server 一致，服务端不强制它：由客户端向用户确认后再发送请求。

`method` 不是 `GET`、`POST`、`PUT`、`PATCH`、`DELETE` 之一时返回 `400 invalid_query`，缺少 `path` 也一样。路径匹配不到任何路由时返回 `200` 与空的 `commands` 数组。这个回答不区分「没有这条路由」与「有这条路由但当前凭据到不了」——两者都在调用方的目录之外，所以客户端应该做同一个后续动作：`/api/catalog/search?query=…`。展示形式在结果为空时会直接说明这一点，而不是给一份空文档。

## Help Center

Help Center 是随当前运行版本打包的双语手册，再加上标准 MCP Skill 的 Markdown（`mcp/skill`、`mcp/tools`），也就是 `/mcp` 端点发布的那一份。`/mcp/minimal` 端点保留自己的精简 Skill，这些路由不提供它。

它的三条路由与 MCP 工具 `surowan_docs_index`、`surowan_docs_search`、`surowan_docs_read` 一一对应，读取同一份缓存目录，因此应答内容完全一致：

- `GET /api/docs?parent=manual/en/guides` — 列出分类，或某个分类下的文档与子分类。省略 `parent` 时列出分类。
- `GET /api/docs/search?query=replay&locale=zh&limit=8` — 带片段的排序命中。`locale` 为 `zh`、`en` 或 `all`（默认），Skill 文档始终包含。`limit` 为 1–20，默认 8。
- `GET /api/docs/read?id=manual/en/developer/http/index.md&section=…&offset=0&limit=32768&full=true` — 读取单个文档或章节，按 UTF-8 字节分页。`next_offset` 继续下一页，`complete` 表示已经读完。

`offset` 与 `limit` 都是字节数，不是字符数。id、分类或章节不存在时返回 `404 not_found`；参数不可用、同一个标量参数重复出现、或分页参数不是纯十进制（如 `0x10`、`1e1`）时返回 `400 invalid_query`。

`dry_run` 是 MCP 工具接受、这些路由不接受的唯一参数：这些是只读 GET，没有可预览的东西，所以 `?dry_run=true` 会像其他未登记参数一样被拒绝，而不是回显参数。其余参数集合、上限与错误信息都与工具一致。

## 人类可读输出

想要 blocks 的调用方发送一个请求头：

```
Accept: application/vnd.surowan.display+json
```

`Accept` 中出现这个媒体类型即选择展示形式。不带它时，所有路由的响应与原来逐字节一致；错误响应永远不会被改写，所以客户端可以把「不是展示类型」的 `Content-Type` 当作普通响应体。

展示形式的响应 `Content-Type` 是 `application/vnd.surowan.display+json`，内容是 `{ "blocks": […] }`。每个 block 是四种形态之一，而且每个单元格、值与段落都已经是格式化好的字符串——时间、数字、布尔与截断都在服务端完成，客户端不需要理解业务字段：

```json
{ "blocks": [ { "format": "table", "columns": ["id", "state"], "rows": [["42", "completed"]] } ] }
```

- `{ "format": "text", "text": "…" }` — 一段文本。
- `{ "format": "table", "columns": ["…"], "rows": [["…"]] }` — 每行的单元格数与列数一致。
- `{ "format": "key-value", "items": [{ "key": "…", "value": "…" }] }` — 键值列表。
- `{ "format": "markdown", "markdown": "…" }` — Markdown 文档；`docs read` 返回这种。

任何 block 都可以带 `title`。block 里也可能出现 `Showing 1–10 of 42; continue with offset=10` 或 `Showing bytes 0–1500 of 2498` 这样的分页提示，因为展示响应只包含一页，客户端需要知道怎么取下一页。

服务端协议版本不是 block：它是上面说的 `x-surowan-protocol-version` 响应头，两种形式下都会带。

展示什么、怎么展示都由服务端决定；没有展示声明的路由即使带了请求头也返回原来的 JSON。客户端只从四种 Formatter 里挑一个；暂时没有合适 Formatter 的数据直接输出 JSON——这种情况下带不带请求头得到的是同一份数据。

展示声明按命令名登记，而不是按路由：两条命令可以共用一条路由，而客户端用 `exec <method> <path>` 调用它们，只有命令名能区分这两条命令。

## MCP

这些路由有意不做成 MCP 工具。精简端点已经通过 `surowan_help` 与 `surowan_docs_*` 提供了同样的内容，再加一套工具只会重复；这些路由是给说 HTTP 的客户端用的。两个 MCP 入口的工具目录与行为保持不变。
