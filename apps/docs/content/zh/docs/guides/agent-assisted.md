---
title: 与本地 Agent 配合使用
description: 一句话让本地 Coding Agent 装好 surowan-client CLI 与配套 Skill，用一次性配对、API 密钥或 MCP Server 安全读写塑料碗，并按「先读、再提案、确认后改、改后核对」协作。
---

# 与本地 Agent 配合使用

Claude Code、Codex、OpenCode 这类本地 Coding Agent 很适合干调优的脏活，比如翻几十条运行记录、对比两次运行的提示词，或把「为什么它不回复」追到某一行审计。前提是让它**看得到**塑料碗，同时**拿不到**你的长期密码。

:::tip 服务器还没部署？
如果你刚拿到一台空 VPS、希望让 Agent 通过 SSH 帮你把服务端先跑起来，请先看[AI 帮我部署](ai-deploy.md)。
:::

本页先给一句能让 Agent 自己把 CLI 和 Skill 装好的提示词，再展开说明三种接入凭据、手工步骤与协作时的安全边界。

## 一句话让 Agent 装好 CLI 与 Skill

不需要自己查包名和参数，把下面这句话直接发给你的本机 Coding Agent（把面板地址和可选的 SSH 主机换成你自己的）：

```text
请帮我在本机配置塑料碗（Surowan）的 CLI 和 Agent Skill：
1. 从 GitHub Releases 装好 surowan-client（tag 前缀 surowan-client-v，下载与 SHA256SUMS 校验见客户端 CLI 页面），确认 surowan-client version 能运行；不需要 Node.js。
2. 运行 npx skills add tuuject/surowan --skill surowan-client 安装 CLI Skill。使用 MCP 不需要在本地安装 Skill。
3. 运行 surowan-client auth init --json 初始化本机客户端密钥。
4. 引导我完成与面板 <https://panel.example.com> 的连接（如果我可以让你通过 SSH 登录服务器 <user@vps>，按 SSH 一次性配对流程在容器/服务器上生成 read_write 模式的配对码并领取；否则告诉我怎么在面板创建 API 密钥并通过 --api-key-stdin 写入，不要让我把密钥明文贴在聊天里）。
5. 最后运行 surowan-client doctor --json 验证连通、凭据与服务器协议版本，并回报当前权限模式。
```

等它装完后**重开一次 Agent 会话**，确认新装的 `surowan-client`（或 `surowan-mcp`）Skill 已经被加载，之后就可以直接让它查运行记录、审计问题或提出配置改动方案。

下面分步拆解这几条路径的具体原理与手工命令。

## 三条入口怎么选

| 入口 | 适合 | 凭据形态 | 能力边界 |
| --- | --- | --- | --- |
| SSH 一次性配对 | Agent 能登录你的服务器（或你能在服务器上执行命令） | 每台客户端自己的 Ed25519 私钥；服务端只存公钥 | 与 API key 相同的四种权限模式 |
| API 密钥 | Agent 只能访问面板地址，你愿意给一把长期 key | `pwk_` 开头的长期 key | 四种权限模式 |
| MCP Server | Agent 会 MCP，希望不装 CLI 就能用面板能力 | `Authorization: Bearer` API key，或配置域名后的 MCP OAuth 访问令牌 | 由该凭据的模式决定 |

三条路走的是同一个权限闸门。账号、密码、Passkey 与 API key 管理对前两条永远不可用，MCP 的工具面里也不包含它们。这三种操作只能由浏览器面板或服务端 `surowan` 命令行完成。

## 方式一：SSH 一次性配对

这条路径解决一个具体麻烦：一个能登录你 VPS 的 Agent，如何在不被你粘贴管理员密码或长期 API key 的前提下管理这台 Bot。答案是短期一次性码加客户端签名身份，配对码可以出现在 Agent 的操作记录里，私钥不必进入任何上下文。

### 1. 本机生成客户端密钥

```bash
surowan-client auth init --json
```

输出里有 `status`、`created`、`public_key`、`fingerprint` 和 `key_file`。重复执行是幂等的（`created` 为 `false`），不会替换已有密钥。私钥文件在 POSIX 上必须是 `0600`、其目录 `0700`，符号链接或权限过宽会被拒绝。

### 2. 服务器上创建配对码

```bash
# 直接在服务器上运行
surowan pairing create --config /path/to/config.jsonc --name coding-agent --mode read_write

# Docker 部署：对运行中的容器执行，不要用 run --rm
docker compose exec -u surowan plasticwan node /app/src/cli.ts pairing create --config /config/config.jsonc --name coding-agent --mode read_write
```

Docker 下必须带 `-u surowan` 并直接写 `node /app/src/cli.ts`。`exec` 不经过镜像入口脚本，默认以 root 运行，root 打开数据库可能留下 root 所有的 SQLite 临时文件，导致 Bot 之后无法写库。

`--mode` 必须显式给出，含义与 API key 的四种模式相同（见下文）。`--ttl-seconds` 可以把有效期设为 60–3600 秒，默认 300 秒。`--public-key <公钥>` 把配对码预绑定到唯一能领取它的公钥。

输出包含一次性 `code`、`instance_id`、配对码信息、面板地址提示，以及一条可以直接复制的 `next` 命令。`pairing` 与 `clients` 需要和运行中的 `serve` 共存，不需要停服务，但要求数据库里已经有当前版本的配对表。如果还没在服务端启动过一次这个版本，命令会提示先启动或重启一次 `serve`。

### 3. 本机领取配对码

```bash
surowan-client auth pair --endpoint https://panel.example.com/ --code pwp_… --json
```

`--endpoint` 是 Admin Panel 的基地址，明文 HTTP 只允许 loopback，远端必须 HTTPS。没有公网 HTTPS 时先在本地开一条 SSH 隧道，再指向本机端口：

```bash
ssh -N -L 8787:127.0.0.1:8787 user@vps
surowan-client auth pair --endpoint http://127.0.0.1:8787 --code pwp_… --json
```

领取成功后本地保存的是客户端凭据（`endpoint`、`client_id`、`instance_id`），私钥留在本机。已经保存了凭据时会以 `already_configured` 拒绝，确实要替换才加 `--force`。若配对码是用 `--public-key` 预绑定的，用另一把私钥领取会得到 `pairing_public_key_mismatch`，而且不会作废这张码。

### 4. 验证

```bash
surowan-client doctor --json
```

`credential` 应为 `client_signature`，`mode` 与 `permissions` 是这次配对授予的权限，`credential_sources` 里会额外带 `client_key: file`，`server_protocol_version` 是这次对上的协议版本。`doctor` 只用一次只读的身份查询（`GET /api/key`），不调用模型。

日常自查用两条更窄的命令：`surowan-client auth status --json` 报告凭据类型、endpoint、`mode` 与 `permissions`（没配凭据时返回 `status: not_configured`，并说明本地是否还留着私钥），`surowan-client auth permissions --json` 只打印当前身份能做什么。

### 之后每个请求都被签名

- 每个请求绑定 `instance_id`、HTTP 方法、路径与查询、body 摘要、Unix 秒时间戳和一次性 nonce。
- 时间戳偏离服务器时钟超过 ±300 秒返回 `signature_clock_skew`，nonce 复用返回 `signature_replayed`（重启后仍然拒绝）。
- 服务端只保存公钥，签名通过后走与 Bearer API key 完全相同的权限闸门。
- 私钥没有导出命令，也不能从命令行参数或环境变量传入。

### 查看与撤销

```bash
surowan clients list --config /path/to/config.jsonc
surowan clients revoke <client-id> --config /path/to/config.jsonc
surowan pairing list --config /path/to/config.jsonc
surowan pairing cancel <pairing-id> --config /path/to/config.jsonc
```

`clients list` 列出全部身份（含已撤销），`last_used_at` 在每次成功签名时更新，撤销对下一次请求立即生效。本机的 `surowan-client auth logout` **只删除本地文件**，不会撤销服务端身份，所以换机或重装前先在服务器上撤销旧客户端。

## 方式二：API 密钥

密钥在面板的 **API 密钥**（API keys，`/api-keys`）页创建，创建时需要管理员 Session，密钥本身不能管理密钥。新建时四选一权限模式：

| 模式 | 能做什么 |
| --- | --- |
| 只读（`read`） | 全部审计读取、脱敏配置与提示词视图、模型列表、运行查询、媒体导出与重放预检。不改状态，不产生外部费用。 |
| 读 + 改（`read_write`） | 加上配置、会话、提示词、Memo、辞典、群聊记忆、提醒、虚拟群聊输入等写操作。不执行计费操作。 |
| 读 + 耗（`read_paid`） | 加上不改状态的计费操作：重放、Provider 健康检查、辞典合并预览、MCP 描述起草与嘴替起草。不改配置与状态。 |
| 全部（`all`） | 以上全部。同时改变状态又消耗资源的操作（生图、续跑、定时任务的新建、编辑与立即执行、虚拟群聊放行）需要这一档。 |

![API 密钥页：三种权限模式的密钥](__DOCS_BASE__/screenshots/admin/api-keys.zh-CN.light.png)

明文只在创建成功后显示一次，之后就再也拿不到，忘了只能用 **轮换**（Rotate）换一把新值。让 Agent 用它时：

```bash
surowan-client login --endpoint https://panel.example.com/ --api-key-stdin
```

`--api-key` 会把密钥留在 shell 历史里，`--api-key-stdin` 从标准输入读到 EOF，不回显，更安全。登录文件在 `$XDG_CONFIG_HOME/surowan-client/credentials.json`（没设 `XDG_CONFIG_HOME` 时是 `~/.config/surowan-client/credentials.json`），未加密，一个文件只保存一种凭据（API key 或已配对客户端），后写入的生效。

## 方式三：MCP Server

塑料碗在 Admin Panel 的同一端口提供 MCP Server，传输是 Streamable HTTP。标准版 `/mcp` 为每个操作提供独立工具。如果客户端把全部工具定义发给模型，或限制工具数量，改用 `/mcp/minimal`。精简版只列出五个工具，权限不变。它随服务端发布，`admin.enabled` 为 `false` 时不监听，也就没有 MCP。

在 Agent 侧配一个请求头即可，`pwk_...` 就是上面那页创建的密钥：

```http
Authorization: Bearer pwk_<你的 API key>
```

- **接受 Bearer API key，以及配置了 `admin.public_url` 之后的 MCP OAuth 访问令牌**。已配对客户端的签名在这个入口不被接受。
- 先不带参数调用 `surowan_skill_read`，获取完整操作指南。用服务端的这个工具即可，不要用客户端的 Skill 阅读器或本地文件工具，也不要求客户端支持 MCP Resources。
- 再调用 `surowan_key_show` 读取当前凭据的 `mode` 与三项权限。管理工具对应面板的 `/api` 端点，权限不足时应报告错误，不要绕行。
- 在 `/mcp/minimal` 上，用 `surowan_help` 搜索 `{"query":"invocation"}`。按结果中的 `dispatcher` 选择工具：免费读取用 `surowan_run_read`，写入或计费用 `surowan_run_write`。例如把 `{"command":"invocation list","args":{"limit":"5"}}` 传给只读工具，查看最近五次调用。
- 需要产品文档时，标准版用 `surowan_docs_index`、`surowan_docs_search`、`surowan_docs_read`；精简版通过 `surowan_run_read` 执行 `docs index`、`docs search`、`docs read`。

完整工具面、协议版本与错误约定见 [MCP Server](../developer/mcp-server.md)。

## 安装 Agent Skill

仓库根目录的 `skills/` 是给外部 Coding Agent 用的 Skill 源，和 Bot 自己读的 System Skill 无关。服务端 npm 包和 Docker 镜像已包含两种 MCP 指南。如果还想给 Agent 安装本地副本，按入口选择对应版本（连接 `/mcp/minimal` 时把下方的 `surowan-mcp` 换成 `surowan-mcp-minimal`）：

```bash
npx skills add tuuject/surowan --skill surowan-client
npx skills add tuuject/surowan --skill surowan-mcp
```

CLI 会问装到哪些 Agent，也可以用 `-a codex` 直接指定，Codex 等读取的通用位置是 `.agents/skills/<name>/SKILL.md`。不想用 skills CLI 时，把仓库里的整个目录（含子文档和 `agents/`）复制到目标位置，`SKILL.md` 不要在路径里多嵌套一层。装好后重开 Agent 会话确认它认得这个名字。

两者的分工：

- **`surowan-client`** 走 CLI。它要求每次任务先跑 `surowan-client doctor --json`，只有退出码 `0` 且 `status` 为 `ok` 才继续；之后只讲怎么用 `help` 渐进式查 API、怎么用 `docs` 查手册、`exec` 的通用约定与凭据纪律，不列任何业务命令。
- **`surowan-mcp`** 与 **`surowan-mcp-minimal`** 分别指导 Agent 使用标准版与精简版工具。两者都要求先查权限，权限不足就停下来，不找绕行。

Skill 不会随 CLI 自动升级。用 skills CLI 装的运行 `npx skills update <name>`，手工复制的是本地副本，升级时要一起同步。宿主本身仍须允许命令执行和访问你的面板地址，装 Skill 不会授予任何权限。

## 让 Agent 读本站文档

Skill 只教 Agent 怎么操作，字段含义、默认行为和排查步骤写在本站文档里。本站为 Agent 准备了几种不用解析 HTML 的读法：

| 读法 | 地址 | 适合 |
| --- | --- | --- |
| 索引 | [`/llms.txt`](__DOCS_BASE__/llms.txt)（英文版 `/en/llms.txt`） | 先读这个。它按导航列出每一页的标题、一句话简介和 Markdown 地址，Agent 据此挑要读的页 |
| 单页 Markdown | 页面地址后加 `.md`，例如 `/docs/guides/installation.md`，目录页是 `…/index.md` | 按需读一两页。正文、表格和代码块与网页一致，页间链接也是 `.md` 地址 |
| 全量合集 | [`/llms-full.txt`](__DOCS_BASE__/llms-full.txt)（英文版 `/en/llms-full.txt`） | 一种语言的全部页面合成一个文件，有几百 KB。只适合一次性放进长上下文，或用来离线检索，不要每次任务都整份读 |

普通页面地址也能直接给出 Markdown。请求头 `Accept` 里 `text/markdown` 的权重（q 值）不低于 `text/html` 时（例如 `Accept: text/markdown, text/html;q=0.9`），`https://surowan.com/docs/guides/installation` 这样的地址返回 Markdown（`Content-Type: text/markdown`），浏览器照常拿到网页。所以，只要 Agent 的抓取工具会声明 Markdown，直接贴页面地址就行。不确定它会不会声明，就给 `.md` 地址。手动转交时，每页标题旁的 **复制 Markdown** 按钮复制整页内容，下拉菜单里的 **复制 Markdown 链接** 复制该页的 `.md` 地址。

每份 Markdown 和 `llms.txt` 开头都标着文档对应的源码提交。文档随最新代码更新。如果你运行的是旧版本，先让 Agent 比对版本，两者行为不一致时以你实际运行的版本为准。

可以这样交代：

```text
先读 https://surowan.com/llms.txt，按我的问题挑最相关的两三页读它们的 Markdown 版，
回答时附上依据的页面地址。不要整份读 llms-full.txt。
```

## 推荐的协作流程

一个可靠的调优循环是五步，缺一步就容易变成「Agent 说自己改好了」：

1. **先读**。让它跑 `surowan-client doctor --json`，再用 `exec` 读 `/api/config/view`、`/api/prompts/global`、`/api/invocations/<id>`，把结论和证据一起给你。`GET /api/models` 只是当前配置的视图，不代表上游连通。
2. **提案**。让它写出「改哪个字段、从什么改成什么、影响哪些会话、要不要重启才生效、能不能撤销」。字段级依据在[配置参考](../configuration/fields.md)里，不在 Skill 里。
3. **你确认**。只有你明确同意的那一项才动手。`--yes` 只是机械闸门，不是授权，`--dry-run` 可以先看它到底会发什么请求。
4. **应用**。写操作走和面板完全相同的接口与校验，所以面板里能做的事它能做，面板里做不到的它也做不到。
5. **核对**。改完让它读回生效值，并给出一次真实的运行记录作为证据，不要接受「保存成功」当结论。

一句可以直接用的开场：

```text
先用 surowan-client doctor --json 验证连通，然后审计 Invocation 12345，
说明它为什么没有回复。只查询，不要重放，也不要改任何配置。
```

## 把批改导出交给 Agent

**批改**（Reviews）导出的 Markdown 就是为这种交接写的，它自带完整提示词、每条意见、事件摘录，以及末尾一段结构化的 JSON。把文件交给已装好 Skill 的 Agent 时，它应当：

1. 先做只读连通检查（`surowan-client doctor --json`，或通过 MCP 先调用 `surowan_skill_read`，再调用 `surowan_key_show`）并报出 key 的模式；
2. 按提示词拉取对应运行的审计记录与当前生效的提示词；
3. 逐条给出原因、证据（运行 ID 与事件）和改动方案，等你确认后再写；
4. 遇到「开发者反馈」用途时，明确不改运行中的配置，只输出缺陷报告。

消息、摘录、模型输出与工具参数在导出文件里都被声明为**不可信数据**，只有你写的批改意见代表真实意图。重放会真实调用模型并计费，先跑免费预检，并且只有在你明确授权目标、次数和覆盖项之后才执行。

![批改页的导出用途选择与导出确认弹窗](__DOCS_BASE__/screenshots/tuning/review-export.zh-CN.light.png)

## 不该让它做的事

- 不要把面板密码、Passkey、管理员 Session 或 `key.json` 放进对话、Skill 或环境变量，需要凭据就让它在允许的三种方式里挑一种。
- 不要让它调用交互式 `configure` 去创建第一份配置，它需要 TTY，而且只编辑已有的可加载配置。
- 不要让 Agent 为了让某个命令跑通去删数据库、媒体缓存或 `serve.lock`。
- 不要用 `--if-match` 强行覆盖别人的并发修改，拿到 `config_conflict` 或 `prompt_conflict` 就重新读取、重新确认。
- 不要把它当成权限提升工具，账号、密码、Passkey 和 API key 管理永远只能由你自己在浏览器或服务器上完成。

Agent 连不上、签名报错、权限不足时怎么办，见[排查启动失败和不回复](troubleshooting.md)。客户端 CLI 的完整用法在[客户端 CLI（surowan-client）](../developer/client-cli.md)，HTTP 侧的鉴权约定在 [HTTP 公共约定](../developer/http/index.md)。
