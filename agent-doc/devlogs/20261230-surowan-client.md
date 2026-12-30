# Surowan - 20261230 surowan-client 阶段 2：Go 客户端、独立发布与旧 CLI 退场

## 背景

`doc/design/20261230-new-surowan-cli.md` 要用一个 Go 写的瘦客户端 `surowan-client` 取代 Node.js 的 `surowan-utils`。阶段 1（`20261230-surowan-client-server-api.md`）已经在服务端提供了接口目录、Help Center 的 HTTP 路由和展示输出。本次是阶段 2：客户端本体、发布流程、精简 Skill、手册改写，以及把旧 CLI 从仓库里删掉。

阶段 1 合并之后 PRD 补了三条决定，本次按它们实现：

- 客户端的发布节奏不和服务端绑定。服务端声明一个 server protocol version（现在是 `1`），只有 API 的原语发生 breaking change 才升级；对不上时客户端提示升级。
- 协议版本对齐时客户端就能完整工作，所以不做「有新版本可用」的提示。
- 通过 GitHub Releases 发布 Windows（amd64、arm64）、macOS（arm64）、Linux（amd64、arm64、arm32、mips64 大端与小端）。

## 主要变更

- 服务端协议版本：`src/ingress/admin/protocol.ts` 的 `SERVER_PROTOCOL_VERSION = 1`。`/api` 下的每个应答都带响应头 `x-surowan-protocol-version`，包括 401、403、405、400 与 500；`/mcp`、`/.well-known` 与静态文件不带。接口目录响应体里的字段改名为 `protocol_version`。它取代阶段 1 尚未发布过的 `contract_version` 与 `x-surowan-catalog-contract`。
- Go 客户端在 `client/`（模块 `github.com/tuuject/surowan/client`，Go 1.27，唯一的直接依赖是 `go-runewidth`）。命令只有 `login`、`auth`、`doctor`、`help`、`docs`、`exec`、`version`，客户端里写死的路由只有原语：`/api/catalog*`、`/api/docs*`、`/api/key`、`/api/pairing/claim`。
- `exec <METHOD> <PATH>` 在发请求前先查 `/api/catalog/command`，按目录的回答执行规则：查不到就拒绝；`allowed: false` 拒绝；`confirm` 非 null 或请求体里有 `null_cleared_by` 列出的字段为 `null` 时要求 `--yes`（不认识的 `confirm` 取值同样要求）；`revision_detail.automatic` 为真时自己读版本值，否则要求 `--if-match` 并原样给出目录的提示；同一路由有多条命令时按请求体判定，判定不了就要求 `--command`；二进制响应没有 `--output` 时在发送前拒绝。
- PATH 按请求行里的写法处理：已有的 `%XX` 原样保留，不合法的字符由客户端编码，`.`、`..` 与空段拒绝。目录查询、实际请求、自动的版本读取和配对客户端的签名用的是同一份转义后的路径；签名向量由 `scripts/client-signature-vectors.ts` 用服务端的 TypeScript 实现生成到 `client/testdata/signature-vectors.json`，Go 与 vitest 两边都对它断言。
- 输出：路由有展示声明且没有 `--json`、`--output` 时请求展示文档，用四种 Formatter 渲染，表格按终端单元格宽度对齐；`--json` 原样输出服务端字节。人类可读输出里的 C0、DEL、C1 控制字符替换成可见转义。脱敏在输出出口统一做，客户端自己的错误码不脱敏。
- 凭据：API key 与配对客户端（Ed25519，私钥是同目录的 `client-key.pem`）二选一，存在 `surowan-client` 自己的目录里，与旧 CLI 的目录互不读写。目录 `0700`、文件 `0600`，符号链接与过宽权限拒绝。远端必须 HTTPS，不跟随重定向，不重试。endpoint 规范化为小写的 scheme 与主机名并去掉默认端口；`--endpoint`、`--api-key` 及对应环境变量给了空值是错误，不回退到凭据文件。`auth pair` 在花掉配对码之前先确认协议版本与落盘目标。
- 协议版本检查在读响应体之前。服务端更新时提示升级 `surowan-client` 并说明 tag 前缀；没有版本头时报出 HTTP 状态码，并说明 endpoint 可能不是 Surowan Admin API 或服务端早于协议版本机制。客户端不访问配置之外的任何地址。
- 发布：`.github/workflows/client-release.yml` 由 `surowan-client-v*` tag 触发，`client/scripts/build-release.sh` 构建八个目标（`CGO_ENABLED=0`、`-trimpath`，arm 是 `GOARM=7`，两个 mips64 是 `GOMIPS64=softfloat`），打包成 `tar.gz` / `zip` 并生成 `SHA256SUMS`。构建任务只读，发布任务只有 `contents: write`；release notes 写明支持的协议版本，起点是上一个客户端 tag。`.github/workflows/client.yml` 在 PR 上跑 gofmt、vet、单测和八个目标的交叉编译；`docker.yml` 的测试任务装 Go 并设 `SUROWAN_CLIENT_E2E=1`。
- 端到端测试在 `test/client/`：编出二进制，对着 `test/pairing/fixtures.ts` 起的真实 Admin 服务跑。其中 `manual-commands.test.ts` 与 `review-prompt-commands.test.ts` 从手册页和审阅提示词里读出 `surowan-client` 命令逐条执行。没有 Go 工具链时这些文件跳过，`SUROWAN_CLIENT_E2E=1` 时缺 Go 即失败。
- Skill：`skills/surowan-client/SKILL.md`（59 行，没有 references）取代 `skills/surowan-utils/`，只讲怎么拿到客户端、先跑 `doctor`、怎么渐进式读 `help`、`docs`、`exec` 的通用约定与凭据纪律。旧 references 里手册没有的操作知识搬进了手册：`developer/http/audit.md` 新增「排查一次没回复的运行」，`developer/replay.md` 新增授权边界、比较两次运行、失败处理。
- 手册：中英文 `developer/client-cli.md` 整页重写，其余提到旧 CLI 的页面改成 `exec` 写法；生成的 `developer/cli-commands.md` 连同它的生成器一起删除。`src/platform/prompts/2-product-knowledge.{zh,en}.md` 的对应句子同步。
- 删除旧 CLI：`packages/cli`、`test/cli`、`test/invocations/cli*.test.ts`、`cli:check` / `cli:build` 脚本、`npm.yml` 的 CLI 发布任务，以及 `packages/admin-surface` 里只有它消费的 `cli: false`、`PANEL_SPECS`、`findPanelSpec`、`panelCommandsStartingWith`、`PanelCommand`。借旧 CLI 驱动服务端的测试（`test/replay/http*.test.ts`、`test/pairing/*.test.ts`）改成直接发 HTTP 请求，服务端断言保留。`surowan pairing create` 打印的提示改成 `surowan-client auth pair`。
- Admin 面板：`apps/admin-next/src/lib/review-prompt.ts` 里给外部 Agent 的指令改成 `surowan-client` 的命令；示例命令不带 `--yes`。这段文字在批改页的「预览 Markdown」里可见。

实现由 pi 完成。每一轮交回后都用编出的二进制对真实服务逐项实测，并跑 OpenCodeReview（阶段 2A `71e350e0..57418b22` 42 条，阶段 2B `b282ea68..a5e66385` 3 条），逐条对照代码核实后采纳的意见分三轮修复。实测发现而测试没有拦住的问题主要有：`%2F` 被二次编码、配对客户端在含转义字符的路径上签名失败、展示输出透传终端控制字符、`--output` 写入的是展示文档、`auth pair` 对着旧服务端会先消耗配对码、手册对空值回退和 endpoint 规范化的说法与实现不一致。未采纳的意见：禁用 `--api-key` 与 `SUROWAN_API_KEY`、在 Windows 上为凭据文件设置 DACL、`--output` 的文件权限改为 `0600`、stdin 读取加超时。

## 验证

```bash
git diff --check origin/develop..HEAD
(cd client && gofmt -l . && go vet ./... && go test ./... -count=1)
pnpm run lint
pnpm run check
# 通过，gofmt 无输出

SUROWAN_CLIENT_E2E=1 pnpm test
# 697 files：3935 passed，2 skipped，0 failed（单独运行）

pnpm run docs:build && pnpm run docs:verify
# 通过：两种语言 158 页、568 个 HTTP 资源

pnpm --filter surowan-admin-next run build
# 通过

bash client/scripts/build-release.sh 0.0.0-final <dir> && sha256sum --check --strict SHA256SUMS
# 八个目标全部构建并校验通过
```

批改页「预览 Markdown」拍了改前改后截图，改后的提示词里 `surowan-utils` 出现 0 次。三个新引入的 GitHub Action（`setup-go`、`upload-artifact`、`download-artifact`）的 commit SHA 已对照各自仓库的 tag 核实。

未执行：两个新 workflow 没有在 GitHub 上真实触发过，`client-release.yml` 的发布步骤（`gh api`、`--notes-start-tag`）只在本机验证了脚本逻辑；没有打过 `surowan-client-v*` tag，没有发布过 Release；交叉编译出的二进制只运行过 linux/amd64 一个；`server:smoke`、Docker 镜像构建与真实部署未跑。npm 上 `@tuuject/surowan-utils` 的废弃与下架不在本次范围内。

## 提交

```txt
7d0ae33b Report the server protocol version on every API answer
1f158467 Add the Go client surowan-client
46563aa5 Pin the Go client to the server with tests
bea9e057 Release surowan-client from its own tag
02cf277c Send the path the request line carries
0509efac Report an unwelcome server before its body, and as itself
6e8cb5cc Make a display answer safe to print
5420ce7c Stamp the protocol version onto a response with immutable headers
db37e068 Redact at the exit, and make `help` answer its own questions
80755818 Enforce the exec rules, and check before spending a pairing code
e7baddce Build mips64 for a machine without an FPU
5e9e1d43 Order the client imports the way the linter wants
f369e826 Report a matched help command instead of the miss note
123b8ca4 Retire the Node CLI
1803ddf2 Replace the surowan-utils skill with surowan-client
a1b27bcc Rewrite the manual around surowan-client
7266aae1 Point the panel's review prompt at surowan-client
ae1289d2 Refuse an empty endpoint or key instead of falling back
ff834cd4 Answer `help --json` with the catalog document alone
7dbff414 Normalize an endpoint to one spelling
707acb36 Name the mips64 archives the way they are built
19e4e265 Keep the confirmation gate out of the review prompt's examples
2e6fabea Pack the manual the way the server does in the client fixtures
```
