---
title: 客户端 CLI（surowan-client）
description: 从 GitHub Releases 安装原生 surowan-client，用 API key 或配对客户端调用 Admin API，并掌握 help、docs 与 exec 的通用约定、输出规则与退出码。
---

# 客户端 CLI（surowan-client）

`surowan-client` 是 Surowan 的原生客户端：用 Go 写、单个可执行文件分发，通过 Admin API 访问一台运行中的面板，不需要 Node.js。

它**没有业务专用命令**。每一条 API 都是 `surowan-client exec <METHOD> <PATH>`，可用路由、用法、请求体规则、人类可读展示与 Help Center 都由**服务器**在运行时提供。客户端在发请求前会读 `/api/catalog/command` 确认这条路由存在、自己有没有权限、要不要确认、并发版本从哪来，所以服务器新增一条 API 不需要更新客户端。

服务端命令见[服务端 CLI](service-cli.md)；想直接掌握请求与响应，见 [HTTP 公共约定](http/index.md)。

## 安装

从 [GitHub Releases](https://github.com/tuuject/surowan/releases) 下载。客户端版本与服务器版本**不绑定**，tag 前缀是 `surowan-client-v`（例如 `surowan-client-v0.1.0`），压缩包名是 `surowan-client_<版本>_<系统>_<架构>`：

| 系统 | 压缩包 |
| --- | --- |
| Windows | `surowan-client_<版本>_windows_amd64.zip`、`surowan-client_<版本>_windows_arm64.zip` |
| macOS | `surowan-client_<版本>_darwin_arm64.tar.gz` |
| Linux amd64 / arm64 / arm | `surowan-client_<版本>_linux_amd64.tar.gz`、`surowan-client_<版本>_linux_arm64.tar.gz`、`surowan-client_<版本>_linux_arm.tar.gz` |
| Linux mips64（大端 / 小端） | `surowan-client_<版本>_linux_mips64be.tar.gz`、`surowan-client_<版本>_linux_mips64le.tar.gz` |

- 这八个就是全部目标，压缩包名的架构段分别是 `amd64`、`arm64`、`arm`、`mips64be`、`mips64le`——mips64 用 `be` / `le` 区分字节序，**没有**裸 `mips64` 这个名字。
- Linux 的 `arm` 是 `GOARM=7`；两个 mips64 都按 soft-float ABI 构建，没有 FPU 的 mips64 设备也能跑。
- 压缩包里是 `surowan-client`（Windows 为 `surowan-client.exe`）与 `LICENSE`，解压即用。
- 每个 release 附一份 `SHA256SUMS`，安装前核对：

```bash
# 以 0.1.0 / linux-amd64 为例，其余目标换压缩包名
curl -fLO https://github.com/tuuject/surowan/releases/download/surowan-client-v0.1.0/surowan-client_0.1.0_linux_amd64.tar.gz
curl -fLO https://github.com/tuuject/surowan/releases/download/surowan-client-v0.1.0/SHA256SUMS
sha256sum --ignore-missing --check SHA256SUMS      # macOS 用 shasum -a 256
tar -xzf surowan-client_0.1.0_linux_amd64.tar.gz
install -m 0755 surowan-client "$HOME/.local/bin/surowan-client"
surowan-client version
```

升级就是下载新 release 覆盖同名文件；客户端不做任何自动更新检查。

## 服务端协议版本

服务器声明一个**协议版本**（现在是 `1`），它在**每一条** `/api` 应答的 `x-surowan-protocol-version` 响应头里，包括 `401`、`403`、`405` 与 `400`，所以客户端在任何一次请求上都能发现版本不对。接口目录成功响应的 body 里还有一个同名的 `protocol_version` 字段。

它覆盖客户端依赖的全部原语：接口目录的应答结构、Help Center 路由、展示文档与协商方式、程序化凭据的认证方式（API key 与配对客户端的签名格式）、错误应答结构，以及 `If-Match` 与确认这类执行约定。新增路由、可选字段、展示声明或分组都**不**升版本。

客户端内置它支持的版本，每次响应都检查：

- 服务器比客户端新 → 停止并提示升级 `surowan-client`，给出 Releases 地址；
- 服务器没有这个响应头或版本更旧 → 停止并提示升级 Surowan。

只要协议版本对齐，客户端就能完整工作。客户端**没有**「有新版本可用」的提示、没有自更新，除了你配置的服务器之外不访问任何地址。

## 两种凭据

凭据文件是 `$XDG_CONFIG_HOME/surowan-client/credentials.json`；没设 `XDG_CONFIG_HOME` 时是 `~/.config/surowan-client/credentials.json`，Windows 是 `%APPDATA%\surowan-client\credentials.json`。这个目录**只属于本客户端**，不读也不写旧 `surowan-utils` 的目录。文件未加密，同一时间只保存一种：

| 形式 | 怎么来 | 文件内容 | 说明 |
| --- | --- | --- | --- |
| API key | `surowan-client login` | `{ endpoint, api_key }` | 权限由该 key 的模式决定 |
| 已配对客户端 | `surowan-client auth pair` | `{ endpoint, client_id, instance_id }` | 每个请求用本机私钥签名 |

文件规则：POSIX 上目录 `0700`、文件 `0600`（更窄也接受），Windows 由用户目录 ACL 决定。既有文件是符号链接、不是普通文件或权限不安全时，读写都拒绝且**不自动修复**。凭据文件序列化后超过 16 KiB、私钥文件超过 4 KiB 都会被拒绝。写入经同目录临时文件 `rename` 落地，失败不会覆盖旧文件。

### 凭据解析顺序

`--endpoint` / `SUROWAN_ENDPOINT` 与 `--api-key` / `SUROWAN_API_KEY` 都按 **命令行参数 > 环境变量 > 凭据文件** 解析：

- 参数或环境变量**给了但值为空**是错误而不是缺失，**不回退**到凭据文件：`--endpoint` / `SUROWAN_ENDPOINT` 为空报 `missing_endpoint`，`--api-key` / `SUROWAN_API_KEY` 为空报 `invalid_api_key`，都是退出码 2。`login` 与 `auth pair` 同理。完全不提这两个选项时才算「没给」，这时才读凭据文件；确实没有任何可用凭据才是 `missing_credential`。
- endpoint 与 key 都由参数或环境变量明确给出时**完全不读**凭据文件，文件损坏、是符号链接或权限不安全都不影响这次调用。只给其中一个才读文件。
- 保存的凭据只属于它保存时的规范化 endpoint；读回来的旧值也先规范化再比较，所以同一台服务器的不同写法仍然匹配。规范化后不一致就不会使用文件里的凭据，也不会把它发给另一个服务。
- 规范化会 trim 两端空白、补尾斜杠、把 scheme 与主机名转小写，并去掉 `https` 的 `:443` 与 `http` 的 `:80`：`HTTPS://Panel.Example.com:443` 与 `https://panel.example.com` 是同一个 endpoint。
- 明文 `http` 只允许 loopback（`127.0.0.0/8`、`::1`、`localhost`），远端必须 `https`；URL 不能带凭据、query 或 fragment。TLS 校验不关闭，请求不跟随重定向。

## 保存 API key

```bash
# 操作员在交互终端里执行；key 只经 stdin 进入，不进 argv 与 shell 历史
printf '%s' "$SECRET_KEY" | surowan-client login --endpoint https://panel.example.com/ --api-key-stdin --json
surowan-client login --endpoint https://panel.example.com/ --api-key "$SECRET_KEY" --json
surowan-client login --endpoint "$SUROWAN_ENDPOINT" --json    # key 由 SUROWAN_API_KEY 注入
```

`login` 只写本机文件、不访问服务器，所以「保存成功」不等于鉴权通过。`--api-key-stdin` 读到 EOF（不是读完一行就停），允许一个尾部 LF/CRLF，其余空白与控制字符都视为非法，上限 4096 字节；在 TTY 上会被拒绝，且不能与 `--api-key` 或 `SUROWAN_API_KEY` 同时给出。

## 配对客户端

配对码由服务器上的 `surowan pairing create` 打印（见[服务端 CLI](service-cli.md)），**短期、一次性**：

```bash
surowan-client auth init --json                                   # 生成/复用 client-key.pem，打印公钥与指纹
surowan-client auth pair --endpoint https://panel.example.com/ --code pwp_…
surowan-client auth status --json
surowan-client auth permissions --json
surowan-client auth logout --json
```

客户端自己生成一对 Ed25519 密钥，私钥以 PKCS#8 PEM 存在同目录的 `client-key.pem`，与凭据文件同一套文件规则（普通文件、非符号链接、`0600`、目录 `0700`、原子写入），**永不打印、不接受参数或环境变量传入、没有导出命令**，服务器只保存公钥。

之后每个请求都带一个签名，绑定 `instance_id`、HTTP 方法、路径与 query、body 摘要、Unix 秒时间戳与一次性 nonce；时间戳超出 ±300 秒返回 `signature_clock_skew`，nonce 复用返回 `signature_replayed`。完整约定见 [HTTP 公共约定](http/index.md)。

`auth pair` 在已有凭据时以 `already_configured` 拒绝，加 `--force` 才覆盖。它会在**花费配对码之前**先确认协议版本与落盘目标（符号链接、权限过宽、目录）都可用，所以一次不兼容的配对不会在服务器上留下孤儿客户端。`auth logout` 只删本机两个文件，**不撤销服务端身份**，撤销要在服务器上执行 `surowan clients revoke <client-id>`。

`auth status` 在什么都没配置时退出码 0 并输出 `{"status":"not_configured",…}`；保存的凭据属于另一个 endpoint 时，`reason` 是 `other-endpoint` 并给出那个 endpoint。

## doctor

```bash
surowan-client doctor
surowan-client doctor --json
```

一次只读请求（`GET /api/key`）同时回答三件事：endpoint 通不通、凭据认不认、服务器协议版本对不对。成功时报告凭据种类（`api_key` / `client_signature`）、模式、权限、来源与协议版本：

```json
{"status":"ok","endpoint":"https://panel.example.com/","credential":"api_key","mode":"all","permissions":{"read_all":true,"write_all":true,"execute_paid_operations":true},"credential_sources":{"endpoint":"file","credential":"file"},"server_protocol_version":1}
```

只有退出码 `0` 才算连通与鉴权都通过。这是每个任务的第一步，也是排查一切问题的第一步。

## help：渐进式读 API

```bash
surowan-client help                     # 内置命令 + 服务器提供的 API 分组
surowan-client help invocations         # 某一组的命令
surowan-client help search replay       # 关键词检索整张接口目录
surowan-client help get /api/overview   # 一条命令的完整用法
```

- `help` 不带参数时先列内置命令，有凭据时再列出 `/api/catalog` 的分组；没有凭据就说明先 `login` 或 `auth pair`。
- `help <group>` 逐条列出该组的命令、方法、路径、权限、`allowed`、确认要求与一句话说明。
- `help search <keyword>` 按关键词排序检索；`--limit`（1–50）与 `--offset` 分页，页脚提示里的 `continue with offset=…` 可以直接照抄。
- `help <METHOD> <PATH>` 输出该命令的完整用法：请求体种类、路径参数、查询参数、`confirm`、`revision_detail`、手册指针。命中时末尾会追加一行「用 `surowan-client exec <METHOD> <PATH>` 调用，flag 见 `surowan-client exec --help`」。
- `help <内置命令>` 等价于 `<内置命令> --help`。

## docs：读打包的手册

```bash
surowan-client docs                              # 手册分类
surowan-client docs --parent manual/zh/developer/http
surowan-client docs search --query replay --locale zh --limit 8
surowan-client docs read --id manual/zh/developer/http/audit.md
surowan-client docs read --id manual/zh/developer/http/audit.md --section 媒体与导出 --offset 0 --limit 4096
```

它与 MCP 的 `surowan_docs_index` / `surowan_docs_search` / `surowan_docs_read` 读的是**同一份**打包手册，参数与上限也相同：`locale` 取 `zh`、`en`、`all`（默认），`search` 的 `limit` 是 1–20，`read` 的 `offset` / `limit` 是 **UTF-8 字节数**（4–262144），`next_offset` 继续下一页，`complete` 表示读完。`dry_run` 是 MCP 工具才有的参数，HTTP 与 CLI 都不接受。

## exec：调用一条 API

```bash
surowan-client exec <METHOD> <PATH> [flags]
```

| 选项 | 作用 |
| --- | --- |
| `--query k=v` | 查询参数，可重复；`PATH` 里自带查询串也接受，同名键以 `--query` 为准 |
| `--set k=v` | 请求体字符串字段，可重复；`a.b` 会嵌套成 `{"a":{"b":"v"}}` |
| `--set-json k=<json>` | 请求体字段取任意 JSON（`null`、数组、对象、数字、布尔） |
| `--body <json>` | 整份请求体，必须是 JSON 对象 |
| `--file <path\|->` | 从文件读整份请求体；路由有整份文本字段时，文件内容（原始文本）填进那个字段 |
| `--command <name>` | 一条路由有多条命令时显式选择，名字来自该路由的目录回答 |
| `--if-match <value>` | 并发版本；不写时按目录的 `revision_detail` 处理 |
| `--yes` | 确认破坏性或计费命令 |
| `--dry-run` | 只打印将要发送的请求，不发业务请求 |
| `--output <path\|->` | 把响应体写进文件；二进制响应用它接收 |
| `--timeout-ms <n>` | 单次请求超时，默认 30000 |

常见的几种写法：

```bash
surowan-client exec get /api/overview                        # 人类可读（这条路由有展示声明）
surowan-client exec get /api/invocations --query limit=5 --json
surowan-client exec patch /api/telegram --set-json process_bot_messages=true --dry-run
```

### PATH 的写法

`PATH` 就是 HTTP 请求行里的路径：

- 已有的百分号转义**原样保留**，所以含 `/` 的模型 ID 写成 `openai%2Fgpt-4o`，服务端看到的还是同一个值；
- 路径里不能直接出现的字符（空格、非 ASCII、`#`、反斜杠）由客户端编码；
- `.`、`..`（含 `%2e` 写法）与空段会被拒绝（`invalid_path`，退出码 2），因为服务器会在路由前解析它们，那样目录问的路径和实际请求的路径就不是同一条；
- 不带 `/api` 前缀会自动补上，所以 `exec get invocations` 与 `exec get /api/invocations` 等价。

### 发送之前

客户端先用 `/api/catalog/command` 查这条路由。查不到就以 `unknown_route` 拒绝并提示用 `help search`，**不发请求**。`allowed: false` 时以 `forbidden` 停下并说明缺哪一级权限，不重试、不找替代路由。

### 一条路由有多条命令

一条路由可能被多条命令共用（例如 `PUT /api/telegram` 有 `telegram token` 与 `telegram token clear`）。判定规则只有请求体：

- 给了 body → 选那条**接受** body 的命令；
- 没给 body 而某条命令有固定 body → 以 `ambiguous_command` 拒绝并列出两条命令，**不猜**；此时要么补一个 body，要么用 `--command <name>` 显式选；
- 一条路由只有一条命令时直接用。

`--command` 的值必须属于这条路由，否则 `unknown_command`。

### 确认

- `confirm` 是 `destructive` 或 `paid`（以及将来新增的任何非 null 取值）时，没有 `--yes` 就在发请求前以 `confirmation_required`（退出码 2）拒绝。
- `null_cleared_by` 列出的字段在请求体里是 `null` 时，同样按破坏性处理：没有 `--yes` 就拒绝，并告诉你那条带确认的命令。
- `--dry-run` 不需要 `--yes`。
- `--yes` 只是机械闸门，**不是授权本身**。

### 并发版本

`--if-match` 直接给出时使用它。没给时按目录的 `revision_detail`：

- `automatic: true` → 客户端自己按 `reads` 发只读请求，把 `value_field` 填进 `If-Match`（配置类写入就是读 `GET /api/providers` 的 `revision`）；
- `automatic: false` → 以 `if_match_required`（退出码 2）拒绝，并把目录的 `hint` 原样给你。条目类写入（辞典词条、Memo、群聊记忆、定时任务 `update`）与 Prompt 写入属于这一类，版本值只有你自己最近一次读到的那行知道。

被别处改过时服务器返回 `config_conflict` / `prompt_conflict`，不会覆盖；重新读一次再确认，不要用 `--if-match` 强行盖掉别人的修改。版本冲突**不会**被自动重试。

### 输出

- 默认是**人类可读**输出。路由声明了展示形式时，客户端会带上展示请求头，按响应的 `Content-Type` 判断拿到的是展示文档还是普通 JSON：展示文档用四种 Formatter 渲染（Text、Table、Key-Value、Markdown），表格按终端单元格宽度对齐（CJK 全角字符占两格）；没有展示文档就把 JSON 排版后输出。Markdown 原样输出。
- `--json` 不带展示请求头，把服务器的 JSON **原样**输出到 stdout：不重新编码，所以数字精度与字段顺序都不变，十进制 ID 永远是字符串。`help`、`docs`、`doctor`、`version` 在 `--json` 下也输出稳定的 JSON。
- 二进制响应（图片、导出文件）必须写文件：给 `--output <path>`，或者用 `--output -` 明确要 stdout。没有 `--output` 时客户端在**发请求之前**就以 `binary_response` 拒绝，不会把二进制打到终端。
- `--output` 写的是**响应本身**，不是展示文档。
- 终端控制字符（ESC、CSI、OSC、BEL、CR 等）在人类可读输出里会被替换成可见转义（`\x1b`、`\u0085`），因为聊天标题与 Memo 摘要是群成员可控的内容。`--json` 与 `--output` 的字节不动。
- 凭据（API key、客户端私钥）出现在任何输出之前都会被抹掉成 `[redacted]`。

### 退出码与错误

错误一律以 JSON 写到 stderr：

```json
{"error":"confirmation_required","message":"\"session cancel\" (POST /api/cancel-ongoing-sessions) is destructive. Re-run with --yes to confirm."}
```

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功 |
| `1` | 请求失败：网络、超时、服务器拒绝、协议版本不匹配 |
| `2` | 参数、输入或凭据不合法：未知 flag、路由不存在、缺 `--yes`、缺 `--if-match`、二进制没给 `--output` |

`error` 是稳定标识符（客户端自己的错误码不会被脱敏改写），`message` 给人看。请求**不重试**、**不跟随重定向**；`--timeout-ms` 只改客户端等待上限。

## 授权等级

`doctor --json` 的 `mode` 决定能做什么，含义与 [MCP Server](mcp-server.md) 相同：

| 模式 | `read` | `write` | `paid` |
| --- | --- | --- | --- |
| `read` | ✓ | | |
| `read_write` | ✓ | ✓ | |
| `read_paid` | ✓ | | ✓ |
| `all` | ✓ | ✓ | ✓ |

权限不足时以 `forbidden` 拒绝。到面板 **API keys** 页改这把 key 的模式；已配对客户端需要撤销后重新配对。

写操作前先 `--dry-run` 看清字段与影响，逐项确认后再加 `--yes`。计费操作（重放、健康检查、生图等）要说明目标、次数与可能费用，得到明确授权后才执行，且不自动重试。

## 从 surowan-utils 迁移

旧 `surowan-utils` 已从仓库移除，npm 上的废弃与下架由维护者处理。

- **凭据不共用**：目录从 `~/.config/surowan-utils/` 换成 `surowan-client` 自己的目录，需要重新 `login` 或重新 `auth pair`。旧 `client-key.pem` 不能复用。
- **命令没有一一对应**：旧 CLI 的 `invocation list`、`config show`、`prompt get`、`models list` 这类专用命令不再存在，用 `exec <METHOD> <PATH>` 打对应路由；不知道路径就用 `surowan-client help search <keyword>`，例如 `help search invocation`。
- **签名凭据要重新配对**：服务器端旧客户端仍然有效，但本机密钥文件不再被读取，需要重新配对（或继续在面板里用旧客户端）。
- **`--json` 语义更严格**：以前会重新序列化，现在原样输出服务器字节。

## 边界

- 账号、密码、Passkey 与 API key 管理不在客户端内，只能由浏览器面板或服务端 CLI 完成。
- 写入密钥字段只能提交新的明文（服务端自动命名存入 Keychain），不能选用已有条目；改连接地址必须在同一次请求里重新提交密钥。密钥条目的查看、轮换与清理只在面板 **Keychain** 页。
- 查询结果可能含私密消息与 Prompt，不要直接把完整输出公开。
- 配套的 Agent Skill 是仓库里的 `skills/surowan-client`，只讲怎么用这个客户端、怎么看 Help，不含业务清单。不想装客户端时可以改用 [MCP Server](mcp-server.md) 与 `skills/surowan-mcp`。
