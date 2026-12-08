# Admin Panel

Admin Panel 是随 `serve` 启动的本地审计与管理界面，覆盖 Tool Session（Invocation）、收到的 Telegram 消息、媒体视觉分析、已配置 Sticker Set 的可搜索索引、Chat 级 Memo Pad（`memo_pad_entries` 与 Chat 所有的 `pwblob://` 图片附件）、群聊记忆事件（`group_memories`）、系统警告（`warnings`）、Alarm（通用长程任务的闹钟投影）以及两层可编辑 Prompt 的版本历史（`prompt_versions`）。后端路由分发在 `src/ingress/admin/index.ts`，各页处理器在 `src/ingress/admin/`，插件自有页面（辞典、Alarm）的处理器在 `src/plugins/*/admin.ts`；前端在 `apps/admin-next/`（Vite + React + Koi 设计体系 / Panda CSS + TanStack Query + TanStack Router，英/简中/德/阿四语 i18n 与 RTL），构建产物是**纯静态 SPA**，由 `AdminServer` 同源托管，不依赖任何 Node/Nitro 运行时。

审计查询只读；Developer 调试配置与历史报文清除、Memo Pad 管理、Bot 管理员列表管理、Chat/Topic 白名单与按群模型管理（Chats 页）、模型与 Provider 管理（Models / Providers 页）、两层可编辑 Prompt 的编辑与版本管理（全局人格与按群指令：版本历史、恢复，以及只取消仍按旧 Prompt 运行的 Invocation）、配置文件应用、立即重启、解除睡眠、取消挂起会话与取消 pending Alarm 是受控的控制端点。管理员可以在 Memories 页按 Chat 与状态过滤、查看 summary 与 Markdown detail、增删改条目；在 Group memory 页审计 sleeping 生成的事件、查看原文区间、修改 summary 或删除事件；detail 里的 `pwblob://` 由面板转换成受控的字节端点，Markdown 以 React 节点渲染而不是原始 HTML。也可以指派/移除能执行 `/pause`、`/resume`、`/cut_topic` 等 Bot 管理员命令的 Telegram 或 Discord 用户（写回 `telegram.admins` 或 `discord.admins` 并热应用），在 Providers 页维护 Provider 与模型列表（写回 `config.jsonc` 并重新加载），在 Models 页（或 Providers 页模型行的一键 “Use as”）切换全局 agent、vision 与 Tool 模型并设置各自的 thinking 级别（这些端点都是全局语义）；在 Chats 页增删 Chat、编辑 Topic 白名单与 Chat 范围的模型/thinking 覆盖（同群所有 Topic 共用，支持恢复继承全局），唤醒/取消挂起会话，取消尚未触发的 Alarm，把配置文件中的热更新白名单字段应用到运行中的进程，或在有待重启字段时直接重启 `serve`。写入只发生在 [API](#api) 白名单里的端点。配置修改经 `writeConfigEdits` 校验并原子写入后，再由 `ConfigReloader` 尝试应用；应用失败时文件保留已写入内容，运行中的配置不变。

`admin` section 必填，`admin.enabled` 省略即为 `true`；字段语义见 [configuration.md](configuration.md#admin-panel)；`admin.host` 不限制取值，绑定地址与暴露风险由运维负责（推荐回环 + 反向代理）。`admin.*` 不在热更新白名单里：改动后进入待重启列表，重启 `serve` 才生效。热更新白名单与语义见 [configuration.md](configuration.md#运行时配置热更新)。

## 生命周期

`src/adapters/local-monolith/runtime/serve-run-admin.ts` 的 `startAdminServer` 创建 `AdminServer`。`src/adapters/local-monolith/runtime/index.ts` 先调 `startCoreRuntime`（`serve-run.ts` 里先启动 Telegram 连接，再启动 Scheduler），之后才调 `startAdminServer`，所以面板在 Telegram 连接与 Scheduler 都启动之后才开始监听，日志输出：

```json
{"event":"admin_started","host":"127.0.0.1","port":8787,"at":"..."}
```

关闭顺序中 `admin?.stop()` 先于 Scheduler，避免请求持有已关闭的数据库。Admin Panel 与 Bot 共享同一个 `SqliteStore`，因此受 `ServeLock` 单实例约束保护。

## 认证

`src/ingress/admin/auth.ts`：

- **没有网页建号**：面板不提供 `POST /api/auth/setup`，也没有任何匿名端点会建账号。原因是刚部署好的实例可能先被扫描器访问到，抢先完成网页设置的人就拿到了面板。**全新实例也不向匿名访客暴露自己是新的**：`GET /api/auth/session` 不带任何建号状态（没有 `setup_required` 之类的字段），登录页和已投入使用的实例完全一样，都是用户名/密码表单加「Sign in with a one-time code」入口。这样新部署的实例看起来和已经在用的没有区别，不会额外引来扫描者的兴趣。对未知用户名的密码登录照样会做一次 Argon2，响应时间也不会泄露有没有账号。操作员在服务器上运行 `pairing create --web`：如果还没有账号，它会建一个无密码、无 Passkey 的 `admin`，并把码绑定到这个账号。用码登录之后，用户名、密码和 Passkey 都在 Settings 里自行设置。另一条建号路径是离线的 `admin-account` CLI，需要先停掉 `serve`。对一个不存在的 `auth/setup` 发匿名 POST，会和其他未登录请求一样得到 401。
- 密码 12–200 字符，用户名 `^[A-Za-z0-9._-]{3,32}$`。
- 密码只以 `argon2id` hash（`@node-rs/argon2`）存储，明文不落库、不进日志。
- Session Token 为 32 字节随机值，返回给 Cookie，数据库只存 SHA-256 摘要。
- Cookie 为 `HttpOnly; SameSite=Strict; Path=/`，`Max-Age` 等于 `session_ttl_hours`。浏览器在 HTTPS 页面上时（请求本身是 `https:`，或 TLS 在反向代理终止时请求的 `Origin` 是 `https://…`）额外带 `Secure`，登出清除 Cookie 时同样。纯 HTTP 的回环面板不带 `Secure`，浏览器才会保存它。
- 用户名不存在时仍执行一次 hash 运算，避免枚举时间差。
- 同一客户端连续 10 次失败后锁定 15 分钟，返回 429 `too_many_attempts`；计数只在内存中，重启 `serve` 清空。客户端按 TCP 连接的对端地址区分，不读 `X-Forwarded-For`（客户端可以随意伪造它），也不区分用户名，所以换用户名或换请求头都绕不过锁定。反向代理之后所有请求共用代理的地址、共用一个计数，这是有意的取舍：没有可信代理配置时无法安全地取真实地址。
- 失败在拿到 Argon2 槽位之后、校验**之前**计数，并发的失败尝试都会被计入；因槽位已满而被拒（429）的登录不计入失败。锁定过期后计数从零开始。失败记录超过一个锁定窗口会被清除，最多记录 1000 个客户端。
- 用户名不符合格式或密码超过 200 字符的登录直接失败（计入失败），不做 hash。login、`POST /auth/credentials` 与离线 `admin-account`（`createOrResetAccount`）经同一个槽位（`#withHashSlot`）运行 Argon2，同一个 `AdminAuth` 同时最多 2 个，超出的请求直接返回 429 `too_many_attempts`，不排队，所以改凭据也可能收到 429。
- 登录校验通过后在 immediate 事务里重新读取密码 hash，与校验时的不一致（期间改过密码）就按失败处理，不签发 Session。
- 所有带 body 的请求边读边按字节计数，超过上限（登录等 8 KiB，Models 页写端点单独设上限）立即取消读取并返回 413 `body_too_large`，不会先把整个 body 读进内存。
- 过期 Session 在认证时删除，并在新建 Session 与服务启动时批量清理。
- `POST /api/auth/logout` 按 Token 摘要删除 Session。
- `POST /api/auth/credentials` 修改当前管理员用户名和密码，撤销该用户全部 Session（含当前）并签发新的 Cookie。
- **一次性码登录**：能 SSH 到服务器的操作员运行 `surowan pairing create --web` 打印一个 `web` 用途的 `pwp_` 码，登录页「Sign in with a one-time code」把它交给 `POST /api/auth/pairing`（body 只有 `{ code }`，上限 1 KiB），换来与密码登录同属性的 Session Cookie。实现位于 `src/ingress/admin/clients/web-login.ts`，与 Agent 配对共用 `admin_pairings` 表、码格式、TTL 与 `pairing list|cancel`，区别见「已配对 Agent 客户端」的用途隔离。全新实例的首个管理员也走这条路，见本节第一条。码有 192 位随机量、最多活一小时且只能用一次，所以不走密码的失败计数与锁定，也不计入登录失败告警；查码、状态检查、消费与建 Session 在一个 immediate 事务里完成，并发领取只会得到一个 Session。错误码与 `/api/pairing/claim` 相同：`invalid_body`（形状不符，不查库）、`pairing_code_invalid`（未知、已取消，或是 `client` 用途的码）、`pairing_code_expired`、`pairing_code_used`（409）。被拒的尝试不会烧掉码。Session 通过 `AdminAuth.createVerifiedSession` 签发（Passkey 登录用同一个入口），会更新 `last_login_at`。
- **官方镜像的命令提示**：`GET /api/auth/session` 带 `official_docker_image`，取值为 `process.env.SUROWAN_OFFICIAL_IMAGE === '1'`，每次请求现读。只有官方 `Dockerfile` 设置这个变量，这时一次性码表单直接显示 `docker compose exec -u surowan plasticwan node /app/src/cli.ts pairing create --config /config/config.jsonc --web`，并带复制按钮。其他部署（源码运行、自建镜像）只显示通用的 `pairing create --web` 提示：命令里的用户、路径和 compose service 名都是官方镜像与 `docker-compose.yml` 模板的，自建镜像不一定一致，所以不替它猜。这个字段对未登录访客可见，只透露「是官方镜像」，不含路径或配置。
- **Agentation 开关**：`GET /api/auth/session` 带 `agentation`，取值为「本次请求已认证」且运行中配置的 `developer.agentation` 为真，每次请求现读。未登录访客恒得 `false`，登录页因此不会加载工具栏代码，也看不出开发者开关的状态。前端行为见 [Agentation 工具栏](#agentation-工具栏)。

跨站防护：所有写方法（`POST`/`PUT`/`DELETE`）校验 `Origin`——缺失（CLI、非浏览器客户端）放行，解析失败返回 400 `bad_origin`，主机不匹配返回 403 `bad_origin`；`Origin` 不参与读方法校验，`GET` 携带任意 `Origin` 仍正常处理。审计路由只接受 `GET`，其它方法返回 405。配置了 `admin.public_url`（启用 Passkey）后，写端点的 Origin 校验从「与请求 Host 匹配」收紧为「与配置的 public origin **全等**」，见下一节。例外：Passkey 组（`/auth/passkeys/*`）的非 `GET` 请求与 `DELETE /auth/password` 必须带与 `public_url` 全等的 `Origin`，缺失同样返回 403 `bad_origin`，通过后计入该组每 5 分钟 60 次的限流。

### Passkey 登录与凭据

Passkey 是可选登录方式，**显式配置 `admin.public_url` 才启用**（`src/ingress/admin/index.ts`：`admin.public_url === undefined` 时不创建 `AdminPasskeys`，`/api/auth/passkeys/*` 与 `/api/auth/password` 一律返回 404 `passkeys_disabled`，前端登录页与 Settings 页也不显示 Passkey 入口）。`public_url` 的格式约束见 [configuration.md](configuration.md#admin-panel)。`src/ingress/admin/passkeys.ts` 的 `AdminPasskeys`：

- **origin 与 RP**：`origin = adminPublicOrigin(public_url)`，`rpId = origin 的 hostname`。WebAuthn 只接受**配置的精确 origin**：`checkOrigin` 用请求 `Origin` 与 `this.origin` 全等比较，Host/转发头不参与选 RP，不匹配返回 403 `bad_origin`；未配置时整个端点组 404。
- **可发现 + UV**：注册要求 `residentKey: 'required'`（`attestationType: 'none'`）；注册与登录都要求 `userVerification: 'required'`。注册排除同一 `rpId` 下已有的 credential（`excludeCredentials`）；登录是可发现流程，服务端不指定用户名，校验返回的 `userHandle` 与账号 `webauthn_user_id` 的 UTF-8/base64url 编码一致。`rp_id` 写入 `admin_passkeys`，因此**更换域名后旧 key 不再适用**。
- **一次性 challenge**：options 响应经 `plasticwan_passkey` Cookie（`HttpOnly; SameSite=Strict; Path=/`，`Max-Age=300`，HTTPS 下加 `Secure`）下发一次性 token；challenge 只存内存（重启即失效）、5 分钟过期，register/login verify 消费（复用、过期、会话不匹配返回 400 `invalid_challenge`）。客户端按对端地址限流：同一客户端每 5 分钟最多 60 次、内存最多 1000 个客户端，超限 429 `too_many_attempts`。
- **密码学验证失败统一 401 `invalid_passkey`**：请求结构不合法返回 400 `invalid_body`；签名、用户句柄等验证失败和校验库错误不暴露细节，库错误不进日志/响应。登录在异步验证后的事务里重读账号（`passwordHash`/`updatedAt` 变化即拒）并以乐观锁更新 `counter`，防重放与并发断言。
- **管理端点**：`GET /api/auth/passkeys`（面板 Session）返回 `{ items, has_password }`；列表保留全部 key，每项 `usable` 表示 `rp_id` 是否等于当前 RP，前端显示旧域名提示且仅用可用数量判定按钮守卫；`DELETE /api/auth/passkeys/:id` 删除单个 key——删除「最后一个可用 key」且账号无密码时返回 409 `password_required`，key 不存在 404 `not_found`；`DELETE /api/auth/password` 删除密码（转为仅 Passkey 登录）——当前 `rpId` 下没有 key 时返回 409 `passkey_required`，成功后撤销该用户**全部** Session 并签发新 Cookie。
- **Session 语义**：passkey 登录成功与密码登录一样签发 Session Cookie；`GET /api/auth/session` 响应带 `passkeys_enabled`（本次是否启用 Passkey）与 `has_password`（当前账号是否仍有密码，未认证时为 `null`）。`POST /api/auth/credentials` 改密码会撤销全部 Session（含 passkey 登录的）。

## 程序化 API 密钥

`src/ingress/admin/api-keys.ts` 提供供 MCP Server、CLI 与评估工具使用的 API 密钥。密钥管理是 **Session-only** 的：只有面板登录会话能创建、列出、修改权限、轮换与撤销密钥，密钥自身永远不能管理密钥。前端入口是 **System → API keys** 独立页（`/api-keys`）。

权限模型：三个内部布尔字段，`read_all` 是每把 key 的基础权限且必须为 1，`write_all` 与 `execute_paid_operations` 是两个互不包含的附加项。面板与 API 只暴露四种合法模式：

| 模式 | read_all | write_all | execute_paid_operations |
| --- | --- | --- | --- |
| `read` | 1 | 0 | 0 |
| `read_write` | 1 | 1 | 0 |
| `read_paid` | 1 | 0 | 1 |
| `all` | 1 | 1 | 1 |

- 新建时用下拉框选择模式；已创建的 key 只能修改模式或 rotate，不能改名。
- `GET /api/key`（仅程序化凭据：API key 或已配对客户端）返回 `{ id, name, mode, permissions }`，MCP 的 `surowan_key_show` 是同一能力的工具封装。
- 已有的 key 通过迁移 `053` 得到 `read_all = 1`、`write_all = 0`、`execute_paid_operations = 1`，保留原有重放能力。
- 数据库被直接改成非法组合（`read_all = 0`）时该 key 无法鉴权：`authenticateApiKey` 返回 401；服务启动时控制台输出 `api_key_invalid_permissions` 警告；`GET /api/warnings` 的 `standing` 增加同 code 警告，列出受影响的 key；前端列表把这种行显示为 `mode: null` / “Invalid permissions”，编辑模式保存合法值即修复。列表与页面不会因脏数据抛错。

| 路由 | 语义 |
| --- | --- |
| `GET /api/api-keys` | 返回 `{ items }`，每项为 `id`/`name`/`prefix`/`created_at`/`last_used_at`/`revoked_at`/`mode`/`permissions`，**永不返回明文** |
| `POST /api/api-keys` | body `{ name, mode? }`（name 1–80 字符；mode 四选一，省略时为 `read_paid`；TypeBox 拒绝多余字段）；返回 `{ key, item }`，`key` 只在这一次响应里出现 |
| `PUT /api/api-keys/:id` | body `{ mode }`，只改权限，返回 `{ item }`；已撤销或不存在 404 |
| `POST /api/api-keys/:id/rotate` | 为同一行签发新明文，保留 name 与权限，重置 `last_used_at`；返回 `{ key, item }` |
| `DELETE /api/api-keys/:id` | 置 `revoked_at` 永久禁用（保留行与元数据） |
| `GET /api/key` | 当前程序化凭据（API key 或已配对客户端）的身份与权限；凭据非法返回 401；不带凭据的请求走面板 Session 路径（未登录 401，面板 Session 下没有这条路由，404） |

- 数据库只存 SHA-256 摘要与展示用 `prefix`（`pwk_` 加前 8 个 base64url 字符），明文不可恢复；遗失只能 rotate 或撤销后重建。
- 撤销/rotate 立即生效（下一次鉴权即 401）。`last_used_at` 在密钥通过校验时更新——**包括随后因权限不足（403）的请求**；未通过校验（401）不更新。
- 请求带 `Authorization` 头时**完全不读取面板 Cookie**：非 `Bearer` 前缀、空值、未知、已撤销或权限非法的密钥统一返回 401 `unauthenticated`；有效 Session 也不能把密钥权限升级成完整面板权限。
- API key 的权限面由 `@surowan/admin-surface` 的 `EndpointSpec.access` 决定：`GET` 默认 `read`，非 GET 默认 `write`，只读 POST 与计费/写入+计费端点显式标注。`read` 永远可用；`write` 需要 `write_all`；`paid` 需要 `execute_paid_operations`；`write+paid` 两者都要。覆盖面包括配置、Chat、Prompt、Memo Pad、辞典、群聊记忆、告警、模型、图片、Playground 与 Invocation 读/重放。
- **账号与凭据整类排除**：无论 key 拥有什么权限，`/api/auth/*` 与 `/api/api-keys*` 对 Bearer 请求一律 403；管理员密码、Passkey、管理员账号与 API key 只能由浏览器面板或服务端 `surowan` CLI 管理。
- 未知路径对 Bearer 请求返回 403 而不是 404，避免枚举面板。

## 已配对 Agent 客户端

已配对客户端让 Agent 用一个 **Ed25519 身份**访问 Admin API，而不需要把长期凭据放进上下文。实现位于 `src/ingress/admin/clients/`：客户端在 `~/.config/surowan-utils/client-key.pem` 持有私钥（`surowan-utils` 自己生成，永不上传、不出现在输出/参数/环境变量/服务端，也没有导出命令），服务端只保存公钥、指纹与和 API key 相同的三个权限布尔。

- **用途隔离**：迁移 `059` 给 `admin_pairings` 加了 `purpose`（`client` / `web`）与 `user_id`。`client` 票据只能由 `POST /api/pairing/claim` 变成客户端；`web` 票据（`pairing create --web`）只能由 `POST /api/auth/pairing` 变成面板 Session，见「认证」。两个端点都按 `purpose` 过滤查询，对方用途的码一律当作 `pairing_code_invalid`，且不消费它。`web` 票据创建时绑定唯一的管理员（还没有账号时先建一个无密码的 `admin`，即首次登录的建号方式；多于一个账号时 CLI 拒绝），不带公钥与 client，三个权限位固定为 1（面板 Session 就是整个面板）；这些约束由表的 CHECK 保证。
- **配对码**：服务端 `surowan pairing create --config … --name … --mode …` 打印一次性的 `pwp_` 码（`pwp_` + 24 随机字节的 base64url），默认 300 秒有效，可设 60–3600 秒；`--public-key` 可预绑定唯一能领取它的公钥（`surowan-utils auth init` 先打印公钥，再由操作员在服务器上创建）。数据库只存 `hashToken(code)`，明文码只存在于该次输出；`pairing list` 永不回显码。**没有客户端发起的 pending 请求队列，也没有 `approve` 命令**：在 SSH 上运行 `pairing create` 本身就是批准动作，`--public-key` 是「直接按公钥配对」的变体。
- **领取**：`POST /api/pairing/claim` 是 Admin API 在 `/auth/*` 登录交换（`login`、`pairing`、`logout` 与 passkey 登录的 options/verify）之外唯一 **无需任何凭据** 的写端点，也不是 `@surowan/admin-surface` 的 spec（不会变成 CLI 面板命令或 MCP 工具）。body 为 `{ code, public_key, proof }`，`proof` 是领取私钥对

  ```
  SUROWAN-PAIRING-CLAIM-V1
  <base64url(sha256(code))>
  <public_key>
  ```

  的 Ed25519 签名（base64url）。这保证只有持有对应私钥的一方才能把自己的公钥绑到这个实例，光偷到配对码不够。检查顺序：码存在且未取消 → 未使用 → 未过期 → 预绑公钥匹配 → proof 通过；全部在**一个 immediate 事务**里消费，并有 `UPDATE … WHERE consumed_at IS NULL AND canceled_at IS NULL` 兜底，因此并发领取只会产生一个 client。错误码固定为 `invalid_body`、`pairing_code_invalid`、`pairing_code_expired`、`pairing_code_used`、`pairing_public_key_mismatch`（错公钥**不会**烧掉预绑码）、`pairing_proof_invalid`、`client_already_paired`；响应与日志都不回显码或签名。成功返回 201 `{ client: { id, name, fingerprint, mode, permissions, created_at }, instance_id }`。
- **签名请求**：

  ```
  Authorization: Surowan-Signature v=1,client=<client_id>,ts=<unix seconds>,nonce=<base64url,16–64>,sig=<base64url Ed25519>
  ```

  签名的规范字符串（UTF-8，`\n` 分隔，无尾随换行）由 `@surowan/admin-surface` 的 `canonicalSignatureString` 统一生成：`SUROWAN-SIGNATURE-V1`、`instance_id`、`client_id`、大写 method、`/api/…` 路径加原样 query（反向代理剥掉前缀后服务端看到的 target）、`ts`、`nonce`、`base64url(sha256(raw body))`（空 body 也要算）。验证顺序：严格解析 header → client 存在且未撤销 → `|now - ts| ≤ 300s` → 读取（上限 32 MiB）并摘要 body → 校验签名 → **用读取 body 之后的新时钟再次检查时间窗口**并**重新读取 client**（body 可能流式传输数分钟：时间戳过期或被撤销的 client 都不得派发）→ **之后**才写入 nonce（主键冲突即重放）→ 更新 `last_used_at`。未通过签名的请求不写任何 nonce。nonce 的到期时间由请求自己的 `ts` 推导（`ts + 300 + 1` 秒），而不是接收时间，因此时间戳靠近窗口边缘的请求不会在窗口末尾留下可重放的亚秒空隙；过期 nonce 由 `purgeExpiredData` 与插入时的同 client 清扫删除。
- **错误码**（401 的 `{ error, message }`）：`unauthenticated`（header 畸形、client 未知/撤销、权限列非法、签名错误）、`signature_clock_skew`（时间戳超出 ±300 秒，便于 Agent 诊断时钟漂移）、`signature_replayed`（nonce 复用）。消息永不包含 header、签名或 body 文本。
- **权限面**：验证通过后走与 Bearer key **同一套** gate（`#authorizedRequest`）：`GET /api/key` 返回身份，`/api/auth/*`、`/api/api-keys*` 一律 403，未知路径 403，其余按 `findSurfaceSpec` + `specAccess` + `accessAllowed` 判定，actor 为 `client:<id>`。`GET /api/key` 对客户端返回 `{ id, name, mode, permissions, kind: 'client', fingerprint }`；对 API key 在同样的字段上加 `kind: 'api_key'`。
- **实例标识**：`app_state` 的 `admin_instance_id`（`ins_` + base64url(16 随机字节)）由 `serve` 或服务端 CLI 惰性创建（`INSERT … ON CONFLICT DO NOTHING` 后再读），签名绑定它，因此从一个部署抓到的签名对另一个部署无效。
- **撤销与审计**：`surowan clients list` 列出全部（含已撤销），`surowan clients revoke <id>` 置 `revoked_at` 并保留行；鉴权每次请求都读数据库，撤销对下一次请求立即生效。`admin_client_nonces` 持久化，重启后重放仍被拒绝。
- **`/mcp` 仍只接受 Bearer key**：通用 MCP 客户端不会签请求，已配对客户端不使用 `/mcp`。

## MCP Server

AdminServer 在同一监听端口提供 `/mcp`（Streamable HTTP），使用 `Authorization: Bearer <pwk_…>` 鉴权；不配置 Telegram 时它仍随 Admin Panel 可用。实现位于 `src/ingress/admin/mcp/`：

- **双 era**：`MCP-Protocol-Version: 2026-07-28`（或请求 `_meta` 声明该版本）走无状态 JSON-RPC；legacy `initialize` 交给 MCP SDK 的 WebStandard transport。两者共享同一工具目录与 Skill manifest。
- **工具目录**：从 `@surowan/admin-surface` 的 `EndpointSpec` 生成，工具名为 `surowan_<command>`。每个工具接受路径参数、query 参数、可选 `body`、需要时的 `if_match`、破坏性/计费操作的 `confirm` 与 `dry_run`。工具执行时重新走一次 Admin API（同一 Bearer key），因此权限、body 限制与审计只有一套实现；Origin 不在其中：`/mcp` 在 `/api` 的 Origin 闸门之前分发，转发的内部请求也不带 `Origin`。
- **权限**：`EndpointSpec.access` 决定工具需要 `read`/`write`/`paid`/`write+paid`；账号与 API key 管理不生成工具。权限不足返回 `isError` 文本，要求用户在 Admin Panel → API keys 修改模式，不提供绕过。
- **权限查询**：`surowan_key_show` 映射 `GET /api/key`。
- **确认闸门**：`spec.confirm` 决定工具是否需要 `confirm: true`；所有 `paid`/`write+paid` 路由都必须声明 `confirm: 'paid'`（`test/admin/mcp.test.ts` 断言）。`nullClearedBy` 在 MCP 里与 CLI 同样生效：通用 body 不能把字段置 `null` 绕过对应 clear 工具的确认。
- **请求与响应边界**：`/mcp` 信封按字节流读取，上限 32 MiB（最大的内层 body 是 30 MB 图片上传），超限 413；legacy 分支把已解析 payload 交给 SDK（`parsedBody`）。工具转发的内部请求携带调用方 HTTP 请求的取消信号（legacy 另合并 SDK 的 per-request signal；无状态模式下 `notifications/cancelled` 落在另一个请求上，不会传到这里），客户端断开时计费路由随之中止。二进制响应：图片返回 `image` content，其余 MIME 返回 base64 `resource.blob`，单个文件上限 16 MiB。
- **脱敏**：Bearer 请求把调用方自己的 key 显式传给 inspection 的 `redactInspection`，不依赖 `SecretStore.remember` 的有界缓存。
- **MCP with Skills**：服务器 capability 声明扩展 `io.modelcontextprotocol/skills`（`directoryRead: true`），实现 `skills/list`、`skills/get`、`resources/list`、`resources/read` 与 `resources/directory/read`（目录 URI 带不带尾斜杠等价，根目录以 `skill://surowan-mcp/` 发布）；Skill 源是仓库 `skills/surowan-mcp/`（Docker 运行时镜像会复制 `skills/`）。Skill 的每个文件都带 SHA-256 与字节数，客户端按 manifest 校验。
- **`server/discover`**：返回 `supportedVersions`（两种 era）、tools/resources capabilities、扩展声明、serverInfo 与 instructions。
- **独立 fallback**：`skills/surowan-mcp/` 可单独安装；不依赖 MCP with Skills 的 Harness 仍通过同一 MCP Server 使用工具。`surowan-utils` 保留为 CLI 客户端。

## CLI 与面板能力对齐

对齐是契约，不是现状陈述：除浏览器专属硬限制外，`surowan-utils` 与 MCP Server 的能力面必须与 Web 面板等价——面板能做的每一件事，客户端都必须有对应入口。账号与凭据是**有意排除**：管理员密码、Passkey 注册/登录、管理员账号与 API key 的创建、权限修改、轮换与撤销只允许浏览器面板（及服务端 `surowan` CLI），因为 API key 自身不能管理凭据，否则一把泄漏的 key 可以自我提权。Keychain 管理（`/keychain*` 全组）与 Invocation 的 live SSE 变更流（`/live/invocations[/:id]`）同样有意排除：它们只给面板 Session，故意不登记 spec。

`packages/cli`（`surowan-utils`）接受两种凭据，`credentials.json` 同时只保存一种：

| 凭据 | 来源 | 服务端权限面 |
| --- | --- | --- |
| API key（`pwk_…`） | 面板 **System → API keys**；`surowan-utils login --api-key` 保存 `{endpoint, apiKey}` | 由 key 的模式决定：`read`、`read_write`、`read_paid` 或 `all`；账号与 key 管理永远 403 |
| 已配对客户端 | 服务器 `surowan pairing create` → `surowan-utils auth pair`，保存 `{endpoint, client_id, instance_id}`，私钥另存 `client-key.pem` | 与同模式 API key 完全相同；每个请求用 Ed25519 签名，见「已配对 Agent 客户端」 |

客户端没有用户名/密码登录与 `setup`。`doctor --json` 的 `credential` 为 `api_key` 或 `client_signature`（客户端签名时 `credential_sources` 多一个 `client_key: file`），并返回 `mode` 与 `permissions`，Skill 用它决定是否拒绝写/计费命令。带 `Authorization` 的请求固定走 API key 或签名分支且**不回退**到面板 Cookie。

面板路由与客户端命令是一一对应的数据表：`packages/admin-surface/` 里的每个 `EndpointSpec` 就是一条 `/api` 路由（method、path、位置参数、query 参数、是否需要 `If-Match` 及哪种 revision、是否属于破坏性/计费、响应类型、权限 `access`）。CLI 与 MCP 都消费这张表；`surowan-utils commands` 输出 CLI 可见的行。**新增面板端点时必须同时加一行 spec**，否则该能力在 CLI 与 MCP 里都不存在。`EndpointSpec.cli === false` 用于已有 first-class CLI 命令的 Invocation/配置视图路由，另有两条工具图片路由（`invocations/:id/tools/:tool_call_id/images/:asset_id`、`contexts/:conversation_id/messages/:seq/images/:asset_id`）也是 `cli: false`，它们目前在 CLI 里没有入口。账号凭据排除靠 `packages/admin-surface/src/specs/index.ts` 按 `auth/`/`api-keys` 路径前缀过滤（`PANEL_SPECS` 与 `specIsMcpExposed`）；类型里的 `mcp?: false` 没有任何 spec 设置。

写入的乐观锁不需要手工搬运：配置写入先读 `GET /api/providers` 的 `revision`，Prompt 写入先读该 scope 的 `content_hash`（`prompt restore` 先读版本的 scope 与 `chat_id`），字典词条写入的 `revision` 只存在于调用方上次读取里，因此必须显式 `--if-match`。服务端冲突码（`config_conflict`/`prompt_conflict`/`dictionary_conflict`）原样返回，CLI 不重试也不覆盖；MCP 对 config revision 自动读取，对 prompt/entry revision 要求调用方先读。

破坏性与计费路由带 `confirm` 标记：缺少 `--yes`（MCP 为 `confirm: true`）时客户端在发请求前拒绝；`--dry-run`（MCP `dry_run: true`）打印 `{method, path, if_match, body}` 且不发请求。`--yes` 只是机械闸门；[客户端 Skill](../skills/surowan-utils/references/panel.md) 与 [MCP Skill](../skills/surowan-mcp/SKILL.md) 要求 Agent 在执行写操作前向用户逐项说明目标、字段与值、影响范围与可撤销性，并在用户明确同意后才确认。

CLI 的 `doctor` 用 `GET /api/key` + `GET /api/invocations?limit=1` 验证鉴权与读取面；`test/cli/panel/` 用真实 `AdminServer` 与真实 CLI 子进程验证权限模式、自动 revision、配置落盘与破坏性拒绝。

## API

前缀 `/api`，全部返回 JSON，`cache-control: no-store`；例外是 SSE 变更流（`text/event-stream`）、二进制内容端点（Invocation 媒体、工具图片、Memo Blob、房间图片与生图图片，缓存头见各自小节）与辞典导出（CSV/JSONL 附件，`private, no-store`）。

完整路由表以 `src/ingress/admin/index.ts` 的分发为准；登记了 spec 的路由及其权限以 `packages/admin-surface` 的 spec 为准（`surowan-utils commands` 输出其中 CLI 可见的行）。本文不维护路由清单副本，只记录路由签名看不出来的约束。

`GET /api/version` 返回运行进程解析出的 `{ version, channel }`；Admin Panel 左下角展示完整版本号与 Channel。解析优先级是代码根目录的 `version` 文件（Docker 构建写入）→ 精确指向 `HEAD` 的 Git tag（Release > Staging > Develop，同 Channel 取最新）→ 未打 tag 时 `v0.0.0-develop-<commit>` → 固定 `v0.0.0-develop`。`package.json` 的 `version` 不参与解析。

**审计读端点**一律只读。`src/ingress/admin/index.ts` 先把请求依次交给各路由组，没有路由组认领的路径落到审计分支（`src/ingress/admin/inspection.ts` 的只读查询与列表）：落到审计分支的非 `GET` 请求返回 405 `method_not_allowed`；程序化凭据的同类非 `GET` 落在其权限面之外，返回 403。登记了 `@surowan/admin-surface` spec 的 `GET` 对带 `read` 的程序化凭据（API key 或已配对客户端）开放。`/version`、`/config/view`、`/models`、`/prompts/global`、`/prompts/group` 与 `/invocations/:id/{prompts,replay-preflight,media}` 是只读检查路由，查询校验与投影见「Inspection 只读视图」；`/prompts/versions`、`/prompts/versions/:id` 与 `/prompts/diff` 的语义见「Prompts 页端点」。`GET /providers`、`GET /chats`、`GET /decision-gate` 与 `GET /decision-gate/decisions` 只读，但由各自的路由组处理，其中前两条路径同时是写端点前缀，都不落到审计分支；警告读端点同样不在审计分支，见「Warnings 页端点」。

`GET /config/status` 返回 `generation`、`active_hash`、`file_hash`、`restart_required` 与 `last_error`（`{ code, message, at }` 或 `null`）。`ConfigReloader` 未接线时，`GET /config/status` 返回 503 `config_reload_unavailable`，`PUT /model` 返回 503 `model_switch_unavailable`，`/providers` 与 `PUT /vision` 返回 503 `providers_unavailable`，`/chats` 返回 503 `chats_unavailable`。

`GET /usage` 额外接受 `days`（1–90，默认 7），越界返回 400 `invalid_days`；Token 序列来自 `daily_usage`，Invocation 与 Tool call 序列直接按 UTC 日期 `COUNT` `invocations` 与 `tool_calls`。

辞典读端点（辞典语义见 [dictionary.md](dictionary.md)）：`GET /dictionary?scope=global|group&chat=&host=&search=` 返回 `{ items, conflicts }`（`host` 是 `telegram` 或 `discord`，缺省 `telegram`，`chat` 按该宿主的格式校验：Telegram 是带符号的安全整数，Discord 是 Snowflake 字符串；`items[].host_kind` 对全局词条为 `null`）（`items[].revision` 是词条自己的乐观锁 token，`conflicts` 是 `{ value, entry_ids }` 列表；group 作用域的冲突包含全局词条，但不含其它群）；`GET /dictionary/chats` 返回 `{ items: [{ id, host_kind, title, type }] }`（已存储的所有配置型宿主的 Chat，`id` 是宿主原生 ID 的字符串），`GET /dictionary/export?scope=&chat=&host=&format=csv|jsonl` 直接返回文件文本。

`GET /api/invocations/:id` 的 `tool_calls[]` 同时返回 `tool_call_id` 和 `provider_tool_call_id`。前者用于关联 transcript、发送和工具图片，后者给出 provider 为该顶层调用返回的原始 ID。派生调用及迁移 `068` 前的行返回 `null`。

工具结果按 [`toolContentView`](../src/ingress/admin/tool-images.ts) 投影成 `result_content`（`{ type: 'text', text }` 与 `{ type: 'image', url, asset_id, width, height }` 的有序列表，无快照时为 `null`）：`/invocations/:id` 的 `tool_calls[]` 与 `tool_result` 角色的 `agent_messages[]`（后者带 `tool_call_id`）读 `tool_calls.result_content_json`，`/contexts/:conversation_id` 的工具结果行读 canonical payload，所以审计过期后 Context 页仍能显示图片。两个工具图片端点 `GET /invocations/:id/tools/:tool_call_id/images/:asset_id` 与 `GET /contexts/:conversation_id/messages/:seq/images/:asset_id` 对面板 Session 与带 `read` 的程序化凭据开放（MCP 工具为 `surowan_invocation_tool_image` 与 `surowan_context_message_image`），不接受查询参数（400 `invalid_query`）；只有资产出现在该 Invocation 工具调用或该 Context 行的引用里、属于该 Conversation 的 Chat 且大小与 MIME 一致时才返回原字节（`cache-control: private, no-store`、`nosniff`），否则 404 `not_found`。`tool_call_id` 需 URL 编码，可以包含分隔符。

Invocation 列表与详情是宿主中立的：Telegram Chat 与 Playground 房间的 Invocation 一起列出，`chat` 摘要带 `host_kind`（`telegram`/`playground`），各宿主只填自己的身份列——Telegram 行给 `telegram_chat_id`、`room_id` 为 `null`，房间行给 `room_id`（即房间的 `chats.id`）、`telegram_chat_id` 为 `null`。列表另接受 `host=telegram|playground`（其它值 400 `invalid_host`），`chat` 过滤仍只按 Telegram Chat ID。`model` 按该 Invocation 的 **agent** `model_calls.model` 精确匹配（区分大小写、不做前缀或模糊匹配，视觉与 Tool Model 调用不算；空值等于不过滤，1–256 字符且不含控制字符，否则 400 `invalid_model`），面板列表的 Model 输入框走同一参数。详情的 `telegram_sends[]` 字段名沿用历史契约，内容是 `host_sends` 台账，每行加 `room_seq`（房间投递落下的消息序号，Telegram 行为 `null`）；`buckets[]`（`bucket_id`、`attached_at`、`injected_at`，按附加时间排序，开场批次与运行中附加的批次都在内；`injected_at` 为 `null` 表示模型还没读到，或运行先结束了）与 `context_messages[].source_bucket_id`（`new` 消息所属批次，历史与旧数据为 `null`）供 Overview 按批次分组；`context_messages[].snapshot_json` 按 `snapshot_format` 区分，房间快照的 `message_id` 是房间序号、时间在 `sent_at`、发送者是房间成员 `ref`。重放目前只支持 Telegram 宿主：房间 Invocation 的重放返回 409 `replay_host_unsupported`，预检以 `available: false` 报同一 `reason`。Messages 页与 Conversation Context 页只列 Telegram 行。

Invocation 列表与详情的统计按 `invocation_id` 查询 `model_calls` / `tool_calls`，依赖迁移 `023` 添加的关联索引。模型调用行包含大型请求/响应快照；缺少索引时，一页的多个统计子查询会反复扫描整张审计表，显著增加 TTFB，并阻塞与面板共用进程的 Bot。性能回归测试检查实际列表 SQL 的查询计划，避免用依赖机器速度的耗时阈值。模型调用展开后，已记录的 Agent 请求报文（`model_calls.request_json`）提供「下载 JSON」按钮，按 `model-call-<id>-request.json` 保存完整报文；下载内容是存储报文的格式化结果，不是树形视图的截断文本，报文未记录或已清除时不出现按钮。响应报文只展示，不提供下载。

`GET /api/invocations` 还接受公开消息搜索：`search`（1–100 字符的字面关键词，`%`/`_` 不作为通配符）与 `at` 或 `from`/`to`（`at` 不能与 `from`/`to` 同用）。候选只有冻结 `invocation_messages`（`section = 'new'`，含追加批次）里群友消息的公开 text/caption，以及同 Invocation 成功 `telegram_sends` 的 text/caption——私有的 Assistant 文本与工具结果不是候选，失败的发送也不计入。Bot 文本优先使用出站消息当前修订的 text/caption，缺失时回退已接受的 send 参数；时间优先使用出站消息的 `telegram_date`，缺失时回退发送的 `finished_at`。同用时关键词与时间必须命中同一条消息，其余过滤条件继续取交集，Invocation 只有每一项条件都命中才会出现在列表里。时间格式为 `YYYY-MM-DD[T 或空格]HH:mm[:ss[.1-3 位小数]][Z|±HH:mm]`；`at` 命中写出的整个精度窗口（`HH:mm` 为整分钟、`HH:mm:ss` 为整秒，小数 1/2/3 位对应 100/10/1 毫秒），`from`/`to` 是半开区间 `[from, to)` 并要求 `from` 早于 `to`。显式 offset 优先；不带 offset 的时间按 `chat` 指定 Chat 的配置时区解析，没有 `chat` 或该 Chat 未配置时区时用全局时区，主机时区永不参与。非法日历、DST 跳变造成的不存在或重复的本地时间（需写明 offset）、未知时区与非法区间返回 400 `invalid_at` / `invalid_from` / `invalid_to` / `invalid_time_range`。带任一过滤时每个 item 追加 `matched_messages`（最多 5 条，按时间从新到旧，同时间按精确 Telegram message ID、内部发送 ID 与来源稳定排序；`source` 为 `incoming`/`bot`，`telegram_message_id`/`telegram_send_id` 为十进制字符串且仅 bot 条目有 send id，房间条目的 `telegram_message_id` 为 `null`、改由 `room_seq` 给出房间消息序号（Telegram 条目的 `room_seq` 为 `null`），`text` 是截断到 2000 字符的预览），不带过滤时维持原响应形状。Bot 条目的 `telegram_send_id` 是切片重放的候选内部发送 ID，必须再用同一 ID 预检：搜索保留该 Invocation 向其他 Conversation 的真实发送，但跨 Conversation 的发送不能作为该 Invocation 的切片目标。

`GET /api/live/invocations`（列表）与 `GET /api/live/invocations/:id`（单次 Invocation）是两条 **SSE 变更流**，实现在 `src/ingress/admin/routes/live.ts`，指纹查询在 `src/ingress/admin/audit/invocation-live.ts`。它们**只给面板 Session**：Bearer key、已配对客户端与 MCP 调用方一律 403（且刻意不登记 `@surowan/admin-surface`，两道闸），非 `GET` 405，`:id` 非整数 400，调用行不存在 404——都在开流之前判定，否则 `EventSource` 会对着 200 无限重连。响应头是 `text/event-stream; charset=utf-8`、`cache-control: no-store`、`x-accel-buffering: no` 与其它安全头；流里先写 `retry: 3000`，连接时立刻推一次事件补齐「页面首次请求」到「流打开」之间的空档，之后只在指纹变化时推 `event: change`。`data` 只是本条流的事件序号（从 1 递增；SSE 规定 `data` 为空的事件不派发，所以不能省），指纹本身不出服务端，客户端也不解析 `data`：收到事件就重取对应的 JSON 端点，脱敏与响应形状仍只有一处。指纹是每个 tick 一条聚合查询——详情把该 Invocation 的 `invocations` 行、`tool_calls`/`model_calls`/`host_sends` 的状态、投递 id、`model_calls` 的请求/响应快照**是否已写入**、`agent_messages`、`invocation_messages`、`invocation_buckets` 的注入时间以及 resumed-by 那一行折成一段签名文本，与上一拍的文本直接逐字比较、不再哈希（文本载荷只折 `IS NULL` 标志，不折长度：否则每拍都要读一遍几十 KB 的工具结果，而结果正文总是与状态、`finished_at` 同一次写入；每条子查询都走 `*_invocation_idx`、`host_sends_tool_call_idx` 或主键）；列表用 `COUNT(*)`/`SUM(id)`/`MAX(id)` 覆盖插入与删除，再按 `(state, id)` 索引折出所有非终态行的状态、计数、副作用与它们名下的 tool/model 调用。间隔默认 1 秒，每 15 秒发一次 `: ping` 注释心跳，并在心跳同一个 tick 重新 `AdminAuth.authenticate`：登出或 Session 被撤销就关闭流（前端随后按普通 401 走登录）。客户端断开（请求 `signal` 与 stream `cancel`）、`AdminServer.stop()`、Session 失效、以及**读端停止排空**（队列超过 8 个 chunk，即已积压约十秒的事件，说明 socket 不再读）四条路径都会清掉定时器，停止后不再查库；每次 Session 复查与每次指纹查询都各自捕获异常，数据库繁忙或关闭只会结束该条流，不会把异常抛出定时器回调；每个进程最多 32 条并发流，超出返回 503 `live_streams_exhausted`。

`GET /messages` 的 `sender` 和 `GET /messages/:id` 的各条 Revision `sender` 包含 `telegram_id`（十进制字符串）与 `telegram_type`（`user` / `sender_chat`），身份不存在时整个 `sender` 为 `null`。这些 ID 来自 `senders.telegram_id`，不能用内部 sender 主键、Telegram message ID 或 username 替代；不经过 `Number` 转换。

`/contexts` 是按 Conversation（chat + Forum Topic）维度只读投影 Conversation Context。列表按 `last_active_at, id` 倒序，快照锚点就是 `last_active_at`：快照后变活跃的 Context 离开原位置、计入 `new_count`，换新快照后回到顶部；提示条文案因此是「N 个上下文出现新活动」。`GET /contexts/:conversation_id` 的 `:conversation_id` 是 `conversations.id` 而不是 `conversation_contexts.id`，不存在返回 404；响应是 Context Header 加上保留窗口（`seq >= head_seq`）内的 `context_messages` 与存活 `context_refs`；`payload_preview` 截断到 2000 字符并附 `payload_truncated`，被 GC 软删的行不出现在响应里。两个端点都是 `GET`，前端页面不发任何写请求。

`GET /providers` 是 Models 与 Providers 两页共用的主读端点，读的是**磁盘上的 `config.jsonc`**（不是运行中的 active 配置），因此待重启字段以文件为准：

```jsonc
{
  "revision": "<config.jsonc 原始字节的 SHA-256>",
  "supervised": false,                       // PLASTICWAN_SUPERVISED=1 时为 true
  "agent": { "provider": "openrouter", "model": "deepseek/deepseek-v4-flash-0731", "thinking_level": "off" },
  // 未配置时三项为 null。thinking_level 是分析实际用的级别：配置值，或按模型推导的
  // 默认（接受 low 取 low，否则取最弱的非 off 级别；不推理的模型为 off）
  "vision": { "provider": "google", "model": "gemini-3.7-flash", "thinking_level": "low" },
  "restart_required": ["vision.max_concurrency"],
  "providers": [
    {
      "alias": "openrouter",
      "kind": "builtin",
      "provider": "openrouter",              // builtin 才有；Pi 供应商 id
      "api": "openai-completions",           // builtin 由 Pi 目录推导
      "base_url": "https://openrouter.ai/api/v1",
      "header_names": [],                    // 只有名称，永远没有值
      "models": [ /* 完整模型配置，含 compat */ ]
    }
  ]
}
```

响应里不出现 `api_key`，也不出现任何 header 值，也不说明已保存的 SecretRef 是明文、`env` 还是 `command`。文件无效时返回 422 `config_invalid`（错误经过密钥脱敏）。`GET /provider-presets` 列出可配置的 builtin Provider（`id`、`name`、`api`、`base_url`），过滤规则见 [configuration.md](configuration.md#provider)。

`GET /telegram` 是 Telegram 设置页的读端点（面板 Session，或带 `read` 权限的程序化凭据：API key 或已配对客户端），读磁盘上的 `config.jsonc`，返回 `{ revision, status, telegram_section_present, token_configured, bucket_timing, process_bot_messages }`。`status` 是进程内连接状态登记处的快照（`disabled`/`connected`/`network_error`/`config_error`，`config_error` 带 `reason`，连接过时带 `bot`）；`token_configured` 只表示文件里有没有 `telegram.token`，永远是布尔值，不说明是 jar、env 还是 command，也不回显值。`bucket_timing` 是 `{ saved, active }`，两边都是 `{ bucket_window_seconds, bucket_max_seconds, bucket_bump_seconds }`：`saved` 来自磁盘文件（整段缺失时按默认值解析），`active` 来自当前发布的配置；缺省的 `bucket_max_seconds` 报 `null`（跟随窗口），缺省的 `bucket_bump_seconds` 报 `0`。`process_bot_messages` 同样是 `{ saved, active }`，两边都是布尔值。页面在两者不一致时显示运行中的值。`ConfigReloader` 未接线时返回 503 `config_reload_unavailable`。

`GET /discord` 是 Discord 页的读端点，与 `GET /telegram` 是同一个处理器（`src/ingress/admin/host-connection.ts`：两个宿主只在段名、新明文写进 keychain 的条目名与 Bucket 字段的校验器上不同），权限同上。响应 `{ revision, status, discord_section_present, token_configured, token_source?, bucket_timing, process_bot_messages }`：`status` 来自进程内连接状态登记处（Discord 的 `config_error` 原因是 `intent_missing`、`gateway_refused`、`unauthorized` 或 `token_unreadable`，连过时带 `bot`），`token_source`（token 是 jar、env 还是 command 引用）只对面板 Session 返回，其余字段与 `GET /telegram` 同义。前端 `/discord` 页读它；侧栏 Discord 组的「Channels」不是独立页面，而是同一个 Chats 页的 Discord 视图（`/chats?host=discord`）。

**写端点是白名单例外**，只有这些：

| 路由 | 非显然的语义 |
| --- | --- |
| `POST /auth/login` | 密码登录，约束见「认证」；没有网页建号端点，首个账号来自 `pairing create --web` 或 `admin-account` |
| `POST /auth/pairing` | 无 Session：用 `surowan pairing create --web` 打印的一次性 `pwp_` 码换取面板 Session Cookie；只认 `web` 用途的码，见「认证」 |
| `POST /auth/logout` / `POST /auth/credentials` | 改凭据会撤销该用户**全部** Session（含当前）并签发新 Cookie |
| `POST /auth/passkeys/login/options` / `POST /auth/passkeys/login/verify` | 浏览器 WebAuthn 登录（可发现 + UV，无 Session）；options 返回一次性 challenge token（`plasticwan_passkey` Cookie），verify 消费并签发 Session Cookie；challenge 一次性、5 分钟、仅内存；验证失败统一 401 `invalid_passkey`；未配置 `admin.public_url` 时整组 404 `passkeys_disabled`，见「Passkey 登录与凭据」 |
| `POST /auth/passkeys/register/options` / `POST /auth/passkeys/register/verify` | 面板 Session 注册新 key；options 排除同一 `rpId` 已有 credential，verify 校验后写 `admin_passkeys`，重复注册 409 `passkey_exists` |
| `DELETE /auth/passkeys/:id` | 面板 Session 删除单个 key；删除最后一个可用 key 且无密码时 409 `password_required`，key 不存在 404 `not_found` |
| `DELETE /auth/password` | 面板 Session 删除密码（转为仅 Passkey 登录）；当前 `rpId` 下无 key 时 409 `passkey_required`，成功后撤销该用户**全部** Session 并签发新 Cookie |
| `PUT /developer` | 保存并热应用 `record_model_payloads` / `record_agent_thinking` / `agentation` / `models_dev_url`（至少一个），沿用配置 revision、校验与原子写入机制，见「Developer 页」 |
| `POST /warnings/:id/read` / `DELETE /warnings` | 事件警告标为已读 / 手动清空全部事件警告；常态警告没有 `id`，不可标为已读，只能随其配置条件解除而消失。`DELETE` 不触碰常态警告，见「Warnings 页端点」 |
| `PUT /harness` | 保存并热应用 `agent` 段除模型选择与 Prompt 外的字段及全局 `telegram.proactive_reply`，只写与文件不同的字段，沿用配置 revision、校验与原子写入机制，见「Harness tuning 页」 |
| `DELETE /developer/model-payloads` | 分批置空历史 `model_calls.request_json` / `response_json`，再置空 `image_generation_attempts` 的同名两列，保留所有审计行与关联；不执行 `VACUUM`，见「Developer 页」 |
| `POST /api-keys` / `PUT /api-keys/:id` / `POST /api-keys/:id/rotate` / `DELETE /api-keys/:id` | 仅面板 Session 可创建、修改权限、轮换或撤销程序化密钥，见「程序化 API 密钥」 |
| `POST /pairing/claim` | `/auth/*` 登录交换之外唯一无需任何凭据的写端点：用一次性 `pwp_` 配对码与公钥持有证明换取一个已配对客户端身份；不是 admin-surface spec，见「已配对 Agent 客户端」 |
| `POST /wake` | 删除持久化睡眠状态并唤醒 Scheduler；幂等，重复调用保持 `awake` |
| `POST /cancel-ongoing-sessions` | 中断所有 running Invocation（经 Scheduler abort），同时 abort queued Invocation、过期 `collecting`/`queued` Bucket 与已 attach 未注入的 Bucket，被中断的运行不会把批次重新排队；已发出的 Telegram 消息不撤回 |
| `POST /invocations/:id/resume` | 续跑所在 Conversation 最新一次失败的 Telegram Invocation：排一个空批次的真实新运行，不带 body，成功 202 `{ invocation_id, bucket_id, resumed_from_invocation_id }`；Session 与程序化凭据（API key 或已配对客户端）都可调用，凭据需同时持有 `write_all` 与 `execute_paid_operations`，见「Invocation 续跑」 |
| `POST` / `PUT` / `DELETE /memories[/:id]` | Memo Pad 增改删，按 **Chat** 隔离（同群 Topic 共用，跨 Chat 不可见）。`POST` body `{ host_kind?, chat_id, summary, detail, ttl_seconds? }`：`host_kind` 缺省 `telegram`，`chat_id` 是该宿主的十进制 Chat ID（Discord 是 Snowflake 字符串），且该 Chat 必须已有 `chats` 行（否则 404 `chat_not_found`）；`ttl_seconds` 省略或 `null` 表示永久。`PUT` body `{ summary?, detail?, ttl_seconds? }` 至少要提供一项，`ttl_seconds: null` 把短期条目提升为永久，省略则保持原到期时间；detail 变化后，不再被同 Chat 任何 detail 引用的 Blob 行与文件随即清理。`DELETE` 删除条目并清理其孤立 Blob，不存在返回 404 `not_found`。id 必须是 `mem_<32hex>`，非法格式返回 400 `invalid_id` |
| `POST /sticker-sets` / `PUT` / `DELETE /sticker-sets/:alias` | 编辑 `telegram.sticker_sets` 并热应用，见「Sticker sets 页端点」 |
| `POST` / `DELETE /admins[/:id]` | 增删一个宿主的 Bot 管理员白名单并热应用，`?host=`（缺省 `telegram`）决定写哪个段：Telegram 写 `telegram.admins`，body `{ telegram_user_id }` 是正安全整数；`discord` 写 `discord.admins`，body `{ discord_user_id }` 与 `:id` 都是 Snowflake 字符串（JSON 数字一律 400 `invalid_discord_user_id`），`playground` 返回 400 `invalid_host`；`:id` 是用户 ID 不是行 ID；添加幂等，删除不存在的 ID 返回 404 `not_found`；If-Match revision 规则同其它配置写端点 |
| `PUT /model` | 切换全局 agent 模型：把 `agent.provider` / `agent.model` 写入 `config.jsonc`，同时把 `agent.thinking_level` 重置为新模型接受的最弱级别；继承全局模型、仅单独覆盖 thinking 的 Chat 若档位不兼容，也在同一次写入中显式重置为最弱档。兼容的 thinking 覆盖与独立模型覆盖保持原值。随后重新加载，后续 Invocation 使用新模型，重启后仍生效。切换前若有运行中的 Invocation 解析到被替换的模型（跟随全局模型的 Chat 与 Playground 房间；有独立模型覆盖的 Chat 不算），不带 `abort_running: true` 的请求返回 409 `model_in_use`（附 `running_invocations` 数量，文件不动；revision 已过期时先返回 `config_conflict`）；带上后写入并应用，再按「切换前配置解析出的模型 ≠ 当前配置解析出的模型、且不是在新配置下启动」重新计算并中止这些 Invocation（原因 `model_switched`），见「模型切换立即生效」。响应的 `aborted_invocations` 是被中止的数量，`current.thinking_level` 是重置后的全局级别，`revision` 是本次写入后的文件 revision（供调用方串接下一次写入，无需再读 `GET /providers`），`chat_thinking_resets` 是 `{ chat_id: string, previous, current }[]`（无重置时为空数组）；Models 页成功后以弹窗列出受影响 Chat 与档位前后值。必须带 `If-Match`（revision 来自 `GET /providers`），缺失返回 400 `revision_required`，过期返回 409 `config_conflict`。未知 provider/model、模型无 text 能力或模型不可用返回 400（`unknown_provider`/`unknown_model`/`not_text_capable`/`model_unusable`），新增或连接字段变化的 Provider 无法解析 SecretRef 返回 422 `secret_unresolved`，其它失败（配置权限、文件校验、candidate 校验等）返回 409；body 为 `{ error, message }`，文件已写入但应用失败时 message 以 `config.jsonc was updated but not applied: ` 开头。没有 `GET /model` 与 `DELETE /model`：`GET` 落到审计分支返回 404 `not_found`，`DELETE` 返回 405 `method_not_allowed` |
| `POST /chats` / `PUT /chats/:id` / `DELETE /chats/:id` | Chat/Topic 白名单与按 Chat 的模型/thinking 覆盖，见「Chats 页端点」；新增与删除 Chat 都热应用（删除停止该 Chat 的运行与任务、立即删除其数据），Topic 范围等待重启，已有 active Chat 的模型覆盖热应用。`?host=`（缺省 `telegram`）决定写进哪个宿主的段：`discord` 写 `discord.chats[]`，`:id` 与 body 的 `id` 都是 Snowflake 字符串，body 没有 `topic_ids` |
| `PUT /chats/:id/participation` | 编辑该 Chat 的活跃时段与 ask-only（`participation.active_windows` / `ask_only`），热应用，见「Chats 页端点」；`?host=discord` 时开关是 `at_only`（Discord 没有 `/ask`，`ask_only` 在那里 400，`at_only` 在 Telegram 上同样 400） |
| `PUT /chats/:id/proactive-reply` | 编辑该 Chat 的主动回复概率覆盖（`proactive_reply`），热应用，见「Chats 页端点」 |
| `PUT /chats/:id/group-memory?host=` | `host` 缺省 `telegram`；`discord` 时 `:id` 是 Snowflake 字符串，写入 `discord.chats[].group_memory`，Telegram 的 `:id` 规则不变。body `{ enabled: boolean, idle_minutes?: 1-1440 \| null, thirty_hour_clock?: 'off' \| 'non_overlapping' \| 'overlapping' }`；只编辑该 Chat 的 `group_memory`，省略 `idle_minutes` / `thirty_hour_clock` 保留旧值，`idle_minutes: null` 与 `thirty_hour_clock: 'off'` 删除对应字段（回到缺省）。已有该节时逐字段编辑，节内其它字段的注释保留。面板对话框里 30 小时制的三个选项带说明，标题旁的提示气泡解释它来自日本放送业及怎样划分日期。热应用；`enabled` 变化时配置发布后 fence 该 Chat 的全部 Conversation（排队的 Invocation 暂不启动）、中止所有 running Invocation，等它们落定后再驱逐 Agent 缓存并重建全部 Conversation Context。通常响应在切替完成后返回；某个 handler 30 秒内仍未落定时，响应先返回（日志 `group_memory_toggled` 记 `settled: false`），fence 保持到该 handler 落定，再完成重建（`group_memory_cutover_completed` / `group_memory_cutover_failed`），绝不在旧写者存活时重置 Context |
| `PUT` / `DELETE /group-memories/:id` | 修改群聊记忆的 summary 或删除该条事件。summary 1–200 字符；消息区间、日期与 Chat 不可改。删除不回退 sleeping lane 游标，因此同一区间不会重新生成。面板 Session，或带 `write` 的程序化凭据 |
| `POST` / `PUT` / `DELETE /providers[...]` | Provider 与模型管理及 `POST /providers/health-check` 模型诊断，见「Models 页写端点」 |
| `PUT /thinking-level` | body `{ thinking_level }`，设置全局 `agent.thinking_level`，热应用，响应同「Models 页写端点」。只写全局默认并保留 Chat 覆盖：有 `thinking_level` 覆盖的 Chat 保持自己的值；没有覆盖的 Chat 继承新值，若与文件中该 Chat 选用的模型不兼容则在写入前返回 422 `config_invalid`。覆盖可经 Chats 页或配置文件调整，也可用 Telegram `/effort <级别>` 只改该 Chat 的级别、`/effort default` 只清除这一项，`/model default` 则连同模型覆盖一起清除。取值不是 Pi 级别返回 400 `invalid_body`；文件里的 agent 模型不接受该级别返回 422 `unsupported_thinking_level`，message 列出可选级别（规则见 [configuration.md](configuration.md#模型-thinking-级别)）；`If-Match` 规则同其它写端点 |
| `PUT /vision` | body `{ provider, model, thinking_level? }`，切换 vision 模型并可同时设置 `vision.thinking_level`；`vision` 段缺失或为 `null` 时会新建该段。写入前预检：模型在文件的该 Provider 下存在、支持 image 输入、且 `vision.max_output_tokens`（缺省按 `VISION_DEFAULTS`）`≤ 该模型的 max_tokens`，不满足返回 400（`unknown_provider`/`unknown_model`/`not_image_capable`/`max_output_tokens_exceeded`）；带 `thinking_level` 时还必须是该模型接受的级别，否则 422 `unsupported_thinking_level`。不带 `thinking_level` 时，文件里已有的级别仍被新模型接受就保留，否则一并删除、回到按模型推导的默认，所以只换模型永远不会留下新模型不接受的级别。只改级别就用同一 provider/model 再发一次。`vision.provider`、`vision.model`、`vision.thinking_level` 与 `vision.max_output_tokens` 热应用：下一次 vision 分析就用新模型与级别，旧模型写的 `media_analyses` 行不会被命中（级别不进缓存版本）；`vision` 的其它字段仍是 restart 字段 |
| `POST /image/prompts` / `PUT` / `DELETE /image/prompts/:id` | 生图 Prompt 素材管理（创建/更新/归档）；新建为私有，`PUT` 接受 `name`、`body`、`description`、`category`、`agentVisible`（布尔值）；归档的素材读取返回 404 |
| `POST /image/images` / `PUT` / `DELETE /image/images/:id` | 参考图上传（base64，≤20 MB 原始体积）/ 元数据编辑 / 归档；`GET /image/images/:id/content` 需认证。`variant=preview` 返回最长边 ≤640px 的 WebP（保持比例、只缩小），`Cache-Control: private, no-cache`、强 `ETag`（素材 ID、版本类型及预览算法版本）与 `Vary: Cookie, Authorization`。每次先认证并确认文件存在；`If-None-Match` 命中时返回 304，不读取原图或执行转换。预览最多同时转换 4 张，解码上限 4000 万像素；缺素材或原图返回 404，解码超限或转换失败返回 500 `image_preview_failed`。省略 `variant` 或传 `original` 返回原图字节，仍用 `private, no-store`；原图下载没有大小上限（生成输出不再受 20 MiB 约束，整份读入内存后返回），20 MB 只约束上传。无效或重复的 `variant` 返回 400 `invalid_query`。`PUT` 接受 `name`、`description`、`category`、`keywords`（≤500 字符的搜索标签行）与 `agentVisible`（Agent 可见开关）——把素材提升为 Agent 可调用是管理员动作，Agent 侧没有任何改可见性或元数据的工具；素材列表搜索把 `_`、`%`、`\` 当普通字符匹配名称、描述、分类与关键词 |
| `POST /image/images/:id/extract` | 两步提取预览：让模型看一张参考图并提议 `name` 与 `keywords`（TypeBox 校验、长度受限），不写任何数据，面板把它填进编辑弹窗后管理员照常 `PUT` 保存。默认用工具模型；工具模型不接受 image 输入时**不发起调用**，返回 409 `tool_model_no_image_input` 并附当前配置里能读图的模型列表（`models[]`：provider/model/name/thinking_levels，供本次一次性选择）。body 可选：`{}` 用工具模型，或 `{ model: { provider, model, thinking_level } }` 指定一次性模型（对注册表校验：存在、接受 image 输入、接受该级别；不合法返回 400 `unknown_model`/`not_image_capable` 或 422 `unsupported_thinking_level`，选择不落盘）。图片本身没法交给模型（解码失败，或解码像素超过 `MAX_FIT_INPUT_PIXELS` = 100_000_000）时**不发起调用**也不写 `model_calls`，返回 422 `image_not_preparable`（是这张图的问题，不是工具模型的，所以不是 502 `tool_model_unavailable`）；交给模型前原图会先被缩到长边 ≤ 2048、≤ 3 MiB。模型调用写 `model_calls`（role `tool`），失败按 error 审计；此调用花钱，程序化凭据（API key 或已配对客户端）需要 `write` + `paid`（`write+paid`） |
| `POST /image/generations/resolve` | 只读：按当前图片配置把生成请求 body（含 `output_size`）解析成快照返回（预检），不创建任何记录、不提交生成；body 超出模型能力返回 400 `unsupported_capability`；展开后的提示词超过 32000 字符返回 400 `prompt_too_long`（提交也同样拒绝） |
| `POST /image/generations` / `POST /image/generations/:id/retry` | 以 `admin:<username>` actor 提交生成（body 是意图：`prompt`（内联 `{{image:…}}`/`{{prompt:…}}`，面板只用这种形式）、`prompt_refs`/`input_image_refs`（供 HTTP 客户端使用）、`model_id`、`aspect_ratio`、`resolution`（质量）、`output_size`（分辨率）、`output_count`、`extended_data`，加 `idempotency_key`，同键同内容重放不重新计费，同键不同内容 409）或重试已有 generation |
| `PUT /search/config` | 网络搜索设置页的保存端点：`{ enabled, url_filters, engines[] }`，`If-Match` 规则同其它配置写端点。引擎里的 `api_key` 接受共享的 `SecretInput`——新明文（自动按 `search-<engine id>` 命名写入 keychain）、`{ value, name? }` 或 `{ entry }` 选用已有条目（面板会话可选用；外部凭据提交 `{ entry }` 返回 403），`keep_api_key: true` 保留该引擎原有的 SecretRef；对程序化凭据，「保留密钥」与「改引擎地址」同时出现返回 400 `search_invalid`（必须重新提交密钥）。结构、服务商注册、地址、必需密钥、结果条数与正则规则都在写入前校验（非法返回 400 `search_invalid`）。不再被引用的 keychain 条目不自动回收，等 keychain 管理页的显式清理。写入经 reloader 原子应用，响应是刷新后的视图和 `apply` |
| `POST /mcp-servers` | MCP servers 页的新增端点：只接受 **streamable_http** Server（alias、url、headers、tools、payload/result 上限、tool_policies、default_tool_policy），`follow_redirects` 恒写为 `false`；提交 `stdio` 返回 400 `mcp_invalid`（stdio 运行宿主机命令，只能在 `config.jsonc` 添加）。alias 重名 409 `mcp_exists`，语义校验（通配需默认策略、显式列表需逐 Tool 策略、URL 禁凭据/fragment）失败 400 `mcp_invalid`。Header 值走共享 `SecretInput`（条目名按 `mcp-<alias>-<header>` 推导；面板会话可 `{ entry }` 选用已有条目，程序化凭据提交 `{ entry }` 返回 403 `entry_not_allowed`）。body 上限 32 KiB；写入经 reloader 原子应用，响应是刷新后的视图和 `apply`，见「MCP servers 页」 |
| `PUT /mcp-servers/:alias` | 编辑一个 Server，alias 是身份不可改名。所有字段都可省略（省略即保留文件里的值），所以 `exposure`/`description`/`skills` 可以单独提交。HTTP：url、headers（省略保持、提交替换、`null` 删除）与上述全部字段；stdio：只接受 tools、两个上限、策略、`exposure`、`description` 与 `skills`，`exposure: "direct"` 删除该字段（缺省值），`description` 去掉首尾空白，`null`、`""` 或空白即删除；省略 `headers` 时文件里的 headers 原样保留（含空对象），只改呈现字段因此不会被当成连接变化；body 带 `command`、`env` 或不同的 `transport` 返回 400 `mcp_invalid`。程序化凭据改 url 且未在同一请求里重新提交既有 Header 值时返回 400（镜像网络搜索的地址规则；回传读视图里的 origin 形式不算改 url，见「MCP servers 页」的脱敏规则）。`tool_policies`/`default_tool_policy` 省略保留、`null` 删除；无变化时不写文件。未知 alias 404 `not_found`；响应同 POST |
| `POST /mcp-servers/:alias/description-draft` | 用工具模型为一个 Server 起草 `description`：输入是该 Server 当前 `tools` 选择下发现到的 Tool 名与描述（加上 initialize 返回的 `instructions`），作为不可信 JSON 交给模型；响应 `{ alias, description, tool_model: { provider, model } }`，**不写文件**、不需要 `If-Match`，保存仍走 `PUT`。一次计费调用（spec `access: 'paid'`、`confirm: 'paid'`，没有付费权限的密钥 403），以 `role: 'tool'` 记入 `model_calls`。数据量按工具模型的上下文窗口收缩（最多 24,000 字符，Tool 多时先缩短描述、再只给前若干个）；发给模型的数据与返回的草稿都经 `SecretStore.redact`，错误只回 message、不带 stack；请求断开即中止调用。未知 alias 404 `not_found`；文件里的该 Server 与运行中的不一致（改了还没应用）时 409 `mcp_server_not_applied`；Server 不是 `ready` 或没发现任何被选中的 Tool 时 409 `mcp_server_not_ready`；没有工具模型或回复不可用时 502 `tool_model_unavailable` |
| `DELETE /mcp-servers/:alias` | 删除任一 transport 的 Server；仍有 Chat 显式绑定该 alias 时返回 409 `mcp_server_in_use`（message 列出 Chat id），操作者先解绑。破坏性端点（`confirm: 'destructive'`），`If-Match` 规则同其它配置写端点；响应是刷新后的视图和 `apply` |
| `PUT /chats/:id/mcp` | 设置单个 Chat 的 MCP 绑定，body `{ mode: 'inherit' }`（删除 `mcp` 字段，回到继承全部）、`{ mode: 'none' }`（写 `[]`）或 `{ mode: 'explicit', bindings: [{ server, tools?, tool_policies? }] }`（绑定即 `ChatMcpBindingSchema`）。未知 alias、tools 超出 Server 显式列表、未选 Tool 的策略等在写入前按整份文件的语义校验失败返回 400 `mcp_invalid`；未配置的 Chat 404 `chat_not_found`；重复保存相同值不写文件。热应用，响应是完整 Chats 视图与 `apply`；Chats 页行菜单「会话设置」里的「编辑 MCP 服务器」即此端点 |
| `PUT /image/config` | 图片功能启停与模型/凭据配置，`If-Match` revision 规则同其它配置写端点。`enabled: true` 时 body 必须带 `credentials`（凭据名 → `SecretInput`：新明文按凭据名写入 keychain，重名条目若被别处共用会新建条目并改指向；省略该名字保留已存 SecretRef）与 `models` 数组。重复模型 ID 或缺失凭据引用在写入前拒绝（结构按 image 段 schema 校验，不合法返回 400 `invalid_body`）；`enabled: false` 删除整个 `image` 段，keychain 条目不自动回收。写入经 reloader 原子应用，无需重启；响应 `{ enabled, apply }` |
| `PUT /telegram` | 只接受 body `{ token: SecretInput \| null }`（新明文自动命名为 `telegram`，或 `{ entry }` 选用已有条目；面板会话可选条目，外部凭据提交 `{ entry }` 返回 403），其它字段返回 400 `invalid_body`。写入 keychain，`config.jsonc` 只保留 `{jar}` 引用；`null` 删除 `telegram.token`（keychain 条目不自动回收）；已经是 `null` 时幂等成功，不重写文件。`telegram` 段缺失时按 `TELEGRAM_DEFAULTS` 建段（`process_bot_messages: false`、`bucket_window_seconds: 15`、`chats: []`）。只改 token，不碰 Chats 或其它 `telegram.*` 字段，也不提供删除整段的写法。`If-Match` revision 规则同其它配置写端点：缺失 400 `revision_required`，过期 409 `config_conflict`；成功响应 `{ revision, status, telegram_section_present, token_configured, apply }`。明文在写入前注册进 `SecretStore`，响应、revision 冲突与 `config_invalid` 错误、reload 日志都不出现明文 |
| `PUT /telegram/bucket-timing` | Telegram 页「消息批次」的保存端点。body 只接受 `bucket_window_seconds`、`bucket_max_seconds`、`bucket_bump_seconds` 中至少一项，其它字段或空 body 返回 400 `invalid_body`；值必须是 0–300 的整数，后两项可传 `null` 删除该字段，窗口不能删除，违反时 400 `invalid_bucket_timing`。与文件现值相同、或可选字段写成其缺省含义（`null`、bump 为 `0`）的项跳过；全部跳过时不写文件、revision 不变，`apply` 为空。跨字段规则（`max >= window`、非零 `agent.context.idle_grace_seconds` 不小于 max）按整份文件校验，失败 422 `config_invalid` 且文件不变。`telegram` 段缺失时按 `TELEGRAM_DEFAULTS` 建段。三项是热字段：成功即发布，`apply.applied` 列出变化的路径，下一个新开的 Bucket 使用新节拍，正在收集的 Bucket 不受影响。`If-Match` 规则同其它配置写端点；成功响应同 `GET /telegram` 再加 `apply` |
| `PUT /telegram/bot-messages` | Telegram 页「其他机器人」开关的保存端点（`src/ingress/admin/host-connection.ts`）。body 只接受 `{ process_bot_messages: boolean }`，多带字段、缺字段或非布尔值返回 400 `invalid_body`。与文件解析后的值相同（含整段缺失时的默认 `false`）时不写文件、revision 不变、`apply` 为空、不中止任何运行；否则写入并热应用：`apply.applied` 为 `['telegram.process_bot_messages']`，下一条他 Bot 消息即按新值处理，发布钩子中止全部 running 的 Telegram Invocation（原因 `process_bot_messages_changed`，Discord 与 Playground 不受影响），见 [configuration.md](configuration.md#运行时配置热更新)。面板在开关所在面板上直接写明「修改后会中止正在进行的运行」，不另弹确认（与网络搜索开关、群聊记忆开关同一约定）。`telegram` 段缺失时按 `TELEGRAM_DEFAULTS` 建段。`If-Match` 规则同其它配置写端点；成功响应同 `GET /telegram` 再加 `apply` |
| `PUT /discord` | 与 `PUT /telegram` 同一个处理器（`src/ingress/admin/host-connection.ts`），只改 `discord` 段的 `token`：body `{ token: SecretInput \| null }`，新明文自动命名为 `discord`，或 `{ entry }` 选用已有条目（面板会话可选条目，外部凭据 403）；明文先校验格式（非空、无空白与控制字符、不超过 4096 字符）再写入 keychain，`config.jsonc` 只保留 `{jar}` 引用；`null` 清除 `discord.token`，已经没有时幂等成功。`discord` 段缺失时按 `DISCORD_DEFAULTS` 建段。token 是热字段：保存即把解析后的值交给连接管理器，响应不等连接结果（连接失败是连接状态，不是应用失败）；清除令连接转为 `disabled` 且不产生警告。没有重连端点：连接当前是 `config_error`（`intent_missing`、`gateway_refused`、`unauthorized` 等，管理器从不自己重试这些状态）时，显式保存 token（含选用已在用的同一条目、重填同一明文）就是重试，即使解析后的 token 没变也会把 token 源再交给连接管理器一次（`writeSecretsAndApply` 的 `reconnect` 选项，一次性、只在这次写入的锁内有效，响应的 `apply.applied` 含 `discord.token`）；连接是 `connected`、`network_error` 或 `disabled` 时，未变的 token 仍什么都不做。`PUT /telegram` 同一规则。面板用同一个组件渲染两个宿主的 token 卡片（`apps/admin-next/src/components/telegram/token-panel.tsx`）：连接为 `config_error` 时选用已在用的条目即可保存（就是这次重试），否则这个选择视为未改动、保存不可用；写入成功后草稿按响应里的来源重置，清除确认用打开对话框时的 revision，两个 mutation 都 `gcTime: 0`（请求变量里有明文）。`If-Match` 规则同其它配置写端点；缺 reloader 时所有 Discord 路由返回 503 `config_reload_unavailable`。成功响应 `{ revision, status, discord_section_present, token_configured, token_source?, bucket_timing, apply }`，`token_source` 只对面板会话返回 |
| `PUT /discord/bucket-timing` | 与 `PUT /telegram/bucket-timing` 同一个处理器，字段与规则相同，作用于 `discord.bucket_*`（错误信息里的字段名带 `discord.` 前缀）；两个宿主的节拍互不影响，成功响应同 `GET /discord` 再加 `apply` |
| `PUT /discord/bot-messages` | 与 `PUT /telegram/bot-messages` 同一个处理器，规则相同，作用于 `discord.process_bot_messages`（其他 Bot 与 webhook 的消息）；变化只中止 Discord 的 running Invocation，`discord` 段缺失时按 `DISCORD_DEFAULTS` 建段；成功响应同 `GET /discord` 再加 `apply` |
| `PUT /decision-gate` | 入场闸门全局段 `telegram.decision_gate` 的逐字段补丁：省略的字段保留，`null` 从文件删除该字段（回到默认），body 至少一个字段，未知字段返回 400 `invalid_body`；每个值按配置 schema 校验（`enabled` 布尔、`mode` 为 `shadow`/`enforce`、`threshold` 0–1、`history_messages` 0–50、`pending_messages` 1–50、`timeout_ms` 500–10000），`instructions` 是自由文本。`api_key` 是共享 `SecretInput`（新明文自动命名为 `decision-gate`，重名加后缀；服务端在写入前先登记明文用于脱敏），`null` 删除引用。跨字段规则与配置加载一致：`enabled: true`（全局或任一 Chat 覆盖）时必须有 `api_key`，`base_url` 必须是 HTTPS、不带凭据、不带 `?`/`#`，违反返回 400 `decision_gate_invalid` 且文件不变。对程序化凭据，「保留密钥」与「改生效 `base_url`」同时出现返回 400 `decision_gate_invalid`（生效值比较：把缺省值显式写出来不算改动），且不能提交 `{ entry }`（403 `entry_not_allowed`）；面板会话不受这两条限制。当前条目只被这一处引用时，新明文原地轮换（`config.jsonc` 不变），被别处共用时新建条目并改指向。`If-Match` 规则同其它配置写端点；无变化的写入不重写文件、`apply` 为空；成功响应是刷新后的 `GET /decision-gate` 视图加 `apply` |
| `PUT /chats/:id/decision-gate` | 该 Chat 的闸门覆盖，只接受 `enabled`、`mode`、`threshold`、`history_messages`、`pending_messages`、`instructions` 六个字段（`model`/`base_url`/`api_key`/`timeout_ms` 返回 400 `invalid_body`），同样是逐字段补丁，`null` 删除；字段全部删空时整个 `decision_gate` 对象一并移除（回到逐字段继承全局段）。正数 Chat ID（私聊）返回 400 `invalid_body`，文件中没有的 Chat 返回 404 `chat_not_found`。Chat 把 `enabled` 设为 `true` 而全局段没有 `api_key` 时返回 400 `decision_gate_invalid`（否则闸门会对每一批静默失效）。热应用，请求与响应契约同 `PUT /chats/:id/participation`（If-Match、完整 Chats 视图 + `apply`） |
| `POST /restart` | 界面上的 “Restart now”。部署方未声明 `PLASTICWAN_SUPERVISED=1` 时返回 409 `restart_unsupported`；磁盘配置权限或内容校验失败时返回 422 `config_invalid` 且不退出；成功返回 202 `{ status: 'restarting' }`，随后走优雅关闭并以退出码 75（`EX_TEMPFAIL`）退出，由外部监督重新拉起 |
| `GET /keychain` | Keychain 管理页的主读端点：`entries[]`（`name`、`created_at`）与 `usage`（`file`——磁盘原始 JSONC 里条目名 → 引用路径；`active`——运行中配置引用的名字；`external`——只读的 env/command 引用列表：`path`、`kind`、`env` 时的变量名，`command` 的 argv 不返回）。使用处计算基于原始 JSONC 文件（被忽略段里的引用也算数）与运行中的 active 配置；文件无法解析时 `usage.file` 为 `null`，purge 与 DELETE 随之拒绝。响应永不包含值、值的片段或摘要 |
| `POST /keychain` | 新建条目 `{ name, value }`；名字必须匹配 `^[A-Za-z0-9_-]{1,64}$`，重名返回 409 `keychain_exists` |
| `PUT /keychain/:name` | 轮换：`{ value }` 替换原条目的值并保留 `created_at`，然后触发一次应用（配置文件不动，值摘要变化驱动 Provider 连接重建，被 MCP Server 使用的条目经热 MCP 路径重连），响应带 `apply`；条目不存在 404 |
| `DELETE /keychain/:name` | 删除单个条目；仍被磁盘文件或运行中配置引用时返回 409 `keychain_in_use`；文件无法解析时返回 409 `keychain_unparsable` |
| `POST /keychain/purge` | 清理孤儿：body `{ names }` 是管理员确认过的名单，服务端重新计算，只删除其中此刻仍是孤儿的条目，响应 `{ deleted, skipped }` |
| （keychain 全组） | 仅面板会话可用：不登记 `@surowan/admin-surface`，API key 与已配对客户端一律 403，也不生成 CLI 命令或 MCP 工具。写方法照常校验 `Origin` |
| `POST /config/apply` | 重新读取 `config.jsonc` 并把热更新白名单字段应用到运行中的进程。成功返回 200 `{ status: 'applied', applied, restart_required, outside_serve, generation, active_hash, file_hash }`；失败返回 422 `{ error, message }`，此时 active 配置不变，错误记录在 `GET /config/status` 的 `last_error` |
| `DELETE /alarms/:id` | 只取消 Alarm 投影为 `pending` 的项目：waiting 任务变为 cancelled；completed+pending receipt 则只 suppress 投递、保留完成结果。`firing`（claimed）与其它终态返回 409 `alarm_not_pending`，不存在返回 404 `not_found`。取消记录当前面板管理员与 `admin_cancelled` 原因并唤醒 Scheduler |
| `POST /recurring-alarms` / `PUT` / `DELETE /recurring-alarms/:id` / `POST /recurring-alarms/:id/run` | 循环闹钟的增改删与「立即执行一次」，见「Recurring alarms 页端点」。新建、编辑与立即执行要求程序化凭据（API key 或已配对客户端）同时持有 `write` 与 `execute_paid_operations`（保存后会在无人值守时绕过每日预算调用模型），删除只要 `write`；`PUT` 的 `If-Match` 是**循环闹钟自己的 `revision`**，过期返回 409 `revision_conflict`。`POST /recurring-alarms/preview` 虽是 `POST` 但只读（`read`），不写库 |
| `POST /invocations/:id/replay` | 用当前配置重放一次已结束的 Invocation；body 只接受 `global_prompt` / `group_prompt` 两个可替换层（每层 65536 字符上限，global 不能清空）、切片边界 `before_send_id`（正整数十进制字符串，指向本 Invocation 的成功 `telegram_sends`；body 上限 1 MiB）与可选临时模型选择 `provider` / `model` / `thinking_level`（`provider` 与 `model` 必须成对；`thinking_level` 取 `off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max` 之一，可单独给出），不接受 `system_prompt` 覆盖，见「Invocation 重放」。仅持有 `execute_paid_operations` 的程序化凭据（API key 或已配对客户端）可调用（Session 请求返回 405） |
| `PUT /prompts/global` / `PUT /prompts/group?chat=` | 编辑全局人格 / 按群指令：写 Prompt 文件（提交的原文，HTML 注释保留；原子临时文件 + rename，`0600`）、记录一个版本，再经既有热应用发布给**下一次**开始的 Invocation。`If-Match` 是 Prompt 文件内容（含注释）的 SHA-256，**不是** `config.jsonc` revision——config revision 按设计不含 Prompt 文件：缺失返回 400 `revision_required`，文件被并发修改返回 409 `prompt_conflict`。全局在未配置 `agent.system_prompt_file` 时写 `prompts/agent.md`，群级在 Chat 尚无 `instructions_file` 时写 `prompts/chat-<id>.md`，都经配置写入器补上对应字段，目标路径已有未被引用的文件返回 409 `prompt_file_exists`。面板 Session 或带 `write` 权限的程序化凭据（API key 或已配对客户端），见「Prompts 页端点」 |
| `POST /prompts/versions/:id/restore` | 把该版本内容写回为新版本（`source: 'rollback'`，默认 note `Restored from version N`，历史不删除），`If-Match` 与并发规则同 Prompt 写端点 |
| `POST /prompts/cancel-running` | 只取消仍按旧 Prompt 运行的 Invocation：过期它们已 attach 未注入的 Bucket（`error_code = admin_cancel`）并 abort 运行；正在收集与已排队的 Bucket 不受影响（它们是未来的 Invocation，以新 Prompt 开始）；已发出的消息不撤回。body `{ scope: 'global' }` 或 `{ scope: 'group', chat_id }`（十进制字符串） |
| `POST` / `PUT` / `DELETE /dictionary[/:id]` | 辞典词条的增改删。`POST` body 是 draft `{ term, definition, aliases, scope, host_kind?: "telegram"|"discord"|null, chat_id: null\|"<telegram id>", enabled }`；`PUT` / `DELETE` 的 `If-Match` 是**词条自己的 `revision`**（不是配置 revision），过期或不存在返回 409 `dictionary_conflict`。`scope: 'group'` 必须给出 `chat_id`，`host_kind` 缺省为 `telegram` 且 `chat_id` 必须是该宿主的 Chat ID（Discord 为 Snowflake 字符串）；`'global'` 的 `chat_id` 与 `host_kind` 都必须为 `null`/缺省。同名/同别名不阻止写入，冲突由读端点报告。面板 Session 或带 `write` 权限的程序化凭据（API key 或已配对客户端），辞典语义见 [dictionary.md](dictionary.md) |
| `PUT /dictionary/settings?chat=&host=` | 设置自动注入模式。不带 `chat` 写全局 `dictionary.injection_mode`（body 不允许 `null`）；带 `chat` 写该 Chat 在所属宿主段（`host` 缺省 `telegram`）里的 `chats[].dictionary_injection_mode`（Telegram 为 `telegram.chats[]`，Discord 为 `discord.chats[]`），`null` 删除覆盖回到全局。`If-Match` 是 `config.jsonc` revision，规则同其它配置写端点；未配置的 `chat` 返回 404 `chat_unconfigured` |
| `POST /dictionary/import/preview` / `POST /dictionary/import` | 批量导入两段式：preview 只解析并报告规范化 draft 与冲突（不写库），import 在**一个事务**里批量创建新词条，不按名称覆盖。`scope`/`host_kind`/`chat_id` 来自请求而非文件内容 |
| `POST /dictionary/merge/preview` / `POST /dictionary/merge` | 融合两段式：preview 调 Tool Model 生成建议（不写库，Tool Model 不可用返回 502 `tool_model_unavailable`）；merge 在一个事务里创建合并词条并按 `delete_sources` 删除来源，每个来源的 `revision` 必须仍匹配，否则整体回滚并返回 409 `dictionary_conflict` |
| `PUT /tool-model` | 设置系统级辅助模型 `tool_model`（辞典融合等）。body 是 `{ provider, model, thinking_level }` 或 `{ inherit: true }`（删除该段，回到继承全局 Agent 设置）。写入前用注册表校验模型存在、支持 text 且接受该 thinking 级别；`If-Match` 规则同其它配置写端点。模型调用失败或未配置不影响辞典的其它功能 |
| `/playground/...` | Playground 虚拟房间的全部端点（建房、身份、消息、Hold/Release、重试、图片上传与读取、能力开关、房间审计）。面板 Session 或按模式授权的程序化凭据（API key 或已配对客户端；读端点 `read`、写端点 `write`、Release/Retry 需 `write+paid`），不用 `If-Match` 而用房间自己的 `revision`/请求 key，见「Playground 页端点」。房间的 Invocation 同时出现在宿主中立的全局 `/invocations[/:id]` 审计里（Session 与程序化凭据都可读），这不是进入房间的入口 |
| `POST /mouthpiece/drafts` | 嘴替草稿：用全局 agent 模型与全局人格把主人的意思写成一条 Bot 口吻的话，只返回草稿。不写业务数据但计费（spec `access: 'paid'`、`confirm: 'paid'`），不带 `If-Match`，见「Mouthpiece 页端点」 |

`GET /decision-gate` 是入场闸门设置页的读端点（面板 Session，或带 `read` 权限的程序化凭据：API key 或已配对客户端），读磁盘上的 `config.jsonc` 并返回 `{ revision, saved, active, key_configured, key_source? }`：`saved` 是文件值、`active` 是运行中配置值，两边都是 `{ enabled, mode, threshold, history_messages, pending_messages, instructions, model, base_url, timeout_ms }`，缺省字段回报 `resolveDecisionGate` 实际使用的默认值（`enabled: false`、`mode: "shadow"`、`threshold: 0.57`、两条条数 `10`、`model: "typesafe/jev-1.14"`、`base_url: "https://openrouter.ai/api/alpha"`、`timeout_ms: 3000`），预设提问文本取 `DECISION_GATE_DEFAULT_INSTRUCTIONS`。`key_configured` 只表示文件里的全局段是否写了 `api_key`（永远是布尔值）；`key_source`（`{ kind: "entry", name }` / `{ kind: "env", env }` / `{ kind: "command" }` / `null`）只返回给面板 Session，程序化凭据没有这个字段。任何响应都不包含密钥值。`GET /decision-gate/decisions` 是决策行的只读列表（Session 或 `read` key），见下面的列表说明。

列表参数：`limit`、`offset`、`as_of`（见「列表快照分页」）、`state`、`chat`、`set`、`search`；Invocation 列表另支持 `at` / `from` / `to`。

列表过滤同样只在少数端点上有效：`/decision-gate/decisions` 按 `chat`（Telegram Chat ID，仍要求 `host_kind = telegram`），按 `id` 倒序并以 `id` 为快照锚点，`limit` 1–100（默认 25）、`offset`、`as_of` 规则同其它列表；其它查询参数被忽略。每行是 `{ id, bucket_id, conversation_id, chat: { host_kind, telegram_chat_id, room_id, type, title, username, message_thread_id }, mode, model, state, outcome, applied, probability, threshold, history_count, pending_count, input_tokens, cost, duration_ms, error_code, error_detail, created_at, finished_at }`，id 与所有行 id 都是字符串。`/alarms` 按 `state`(`pending`/`firing`/`fired`/`cancelled`)/`chat`/`target`，`/memories` 按 `chat`/`state`(`active`/`expired`/`short`/`long`)，`/group-memories` 按 `chat`/`day`/`search`，`/stickers` 按 `set`/`state`/`search`，`/contexts` 只按 `chat`。Memories 列表按 `created_at, id` 倒序（`id` 是随机的 `mem_<32hex>`，不承担时间排序）。Alarm 列表把 `pending` 按 `scheduled_at, id` 升序置顶，非 pending 历史按最近状态时间/id 倒序。分页方式见「列表快照分页」。

### 宿主与 `?host=`

同一个库里存着多个宿主的 Chat（`telegram`、`discord`，以及 Playground 房间）。API 对宿主的约定：

- `?host=` 取 `HOST_KINDS` 之一，非法值返回 400 `invalid_host`。`?chat=` 永远是**该宿主自己的原生 Chat ID**，宿主由同一个请求里的 `?host=` 指定，缺省 `telegram`，所以 Discord 出现之前写的客户端不受影响。Telegram 的读法保持各端点原来的整数语法与错误文案（例如列表过滤器接受任意有符号 64 位整数，辞典的 `chat` 仍是 `chat must be a Telegram chat ID`）；只有别的宿主的 ID 才按其自己的格式读（Discord 是 17–20 位 Snowflake）。两个宿主上数值相同的 ID 是两个不同的 Chat，任何列表都不会把它们混在一起。
- **所有 ID 在 HTTP 与 JSON 里都是字符串**，Snowflake 绝不经过 `Number()`。
- 只有 Telegram 一种宿主的旧列表缺省仍只列 Telegram：`/contexts`、`/messages`、`/memories`、`/memories/chats`、`/chats`。`?host=discord` 列 Discord，`?host=playground` 返回 400 `invalid_host`（房间没有自己的 Chat ID）。本来就跨宿主的列表缺省列全部宿主：`/invocations`、`/group-memories`（及 `progress`、`runs`）、`/alarms`、`/recurring-alarms`，`?host=` 把它们收窄到一个宿主；`/invocations?host=playground&chat=…` 没有可匹配的 Chat，返回空列表而不是错误。`/dictionary*` 的 group 范围用 `host`（缺省 `telegram`）加 `chat` 指定，带 `host` 而没有 `chat` 返回 400 `invalid_chat`。
- 凡是带群聊标题的返回都带 `host_kind`，前端据此渲染 `[Telegram]` / `[Discord]` / `[Playground]` 前缀。
- **冻结字段**：`telegram_chat_id`、`telegram_message_id`、`room_seq`、`telegram_sends[]` 以及 `telegram_id`/`telegram_type` 保持原名，只在 Telegram 行填 Telegram 的值，其它宿主的行为 `null`（`room_seq` 与 `room_id` 只属于 Playground，Discord 行永不填）。其它宿主用宿主中立的字段表达：`host_kind`、字符串 `host_chat_id`、`message_no`（Chat 内连续序号；Telegram 行上与 `telegram_message_id` 相同）、`discord_message_id`（序号背后的 Snowflake，只在 Discord 行出现）、`host_sender_id` / `host_sender_type`。Invocation 的 `chat`、`matched_messages[]` 与 `telegram_sends[]` 里 Telegram 与 Playground 的字节保持原样，Discord 行才多出 `host_chat_id` / `host_kind` / `message_no` / `discord_message_id`。
- 单宿主语义的页面仍只服务 Telegram：Prompts 页的群级 Prompt 版本历史（`prompt_versions` 按 Chat ID 记录，没有宿主列）、入场闸门（Decisions）、主动回复与 Telegram 管理员列表；对 Discord Chat 调这些端点返回 `invalid_host`（Chats 页的 `decision-gate` / `proactive-reply` 子路由）或根本不认领。

### 列表快照分页

凡经 `src/ingress/admin/audit/shared.ts` 的 `idSnapshot`/`timeSnapshot` 取快照的列表（如 Invocations、Memories）都共用一种分页契约；Warnings 用同一组窗口与 `as_of` 解析（`parseWindow`/`parseAsOfId`），快照由 `WarningService` 按同一契约自取：请求 `limit`（1–100，默认 25）、`offset`（规范非负十进制，< 1000000000，默认 0）与可选 `as_of`，响应 `{ items, total, limit, offset, as_of, new_count }`（Warnings 另带 `generated_at`/`standing`/`unread_count`）。

- 不带 `as_of` 就新开一个快照：服务端取锚点列的当前最大值作为 `as_of` 返回；带上它的请求只看「锚点 ≤ as_of」的行，所以快照打开后新插入的行既不出现在任何一页、也不计入 `total`，翻页不会因新行而重复或漏行。`new_count` 是同样过滤条件下锚点 > as_of 的行数；`total` 与 `new_count` 由一次 `count(*) FILTER` 聚合算出。
- 锚点：`idSnapshot` 用自增整数主键（如 invocations、alarms 的 `long_tasks.id`；Warnings 同样用 id），空表为 `"0"`；`timeSnapshot` 用 ISO 时间（如 memories 的 `created_at`、contexts 的 `last_active_at`），空表为 `1970-01-01T00:00:00.000Z`。`as_of` 对客户端是不透明串，原样回传；格式不对返回 400 `invalid_as_of`，`offset` 不合法返回 `invalid_offset`。
- 快照只挡插入：行内容（状态、token、已读）、删除、以及状态变化导致的过滤命中变化都是实时的，后面的行会补位；Alarm 从 pending 变为已触发会立即移到历史段。时间锚点下，与快照同一毫秒写入的行会落进快照，可以忽略。
- Invocation 列表的自动刷新由 SSE 变更流（上文 `GET /api/live/invocations`）驱动（`useLiveRefresh` + `useCoalescedRefetch`）：事件到得比请求快时不会取消在途请求，而是等它落地后再补一次（否则每次都被下一次事件打断，数据永远落不了地）。换快照是**渲染期决定**的：`useSnapshotPages` 在本快照报出 `new_count > 0`、读者在第 1 页时直接开新快照，并把当前页 1 的行当作该次请求的 placeholder——所以第 1 页到达不会闪骨架屏，也不会因为回调里捕获的旧位置把读者甩回第 1 页；第 2 页及以后只刷新当前行、到达仍计进提示条，但「这一快照有新行」被记住，读者回到第 1 页时立即换快照并把新行放在顶部，不必再等下一个事件。「自动刷新」开关关掉后该列表没有任何自动刷新（不启用 `refetchInterval`、也没有流），只有工具栏刷新与提示条照旧；偏好存在浏览器 `localStorage`（`surowan-admin-ui`），存档里没有该键时读作开着。标签切到后台会关闭流（浏览器每个源只允许约 6 条 HTTP/1.1 连接），回到前台重连并重取一次；流断开时先按 5 秒轮询查询、再按退避重连。两条由实时通道接管的查询（列表的 `invocationsQuery` 与详情的 `invocationQuery`）都关掉 `refetchOnReconnect`：联网恢复由流自己负责，否则「关掉自动刷新」会在断网恢复时自己刷一次。详情页的实时刷新见「前端」小节。
- 前端 `useSnapshotPages`（`apps/admin-next/src/components/business/snapshot-list.tsx`）：打开页面、改过滤条件或点提示条都会开新快照并回到第 1 页；翻页、工具栏刷新与 15 秒轮询都带同一个 `as_of`，只刷新当前页内容和 `new_count`。`new_count > 0` 时列表上方出现 info 提示条（「打开列表后新增了 N 条记录 / 显示新记录」），点击才换新快照。Query key 用快照编号而不是 `as_of`，pin 住 token 不会多发一次请求；同一快照内翻页保留上一页占位，换过滤条件或换快照则显示加载态，不把旧条件下的行冒充新结果。

输入校验在 `src/ingress/admin/audit/shared.ts`：`state`/`set` 必须匹配 `^[A-Za-z0-9._-]{1,64}$`，`chat` 必须是整数，`offset`/`as_of` 见上，`search` 最长 100 字符且 `LIKE` 通配符经过转义。非法输入返回 400 与稳定错误码（`invalid_limit`、`invalid_offset`、`invalid_as_of`、`invalid_state`…）。所有查询使用绑定参数。

SQLite `bigint` ID 在 JSON 中字符串化，Token/计数等小整数转 `number`。Alarm 列表是 `plugin_id = "alarm"` 对 `long_tasks`/`task_receipts` 的兼容投影：waiting 或 completed+pending 为 `pending`，claimed 为 `firing`，handled 为 `fired`，取消任务或 suppressed 投递为 `cancelled`。列表项把 `message_thread_id`、目标 User ID、conversation ID 与关联 Invocation ID 全部字符串化，展开详情展示完整 summary、原始 UTC 计划时间、conversation ID、Telegram Chat ID、thread ID、目标 User ID、创建/触发/取消时间、取消者、取消原因、Invocation 结果、`admin_cancelled` 标记与 `updated_at`。

## Warnings 页端点

`GET /api/warnings?limit=&offset=&as_of=&unread=1|true|0|false` 返回 `{ generated_at, standing, items, total, limit, offset, as_of, new_count, unread_count }`（面板 Session，或带 `read` 权限的程序化凭据：API key 或已配对客户端）；除这四个参数外的任何查询参数（包括 `cursor`）返回 400 `invalid_query`：

- `standing` 是**按当前 active 配置与连接状态即时推导**的常态警告，不落库、没有 `id`，因此不能被标为已读；条件解除后下一次读取就消失，不保留开启/解除历史。包括 `developer_payload_recording`（`developer.record_model_payloads` 开启）、`agent_model_missing`（全局 agent 的 `provider`/`model`/`thinking_level` 未齐全）、`vision_model_missing`（`vision.provider`/`model` 未齐全）、`telegram_network_error`（连接状态 `network_error`）与 `telegram_config_error`（连接状态 `config_error`，`variables.reason` 为 `unauthorized`/`conflict`/`token_unreadable`）、`discord_network_error` 与 `discord_config_error`（同一规则读 Discord 的连接状态，`variables.reason` 为 `unauthorized`/`token_unreadable`/`intent_missing`（Message Content intent 未开启，关闭码 4014）/`gateway_refused`（Gateway 因分片、API 版本或 intent 位图拒绝会话，关闭码 4010–4013），没有 `conflict`）、`discord_send_max_text_length`（Discord 已配置，且 `agent.send_max_text_length` **显式**设置并大于 Discord 的 2000 上限；`variables` 是 `{ configured, limit }`，未设置时不告警）、`mcp_required_deprecated`（active 配置的 `mcp.servers[]` 仍写着已废弃的 `required` 字段，`variables.aliases` 列出相关 alias）、`config_fields_deprecated`（active 配置仍写着已废弃的文件字段，`variables.fields` 列出字段路径；字段清单由 `RawConfig.deprecated_fields` 携带，机制见 [configuration.md](configuration.md#运行时配置热更新)）、`mcp_server_unavailable`（active 配置中状态为 `degraded`，或失败后正在重连的 `starting`（`retrying`）MCP Server，`variables.servers` 列出 `{alias, error_code, next_reconnect_at}`；只有首次启动的 `starting` 不告警，alias 离开配置后即使 `mcp_server_state` 还有旧行也不再列出）与 `mcp_description_missing`（active 配置中 `exposure: "progressive"` 却没有 `description` 的 Server，`variables.aliases` 列出它们；卡片链到 MCP servers 页）。Telegram 或 Discord 停用（`disabled`，包括面板清除 token）不产生警告；MCP 与各宿主的连接态都只在内存中，进程重启后重新推导。
- `items` 是 `warnings` 表中的事件警告，`read_at IS NULL` 为未读；`unread=1` 只返回未读，按 `id` 倒序并按「列表快照分页」以 `id` 为快照锚点；同一未读 code 重复记录时原地更新那一行，不算新行。`unread_count` 只数未读事件警告，不含常态警告。
- 每条警告返回 `kind`、`code`、`category`、`severity`、`variables`（从 `variables_json` 解析出的对象），事件行另有 `id`、`created_at`、`updated_at`、`read_at`。前端按 `code` 选模板；未知 code 显示通用模板与原始变量。变量只作文本插值，禁止 HTML/代码执行。
- `POST /api/warnings/:id/read` 幂等设置 `read_at`，不存在返回 404 `warning_not_found`；不存在的写方法返回 405。
- `DELETE /api/warnings` 删除全部事件警告（已读与未读都删），返回 `{ cleared }`；常态警告不受影响。
- 看板在前台每 10 秒刷新、其余列表页随快照每 15 秒轮询（Invocation 列表例外：它跟随上文两条 SSE 变更流，关掉「自动刷新」时完全不自动刷新），浏览器标签从后台恢复时额外刷新一次；看板固定先展示常态警告，再展示未读事件总数与最近 5 条未读事件，事件标为已读后从看板消失。

## Memories 页端点

Memories 页管理 Chat 级 Memo Pad，不是按 Conversation 隔离的短期记忆。读端点允许 `read`，写端点需要 `write`；程序化凭据（API key 或已配对客户端）的权限模式决定可执行的操作。

`GET /api/memories?chat=<telegram_chat_id>&state=&limit=&offset=&as_of=` 返回快照分页结构，按 `created_at, id` 倒序、以 `created_at` 为快照锚点（`id` 是随机的 `mem_<32hex>`，不承担时间排序）。面板里管理员自己新建的 memo 不进提示条：创建成功后页面直接换新快照并回到第 1 页：

- `chat` 是十进制 Telegram Chat ID（不是内部 `chats.id`），`state` 取 `active`（永久或尚未过期）、`expired`（已到期）、`short`（短期且未到期）或 `long`（永久）；其它值 400 `invalid_state`。`limit`/`offset`/`as_of` 见「列表快照分页」。
- 每项：`id`、`chat: { telegram_chat_id, type, title }`、`summary`、`detail`、`created_at`、`expires_at`（永久为 `null`）、`updated_at`、`ttl_seconds`（永久为 `null`，否则按 `created_at → expires_at` 计算）、`remaining_seconds`（永久为 `null`，已过期为 0 或负数）、`expired`、`short_term`。这里没有 `long_ttl` 警告标记。
- `GET /api/memories/chats` 返回 `{ items: [{ telegram_chat_id, type, title, username }] }`，只列 `host_kind = 'telegram'` 的已入库 Chat，供筛选下拉使用；该路径只读，其它方法返回 405。
- `POST` / `PUT` / `DELETE` 的 body 与语义见 [API](#api) 的写端点表；`PUT` 与 `DELETE` 在 detail 变化后清理不再被同 Chat 任何 detail 引用的 Blob。
- 编辑表单保留打开时的 TTL：未改变显示天数时不发送 `ttl_seconds`，因此只改 summary/detail 不会延长期限、把小时级 TTL 舍入成整天或复活过期条目。明确清空原有期限才发送 `null`；修改为其它天数则从保存时刻重新计期。

`GET /api/memories/blobs/:id/content` 返回一个 Blob 存储的图片字节：

- `:id` 必须是 `blb_<32hex>`，否则 400 `invalid_id`；行不存在或文件缺失返回 404（不回退到任意路径）。
- 响应头带 Blob 的 `content-type`、`content-length`、`cache-control: private, no-store` 与 `content-disposition: inline`，沿用统一安全头（含 `nosniff`）。
- 面板 Session 或带 `read` 权限的程序化凭据（API key 或已配对客户端）可以读取；未认证请求拿不到字节，浏览器直接引用该同源路径，前端不接触本地文件路径。

详情渲染规则：detail 是 Markdown，`![alt](pwblob://blb_<32hex>)` 转成 `<img src="/api/memories/blobs/<id>/content">`，其余残留的 `pwblob://<id>` 转成指向同一内容端点的链接；整体以 React 节点渲染，禁止 `dangerouslySetInnerHTML`，因此 detail 里的 HTML/脚本不会被浏览器执行。列表只展示 summary，点击后才拉取并用详情弹窗展示 detail。

## Group memory 页

`/group-memories` 展示 sleeping worker 生成的事件摘要，与 Memo Pad 分开。列表按 `day DESC, first_message_id DESC, id DESC` 排序（Telegram message id 按 Chat 各自编号，不同 Chat 可能同日同起点，`id` 打破平局）；sleeping 可能稍后写入更早一天的事件，所以快照锚点是 `created_at` 而不是排序键；可按 Chat（`chat` 配 `host`，缺省 `telegram`）、`host`、日期与 summary 搜索。每行的 `chat` 带 `host_kind`、冻结字段 `telegram_chat_id`（非 Telegram Chat 为 `null`）与字符串 `host_chat_id`；每行显示闭区间 message-id（Discord 是该频道自己的连续序号）；`View source` 调用 `GET /api/group-memories/:id/messages` 回放仍保留的原始消息（响应文本按 20000 字符截断）。`Edit` 只改 summary；`Delete` 删除事件行但不回退 lane 游标，因此不会被 worker 重新生成。页面顶部的「整理进度」卡片读 `GET /api/group-memories/progress`：每个有 lane 的 Chat 一行（开关关闭的 Chat 没有 lane，不出现），给出各 lane 的游标与对应消息时间、待整理条数（可见消息计数）、backfill 终点、认领状态、最近成功/尝试、退避到期、连续失败次数，以及最近 24 小时的批次成功/失败数与最近一次失败的原因；行操作「查看批次」打开 `GET /api/group-memories/runs?chat=` 的快照分页列表（按 `id` 倒序，`state` 可选 `running`/`success`/`error`，其它值 400 `invalid_state`），失败原因按 `error_code` 显示为文字并附 `error_detail`。该页读端点允许持有 `read` 权限的程序化凭据（API key 或已配对客户端）；写端点需要 `write`。

## Playground 页端点

Playground 是产品的虚拟群聊沙盒：房间对应一个 `host_kind = 'playground'` 的 `chats` 行与它自己的 Conversation，输入默认被 Hold 住，只有显式 Release 才会封成一个 queued Invocation 进入真实 Scheduler/AgentRuntime。这套端点是唯一的房间写入口，全部挂在 `/api/playground` 下：

| 端点 | Body / 语义 |
| --- | --- |
| `GET /rooms` | 房间列表：`id`、`title`、`revision`、`hold`、`next_seq`（房间序号高水位，Bot 输出也占号）、`latest_input_seq`（最新一条已接纳输入的序号，没有输入时为 0）、`image_enabled`（含操作者与时间）与 `member_count` / `held_count` / `queued_invocations` / `running_invocations` |
| `POST /rooms` | `{ title, members?, request_key }` 建房；同一 key 重放返回原房间（计数器按房间当前状态给出），同 key 不同内容 409 `input_conflict`。成员在同一个事务里建为房间身份（`room_participants` + `senders`），不创建任何 Telegram 身份 |
| `GET /rooms/:id` | 房间状态（与列表行相同的字段和计数器，加 pending、过期输入）加 `participants`、`held`、`staged_assets` 与 `releases` 摘要。每个 participant 是 `{ id, name, role, is_bot }`：房间自己发布消息用的 Bot 身份也在列表里，`is_bot` 为 `true`，面板据此不把它当可提交的发送者（提交 Bot 身份会 404 `unknown_sender`） |
| `POST /rooms/:id/participants` | `{ name, role?, request_key }` 新建虚拟身份；同 key 重放返回原身份，key 只在房间范围内唯一（另一个房间的同名 key 是另一件事） |
| `GET /rooms/:id/messages` | 时间线 keyset 分页：`before=<seq>` 往回翻，`limit` 1–200，返回 `items`、`has_more` 与状态摘要。每条消息带 `seq`（房间内稳定序号）、发送者、`input_state`（`held`/`released`/`expired`）或 `send_state`、Reply 目标与它自己当前 revision 的本地媒体（`asset_id` 指向房间图片内容端点）。`invocation_id` 是发布这条 Bot 输出的运行（经 `host_sends.message_id` → `tool_calls.invocation_id`），输入与未落消息的发送为 `null`；`release_id` 是接纳这条输入的 Release，Bot 输出、仍扣留的输入与无行时为 `null`。两者都在同一页查询里取，不按行补查 |
| `POST /rooms/:id/messages` | `{ request_key, sender_id, text, reply_to_seq?, asset_ids? }` 提交一条输入；身份必须是本房间的非 Bot 成员，`asset_ids` 必须是本房间已上传的资产，最多四张图，`text` 最多 16,384 个字符（请求体上限按最坏的 JSON 转义折算，任何合法文本都能送达）。同 key 同内容返回原接纳结果，同 key 不同内容 409；重放在解析资产之前用 key 自己的行回答，所以保留清理删掉消息和图片之后重发仍拿到原结果。幂等指纹按调用方给出的 `asset_ids` 计算 |
| `PUT /rooms/:id/hold` | 只开启 Hold（`{ hold: false }` 返回 400 `release_required`：关闭 Hold 唯一路径是 Release）。开启会递增 `revision` |
| `POST /rooms/:id/releases` | `{ request_key, revision, through_seq }` 原子 Release：校验 `revision` 与最新输入序号 `through_seq`（即房间的 `latest_input_seq`，不是 `next_seq - 1`：期间落库的 Bot 输出不改变这个边界），把全部 held 输入封成一个 Bucket + queued Invocation 并关闭 Hold；空 Release 只关 Hold、不产生模型调用。拒绝都是 409，错误码按情况区分：`revision` 不符为 `room_revision_mismatch`，`through_seq` 不符或该 revision 已经 Release 过为 `release_conflict`，Hold 未开为 `room_not_held`。同 key 同 revision 重放返回原 release，同 key 换了 revision 为 409 `input_conflict` |
| `GET /rooms/:id/releases/:releaseId` | 原始接纳结果与各 attempt（状态、错误、用量、receipt 状态）、发送行。`release.input_count` 是这个 Release 封住的输入条数，按 `playground_inputs.release_id` 计数（空 Release 为 0），不依赖客户端加载了哪几页时间线；保留清理只把仍扣留的输入标成过期、从不删除已释放的输入行，所以计数不会随时间或清理变化。每个发送行是 `{ id, invocation_id, kind, state, message_id, message_seq, error_code, created_at, finished_at }`：`message_id` 是内部消息行 id，`message_seq` 是它落下的房间序号（与时间线的 `seq` 同源），没有消息的发送两者都为 `null` |
| `POST /rooms/:id/releases/:releaseId/retry` | `{ attempt_key }` 保守重试：只在原 attempt 已终止、未注入、无模型请求、无工具/发送/长任务副作用且同房间没有更晚 Release 时创建一个新 attempt，否则 409 `retry_refused`。`attempt_key` 绑定到路径里的 Release：同 key 重放同一 Release 返回原 attempt，同 key 用于别的 Release（包括不存在的）409 `input_conflict` |
| `GET /rooms/:id/assets` | 尚未挂到消息的暂存上传（`state = 'staged'`）：`asset_id`、`mime`、`byte_size`、`sha256`、`created_at`。这些文件在超过一小时后的下一次 sweep 里被删除；一旦挂进消息就成为消息资产，按引用计数保留 |
| `POST /rooms/:id/assets` | `{ content_base64, mime, name? }` 上传静态图片：按真实内容嗅探并完整解码，只接受 JPEG/PNG/WebP、≤10 MiB、≤40 MP、非动画；与已存在的同内容资产去重。拒绝返回 422 `upload_<reason>`，且不写行、不落文件 |
| `GET /rooms/:id/assets/:assetId/content` | 带认证读取房间图片字节；跨房间的资产 ID 一律 404 |
| `PUT /rooms/:id/capabilities` | `{ image_enabled, revision }` 房间付费生图开关（记录操作者与时间）；值未变化时是 no-op（重试不会因自己造成的 revision 失败），否则 revision 不匹配返回 409 `room_revision_mismatch` |
| `GET /rooms/:id/invocations[/:invocationId]` | scoped 房间审计：状态、错误、用量（tokens/成本）、发送用量、receipt 状态与所属 `release_id`（首跑和重试都指向同一个 Release，重试按它寻址；不由 Release 打开的运行为 null）。集合支持 `limit`（1–200，默认 50）与非负十进制 `offset`（默认 0），返回当前 `items` 与真实 `total`；非法分页参数返回 400 `invalid_limit` / `invalid_offset`。单条（`/:invocationId`）另返回该运行自己的 `sends[]`（字段同上一条的发送行，按 `id` 升序），不由 Release 打开的运行（闹钟、任务回执）也能看到「回复发送」；集合的 `items` 仍只是摘要，不带 `sends`。`invocationId` 不属于该房间返回 404 |

所有路由都要求面板 Session 或按模式授权的程序化凭据（API key 或已配对客户端）；带 `Authorization` 的请求不会落到 Session 路径，凭据的权限由 EndpointSpec 声明。`GET` 从不触发运行或生成；冒烟与故障注入由测试驱动（`holdForNewMessages` 是 send 屏障的钩子，语义见 [telegram-agent-flow.md](telegram-agent-flow.md#send-屏障)）。路径、查询参数与 body 里的 ID 必须是规范十进制（无符号、无前导零、不超 int64）：`007`、`-1`、`pmsg_5`、`0x5` 一律 400；19 位但超出 int64 的值在路径与查询参数里同样在查询前 400，在消息与 Release 的 body 里返回 409 `input_conflict`（`PUT /capabilities` 的 `revision` 仍是 400 `invalid_body`），嵌套 ID 必须是该房间自己的行，否则 404 且没有任何行变化。房间图片字节由 `apps/admin-next` 的页面直接引用内容端点，浏览器不接触任何本地路径。

## Mouthpiece 页端点

嘴替（mouthpiece）让主人给出**自己的意思**，可选地附上要回应的**参考材料**，由 Bot 用它自己的人格口吻、第一人称写成一条可以直接发出去的话。产出只是草稿：`POST /api/mouthpiece/drafts` 不调用 `send`，不产生任何 Telegram 或 Playground 发送，不创建 Invocation 或 Bucket，不读写 Conversation Context、Memo Pad 与群聊记忆。主人的意思与参考材料会随这次调用发给模型供应商；运行时自己不把这两段文本和草稿写进数据库（落库边界见下面的「审计」）。它不依赖 `telegram` 段与 Scheduler，Telegram 停用时照常可用。实现在 [`src/ingress/admin/mouthpiece.ts`](../src/ingress/admin/mouthpiece.ts)（校验、模型调用与审计）、[`routes/mouthpiece.ts`](../src/ingress/admin/routes/mouthpiece.ts)（路由与并发上限）与 [`src/platform/mouthpiece.ts`](../src/platform/mouthpiece.ts)（Prompt 组装与转义）。

- **凭据**：面板 Session，或持有 `execute_paid_operations` 的 API key / 已配对客户端（spec 是 `mouthpiece draft`，`access: 'paid'`、`confirm: 'paid'`，因此 CLI 要 `--yes`、MCP 工具 `surowan_mouthpiece_draft` 要 `confirm: true`）。只有 `read` 或 `read_write` 的凭据返回 403 `forbidden`。与其它非 `GET` 端点一样校验 `Origin`；`GET` 等其它方法返回 405 `method_not_allowed`。
- **请求体**（`additionalProperties: false`）：`intent` 必填，去除首尾空白后 1–4000 字符，是可信的操作者指令；`material` 可选，至多 32000 字符，原样使用，空白等同于没有材料，属于不可信数据。长度按 UTF-16 code unit 计（与 `<textarea maxlength>` 一致）。不接受模型、Prompt 或 Chat 之类的任何其它字段。非法 body 返回 400 `invalid_body`；body 读取上限 `(4000 + 32000) × 6 + 8192` 字节（`\uXXXX` 转义每个字符占六字节，最坏的合法请求仍放得下），超过返回 413 `body_too_large`。
- **模型**：当前生效配置里的**全局** agent 模型与 thinking 级别（`agent.provider` / `agent.model` / `agent.thinking_level`），不看任何 Chat 的覆盖，也不用 Tool Model，这样草稿与 Bot 平时的口吻来自同一个模型。三项不齐返回 409 `agent_unconfigured`；模型未注册到运行中的注册表、不接受 text 或不支持该 thinking 级别返回 409 `agent_model_unavailable`。两种情况都不发起调用、不写审计行。
- **调用**：复用运行中的模型注册表做一次不带工具的补全（`maxRetries: 0`、`cacheRetention: 'none'`），输出上限 `min(8192, 模型 max_tokens)`，超时 120 秒。system prompt 只有两部分：随版本发布的嘴替框架（`src/platform/prompts/mouthpiece.md`，不属于 Agent 稳定段，改它不重建 Context、不推进 `AGENT_PROMPT_VERSION`），以及全局人格——同一份 `agent.system_prompt`，经 Agent 自己的 `renderOperatorPrompt` 去掉 HTML 注释并渲染模板变量（时区取全局 `timezone`）。运行时文本在前、人格在后，与 Agent 的 system prompt 同序；不含 core protocol、product knowledge、capabilities、Skill 索引、Chat 指令与 Sticker 目录。user 消息依次是 `<untrusted_reference>`（有材料时）与 `<owner_intent>` 两个块，块内容是一个 JSON 字符串字面量并把 `<`、`>` 写成 `\u003c`、`\u003e`（与 `<admin_scheduled_task>` 同一种处理），因此任何文本都无法闭合自己的块或伪造另一个块。
- **成功响应**：`{ draft, provider, model, duration_ms, usage }`。`draft` 去掉首尾空白并经 `SecretStore.redact`；`usage` 是 `{ input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, cost }`，字段含义与 `/invocations/:id` 的 `model_calls[]` 相同（`total_tokens` 是四项之和）。
- **失败**：调用开始后的失败以 `{ error, message }` 返回，`message` 经 `SecretStore.redact` 并截到 4096 字符，`error` 同时写进审计行的 `error_code`：`mouthpiece_model_error`（Provider 抛错或 stop reason 为 `error`，502）、`mouthpiece_truncated`（`length`，502）、`mouthpiece_unfinished`（其它非 `stop` 的结束方式或回复里带 Tool Call，502）、`mouthpiece_empty_output`（没有文本，502）、`mouthpiece_timeout`（504）、`mouthpiece_aborted`（客户端断开或 Admin 停止，503）。客户端断开会中止在途的模型调用。
- **并发与关闭**：全进程最多 3 个草稿在途，超额返回 429 `mouthpiece_busy`；Admin 停止时中止全部在途草稿并等它们落审计，之后的新请求返回 503 `server_stopping`。
- **审计**：每次已发起的调用写一行 `model_calls`，`role = 'mouthpiece'`、`invocation_id` 为空、`tools_json = '[]'`，记录 provider、model、终态、Token、cost 与耗时；失败但已有用量的调用（例如被截断）保留用量。落库边界：运行时不保存主人的意思、参考材料与草稿——`request_json` / `response_json` 恒为空，即使打开了 `developer.record_model_payloads`。失败行另有 `error_code` 与 `error_detail`：`error_detail` 是经 `SecretStore.redact` 并截到 4096 字符的错误消息，对 Provider 抛错与 `error` 结束而言就是上游返回的原文，由供应商撰写、运行时不改写，所以它可能带有供应商回显的内容；这与其它 `model_calls` 行（Agent、Tool Model、健康检查）的做法相同，同一条消息也在响应的 `message` 里返回给调用方。不写 `daily_usage`，不计入任何 Chat 的每日预算，也不受 sleep 状态影响；这些行与其它无 Invocation 的调用一样在 `retention.online_days` 后清理（[data-layer.md](data-layer.md)）。

嘴替页（`/mouthpiece`，`apps/admin-next/src/pages/mouthpiece.tsx`，导航 Activity 组）是 `POST /mouthpiece/drafts` 的表单：「参考材料」（选填）与「我的意思」（必填）两个多行输入（`dir="auto"`），长度上限与后端一致（`maxLength`），意思为空时「生成」禁用；生成与面板其它计费操作（模型健康检查、生图）一样直接发起，不弹确认。mutation 设了 `networkMode: 'always'`：离线时立即失败，而不是挂起到网络恢复后才发出这次计费请求。结果卡片的状态分两段。还没有任何成功草稿时：还没有草稿、生成中、失败（展示后端的 `error: message` 与「重试」）。有过成功草稿之后，最近一份成功的草稿连同它对应的请求单独保存在页面状态里，一直显示并可复制，只有新的草稿成功才替换它：再次生成或「重新生成」进行中时按钮显示生成中，失败时在这份草稿上方显示错误与「重试」，草稿本身不消失，主人不必为了取回上一份草稿再付费一次。草稿按纯文本渲染并保留换行（不解析 Markdown 或 HTML，`dir="auto"`），带「复制」「重新生成」以及所用模型、Token、费用与耗时。「重新生成」重发屏幕上这份草稿所对应的请求，而不是表单里之后改过的内容；「重试」重发刚失败的那次请求。页面不保存任何历史，离开即清空。请求用 TanStack Query mutation，没有 `useEffect`。

## Chats 页端点

`GET /chats` 返回配置管理视图，不是数据库中所有 Chat 的历史列表。一次只列一个宿主：`?host=` 缺省 `telegram`，`?host=discord` 列 `discord.chats[]`（信封与每项都带 `host_kind`；Discord 项的 `id` / `runtime_chat_id` 是 Snowflake 字符串，`saved` / `active` 里没有 `topic_ids`、`proactive_reply`、`effective_proactive_reply`、`decision_gate` 这些 Telegram 专有字段，信封也没有全局主动回复字段）：

- `revision` 是读取视图时磁盘 `config.jsonc` 原始字节的 SHA-256；`supervised` 与 `restart_required` 沿用 Models 页的含义。
- `defaults` 是文件里的全局 agent 设置。`models` 只列文件中有 text 输入能力的模型，包含 `provider`、`model`、`name` 与按强度从低到高排列的 `thinking_levels`。
- `items` 是文件与运行态 Chat ID 的并集。每项有字符串 `id`（配置 ID）、`runtime_chat_id`（迁移后的 ID）、`title`、`type`、`saved` 与 `active`。名称/类型来自已有 SQLite 数据，未知时为 `null`；不会向 Telegram 探测。编辑始终按配置 ID 定位，不擅自把旧群 ID 替换成迁移后的 ID。
- `saved` / `active` 分别按文件与运行配置解析，含 `topic_ids`、`provider`、`model`、`thinking_level`、`participation`（该 Chat 的参与策略节，未配置为 `null`）、`group_memory`（该 Chat 的群聊记忆开关、idle 分钟数与 `thirty_hour_clock`，未配置为 `null`）、`proactive_reply`（该 Chat 的主动回复覆盖，未配置为 `null`）、`effective_proactive_reply`（与全局合并后的生效值）、`decision_gate`（该 Chat 的入场闸门覆盖，未配置为 `null`，只含实际写入的六个行为字段）、`timezone`（该 Chat 的时区覆盖，未配置为 `null`）与解析继承后的 `effective`。视图顶层另有 `timezone`（全局默认时区）、`global_participation`（全局参与策略节，未配置为 `null`）、`global_proactive_reply`（全局主动回复节，未配置为 `null`）与 `effective_global_proactive_reply`（补默认值后的全局生效值），供面板推算继承行为与时区显示。某侧不存在该 Chat 时整个值为 `null`，因此可区分待新增、待删除与设置不一致；不会回传 instructions 正文或凭据。

| 端点 | Body / 语义 |
| --- | --- |
| `POST /chats` | `{ id, topic_ids, provider, model, thinking_level }`，追加一个白名单 Chat（热应用，立即生效）；配置 ID 已存在返回 409 `chat_exists`。`?host=discord` 时 body 是 `{ id: <Snowflake 字符串>, provider, model, thinking_level }`，没有 `topic_ids`，数字 `id` 返回 400，写入 `discord.chats[]` |
| `PUT /chats/:id` | `{ topic_ids, provider, model, thinking_level, abort_running? }`，前四字段必填，仅替换这些字段；保留 `instructions_file`、参与策略、忽略用户等其它设置与 JSONC 注释。ID 不可改名，body 不接受 `id` 或其它字段。改变该 Chat 生效模型（含改回继承全局）时，若该 Chat 有运行中的 Invocation 仍在用旧模型，不带 `abort_running: true` 返回 409 `model_in_use` 并附 `running_invocations`；带上则写入后中止它们，响应多一个 `aborted_invocations`。只改 thinking 或 Topic 从不触发，见「模型切换立即生效」 |
| `DELETE /chats/:id` | 从文件移除 Chat 并热应用；确认其迁移身份不再授权、所有运行结束后，在事务中删除 Chat、Conversation、Context、Message、Memo Pad、Blob 行及所属 Invocation/发送审计，再删除 Blob 文件。超时返回 409 `chat_delete_pending` 并保留数据，可用当前 revision 重试；仍有迁移别名配置时返回 409 `chat_still_authorized`。允许删除最后一个配置 Chat；不影响其它 Chat、`warnings` 与 `prompt_versions`。`?host=discord` 同样清理该频道的数据（Discord 没有迁移别名；消息编号与频道所属公会的记录随 Chat 行级联删除），数值相同的 Telegram Chat 不受影响 |
| `PUT /chats/:id/participation` | `{ active_windows?: [...] \| null, ask_only?: boolean \| null }`（`?host=discord` 时是 `{ active_windows?, at_only? }`，`ask_only` 在那里返回 400 `invalid_body`），至少一个字段；省略保留，null 删除覆盖；ask_only false 退出全局 true。其他字段原样保留，热应用。`null` 删除本群 `active_windows`（继承全局时段；全局也未配置即完全不限制），participation 对象因此为空时整个对象一并删除；数组（可为空）整体替换 `active_windows`，空数组表示「无固定时段」，闸门保持开启、仅触发可唤醒。每个时段为 `{ start, end, days? }`，`start`/`end` 是 `HH:MM`（`end` 允许 `24:00`），`start !== end`，`days` 是 1（周一）–7（周日）的唯一数组、缺省每天；管理时段与 ask-only，`trigger_keywords` 与 `attention_window_seconds` 原样保留。时段变化热应用；请求与响应契约同 `PUT /chats/:id`（If-Match、8 KiB 上限、完整 Chats 视图 + `apply`），额外校验：Telegram 私聊（正数 ID）拒绝参与策略编辑（私聊从不参与闸门；Discord 只有频道），未知 Chat 返回 404 `chat_not_found`，重复保存相同数组不写文件 |
| `PUT /chats/:id/proactive-reply` | `{ mode: 'inherit' }`、`{ mode: 'off' }` 或 `{ mode: 'custom', base_probability, increment, hard_pity }`。`inherit` 删除本群 `proactive_reply`（字段逐项继承全局），`off` 写 `{ enabled: false }`，`custom` 写完整四字段并启用。`base_probability` 与 `increment` 为 0–1，`hard_pity` 为不小于 1 的整数；私聊返回 400 `invalid_body`，未知 Chat 404，重复保存相同模式不写文件。热应用；`base_probability`、`increment` 或 `hard_pity` 变化后下一次抽样会把该群保底计数清零，仅开关 `enabled` 或重启则保留 |

Chat/Topic ID 在 HTTP 中必须是十进制字符串：不接受 0、前导零、指数记法或超出 JS 安全整数范围的值；Chat 允许负数，Topic 只允许正数。`topic_ids: null` 表示不限制 Topic，否则须为非空、无重复的 ID 数组。`provider` 与 `model` 必须同时为字符串或同时为 `null`；`null` 删除相应覆盖并继承全局。设置模型覆盖时 `thinking_level` 必须同时给出，否则返回 400 `thinking_level_required`——继承的 thinking 会把全局默认绑到该 Chat 的模型上，之后调整全局设置可能被这个 Chat 拒绝；不覆盖模型时 `thinking_level` 可独立覆盖或为 `null`。模型存在性、text 能力与最终继承后的 thinking 兼容性由完整配置校验保证，不兼容不落盘。缺少配置项返回 404 `chat_not_found`。

写入需认证与同源 Origin，并携带 `If-Match: <revision>`：缺失返回 400 `revision_required`，过期返回 409 `config_conflict`。revision 检查先于 body 解析；读文件前后核对 revision，在 `writeAndApply` 锁内再次核对，避免其它写者重排数组后编辑错项。请求体上限 8 KiB。成功响应为完整 Chats 视图加 `apply: { applied, restart_required, outside_serve }`；新增与删除 Chat 都是热应用：新增立即进入运行中的 ingestion 白名单，删除会在应用配置时停止该 Chat 的 running Invocation 与长任务（`chat_removed`），Topic 范围等 restart 字段仍保留旧运行值，已有 active Chat 的模型/thinking 供下一次 Invocation 使用。

**删除语义有两种，不能混为一谈**：

- **Admin 删除**（`DELETE /chats/:id`）= 配置热移除 + 停止运行 + 删除数据。应用配置后停止新任务并等待既有 Invocation；若五秒内仍未结束返回 409 `chat_delete_pending`，保留数据并可用当前 revision 重试。迁移别名仍配置时返回 409 `chat_still_authorized`，不删除任何身份的数据；确认所有别名都未配置后，先在事务中删除数据库行，再清理 Blob 文件。超时后或手改配置后已不在文件中的 ID 仍可显式 DELETE。删除不可撤销，面板确认弹窗必须明确写出 Memo Pad 与 Blobs 会一并删除。
- **手改配置文件移除** = 只停跑：reload 发布的新配置不再列出该 Chat，下发时 abort 其 running Invocation、终止 queued work（`chat_removed`）并取消其长任务，但**不删除任何存储数据**；同时把该 Chat 各 Conversation 的 `memo_refresh_pending` 置 1，重新加入后首批必须重新渲染完整的 `<memo_list>`，不能沿用旧 Context 里已被移除条目组成的快照。在这个窗口里该 Chat 的 Memo 写入也会被拒绝（工具层按当前配置校验）。

校验失败返回 400 `invalid_body` / `invalid_chat_id` / `invalid_topic_id` / `invalid_model_reference` 或 422 `config_invalid`；其它写入与应用错误沿用 Models 页的错误码。文件已写入但应用失败时，message 以 `config.jsonc was updated but not applied: ` 开头，active 不变且 `GET /config/status.last_error` 记录错误，不把失败伪装成回滚。

Chats 列表负责浏览与比对差异，详情完整呈现，对话框负责修改。每个值都是实际生效值并标明来源：继承全局的值标「（继承）」，把两级字段合在一行的摘要（目前是入场闸门）在部分继承时标「（部分继承）」。会话策略是紧凑摘要：群总显示活跃时间（按运行时 `compileParticipation` 同样的规则解析，最多列两段，其余计数），主动回复、入场闸门、群聊记忆、MCP 绑定只在生效开启或由该 Chat 自己设置时出现，继承来的「关闭」省略；展开行（窄屏为「查看全部配置」）显示全部配置，含时区、触发关键词、注意力窗口与入场闸门各字段的来源。入场闸门的生效值需要全局段，页面额外读取 `GET /decision-gate`（saved 侧配 saved、active 侧配 active），读不到时退回只描述 Chat 自己的覆盖。待重启或应用失败的字段在对应位置以 `Running: …` 标出运行值；详情按文件侧与运行侧字段的并集出行，只有运行侧存在的字段显示「—」并附运行值。最后一个已保存 Chat 的删除项禁用。宽表与窄容器下的纵向列表（`[data-chat-card]`）同时存在于 DOM、由容器查询切换显隐；取值与格式化集中在 `apps/admin-next/src/components/chats/facts.ts`，展示块在同目录的 `row-parts.tsx`，表格与列表只负责排布。搜索框按 Enter 应用并写入 URL `search`。

Chats 的编辑与删除确认在打开时冻结数据与 revision，后台刷新不得升级草稿。409 冲突关闭旧对话框并要求重新打开；其它错误内联展示。Models / Chats 的写入以及 Settings 的应用，无论成功或失败都刷新 providers、chats 与 config-status，确保保存后应用失败也显示真实状态。待重启横幅复用 Models 页控件，只有部署声明 supervisor 时提供 Restart now；未声明时提示人工重启。

## Prompts 页端点

Prompts 管理两层可编辑 Prompt：全局人格（`agent.system_prompt_file`）与每个配置 Chat 的按群指令（`telegram.chats[].instructions_file`）。面板编辑的就是配置引用的那两个文件；写入需要面板 Session 或带 `write` 权限的程序化凭据（API key 或已配对客户端；浏览器面板写请求还需要同源 Origin），且面板前端在保存或恢复后先询问是否取消仍在旧 Prompt 上运行的 Invocation（保存本身从不自动取消）。界面操作说明见[用户指南](../apps/docs/content/zh/docs/guides/first-persona.md)。

- `PUT /prompts/global` 与 `PUT /prompts/group?chat=`：body 为 `{ prompt, note? }`（prompt ≤ 65536 字符，note ≤ 200）。写入的是提交的原文，HTML 注释保留在文件里，只在组装 Agent system prompt 时剥离（`composeAgentPrompt`）；走与重放覆盖相同的校验边界（NUL/BOM；模板变量白名单与 global 不可为空按去注释后的文本判断），原子替换（同目录临时文件 + rename、`0600`）后记录版本，再经既有热应用发布：**下一次**开始的 Invocation 使用新 Prompt，正在运行的 Invocation 继续用它启动时的快照。群级 Chat 未配置返回 404 `chat_unconfigured`；创建时内容为空返回 400 `prompt_empty`。
- `If-Match` 是 Prompt 内容哈希：GET 视图的 `content_hash` 是 Prompt 文件内容（含 HTML 注释）的 SHA-256，写端点要求携带同一个值，缺失返回 400 `revision_required`，不一致返回 409 `prompt_conflict`。它**不是** `config.jsonc` revision（config revision 按设计排除 Prompt 文件）。纯注释手改同样改变哈希，并在下次应用时成为 `external` 版本。
- 创建 Prompt 文件：全局人格未配置 `agent.system_prompt_file` 时，保存写配置文件旁的 `prompts/agent.md` 并补上 `system_prompt_file`；按群指令的 Chat 还没有 `instructions_file` 时，保存写配置文件旁的 `prompts/chat-<id>.md` 并补上 `instructions_file`；两者都经配置写入器热应用；目标路径已存在未被引用的文件时返回 409 `prompt_file_exists`，绝不覆盖。
- 版本历史：`GET /prompts/versions?scope=global` 与 `?scope=group&chat=` 返回 `{ scope, chat_id, retained, current, items }`（item 不含正文，含 `id`、`seq`、`content_hash`、`content_chars`、`source`、`note`、`created_by`、`created_at`）；`GET /prompts/versions/:id` 额外含完整 `content`；`GET /prompts/diff?from=&to=` 返回同一 scope 两个版本的 unified 风格 hunks（context/removed/added 行与两侧 1-based 行号、3 行上下文），跨 scope 返回 400 `diff_scope_mismatch`，版本不存在返回 404 `version_not_found`。这三个读端点与其他审计读端点一样允许 `read`；写端点需要 `write`。
- 恢复：`POST /prompts/versions/:id/restore`（body `{ note? }`）把该版本内容写回并**追加**一个 `rollback` 版本（默认 note `Restored from version N`）；历史从不删除。每个 scope 只保留最近 100 条（按 `seq` 修剪），且不随 `retention.online_days` 清理——Prompt 历史是配置，不是会话数据；见 [data-layer.md](data-layer.md#prompt-版本迁移-031)。
- 运行中的 Invocation：保存与恢复的响应带 `affected_running`，统计 `config_hash` 与新 active hash 不同、仍在运行的 Invocation（群级只统计该 Chat 的 Conversation，同时覆盖群迁移前后的 Telegram Chat ID）与 `context_rebuild`（Agent 看到的 Prompt 变化时为 `true`，在下一轮运行时重建受影响的 Conversation Context）。只改 HTML 注释的保存照样写文件、记版本、热应用，但去注释后的 Prompt 不变：`affected_running` 恒为 0、`context_rebuild: false`，Context 的 system prompt hash 也不变、不会重建。`POST /prompts/cancel-running`（body `{ scope: 'global' }` 或 `{ scope: 'group', chat_id }`）只取消这些运行：过期它们已 attach 未注入的 Bucket（`error_code = admin_cancel`）并 abort 运行；正在收集与已排队的 Bucket 不受影响，因为它们是未来的 Invocation、会以新 Prompt 开始；已发出的消息与已完成的副作用不撤销。响应 `{ expired_buckets, canceled_invocations }`，没有受影响运行时为 0。
- 响应：成功为 `{ status: 'saved', version, applied, restart_required, outside_serve, active_hash, file_hash, affected_running, context_rebuild }`；内容与文件当前值（含注释）逐字一致时返回 `{ status: 'unchanged', version }`，不写文件、不记版本；文件已写入且版本已记录但配置没应用时返回对应配置错误码，message 以 `The prompt file was written and the version recorded, but the configuration was not applied: ` 开头并附 `version`。

## Models 页写端点

配置写端点：路径在 `/api` 下；必须带 `If-Match: <revision>`（缺失返回 400 `revision_required`，过期返回 409 `config_conflict` 且文件不变）；在 `ConfigReloader` 的锁里「写文件 → 应用」；响应是 `GET /providers` 的完整视图加上 `apply: { applied, restart_required, outside_serve }`。模型 id 可能含 `/`，路径里必须 `encodeURIComponent` 编码：服务端先按 `/` 切分再逐段解码，未编码的 id 不会匹配到路由。

前端的 `If-Match` 必须是编辑表单**起步时**那份数据的 revision，而不是最新查询结果的 revision，否则后台刷新之后，用旧快照填的表单也能通过并发检查，覆盖掉别人的修改。模型编辑对话框在打开时记下 revision，保存遇到 409 会关闭对话框，提示重新打开编辑最新版本。Provider 连接分区记住草稿所基于的 provider 与 revision，比较（含「哪些已保存的 header 被删掉了」）和提交都用这份基线；服务端数据变化后，没有改动的草稿自动跟上，有改动的草稿禁用 Save 并显示 Reload，重新加载前不能再次提交。Header 行用稳定 id 作为 React key，不用可编辑的名字。

| 端点 | 语义 |
| --- | --- |
| `POST /providers` | 新建 Provider。body：`alias`、`kind`、builtin 的 `provider` 或 custom 的 `base_url` + `api`、`api_key`（必填的 `SecretInput`：明文、`{ value, name? }` 或 `{ entry }`，存入 `key.json`，见下文「SecretRef 只写不读」）、`headers?`、`models`（至少 1 个）。alias 已存在返回 409 `provider_exists`；builtin 不满足收录规则返回 400 `unknown_builtin_provider` / `unsupported_builtin_provider`；模型违反 `max_tokens ≤ context_window` 或 compat 适用性返回 400 `invalid_model`。新增 Provider 热应用：注册表随配置重建，新 Provider 立即可用于 `POST /providers/discover` 的 saved 模式与 `PUT /model` |
| `PUT /providers/:alias` | 修改连接字段。`api_key` 省略表示保持；`headers` 按名称逐项处理（省略保持、字符串替换、`null` 删除）。程序化凭据（API key / 已配对客户端）**修改 `base_url` 时必须在同一次请求里重新提交 `api_key` 与全部已有 header 值**，否则返回 400 `credentials_required`；面板会话不受这条限制，只改 `base_url` 时保留原有凭据。builtin 只接受 `api_key`，其它字段返回 400 `immutable_field`；`kind`、`alias`、builtin 的 `provider` 都不可改。没有任何字段变化返回 400 `no_changes` |
| `DELETE /providers/:alias` | 删除。文件里的全局 agent、任一 Chat 覆盖或 vision 指向它，或文件里已移除但运行中等待重启移除的 Chat 仍引用它时，写入前返回 409 `provider_in_use` |
| `POST /providers/:alias/models` | 批量追加模型（`models`，1–200 个）。id 重复返回 409 `model_exists`。热更新 |
| `PUT /providers/:alias/models/:id` | 替换单个模型定义，body 的 `id` 必须等于 `:id`（否则 400 `invalid_model_id`）。热更新：candidate 取文件里的新定义，注册表随之重建；运行中的 Invocation 继续用它启动时的快照 |
| `DELETE /providers/:alias/models/:id` | 删除模型。文件里的全局 agent、任一 Chat 覆盖、vision 或 Tool Model 使用它，或待重启移除的运行中 Chat 仍使用它时，写入前返回 409 `model_in_use` |
| `POST /providers/models/delete` | 跨供应商批量删除模型，body `{ models: [{ provider, model }] }`，1–200 项且不允许重复。全批检查模型存在与 Agent、Vision、Tool Model、Chat 引用，全部通过后在一次配置写锁中写入并热应用；任一校验失败或 revision 冲突均不删除。返回刷新后的 Providers view 与 apply summary。按 `write_all` 权限开放，CLI 为 `model delete-many` |
| `POST /providers/discover` | 拉取模型列表并解析元数据，同时充当连接自检（界面上的 “Test”）。两种模式二选一：`{ alias }`（已有 Provider 的 “Fetch models” 只用这一种，打开即请求）用运行中快照的 baseUrl 与凭据（不重新解析文件里的 SecretRef，`env`/`command` 不会执行；文件里的连接字段与运行中的 active 配置不一致时返回 409 `connection_not_applied`，文件里有、运行中没有的 Provider 返回 409 `provider_not_registered`），或临时模式 `{ kind, provider \| base_url+api, api_key, headers? }` 用请求体里的完整连接（只有新建 Provider 向导使用：Provider 还没保存）。响应 `{ endpoint, models: [draft], metadata_source_error }`，每个 draft 带元数据、来源标记与 `configured`。上游错误经脱敏后以 502 `provider_discovery_failed` 返回 |
| `POST /providers/lookup-metadata` | 给定手动输入的模型 id 列表（1–100）只做元数据解析，不访问供应商端点。响应 `{ models: [draft], metadata_source_error }` |
| `POST /providers/health-check` | 面板 Session，或持有 `execute_paid_operations` 的 API key / 已配对客户端可调用；可能产生费用的诊断操作，沿用写端点 Origin 校验但不要求 `If-Match`，不修改配置。body 只接受 `{ provider, model }`；只测试已配置、已应用且支持 text 的模型，复用 active registry 与凭据，不重新解析 SecretRef，也不接受临时 URL、key 或 Prompt。返回 `{ provider, model, status, ttfb_ms, duration_ms, response_text, error }`；上游失败以 HTTP 200 + `status: 'error'` 返回，参数/权限/配置错误走 4xx。全进程最多 3 项在途，超额 429 `health_check_busy` |

Discovery、metadata lookup 与 health check 都不修改配置，因此无需 revision。健康检查只发送一条 user 消息 `reply with extract content: ok`，没有 system Prompt、上下文或工具；请求输出上限为 `min(128, model.maxTokens)`，不覆盖适配器默认 reasoning 行为，30 秒超时、零自动重试。`status` 只有 `ok`（正常结束且 trim 后非空，不比对内容：操作员看不到固定 Prompt，模型答 `OK!` 或问候不算失败）与 `error`（空输出、非正常停止或异常）两种；`response_text` 总是带回模型原话，前端对 `ok` 行内直接显示「模型回复」，`error` 的错误与部分文本折叠在可展开详情里。TTFB 是从诊断开始到适配器报告 HTTP 响应头的时间，非首 Token 延迟；不支持该 hook 时返回 `null`，总耗时独立测量。响应文本与错误先由 `SecretStore` 脱敏，再各截断到 4096 字符。通过前置校验的检查写一条 `model_calls.role = doctor` 记录，记录终态、用量、耗时和错误码，不录原始报文；不改变 Agent/Vision 选择或 Conversation Context。请求取消和 Admin 关闭都会中止检查，关闭时等待审计落定。前端支持行内检查、跨 Provider 勾选和当前 Provider 全选，最多 3 并发并逐项显示结果；离开 Providers 页面时停止派发排队项，并取消在途 HTTP 请求。结果仅存当前页面内存，刷新或离开后清空；取消不保证供应商已接收的调用免于计费。

`metadata_source_error` 只在 models.dev 目录拉取失败时非空：目录只是元数据来源之一，列表本身仍然可用，拿不到的关键字段标成「缺失」并要求管理员填写，而不是让整个请求失败。目录地址取运行中快照的 `models_dev.api_url`（缺省 `https://models.dev/api.json`），每次查询现读，缓存按地址分开（各 1 小时），所以改地址后下一次查询即生效、改回来不必重新下载。

草稿字段：`id`、`name`、`reasoning`、`thinking_levels`、`input`、`context_window`、`max_tokens`、`cost`、`requires_reasoning_content`、`sources`（逐字段来源：`openrouter`/`vercel`/`gemini`/`models.dev`/`models.dev-cross-provider`/`models.dev-fuzzy`/`models.dev-highest-price`/`default`/`missing`）、`requires_reasoning_content_source`、`match`、`candidates`、`needs_confirmation`。确认规则（`doc/design/done/20261107-model-selection.md`）在服务端 `src/platform/models/metadata.ts` 决定，面板只认 `needs_confirmation`：

- 只有三个关键字段 `input`、`context_window`、`max_tokens` 可能进 `needs_confirmation`：值缺失、只由 `fuzzy` 匹配支撑，或 `max_tokens` 大于 `context_window`。缺失的关键字段保持 `null`，面板必须让管理员填写后才能保存；`fuzzy` 的值先填上，确认后才能保存（字段齐全时可用 “Accept these values” 一次接受）。
- `cost` 永不需要确认：Provider 自己的列表（OpenRouter/Vercel）有价就用；否则 `exact` 命中且该条目有价时用它（`models.dev`）；否则取同一模型在 models.dev 各部署里的最高价，按 input/output/cache_read/cache_write 逐项取最大（`models.dev-highest-price`；`fuzzy` 时在所有归一化命中里取）；都没有就写 0（`default`）。
- `reasoning` 没有任何来源时按 `false` 填入，来源 `default`，不需要确认；草稿列表与编辑弹窗都显示「按不支持思考添加」的提示。
- `name` 与 `thinking_levels` 可省略，从不需要确认。

`match.confidence` 说明这份元数据是怎么找到的：

| confidence | 含义 | 来源标记 | 关键字段需确认 |
| --- | --- | --- | --- |
| `exact` | 就在该 Provider 对应的 models.dev 条目下（builtin 按映射表，custom 按 base_url 主机） | `models.dev` | 否 |
| `cross-provider` | 模型 id 精确命中，但命中的是**别的** provider——不知名中转站的常态 | `models.dev-cross-provider` | 否（价格按最高价规则） |
| `fuzzy` | 去掉 `~` 前缀、`:free` 之类后缀和 vendor 前缀之后才匹配上 | `models.dev-fuzzy` | 是 |

`cross-provider` 视为「准确匹配到模型」：id 完全一致，上下文、输出上限、多模态与 thinking 级别直接采用；只有价格是部署自己的，所以走最高价规则而不是照搬命中的那一家。`thinking_levels` 只在最终 `reasoning` 为 `true` 时才有值；拿不到时为 `null`、来源 `missing`，但**不**列入 `needs_confirmation`——配置里省略它就是沿用 Pi 默认。`requires_reasoning_content_source` 只在真的映射出 `true`（models.dev 的 `interleaved.field === "reasoning_content"`）时才指向 models.dev；`interleaved` 缺失、是裸 `true` 或写的是别的字段名时一律是 `missing`——值留在「自动」，没有来源填过它。

**SecretRef 只写不读**：面板接受共享的 `SecretInput`——新明文（条目名按使用处推导：Provider 别名、`<别名>-<header>`，重名自动加后缀，也可显式指定名字）、`{ value, name? }` 或 `{ entry }` 选用已有条目——并把它存进配置文件同目录的 `key.json`，`config.jsonc` 里只写 `{ "jar": "<name>" }`（见 [configuration.md](configuration.md#secretref)）。面板不能写 `{ env }` 或 `{ command }`（`command` 等于让面板在宿主机上执行命令；`env` 配合可编辑的 `base_url` 等于能外泄进程里任意环境变量），输入处遇到这两种引用只展示只读来源（「由环境变量 X 提供」），可以切换成 keychain 条目。密钥来源详情（条目名、环境变量名）只返回给面板会话；外部凭据维持「是否已配置」的布尔值。`base_url` 改动对程序化凭据（API key / 已配对客户端）仍要求同一请求里重新提交密钥与全部 header 值（400 `credentials_required`），面板会话不受这条限制。服务端收到明文后先 `secrets.remember(value)` 注册进 `SecretStore`，再写文件或发请求，这样日志、reload 错误与上游报错都能脱敏。请求提交的明文走单独一条有上限的队列（最旧的会被挤掉），不会像配置里解析出来的 Secret 那样永久累积；面板路径也从不调用 `secrets.resolve`，因此请求体里的字符串不会进入进程级的永久集合。

## 模型切换立即生效

全局模型（`PUT /model`）与 Chat 自己的模型（`PUT /chats/:id`，以及 Telegram `/model`）切换后立即生效，规则在 `src/orchestration/model-switch.ts`（`model_in_use` 拒绝体在 `src/ingress/admin/model-switch.ts`）：

- 「正在用这个模型」按 `resolveInvocationPolicy` 判断：对每个 `state = 'running'` 的 Invocation，先用它启动时的配置快照解析实际运行的模型（没有可用快照时回退到 active 配置），再与写入将要发布的候选配置解析出的目标模型比较，不同才算受影响。所以全局切换不影响有独立模型覆盖的 Chat，只改 thinking 也从不触发；切回某个 run 本来就在用的模型也不会误停它。
- 有受影响的 Invocation 时先拒绝（409 `model_in_use` + `running_invocations`），面板弹 `ModelSwitchConfirmDialog`（Models 页保存、Providers 页 “Use as Agent”、Chats 页编辑弹窗三处共用），确认后带 `abort_running: true` 重发。管理员写入期间 Scheduler 暂停启动新 Invocation（`fenceLaunches`），预检与发布之间不会有旧模型的 run 漏过去；预检读取文件里尚未应用的改动，和实际发布结果一致。
- 确认后先写入并发布配置，再按运行中快照重新计算一次，用 `scheduler.abortInvocations(ids, 'model_switched')` 中止。`publish_incomplete`（配置已发布、后续 hook 失败）也照常中止。Chat 切换带 `configuredChatId` 范围（含迁移 ID），写入顺带应用的其它文件改动不会中止别的 Chat 的 run。已消费的批次随 run 以 `aborted` 关闭、不再回复也不重试；已附着但尚未注入的批次照常释放回队列，由新模型处理；委派的长期任务不受影响。
- 新模型直接沿用 Conversation 现有 Context，不做迁移；超出新模型预算时由下一次 `ConversationContextStore.open` 按 `context_window` 原因重建（见 [telegram-agent-flow.md](telegram-agent-flow.md#context-生命周期)）。
- Telegram `/model`（含 `/model default`）用同一套计算，但不询问：命令本身就是管理员的决定，应用后直接中止该 Chat 的受影响 run，并在回执里报告数量。

## Recurring alarms 页端点

页面在导航的 Agent data 分组下，路由 `/recurring-alarms`，支持 `?chat=`（Telegram Chat ID）与 `?enabled=true|false` 深链。行为语义见 [telegram-agent-flow.md](telegram-agent-flow.md#循环闹钟)，表结构见 [data-layer.md](data-layer.md#循环闹钟迁移-056)。服务未接线（独立面板、没有 Scheduler）时整组返回 503 `recurring_alarms_unavailable`。

- `GET /recurring-alarms`：快照分页（锚点是定义 id），启用的按 `next_fire_at` 升序在前，停用的按 id 倒序在后。每项带 `revision`（循环闹钟自己的乐观锁）、规范化后的 `rules`、`input_mode`、`time_zone`、`next_fire_at`、`target`（`conversation_id`、`chat_id`、`host_kind`、`telegram_chat_id`、`chat_type`、`chat_title`、`message_thread_id`）与 `last_firing`。
- `GET /recurring-alarms/targets`：`{ items, default_time_zone }`。`items` 是已配置且 Bot 见过的 Telegram Chat 与 Discord 频道的 Conversation（每项带 `host_kind`、冻结字段 `telegram_chat_id` 与宿主中立的字符串 `host_chat_id`）（配了 `topic_ids` 的 Chat 只列白名单 Topic，没有 Conversation 的 Topic `conversation_id` 为 `null`）加全部 Playground 房间，每项带 `available` 与不可投递的 `reason`；`default_time_zone` 是全局 `timezone`。
- `GET /recurring-alarms/:id`：定义加最近 50 条触发记录，每条联到回执状态与投递它的 Invocation。
- `POST /recurring-alarms/preview`：body `{ rules, time_zone }`，返回 `{ next, issues, time_zone, short_interval }`，不写库。规则不合法时 `next` 为空、`issues` 逐条列出 `{ index, code, message }`；时区不合法时 `time_zone` 为 `null`；相邻两次间隔小于 5 分钟时 `short_interval` 为 `true`（只警告，不阻止保存）。
- `POST /recurring-alarms`：body `{ chat_id, message_thread_id, title, prompt, rules, input_mode, time_zone, enabled }`，ID 都是十进制字符串。目标必须出现在 targets 里且当前可投递，否则 409 `target_unavailable`；白名单 Topic 还没有 Conversation 时在同一事务里补建（草稿被拒时不留下这行）。
- `PUT /recurring-alarms/:id`：body 同上但不含目标（目标保存后不可改），`If-Match` 是 `revision`，过期 409 `revision_conflict`。不检查目标是否可投递，暂停的 Chat 也能改或停用。
- `DELETE /recurring-alarms/:id`：删除定义与触发记录，取消尚未领取的投递。
- `POST /recurring-alarms/:id/run`：立即执行一次，返回 `{ firing_id, task_id, occurrence_at }`；上一次未投递完 409 `previous_pending`。

错误码：`invalid_rules`（附 `issues`）、`invalid_time_zone`、`invalid_title`、`invalid_prompt` 与 `invalid_body` 为 400，`target_unavailable`、`too_many_recurring_alarms`、`revision_conflict`、`previous_pending` 为 409，`not_found` 为 404。面板的新建/编辑对话框可在「规则」与「Cron」之间切换，两者编辑同一份 cron 列表；只有每个字段都是 `*`、`*/N` 或数字列表的规则才能回到规则控件。预览在规则或时区停止改动 300ms 后刷新。

## Sticker sets 页端点

页面在导航的 Telegram 分组下（路由仍是 `/stickers`）。`GET /api/sticker-sets` 返回 `{ items, revision }`：`items` 读 `sticker_sets` 表（含已删除、`configured: false` 的行，面板只展示已配置的），每项带 `alias`、`telegram_name`、`title`、`note`、`configured`、`sync_state`、`error_code`、`last_synced_at` 与贴纸/已索引/待处理/错误计数；`revision` 是 `config.jsonc` revision，文件读不出或 reloader 未接线时为 `null`（面板据此禁用编辑，列表照常显示）。面板在有 Set 仍 `pending`/`running` 或有待索引贴纸时 3 秒轮询，否则 15 秒。

写端点都要 `If-Match`（缺失 400 `revision_required`，过期 409 `config_conflict`），经 reloader 写回并热应用，响应 `{ items, revision, apply }`：

- `POST` body `{ name, alias, note? }`：`name` 可以是 Set 名称（`[A-Za-z0-9_]{1,64}`）或 `t.me/addstickers/<name>` 链接，服务端取出名称（否则 400 `invalid_sticker_set_name`）；`alias` 用配置 schema 的模式（否则 400 `invalid_body`）；`note` 去首尾空白，空串或 `null` 视为无备注，超过 500 字符 400 `invalid_note`。名称大小写不敏感地重复返回 409 `sticker_set_exists`，昵称重复 409 `sticker_set_alias_taken`。
- `PUT /sticker-sets/:alias` body `{ alias?, note? }`（至少一项）：只改昵称与备注；body 带 `name` 返回 400 `sticker_set_name_immutable`。未知昵称 404 `not_found`；内容不变时不写文件，`apply.applied` 为空。
- `DELETE /sticker-sets/:alias`：从列表移除，存储行转为 `configured: false`，贴纸退出目录与搜索索引，分析结果保留。

发布后的副作用都在发布钩子里（`publishStickerSets`），面板写入与「Apply config file」走同一条路径：对账存储、增删时中止运行中的 Telegram Invocation（`sticker_sets_changed`）、唤起 Sticker worker 拉取未同步的 Set。

`GET /stickers` 不列出群聊中收到的任意 Sticker。只有 `telegram.sticker_sets` 中配置的 Set 才会同步到该索引并获准供 Bot 搜索和发送；聊天媒体的按需视觉分析属于 `media_analyses`，在消息详情中展示。

## Developer 页

System → Developer 独立管理调试选项、Agentation 工具栏与模型参数来源。`GET /developer` 返回 `revision`、文件值 `record_model_payloads` / `record_agent_thinking` / `agentation` 和运行值 `active_record_model_payloads` / `active_record_agent_thinking` / `active_agentation`；缺少整个 `developer` 节或其中的字段都等价于 `false`。另有 `models_dev_url` / `active_models_dev_url`（文件值与运行值，`null` 表示未配置）和 `default_models_dev_url`（`https://models.dev/api.json`）。读取与修改配置需要 `ConfigReloader`，不可用时返回 503 `developer_unavailable`。

`PUT /developer` 接受严格的 `{ record_model_payloads?: boolean; record_agent_thinking?: boolean; agentation?: boolean; models_dev_url?: string | null }`，至少提供一个字段，只写请求里携带的字段（单项更新保留另一项的文件值）；`models_dev_url` 写 `models_dev.api_url`，`null` 删除整个 `models_dev` 节（它没有别的字段），非 HTTP(S) 或带凭据/fragment 的地址被配置校验拒绝（422 `config_invalid`）；必须带上述 revision 的 `If-Match`。通过 `ConfigReloader.writeAndApply` 保留 JSONC 注释、校验并原子写入，再热应用；revision、失败后文件/运行态分离等契约与其它配置端点一致。成功返回更新后的视图与 `apply`。页面立即保存开关，成功或失败后都刷新配置相关视图；应用失败时展示当前运行状态。

Developer 页调试开关面板下方的「Model details source」面板编辑 `models_dev.api_url`：输入框留空即用默认地址（占位符显示），保存与 “Use the default” 都立即热应用，文件值与运行值不同时显示提示。Developer 页为两个开关（原始报文、Agent 思考文本 CoT）各展示一组文件值/运行值与不符提示；Agent 思考文本开关只影响 `agent_messages.thinking_text` 的落库（见 [data-layer.md](data-layer.md#冻结与重放边界)），不触碰模型调用报文快照与消息正文的记录。

「UI review」面板只有 Agentation 开关（写 `developer.agentation`），位于「Model details source」与「Payload history」之间。保存后无论成败都失效 session query，工具栏随运行值在当前页挂上或卸下，不需要刷新；文件值与运行值不同时显示同款提示。

`DELETE /developer/model-payloads` 需要登录和与其它写端点相同的 Origin 校验，但不依赖配置文件有效。页面必须先通过 `ConfirmDialog` 确认。后端固定清理开始时最大的 model call ID，按主键范围每批最多 100 行做集合更新，批次之间释放写锁并让出事件循环；不会把报文加载进 JS。仅将两列（`request_json` 与 `response_json`）置为 `NULL`，不删除 Invocation、model/tool call、Telegram 发送、关联、Token/cache usage、费用、状态或错误。模型调用扫完后，再用一条语句把 `image_generation_attempts` 的同名两列置空（每行是一次付费出图，行数远少于 `model_calls`），尝试的状态、用量与错误不动。成功返回 `{ cleared_model_calls, cleared_image_attempts }`，没有报文时都为 0，页面只在后者大于 0 时多显示一行；同一进程已有清除操作时返回 409 `clear_in_progress`。中途失败时已完成的批次保留，可安全重试。

开关不删除历史报文，清除也不关闭记录：开启记录时，新调试报文仍可继续写入。清除不影响基于公开消息的场景重建，详情对空报文显示未记录或已清除。旧重放输入列由迁移 `030` 删除；清除端点不自动清理历史，也不改变 retention。清理只影响在线数据库，不修改既有备份；SQLite 释放的页可供复用，文件未必立即变小，端点不执行 `VACUUM`。

## Harness tuning 页

Agent setup → Harness tuning 编辑 `agent` 段里除 `provider`/`model`/`thinking_level`（Models 页）与 `system_prompt_file`（Prompts 页）以外的全部字段，以及全局主动回复默认值 `telegram.proactive_reply`（Chat 覆盖仍在 Chats 页）；字段表、键名与边界校验在 `src/ingress/admin/harness.ts`，每个字段复用 `ConfigSchema` 里对应的 schema。每个字段登记所属配置段，键是该段下的点分路径：`agent` 字段如 `context.ref_ttl_hours`、`rate_limits.window_seconds`，`telegram` 字段为 `proactive_reply.enabled` / `base_probability` / `increment` / `hard_pity`，写入路径是「段 + 键」。

`GET /harness` 返回 `{ revision, saved, active }`：`saved` 是磁盘文件值，`active` 是运行中配置的值；可选字段缺省时报告运行时实际使用的值（主动回复四项为 `PROACTIVE_REPLY_DEFAULTS`，默认关闭的布尔开关为 `false`，`send_max_text_length` 为 `null` 即不限制，`send_empty_text_strategy` 为 `reject`），`send_empty_text_fallback_texts` 为 `AGENT_DEFAULTS` 里的 `["……"]`）。写回 `reject` 时会删除显式策略字段（缺省即 `reject`），而不是把它写进文件。读取与修改需要 `ConfigReloader`，不可用时返回 503 `harness_unavailable`。

`PUT /harness` 接受严格的 `{ values: { <key>: value } }`，至少一项；未知键返回 400 `invalid_body`，类型或单字段范围不符返回 400 `invalid_harness_value`，`null` 只允许用于可选字段并表示从文件删除该字段。必须带 revision 的 `If-Match`，不符返回 409 `config_conflict`。端点只把值与文件不同的字段写成编辑（可选字段缺省时，等于缺省值的写入也跳过，保持文件干净；字符串列表按内容逐项比较）；值只有数字、布尔、枚举字符串、`null` 与字符串列表五种，枚举在页面上是下拉框，字符串列表在页面上是「一行一条」的文本框，前端逐行去首尾空白、丢弃空行，全空时本地报错而不是写 `null`。没有任何编辑时不写文件，返回当前视图与空的 `apply`。跨字段规则（`retained_sends_target < retained_sends_max`、`hard_token_ratio <= context_stop_ratio`、`idle_grace_seconds` 与 Bucket 窗口、`max_wall_clock_seconds > idle_grace_seconds`）由整文件 `loadConfig` 校验，失败时 422 `config_invalid` 且文件不变。写入与热应用经 `ConfigReloader.writeAndApply`，失败后文件/运行态分离等契约与其它配置端点一致；成功返回更新后的视图与 `apply`。

页面把字段分为预算与并发、发送行为、限流、上下文、主动回复五组，旁边是分区导航（`apps/admin-next/src/components/section-navigation/`）：宽容器下为侧栏，随滚动高亮当前分组（只有滚到容器底部才让较短的末组成为当前项），点击跳转并聚焦组标题；窄容器下改为下拉框，不移动焦点；各项按 `parseDraft` 结果标出待修正与未保存。草稿在本地按同一边界预校验，「Save and apply」一次提交全部改动；文件值与运行值不同时在字段下显示运行值。保存 mutation 挂在表单之上：写入成功但应用失败会改变 revision 并重建表单，错误提示仍需保留。

## Decision gate 页

`/decision-gate` 是入场闸门全局段 `telegram.decision_gate` 的设置页，导航在 Agent setup 分组、Harness tuning 之后，标题「入场闸门」。页面分「行为」（开关、模式、阈值、历史条数、批内条数、提问文本）与「连接」（模型、地址、密钥、超时）两块；`GET` / `PUT` 的契约、字段范围与密钥规则见 [API](#api) 中的 `/decision-gate` 行。

- 视图用 `GET /decision-gate` 的 `saved` 起步，缺省字段由后端补成实际生效值；`saved` 与 `active` 不同的字段（含总开关）在下方以 `Running: …` 标出运行值。保存是逐字段补丁：只发送与 `saved` 不同的字段，提问清空时发送 `null`（删除自定义文本、回到内置提问），其余字段不会写 `null`。未改动的原始草稿不算改动（服务端保留首尾空白），无效字段留在草稿里算未保存改动但不算补丁，因此 Discard 始终能撤销它。
- 密钥用共享的 `SecretField`：可以粘贴新值（自动命名为 `decision-gate`，重名加后缀）或选用已有 keychain 条目；`key_source` 指向条目时在字段下显示条目名，`env`/`command` 由同一组件的只读外部态显示。页面与响应从不持有密钥值，提交的明文在服务端先登记脱敏；保存带了明文时刷新 keychain 列表。明文只经页面 ref 交给 `mutationFn`，成功或失败后都不进入 mutation variables。
- 保存 mutation 挂在页面层，表单以「revision + 保存代数」为 key：轮换只被这一处使用的条目或空写不会改变文件 revision，仍要重挂载以清掉已提交的明文；apply 失败会移动 revision，而错误仍显示在表单上方。冲突（409 `config_conflict`）显示「配置已在别处被修改」与 Reload，并保留当前草稿与旧 revision——不自动刷新，只有 Reload 才清掉 mutation 错误并重读；没有可提交的改动时保存按钮禁用。
- Chats 页群行的会话策略按该 Chat 的覆盖叠加全局 `saved`/`active` 显示实际生效的闸门：开启时为「拦截，阈值 0.6」/「只记录，阈值 0.5」。来源按摘要实际列出的字段（开关，开启时再加模式与阈值）逐个判断：全部是 Chat 自己写的按本会话着色，全部继承标「（继承）」，混合或 Chat 只覆盖了摘要没列出的字段（如提问文本）时保持正文色并标「（部分继承）」；全局关闭且没有覆盖时摘要省略，展开详情逐字段列出模式、阈值、历史与批内条数、提问文本及各自来源（闸门关闭时只列 Chat 自己写的字段）。`GET /decision-gate` 读不到时只按覆盖描述：未覆盖为「跟随全局设置」，`enabled: false` 为「关闭」，带模式为「开启（只记录）」/「开启（拦截）」，只写 `enabled: true` 为「开启」，只覆盖其它字段为「自定义设置」。私聊没有这一项，也没有对应菜单项。
- Chats 行的 More actions →「编辑入场闸门」打开覆盖对话框，仿 `proactive-reply-dialog`：六个行为字段各有「单独设置」开关，关闭时控件禁用并显示全局值（取自 `GET /decision-gate` 的 `saved`），开启时编辑并保存该字段的值；草稿保留该 Chat 自己的值（或打开时的继承值），重新勾选会把它们带回来。保存只发相对打开时覆盖的差异：未改动字段省略，取消已有覆盖发 `null`，数值按解析后比较（`0.570` 等于 `0.57`），没有差异时直接关闭对话框、不发请求。全局没有密钥时启用该 Chat 的闸门由服务端拒绝并内联显示，409 关闭对话框并提示重新打开。

## 网络搜索设置

`GET /search/config`（面板 Session，或带 `read` 权限的程序化凭据：API key 或已配对客户端）返回 `{ revision, enabled, active, url_filters, engines[], providers[], deepseek_keys[] }`：`enabled` 是文件里的总开关，`active` 按正在运行的配置（`configStore.current()`）计算「开关打开且至少一个引擎启用」，文件已改但尚未生效或 apply 失败时以运行态为准；`engines[]` 只说明 `key_configured` 布尔值，永远不回显密钥或 SecretRef 内容；`providers[]` 来自已加载插件贡献的规格（标识、显示名、默认地址、密钥策略、查询上限、是否支持条数），面板不自行硬编码服务商；`deepseek_keys[]` 是可用于复用的 DeepSeek 模型 Provider alias。

`PUT /search/config` 接受 `{ enabled: boolean, url_filters: string[], engines: [{ id, provider, enabled, endpoint, results, timeout_seconds, note, api_key, keep_api_key }] }`。字段规则与 [configuration.md](configuration.md#网络搜索web_search) 一致；`api_key` 是 `SecretInput`（新明文 / `{ value, name? }` / `{ entry }`，面板会话可选用已有条目），`keep_api_key` 保留该引擎原有引用，两者互斥；程序化凭据改 `endpoint` 时必须重新提交密钥。校验失败返回 400 `search_invalid`，配置 revision 冲突返回 409 `config_conflict`，其它写失败沿用配置写端点的状态码。保存后立即热应用：关闭功能或禁用所有引擎会让运行中的 Invocation 立刻停止（`web_search_disabled`），下一次消息用重建的 Context 开启新 Invocation；只禁用部分引擎不打断运行。

页面 `/search-settings`（侧栏 Agent setup → Web search）按 `revision` 初始化草稿，支持总开关、引擎增删与编辑（服务商、引擎 ID、地址、条数、超时、给模型看的备注、密钥来源）、URL 正则过滤规则，以及规则测试框：粘贴 URL 后高亮命中规则的条目，标记为「被 … 过滤」或「保留」，不发起任何真实搜索。保存按钮在草稿不合法（非法正则、缺密钥、未知服务商、条数越界）时禁用并列出原因。`GET/PUT /search/config` 的契约（配置读取不回显密钥、保存开关、新增引擎写入 keychain、未知服务商与非法参数被拒）由 `test/web-search/admin.test.ts` 覆盖。

## MCP servers 页

导航 Agent setup 分组下的 `/mcp-servers` 管理**出站** MCP（`config.jsonc` 的 `mcp.servers[]` 与每个 Chat 的 `mcp` 绑定）——与对外提供 `surowan_*` 工具的反向 `/mcp` 端点是两件事。实现位于 `src/ingress/admin/mcp-servers/` 与 `src/ingress/admin/routes/mcp-servers.ts`，与页面无关的反向 MCP 仍在 `src/ingress/admin/mcp/`。

`GET /api/mcp-servers`（面板 Session，或带 `read` 权限的程序化凭据：API key 或已配对客户端）返回 `{ revision, live, servers[], unbound_chat_ids, unbound_host_chats[] }`：

- 每个 Server：`alias`、`transport`、`state`（来自 `McpManager.serverStates()`：ready/connecting/degraded、`error_code`、`next_reconnect_at`、`retrying`；原始错误文本永不出现，它可能含密钥）、连接摘要、`tools` 设置、两个字节上限、策略与**它实际发现过的全部 Tool**（name、description、raw `input_schema`，各自标记是否被 `tools` 设置暴露与生效策略）。发现列表来自 `McpManager.serverToolListings()`——每个实例在发现时保留未选中的完整 `listTools` 结果，`stop` 清空；`serve` 之外的独立面板 `live: false`、无状态也无发现列表。
- 连接摘要不泄露机密：stdio 只给 `command[0]` 的 basename、参数个数与 env 变量名（完整 argv 可携带敏感值且面板不能编辑它）；HTTP 给 `url` 与 Header 名。每个 Header/env 的**来源**（keychain 条目名/环境变量名/外部命令）只返回给面板会话，程序化凭据只见名称——与网络搜索页同一规则。MCP 的 `url` 会在路径与查询里携带密钥——真实端点两者都有：Zapier 风格的 `https://actions.zapier.com/mcp/<secret>/sse` 把 token 放在路径里，AMAP 的 `?key=…` 放在查询值里，裸查询（`?sk-123`）甚至把密钥当参数名。因此**面板会话拿到完整 URL**（编辑表单需要它），**程序化凭据（API key / 已配对客户端 / `surowan_mcp_server_list` 工具）只拿到 origin**（`scheme://host[:port]`，路径与查询全部丢弃），并在连接摘要上带 `url_redacted: true` 标记说明被截断；明文的路径段与查询不出现在其任何响应里。程序化写入**省略 `url`** 或**回传读到的 origin 本身**都视为「URL 不变」：保留文件里的 URL、不触发 Header 重交规则；回传任何其它不同的 `url` 才算改地址（须同请求重交 Header 值）。
- description 与 `input_schema` 是 Server 产出的不可信数据：面板以纯文本与预格式化 JSON 渲染，绝不走 Markdown/HTML。
- `unbound_chat_ids` 列出不写 `mcp` 字段（继承全部 Server）的 **Telegram** Chat（冻结字段，永远只有 Telegram id）；其它宿主的同类 Chat 在 `unbound_host_chats[]`（`{ host_kind, chat_id }`，id 是该宿主的字符串 id），避免一个不带宿主的 id 无法判断属于哪个宿主。每个 Server 另列显式绑定它的 Chat（`bound_chats[]`，非 Telegram 的行多带 `host_kind`）及其 Tool 收窄，详情链接跳到 Chats 页。

写端点见上表；Server 端点、起草端点与 Chat 绑定端点都在 `@surowan/admin-surface` 登记为 spec（CLI `mcp-server list/create/update/describe/delete` 与 `chat mcp`，反向 MCP 工具 `surowan_mcp_server_*`）。视图的每个 Server 另带 `exposure`（`direct`/`progressive`）与 `description`（未设为 `null`），以及 `skills_enabled`（配置里的 `skills`，缺省 `true`）、`skills`（最近一次连接校验通过的 Skill：名称、描述、`mcp-skill://` URI、文件数、字节数，不含文件内容，内容是不可信的服务器数据，面板按纯文本渲染）与 `skills_error`（发现问题的短码或 `null`）；`skills: true` 写入时删除字段、`false` 写成 `false`；列表在 Server 列用徽标显示 Skill 数（`skills_enabled` 为 false 时中性色），详情对话框有「向模型提供技能」一行与 Skill 清单，编辑对话框有开关；编辑对话框提供暴露方式单选、描述输入框与「用工具模型起草」按钮（只填输入框，保存才写入；表单里有未保存的连接或 Tool 改动时按钮禁用，因为草稿描述的是已保存的 Server；起草期间描述框只读；起草请求离线时直接失败而不是排队到之后），列表里 progressive Server 带徽标。只改这两个字段时对话框只提交它们，不会触发切替。服务端把提交的 Server 组装成文件形状后用 `validateSemantics` 对候选整份文件校验，所以面板得到的是 400 `mcp_invalid` 加上规则原文，而不是一次失败的 apply。保存触发与手改文件完全相同的 reconcile + cutover：受影响 Chat 的在跑 Invocation 被停下、Context 重建后续跑，编辑对话框会提前说明。ConfigReloader 未接线时整组 503 `mcp_unavailable`。

## 图片设置与模型目录

`GET /image/config` 读取文件中的启用状态、模型完整定义、凭据名称、可复用的内置 OpenRouter Provider alias 列表 `credential_providers` 与文件 `revision`，不返回密钥或 SecretRef 内容。页面据此初始化草稿；保存携带该修订，缺失返回 400 `revision_required`，过期返回 409 `config_conflict`。新增模型或修改模型时可省略已保存的凭据明文，原有 jar/env/command 引用保持不变。

`GET /image/models` 从 OpenRouter 的公开 `GET /api/v1/images/models` 获取图片输出模型；`GET /image/models/endpoints?model=:id` 获取所选模型的真实供应商 `provider_tag` 与 `supported_parameters`。两者对面板 Session 与带 `read` 的程序化凭据开放，图片禁用时仍可访问，不需要发送密钥，不写配置、不发起付费生成。固定上游地址，禁止重定向，超时 10 秒，响应流上限 8 MiB，外部响应经 TypeBox 校验，失败返回 502 `image_discovery_failed`。

`src/platform/image-models.ts` 把供应商元数据转换为可保存草稿：比例、质量取核心支持的枚举交集；图片输入/输出上限限制在核心范围内；未声明的能力保守保留自动档与单张输出。分辨率按端点声明的参数映射（`sizeCapability`）：`supported_parameters.resolution` 的枚举与本项目词表（`512`、`768`、`1K`、`1.5K`、`2K`、`4K`）求交，非空即 `sizeControl: "resolution"` 加 `auto` 与这些档位（上游列出的 `8K` 之类不取）；否则只要出现 `size` 参数就是 `sizeControl: "pixels"` 加固定的 `auto`/`1K`/`2K`/`4K`（`size` 的形状不做校验——出现即算支持，异常载荷不会让整个目录失败）；两者都没有则 `sizeControl: "none"` 与 `outputSizes: ["auto"]`。质量仍映射到 `quality`，不会把像素 `resolution` 推断成质量档。必填参考图、仅矢量输出或不接受单张生成的供应商会带 `unavailableReason`，页面禁止添加。

OpenRouter adapter 是 v3（`ADAPTER_VERSION = 3`）：`sizeControl: "resolution"` 的模型把档位作为请求体的 `resolution` 字段发送，`aspect_ratio` 照发；`"pixels"` 的模型用 `packages/image-service/src/size.ts` 的 `pixelSizeFor` 把档位与比例算成 `size: "WIDTHxHEIGHT"`（体积等于档位基线边的平方，两边按 16 像素网格取整），且**不发送** `aspect_ratio`——显式像素已经决定形状，带一个不匹配的比例会被上游 400；`auto` 或 `sizeControl: "none"` 时两个字段都不发，只剩 `aspect_ratio` 与可选的 `quality`。`resolution` 与 `size` 都在 `RESERVED_BODY_KEYS` 里，`extendedData` 不能覆盖。面板标签用 `apps/admin-next/src/lib/image-size.ts` 的镜像算法算同一组像素（`test/image/pixel-size-parity.test.ts` 对每个档位 × 比例钉住两边相等），所以页面上写的「2K（2736 × 1536）」就是 adapter 会发出的 `size`。

「图片设置」的模型卡片能力列在 `sizeControl` 非 `none` 时多一行「分辨率：1K、2K、4K」（`apps/admin-next/src/components/image-settings/model-capabilities.tsx`，`auto` 不列出）；能力只在从目录添加模型时从端点取一次，卡片里只能改用途备注。缺少 `sizeControl`/`outputSizes` 的已保存模型，能力列显示「分辨率：未同步」（同一组件）。这类模型不必删掉重加：「图片模型」面板的「同步能力」按钮（`apps/admin-next/src/components/image-settings/sync-button.tsx`，合并逻辑在同目录的 `sync.ts`）按每个已保存模型的 `upstreamModel` 重新读取 OpenRouter 端点（每个 upstream 只读一次，读取总是新鲜的），按 `providerTag` 匹配到端点后把该行 `capabilities` 换成端点当前值，只改前端草稿，操作员随后用「保存并应用」写入文件。匹配不到供应商（`missing`）、端点当前不可用（`unavailable`，带上游原因）或读取失败（`failed`）的行保留旧能力，并在模型列显示警告与处理建议（同目录的 `model-list.tsx`）；能力本来一致的行不计入改动，空操作不会让草稿变脏。读取期间操作员的编辑在合并时保留，被替换的只有 `capabilities`。

生图素材页（`/image-assets`，`apps/admin-next/src/pages/image-assets.tsx`，导航 Media 组）管理 `/image/prompts` 与 `/image/images` 两类素材：Prompt 素材与参考图库两个标签页各自 offset 分页，支持新建/编辑/归档提示词素材与上传（base64，≤20 MB）/编辑/归档参考图。提示词素材的「编辑」可改名称、正文和 Agent 开关，每次打开从当前素材初始化，仅提交本次改动，无改动直接关闭。两类素材都默认私有，管理员可在工作台使用任意未归档素材。参考图的「编辑」弹窗（`apps/admin-next/src/components/image-assets/asset-edit-dialog.tsx`）可改名称、描述、分类、关键词，并切换「Agent 可以使用这个素材」；每次打开都是全新编辑会话（含重新打开同一行——取消的草稿不复活、上一个素材的提取提示不泄漏），保存只提交相对打开时变化的字段，无改动则纯关闭不发请求，因此别的管理员在弹窗打开期间降权，也不会被一次改名悄悄改回去；列表搜索规则见 [API](#api) 的 `/image/images` 行。「AI 提取」按钮调用 `POST /image/images/:id/extract` 两步预览：模型看图提议名称与关键词后只填充表单字段，管理员保存才落盘；工具模型不能看图时弹窗提示原因、给出指向 `/models`（工具模型卡片）的链接，并列出当前配置里能读图的模型供本次一次性选择（选择不持久化）。提取的名称与关键词上限从保存上限推导，模型的建议拼成一行后必然可存。归档项保留历史但不出现在 `/image-generate` 的素材选择列表与 Agent 对应的 `search_image_assets`、`search_prompt_assets` 结果里。与 `/image-generate` 相同，`GET /image/status` 报 `enabled: false` 时页面只显示指向图片设置的提示。

图片工作台（`/image-generate`，`apps/admin-next/src/pages/image-generate.tsx`）以提示词文本为引用的唯一事实来源：点选参考图（最近的素材、「更多」素材库弹窗或本页新上传）或点选提示词素材，都把 `{{image:<素材 id>}}` / `{{prompt:<素材 id>}}` 插到文本框光标处（无光标时追加到末尾）；编辑器把每个 token 画成原子 chip（`apps/admin-next/src/components/image-generate/ref-chips.tsx`），文档本身仍是原始 token，复制、光标与服务端拿到的都是 token。由解析当前文本得出的「引用中的参考图」（含交给绘图模型的序号 `图 N`，元数据加载中有加载态、只有真实 404 才显示未知素材）与「引用中的提示词素材」两处的移除按钮，都从文本删掉该素材的全部 token。素材库弹窗只在打开时请求，重开从第一页重新搜索。面板只提交内联 token，不发送 `prompt_refs` 与 `input_image_refs`（Admin API 接受这两个字段，供 CLI、反向 MCP 与其它 HTTP 客户端使用）。参数行按所选模型的能力出现：模型（列出全部已配置模型并默认选中第一个）、比例、分辨率（`sizeControl` 非 `none` 时）、质量（`resolutionClasses` 只有 `auto` 时不显示）与数量（上限 `maxOutputs`）；分辨率在 `pixels` 模型上带算出的像素（`2K（2736 × 1536）`，随比例变化），存的值模型不支持时按 `auto` 渲染与提交。提交时每个 `{{image:UUID}}` 原位替换为 `图 N` 序号标签（紧邻数字会用空格隔开，避免 `图 1` 与后续数字粘连），序号即图片交给绘图模型的先后（解析预览与生成审计详情显示最终文本）。生图记录详情在快照带显式 `outputSize` 时把「比例与质量」一栏换成「比例、质量与尺寸」并显示档位；没有该字段的快照只显示比例与质量。详情页顶部有「重试」（仅已结束的生成，`POST /image/generations/:id/retry`）与「复用」（始终显示，链接到 `/image-generate?from=<generation id>`）。工作台的路由只接受 UUID 形式的 `from`，其余值忽略；带 `from` 时先读 `GET /image/generations/:id`（与详情页共用 `['image-generation', id]` 查询缓存，关闭聚焦与重连刷新），再用 key 重置挂载一次性预填的表单（`apps/admin-next/src/components/image-generate/reuse-seed.ts`，没有 `useEffect`）：提示词取 `authoredPrompt`，快照 `imageAssets` 中未在文中内联的图片（Agent 经 `input_image_refs`/`library_image_refs` 提交的）按快照顺序以 `{{image:…}}` 追加到末尾，使序号与当时交给模型的顺序一致；模型、比例、质量、分辨率与数量取快照值。已加载的模型目录无法接受某个预填值（模型已删除、能力变化、数量超上限）而被回退时，表单上方用警告列出被调整的设置，用户改过的字段不再计入；读取失败时显示带「重试」的错误提示与空表单，重试成功后重新挂载预填表单。

参考图库和生图记录（`/image-generations`）都可用工具栏在列表和网格之间切换；分别记住选择，默认网格，共用分页。网格、参考图表格与选择器和任务详情的缩略图优先用 WebP 预览，加载失败时自动尝试原图一次；详情始终保留打开原图的链接。生图记录的网格显示第一张输出或任务状态，点击进入「任务详情」。列表与网格都在本页有排队或进行中任务时每 3 秒刷新。`GET /image/generations/:id`（任务详情，也是 CLI `image generation show` 与对应 MCP 工具）的每个 `attempts[]` 比列表多两个字段 `requestJson` / `responseJson`：`developer.record_model_payloads` 开启期间那次上游调用的请求与响应快照（JSON 文本，格式见 [data-layer.md](data-layer.md#图片生成域迁移-024)），否则为 `null`；列表端点与 Agent 读取路径都不带。任务详情在「尝试记录」每一项下用 `JsonViewer`（默认折叠、可下载）展示它们；所有尝试都没有快照时，面板说明提示去开发者页打开录制。

图片设置仅在提交进行中禁用保存按钮；其它缺项在按钮旁显示并在点击时提示，拦截非法请求。完全相同的旧模型定义在前端草稿中合并，空白的新增凭据行不参与校验；保存才会修改文件。

## Inspection 只读视图

`GET /api/config/view`、`GET /api/models`、`GET /api/prompts/global`、`GET /api/prompts/group` 与 `/api/invocations/:id/{prompts,replay-preflight,media}`（含 `media/:media_id/content`）是 Session 与程序化凭据（API key 或已配对客户端）共用的只读检查路由：不调用模型、不写审计与配置、不发送 Telegram 消息（程序化凭据鉴权仍刷新自身 `last_used_at`；媒体内容读取会经 Bot 的 Telegram 客户端下载被授权的文件字节）。其中 `prompts/global` 与 `prompts/group` 也是 Prompts 页的数据源（`source=file`）；`config/view`、`models` 与 `invocations/:id/*` 在面板前端没有对应页面，供 CLI 与评估工具使用。配置与 prompt 路由只允许 `source`（`active` 或 `file`，默认 `active`）以及 `prompts/group` 必需的 `chat`：未知或重复参数返回 400 `invalid_query`，非法 source 返回 400 `invalid_source`，缺少或非法 chat 返回 400 `invalid_chat`（有符号 64 位十进制），chat 未配置返回 404 `chat_unconfigured`；`models` 不接受查询参数；`invocations/:id/prompts` 与媒体列表不接受查询参数，`replay-preflight` 只接受一个 `before_send_id`（正整数十进制字符串；0 或溢出返回 400 `invalid_before_send_id`，重复或未知参数返回 400 `invalid_query`）与可选的临时模型选择 `provider`/`model`/`thinking_level`（`provider` 与 `model` 必须成对，各为 1–256 字符、不可全为空白或含控制字符；`thinking_level` 必须取七档之一；不成对、值非法或重复参数返回 400 `invalid_query`），媒体内容只接受一个 `variant`。JSON 响应经 `SecretStore` 与调用方密钥脱敏并带 `cache-control: no-store`；媒体二进制保留响应原字节，不做文本脱敏。

- `config/view` 返回 `{ source, generation, active_hash, file_hash, restart_required, config }`。`config` 是**显式脱敏投影**，不是原始配置文件：Provider 只有 alias/kind/base_url/header_names（永不含值）与模型定义，`telegram.chats[]` 只报告 `group_prompt_configured` 布尔值而不返回 instructions 正文，MCP 只报告 header/env 名称，图片只报告模型能力，`agent` 只列预算/并发/上下文等运行字段——任何 `api_key`、SecretRef 与 prompt 正文都不会出现。`source=active` 读运行中的快照；`source=file` 需要 `ConfigReloader`（未接线返回 503 `config_read_unavailable`），重新从磁盘加载，权限或内容校验失败返回 422 `config_invalid`（不回声文件内容）。
- `models` 返回 `{ source: 'active', generation, models: [...] }`：只含 active 配置中接受 `text` 输入的已配置模型（每项 `provider`/`model`/`name`/`context_window`/`max_tokens`/`input`/`reasoning`/`thinking_levels`）。不发起 Provider 请求，不是上游完整目录，不保证连通或可用；不带 `source` 参数，也没有 `file` 视图。`generation` 是配置代数，用于和 `config/view` 对照。
- `prompts/global` 返回配置中的全局 `agent.system_prompt`；`prompts/group?chat=` 返回该 Chat 的 `instructions`，`chat_id` 是请求的 Telegram Chat ID，`configured_chat_id` 是配置项 ID（Chat 迁移后可分辨两者）。两者都带 `scope`、`prompt`、`content_hash` 与 `core_read_only: true`；`prompt` 是文件原文（含 HTML 注释），`content_hash` 是它的 SHA-256，也是 Prompt 写端点 `If-Match` 要求的值（见「Prompts 页端点」）；`core_read_only` 指运行时拥有的固定 prompt 段永远不可覆盖，replay 可替换的只有 global/group 两层。`source=file` 与 active 的差异同 `config/view`，两者不会互相替代。
- `invocations/:id/prompts` 返回场景重放将使用的**当前 active 配置**两层模板（Prompt 文件原文，含 HTML 注释；发给模型前才剥离）：`{ source: 'active', source_invocation_id, global_prompt, group_prompt, template_values, core_read_only: true }`；`template_values` 同样是当前 agent/vision 模型引用与 timezone，不是历史记录。它与重放共用场景守卫，不从旧报文或私有 Context 反推 prompt。
- `invocations/:id/replay-preflight` 不发起模型请求，返回 `{ available, reason, message, prompt_overrides_available, omitted_images, scene?, model?, fidelity }`；`scene` 给出 cutoff、开场 Bucket 与消息/历史/省略数量，带 `?before_send_id=` 时改为切片选择，`scene.slice` 为 `{ before_send_id, before_message_id, after_bot_message_id }` 且 `history_count` 为 0。场景可用时支持两层覆盖；不可用时 `reason` 为稳定错误码（如 `replay_source_unfinished`、`replay_scene_unavailable`、`replay_scene_invalid`、`replay_slice_empty`、`replay_slice_target_invalid`、`replay_chat_unconfigured`、`replay_topic_unconfigured`、`replay_model_unavailable`）。带临时模型/thinking 选择（`provider`/`model`/`thinking_level`）时按覆盖解析并校验，成功时 `model` 为将使用的 `{ provider, id, thinking_level }`，`fidelity.model_selection` 为 `current_chat_config`（未覆盖）或 `temporary_override`；给模型对而不给 thinking 时取该模型支持的最弱级别（非推理模型为 `off`），请求模型不支持的级别会被拒绝。Invocation 不存在仍是 404 `not_found`。不返回录制开关或历史模型请求 ID，读取免费，不写生产业务状态。
- `invocations/:id/media` 列出该 Invocation 冻结快照**显式授权**的媒体：条目只来自 `invocation_messages.snapshot_json` 列出的媒体 ID，且仍指向快照时的 revision、属于同一 Conversation。每项为 `{ id, message_id, revision_id, kind, mime_type, file_size, variants }`，其中 `message_id` 是内部消息 ID；不返回 Telegram file ID、Telegram message ID、文件路径或原始 Telegram JSON。快照无法证明其媒体列表时返回 409 `snapshot_invalid`，未知 Invocation 返回 404 `not_found`。
- `invocations/:id/media/:media_id/content?variant=original|preview` 返回二进制附件（`content-disposition: attachment`、`cache-control: private, no-store`、`x-plasticwan-media-variant`）。默认 original；preview 只对 photo/sticker 可用，走与 Bot 相同的规范化管线输出 JPEG/PNG，其余类型返回 400 `invalid_variant`。original 只透传白名单 MIME（jpeg/png/webp/gif/webm/tgs），其余与未知类型以 `application/octet-stream` 提供。读取复用该媒体行所属宿主的 `MediaDownloader`（按行的 `host_kind` 选择，该宿主没有下载器时是通用的 502 `media_download_failed`），每次使用一个新的私有临时目录，退出时以递归 `rm` 尝试删除（最多重试 3 次，递增等待基数 100 ms）；持续清理失败返回 500 `media_cleanup_failed`，不返回文件字节、不泄露原始文件系统错误或路径，且仍释放单飞槽位；清理失败可能留下目录，该错误优先于读取结果或读取错误。单文件上限 20 MiB；60 秒是覆盖整次读取（下载、preview 规范化到最终读回）的**信号预算**，不是对底层操作的强制中断承诺：`getFile` 没有 signal，请求中止时客户端竞速会立即拒绝，清理尝试结束后释放单飞槽位，但底层 Telegram API 请求仍继续到响应为止（迟到结果被丢弃、不写文件）；原生 Sharp 解码/编码不可中断，读取只能在完成后的检查点拒绝返回字节，所以 preview 可能晚于 60 秒才以 504 `media_timeout` 收尾。同一进程同时只允许一个媒体下载（第二次返回 429 `media_busy`，元数据列表不占该槽位）；超限返回 413 `media_too_large`，请求中止 499 `media_aborted`，上游失败 502 `media_download_failed`（消息不携带上游细节），未接线返回 503 `media_unavailable`。未授权、跨 Conversation 与不存在的媒体统一 404，不提供存在性探测。

## Invocation 重放

`POST /api/invocations/:id/replay` 仅接受持有 `execute_paid_operations` 的程序化凭据（API key 或已配对客户端），用**当前**配置重放一次已结束的 Invocation，由 `src/orchestration/replay/index.ts` 执行、`AdminServer` 只做转发（引擎未接线时 503 `replay_unavailable`）。请求体严格为 `{ global_prompt?, group_prompt?, before_send_id?, provider?, model?, thinking_level? }`，`global_prompt`/`group_prompt` 只允许替换 prompt 的两个可编辑层：省略某层表示沿用当前 active 配置值；`global_prompt` 不能为空（空串在边界返回 400 `invalid_body`，去注释后为空由引擎返回 400 `replay_prompt_empty`；含 NUL/BOM 或未知模板变量返回 400 `replay_prompt_invalid`；每层超过 65536 字符在边界返回 400 `invalid_body`），`group_prompt` 允许空串以显式丢掉群指令。`before_send_id` 是正整数十进制字符串（0、不是规范十进制或超过 19 位时 body 在边界返回 400 `invalid_body`；19 位以内但超出 int64 返回 400 `invalid_before_send_id`），选择切片边界；预检与重放必须使用同一值，它不是 prompt 覆盖。`provider` 与 `model` 必须成对，各为 1–256 字符、不可全为空白或含控制字符；`thinking_level` 取七档之一、可单独给出，形状非法返回 400 `invalid_body`。它们是**临时覆盖**，只影响这一次重放，不写回配置、不改生产 Context/审计/预算，但选中模型决定 prompt 变量、图片能力、context budget、Schema、Provider 连接与真实费用——给模型对而不给 thinking 时用该模型支持的最弱级别（非推理模型为 `off`），请求模型不支持的级别拒绝；未给选择时按源 Chat 配置解析。body 上限 1 MiB（超出 413 `body_too_large`），其它字段返回 400 `invalid_body`；契约里没有 `system_prompt`（也无别名），固定段与协议字段同样不可覆盖。请求的 `AbortSignal` 直接传给引擎，客户端断开或进程关停都会中止重放。

引擎行为（也是响应 `fidelity` 字段承诺的边界）：

- **输入是历史公开聊天场景**（`fidelity.input: "historical_public_chat"`）：以 `invocations.created_at` 为 cutoff，读取开场 Bucket 的冻结 `new` 消息，优先用冻结 `history`，其余历史只选当时已到达、修订时间可证明且早于开场末条的消息。后续 attach、后续编辑与本次运行后来发出的 Bot 回复不加入；当前 history/上下文预算、Topic allowlist 与 `/cut_topic` 切点继续生效，ignored-user 设置不追溯过滤。冻结身份损坏拒绝，缺失媒体/历史修订显式降级或省略。开场无保留消息返回 `replay_scene_unavailable`，损坏返回 `replay_scene_invalid`；不读 `request_json`、私有 canonical transcript 或旧 replay payload。不要求源调用过模型，不依赖 `developer.record_model_payloads`。
- **切片重放（`before_send_id`）**：输入改为只取该次成功 `telegram_sends` 之前的一小段公开窗口——严格位于上一条 Bot 发言之后、目标发言之前（两端不含），上一条 Bot 发言可以来自同一 Conversation 的另一次 Invocation，没有上一条时从保留输入开头开始；目标是失败的、别的 Conversation 的或不存在的发送返回 `replay_slice_target_invalid`，窗口内没有新的公开消息返回 `replay_slice_empty`（均 409）。输入只含冻结且已注入的公开消息（目标之前已注入的批次拍平后一次性灌入，不按 Bucket 或历史节奏等待；模型并发与网络延迟仍可能造成等待），不读更早历史、历史 reasoning、工具结果或 system prompt；原 Bot 回答不进入模型，只留在审计中对照，回复引用不能跨出窗口。`scene.slice` 为 `{ before_send_id, before_message_id, after_bot_message_id }`，`history_count` 为 0，`cutoff_at` 取该次发送的 `created_at`（请求开始，不是投递完成；`hot_injections: "flattened_before_send"`）。
- **prompt、模型与工具定义都用当前配置**：global/group 模板、渲染变量、固定协议、可见 Skill 索引来自当前 active 配置，覆盖只替换可编辑层。Provider/model/thinking level 按源 Chat 解析，除非请求带临时模型/thinking 覆盖（`fidelity.model_selection = temporary_override`；覆盖不写回配置，只影响本次重放）。Chat/Topic 不再允许或模型不可用即拒绝。生产注册表只提供定义，不把生产执行器接入循环；`zzz` 可见性遵循当前低于 5% 剩余预算规则，但执行不写睡眠、不扣预算。
- **工具副作用隔离**：`send` 只收集 `outputs`，按当前 Schema、文字长度/空行限制与本场景 reply 可见性校验；不执行真实发送、速率闸门或图片/Sticker 世界状态验证。Memo Pad 与 Alarm 从空内存起步，typing 与生图只返回合成回执，`zzz` 不持久化。`read` 只读当前 `system:///`；MCP、网页抓取、Sticker 搜索与未支持能力 blocked。
- **生图素材按重放开始时的可见性搜索**：`search_image_assets` 和 `search_prompt_assets` 在内存查询当时已开放、未归档的素材，返回与在线工具同样的分页结果。提示词按完整正文匹配，只返回正文预览和长度；仅当重放注册表提供 `search_prompt_assets` 时才加载提示词素材。
- **Memo 读写规则与线上一致**：查询、读取、更新均检查到期时间，已过期条目不能通过 update 复活；日期上界只写 `YYYY-MM-DD` 时包含当天最后一毫秒。两个读原语使用真实 tool call id 记录 `synthetic` dispatch。
- **图片按场景授权后按需读取**：当前模型支持图片且接线 image loader 时，保留的 Photo、Sticker、图片 Document 获得一次性 `img_` 引用；`execute.call read_image` 只下载/规范化该引用的媒体并给当前模型返回图片，不调用生产 Vision 或写分析缓存。`save_memo_image` 通过同一场景授权 loader 读取后，把字节保存在本次 replay 内存中；返回的 `pwblob://` 只能在本次 replay 读取，绝不访问生产 Blob。成功保存按同一调用 ID 记录 `live_read` 和 `synthetic` 两阶段，读取已保存 URI 记为 `synthetic`。缺失引用或未接 loader 明确失败，不返回虚构 URI。引用不跨场景，不接受任意 file ID；`omitted_images` 是渲染时没有授权引用的媒体数量，不是之后读取成功的保证。
- **不是历史私有 Agent 状态复现**：不恢复 thinking、工具结果或 Memo Pad/任务回执；默认模式不加入后续热注入，切片模式仅拍平可证明在目标发送前已注入的公开批次。渲染时间默认是场景 cutoff，System Resources 是当前版本。发送提醒关闭，不模拟 send barrier、真实限流与全局睡眠阻断。模型请求是真实调用并**按 Provider 计费**，共享生产模型并发闸门，但不写生产审计、Conversation Context、引用或 `daily_usage`（`fidelity.production_budgets: "not_charged"`），关闭自动重试（`maxRetries: 0`）。
- **限流与预算**：同一进程同时只允许一个重放，运行中再次请求返回 429 `replay_busy`；轮次取 `min(20, agent.rate_limits.turns_per_injection)`，wall clock 取 `min(240s, agent.context.max_wall_clock_seconds)`；工具调用尝试固定上限 128（含未知工具名与非法参数，在 `tool_execution_start` 即计数）；trace 投影累计上限 1 MiB。超限以 `turn_budget`/`timeout`/`tool_budget`/`trace_limit` 等 `error` 结束，结构照常返回。

响应（`version: 2`）包含 `replay_id`、来源 ID（invocation/conversation/chat/thread）、`scene`（cutoff、开场 Bucket、消息/历史/省略数量，切片时另含 `slice` 三元组与 `history_count: 0`）、实际使用的模型（`model: { provider, id, thinking_level }`，按临时覆盖或当前 Chat 配置解析）、`overrides`（两层各自是否被替换，以及临时覆盖的 `provider`/`model`/`thinking_level` 布尔）、`fidelity.model_selection`（`current_chat_config`/`temporary_override`）、`started_at`/`finished_at`/`latency_ms`、`completion_reason`、`responded`/`send_count`/`outputs`、`tool_calls`（含结果与 `is_error`）、`usage`（`model_calls` 是实际模型请求次数）、`trace`、`error` 与 `fidelity`。`fidelity.dispatches[].mode`（`synthetic`/`live_read`/`blocked`）是**调用走的分派路线，不是执行结果**：`blocked` 在拒绝抛出之前记录、`live_read` 在读取尝试之前记录，成功与否看 `tool_calls`。`trace` 是循环内每条消息的脱敏 JSON 投影（同一内容可能重复出现），1 MiB 上限约束的是投影总量，不代表完整 Provider 响应被完整封顶保留。模型决定不发言（0 个 `send`）是正常成功结果。

## Invocation 续跑

重放是隔离的沙箱；续跑相反，是**真实**的生产运行，用来替代「模型失败后先换模型、再随便发一条消息把会话戳起来」的人工流程。`POST /api/invocations/:id/resume` 由 `src/orchestration/invocation-queue/resume.ts` 在一个事务里判定并入队，`control.ts` 只做转发、记 `admin_invocation_resumed` 日志并唤醒 Scheduler。不接受 body，副作用不设条件：已发过的消息可能再发，`outcome_unknown` 也允许续跑。

- **守卫**（`resumeBlockReason`，按序检查，409 错误码为 `resume_<reason>`）：源 Invocation 必须存在（否则 404 `not_found`）、状态是 `failed`/`aborted`/`outcome_unknown`（`not_failed`）、是所在 Conversation id 最大的一次（`not_latest`）、该 Conversation 没有 queued/running 的 Invocation（`conversation_busy`；回执投递会插队，id 更小的 queued 运行也算）、宿主是 Telegram（`unsupported_host`；Playground 房间走自己的 Release 重试账本）、Telegram 此刻能执行工作（`host_unavailable`；与 Scheduler 同一个就绪判断，面板经 `ImConnectionRegistry.isReady` 取得，停用或未连接时排进去的运行永远不会启动）、通过与任务回执相同的 `deliveryBlockReason`（`chat_removed`/`agent_unconfigured`/`chat_paused`/`topic_removed`），且 Bot 不在睡眠（`sleeping`；否则 Scheduler 会把它静默跳过为 `skipped_budget`）。睡眠判断只读 `storedSleepUntil`，不清理过期行。
- **入队**：新建一个 `queued` Bucket（`kind = 'realtime'`，计时列为 0），经 `enqueueInvocation` 建 queued Invocation 并写 `resumed_from_invocation_id`。运行时用的是启动那一刻的 active 配置，所以先切模型再点续跑，就是换模型重试。
- **批次已进 Context 时续跑**（常见情况）：失败运行的开场批次在第一次模型调用前就落进了 canonical Context（`invocation_buckets.injected_at` 非空），报错的 assistant 消息被 codec 丢弃。新 Bucket 不含消息，只像任务回执一样带历史快照（`includeHistory = true`，canonical Context 已有的消息在渲染时去重），模型看到的历史与人工补一条消息时一致。
- **批次没进 Context 时重跑**：进程崩溃或在开场注入前就失败时 `injected_at` 为空，失败批次不在 Context 里。此时把源运行开场批次的冻结快照（`history` 行与 `source_bucket_id` 为开场 Bucket 的 `new` 行）拷到新 Invocation，`new` 行改挂新 Bucket，新运行看到的正是原运行本该看到的输入。只拷开场批次：其后的批次只能在开场注入之后 attach，原运行已把它们作为独立工作释放。
- **可信说明**：`context/builder/resume.ts` 的 `resumeRuntimeState` 只在「带 `resumed_from_invocation_id` 的 Invocation 的开场 Bucket」时往 `<runtime_state>` 写一行。源运行的 `abort_cause` 是 MCP 配置切换时（这类续跑由 `src/adapters/local-monolith/runtime/mcp-cutover/continuation.ts` 同样调 `resumeInvocation` 排入）走 `mcpConfigChangedState`，说明操作员改了 MCP 配置、Context 已重建，有新消息时也写；否则是管理员续跑，只在该批没有 new 消息时写：管理员从面板续跑、上次运行的状态与原因、本批无新消息、从历史或聊天记录接着做未完成的事、别重复已发内容。重跑未注入批次时不写这一行，它就是一次普通运行。原因取 `completion_reason`，其次 `error_code`，只回显 `^[a-z0-9_]{1,64}$` 的运行时代码，其余写 `unknown`。
- **换模型后的 Context 重建**：新模型让稳定 prompt 哈希变化、或窗口装不下旧 Context 时，`contexts.open` 会重建 Context。这时历史快照里的聊天消息（含失败批次与 Bot 已发出的消息）会完整渲染，但工具结果、任务回执正文等非聊天内容不再可见，与人工补消息流程相同；说明行因此同时指向聊天记录。
- **保留与关联**：连点第二下时新运行已是最新，返回 409 `resume_not_latest`。`GET /invocations/:id` 额外返回 `resumed_from_invocation_id`、`resumed_by_invocation_id`（最新一次续跑它的运行）与 `resume: { available, reason }`，`reason` 是 POST 会返回的同一个错误码；面板只在 `available` 时显示按钮。`purgeExpiredData` 不删除仍被 queued/running 续跑引用的源运行（说明行在开场注入时从它读取）；续跑结束后，源运行照常随保留清理或删 Chat 删除，链接经 `ON DELETE SET NULL` 清空。

## 静态资源

非 `/api` 路径（`/mcp` 除外）由 `AdminServer` 从 `static_dir` 提供：

- 路径解析后必须仍在 `static_dir` 内，否则 404，避免穿越。
- 命中文件按扩展名设置 Content-Type，非 HTML 资源 `max-age=3600`。
- 未命中时回退 `index.html`，支持前端路由深链接。
- 除 `/mcp`、房间图片内容（`src/ingress/admin/routes/playground.ts`）与生图图片内容（`src/ingress/admin/routes/image.ts`，含 304）外，所有响应带 `X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options: DENY`：JSON 经 `src/ingress/admin/http.ts` 的 `json`，静态资源与其它二进制或文本内容（`inspection.ts` 的媒体、`routes/memory.ts`、`tool-images.ts`、`routes/dictionary.ts` 的导出、`routes/live.ts` 的 SSE）各自展开 `SECURITY_HEADERS`；静态资源响应（含 HTML、JS、CSS）额外带 CSP（`default-src 'none'`，脚本仅 `'self'`），API JSON 响应不带 CSP。
- CSP 的 `style-src 'unsafe-inline'` 是 Agentation 工具栏的硬依赖：它在运行时往自己的 shadow root 注入 `<style>`，且不支持 nonce；收紧这一项会让 `02-agentation.e2e.ts` 失败。`connect-src 'self'` 则是它的出网边界，见 [Agentation 工具栏](#agentation-工具栏)。

## Agentation 工具栏

[Agentation](https://agentation.com)（`agentation` 包，`apps/admin-next/package.json` 精确锁定版本）是给页面元素做标注、再复制成结构化 Markdown 交给 Coding Agent 的 React 工具栏。面板把它集成为正式构建里也能用的开发者工具，由 `developer.agentation` 控制，缺省关闭：

- **加载路径**：`apps/admin-next/src/routes/__root.tsx` 在已认证外壳里按 session 的 `agentation` 渲染 `React.lazy` 包住的 `apps/admin-next/src/components/agentation-toolbar.tsx`；该模块静态引入 `agentation`，所以整个库只在独立分块 `assets/agentation-toolbar-*.js` 里，主入口只有一个动态 `import()`。开关关闭或未登录时浏览器不请求该分块。分块加载失败（例如重新部署后旧标签页里的哈希失效）只打 `console.warn` 并渲染空，不进路由错误边界。
- **出网边界**：不传 `endpoint`（MCP 同步）与 `webhookUrl`；工具栏设置里手填的 webhook 也会被 CSP `connect-src 'self'` 拒绝，所以标注只能经剪贴板离开浏览器。库默认不向第三方发送数据，代码里只有指向 agentation.com 的文档链接。以后若要接 `agentation-mcp`，必须同时放宽 CSP 的 `connect-src`，属于安全边界变更。
- **浏览器侧状态**：标注与工具栏设置存在 `localStorage`（`feedback-annotations-<路径>`，库内保留 7 天；`feedback-toolbar-*`），不进数据库、不随退出登录清除。复制内容含路径、选择器、附近文字与部分计算样式，可能带出页面上显示的聊天或配置内容。
- **全局副作用**：工具栏挂载时把 `window.setTimeout` / `setInterval` / `requestAnimationFrame` 换成可冻结的包装（「Pause animations」用），未冻结时直接透传；卸载时先解冻。只在开关打开时发生。
- **正式构建的局限**：库只在 `NODE_ENV === 'development'` 时读取 React 组件名与源码位置，正式构建里标注只有 DOM 路径、文字与样式；Panda 原子类与 `useId` 生成的 id 对定位帮助有限，Coding Agent 通常要按可见文案回查 locale 键再找组件。
- **许可证**：PolyForm Shield 1.0.0，不是 OSI 开源许可：允许使用、修改、分发，禁止用它提供与 Agentation 或许可方含它的产品竞争的产品或服务；分发须附许可证、不得删除声明。`apps/admin-next/vite.config.ts` 的 `bundledLicenses` 插件把 `node_modules/agentation/LICENSE` 输出为 `apps/admin-next/dist/licenses/agentation.txt`，文件缺失时构建失败；Docker 镜像随 `apps/admin-next/dist` 一并分发它。升级 `agentation` 时重新核对许可证文本。

## 前端

```bash
pnpm run admin:build   # 生成 apps/admin-next/dist，供 serve 托管
pnpm run admin:dev     # Vite dev server，监听 127.0.0.1:5273，/api 代理到 ADMIN_API_TARGET
pnpm run admin:test:e2e  # Playwright 浏览器冒烟：登录路径与逐路由渲染（真实 AdminServer + 临时 SQLite + 合成数据）
```

`ADMIN_API_TARGET` 默认 `http://127.0.0.1:8787`。开发代理只把 Origin 精确等于
`http://localhost:5273` / `http://127.0.0.1:5273` 的请求改写为目标的 origin，
其它 Origin 原样转发、由后端跨站校验拒绝（人工验证脚本见
`scripts/admin-dev-proxy-probe.ts`）。生产环境不需要该变量：`serve` 同源托管静态文件与 `/api`。

结构（以下路径相对 `apps/admin-next/`）：

| 文件 | 职责 |
| --- | --- |
| `src/routes/**` | 文件路由（TanStack Router 官方 Vite 插件）：`__root.tsx` 是认证门（login gate）与 Koi AppShell，其余文件对应一级页面与详情页；新增页面在这里加文件，`src/routeTree.gen.ts` 由构建自动生成 |
| `src/lib/api/` | 类型化 fetch 封装（`core.ts` 含 `ApiError`），按 API 领域分模块 |
| `src/components/agentation-toolbar.tsx` | Agentation 工具栏的懒加载入口（独立分块），见 [Agentation 工具栏](#agentation-工具栏) |
| `src/lib/queries.ts` | TanStack Query option 工厂（审计/记忆等快照分页列表经 `snapshotList`，清单以该文件里的调用为准，如 `invocations`、`memories`；Playground 时间线是 infinite query） |
| `src/lib/format.ts` | 格式化与状态色映射 |
| `src/lib/errors.ts` | `errorMessage()`：统一错误文本（`ApiError.code: message`） |
| `src/lib/memory-ttl.ts` | Memo Pad 表单边界与 TTL 天/秒换算纯函数（summary/detail 长度、永久与短期判断） |
| `src/lib/timeline.ts` | Invocation 时间线纯模型（同时间排序、事件锚点 `timelineEventKey`、send 参数解析） |
| `src/lib/invocation-chat.ts` | Overview 对话视图纯模型：在时间线之上按批次（`buckets` + `source_bucket_id`）分组，`send`/`send_reply` 单列为回复，两次回复之间的模型/工具/Agent 事件折成步骤组，并按显示顺序编 `position`；工具步骤与回复按 `tool_call_id` 带上模型实际收到的结果（`tool_result` Agent 消息，失败调用的错误文本只在这里），没有时退回 `tool_calls.result_text`/`result_content` |
| `src/lib/review-export.ts` / `src/lib/review-prompt.ts` | Invocation 批改（Review）快照截断、Markdown 渲染与末尾结构化 JSON 序列化纯模块（固定英文 Agent 提示词模板在 `review-prompt.ts`） |
| `src/stores/review.ts` | 浏览器本地批改草稿 Zustand store（`localStorage` 持久化、格式清洗与跨标签页同步） |
| `src/components/review/**` | Overview 条目批改入口（`ReviewableItem`：悬停或键盘聚焦时显示，无 hover 的设备常显）与 Invocation 详情页批改摘要面板 |
| `src/lib/host.ts` / `src/components/business/chat-label.tsx` | 宿主的前端事实源：`HostKind`（`telegram`/`discord`/`playground`）、`hostChatId`（`host_chat_id ?? telegram_chat_id ?? room_id`）、`hostChatKey`（行一律按 `(host_kind, host_chat_id)` 取键，两个宿主上数字相同的 ID 是两个 Chat）与 `[宿主]` 前缀；所有展示群聊名称的地方只经 `ChatLabel`（`[Telegram] 标题`，无标题时退成 mono 的 ID），宿主名是产品名、不进 locale。未知宿主按它自己的名字显示，不当成 Telegram |
| `src/lib/list-query.ts` | 列表页共享查询参数：`listQuerySearch`（路由 `validateSearch`，把查询值保留为未校验字符串）、`useListQuery` 读写 hook 与 `chatQuery`/`optionalQuery` 字段校验 |
| `src/components/business/**` | 共享业务组件（列表页骨架 ListPageHeader / ListFilterCard / ListToolbar / ListFooter、SnapshotList / SnapshotNotice、TableShell、FormActionBar / SettingRow、StateBadge、JsonViewer、KvList、ConfirmDialog、ChartPanel / TimeSeriesChart、PrivateReasoningTag、DetailError / DetailSkeleton 等），契约见 `apps/admin-next/README.md` |
| `src/pages/*.tsx` | 各页面组件，一文件一页（路由挂载见 `src/routes/**`）；页面清单以目录为准，各页语义见本文对应小节 |

前端约定：

- 凡是 `?chat=` 都是**某个宿主自己的**原生 Chat ID，宿主由同一个 URL 的 `host` 参数指定，Telegram 缺省（链接里省略），所以 Discord 出现之前的深链不变。只列一个宿主的列表（Messages、Contexts、Memories、Dictionary、Chats）在部署有 Discord 段时出现宿主切换（`HostSelectField`/`HostTabs`，查询 `GET /api/discord` 的 `discord_section_present`），跨宿主的列表（Invocations、Group memory、Alarms、Recurring alarms）有「全部」选项；`ChatFilter` 按所选宿主列 Chat（`GET /memories/chats?host=`），跨宿主列表里选「全部」时两个宿主的 Chat 都列，建议项带宿主（`discord:<id>`），选中即同时设好 Chat 与宿主；手输的 ID 输入时不猜宿主，提交时才判定（只有 Discord 频道有这个 ID 就读作 Discord，两个宿主都有则输入框拒绝提交、要求先选宿主），Playground 没有 Chat ID、Chat 输入框停用，`HostSelectField` 只要 `host` 条件非空就不隐藏；ID 按所选宿主校验（Telegram 有符号整数、Discord 17 到 19 位 Snowflake 字符串）。侧边栏的 Discord 分组有「频道」行（`/chats?host=discord`），高亮按 `host` 查询参数区分 Telegram 的「会话」与 Discord 的「频道」（`activeNavValue`）。Chat 管理页 `/chats?host=discord` 复用同一套表格与对话框（Discord 没有 Topic、主动回复与入场闸门，对应入口与对话框不出现；`participation` 的开关是 `at_only`），连接页 `/discord` 是 `/telegram` 的对应物（token、消息批次与其他机器人开关，`PUT /discord`、`PUT /discord/bucket-timing`、`PUT /discord/bot-messages`）。Discord 的 Snowflake 在前端始终是字符串，不经 `Number()`/`parseInt`。
- Prompts、Dictionary、Memories、Group memory、Messages、Invocations、Alarms 七个页面（以及 Contexts 与 Recurring alarms 两页，它们不在 Chats 页的跳转菜单里）通过 URL `chat` 查询参数管理 Chat 范围：路由的 `validateSearch`（`apps/admin-next/src/lib/list-query.ts` 的 `listQuerySearch`）把查询值保留为未校验字符串，页面侧 `chatQuery(value, host)` 按该页的 `host` 校验 chat ID，非法值退回「无筛选」；筛选改动经 `useListQuery` 的 draft/apply 写回 URL，可直接收藏或分享深链（如 `/messages?chat=123456789`）。Chats 页每行的「打开相关页面」菜单按目标语义携带 Chat ID：Prompts 用配置 ID（`/prompts?chat=<配置 ID>`），其余六个页面用运行时 Chat ID（`runtime_chat_id`），二者仅在 Chat 迁移后不同。Router 在 `apps/admin-next/src/main.tsx` 覆盖 `parseSearch`/`stringifySearch` 为纯字符串查询串（默认 JSON 序列化会把纯数字值解析成 number 并把字符串重写成 `%22…%22`），面板所有查询参数都是扁平字符串。
- 替换列表内容的详情页使用非嵌套路由文件（如 `image-generations_.$generationId.tsx`），与列表并列挂到根布局；URL 仍是 `/image-generations/:generationId`。只有需要在父页 `Outlet` 中显示的内容才使用嵌套文件，避免详情匹配成功却只渲染列表。
- 业务页面一律 `useQuery` / `useInfiniteQuery` 并显式渲染 loading / error / data
  三态，**禁止 `useSuspenseQuery`**（401 会在渲染期抛出并落进路由错误边界，
  产生无法恢复的死屏；显式状态分支把错误留在页面内展示）。
- 受保护请求的 401（`unauthenticated`）由 `apps/admin-next/src/lib/query-client.ts` 的全局
  cache `onError` 统一处理：失效 session query，让认证 gate 回登录页；登录 /
  改凭据的 `invalid_credentials` 等 401 属于表单错误，必须留在表单内，
  判定按错误 code 而不是 status。
- 详情页 loading/error 复用 `apps/admin-next/src/components/business/detail-state.tsx` 的
  `DetailSkeleton` / `DetailError`，错误行显示 `ApiError.code: message`。
- 页面滚动由 `html` 的 `overflow-y: auto` 承担；`body` / `#root` 保留全高布局，但不作为页面滚动容器。Base UI 打开 modal 时锁定同一个 viewport scroller，避免锁住固定一屏高的 `body` 后裁短长页面、把滚动位置归零；不要在弹窗事件里用 `scrollTo` 补偿。
- 所有弹层（`Dialog`、`ConfirmDialog`、`Drawer`）由页面常驻渲染，打开与否是独立于目标数据的 `open` 状态：关闭只把 `open` 置 false，标题与正文继续读保留的快照，退出过渡（Koi 300ms opacity/transform）期间不清空。需要每次打开重置的表单把 Dialog 外壳与内层表单分开，用每次打开递增的 `key` 重挂内层；重挂 Dialog 根会让 Base UI 直接跳过进出过渡。唯一例外是 API 密钥明文：关闭时必须立即清除，允许展示弹层在退出期间只剩外壳与标题。

Overview 的 Bot status 卡片显示当前 `sleeping`/`awake`、`sleep_until`，睡眠时提供带确认的 `Wake now` 操作，并显示所有 `chat_pause` Chat 的名称或 ID（带宿主前缀）与暂停时间；连接状态一栏 Telegram 一行常在，Discord 一行在部署有 Discord 段（或连接状态不是 `disabled`）时出现。

Settings 页有一张 `Configuration file` 卡片：显示 generation、active hash 与 file hash、待重启字段列表与 last error，并提供 `Apply config file` 按钮（调用 `POST /config/apply`），成功或失败后都刷新配置状态。

模型相关分成两页。**Models 页**（`/models`）只回答“哪个模型做哪项工作、以多大 thinking 强度”：Agent model、Vision model 与 Tool Model 各一张卡片（`apps/admin-next/src/components/models/roles/cards.tsx`），每张有 “Model” 与 “Thinking effort” 两个 Field（控件名取自 Field 标签，三张卡靠 region 名区分）。“Model” 按 Provider 分组、可搜索，只列能做这项工作的模型：Agent/Tool 要 text，Vision 要 image；Tool 首项 “Inherit Agent model”。“Thinking effort” 只列该模型接受的级别。改动先是草稿（`apps/admin-next/src/components/models/roles/draft.ts` 只记被改过的值，未改的角色跟随刷新后的文件）：换模型时档位按服务端同样的规则推导——Agent 取新模型最弱档，Tool 保留仍被接受的档位否则取最弱档，Vision 在旧模型推理且档位仍被接受时保留，否则取新模型默认（接受 `low` 取 `low`，否则最弱的非 `off` 档）；继承中的 Tool 显示 Agent 草稿的档位并禁用、注明 “Follows the Agent model”；不推理的模型档位禁用并注明 “This model has no thinking effort to adjust”。未保存的改动由 `FormActionBar` 计数，可放弃或保存。保存（同目录的 `save.ts`）按 Agent → Vision → Tool 依次写入，每步带上一步产生的 revision：新 Agent 模型先 `PUT /model`（响应带写入后的 `revision`，下一步直接沿用），草稿档位与服务端重置后的档位不同时再 `PUT /thinking-level`；Vision 用一次 `PUT /vision` 连同 `thinking_level` 写入；Tool 用 `PUT /tool-model`。中途失败时已写完的角色从草稿移除、其余保留，保存栏显示部分保存的错误；全部成功后显示 “All changes saved”，Agent 切换重置了 Chat 档位时弹窗列出。新 Agent 模型被 `model_in_use` 拒绝时（Agent 最先写，此时什么都没写入）弹出终止确认框：确认后带 `abort_running: true` 重新保存同一份草稿，取消则草稿保持未保存，见「模型切换立即生效」。没有 Provider 时整页是引导去添加的空状态。

**Providers 页**（`/providers`）是 Provider 与模型的管理器：Provider 按 “In use” / “Not in use” 分组，在用 Provider 的 “Delete provider” 禁用。连接区：builtin 只读展示供应商名、API address 与 API format，custom 可编辑这两项；custom 的 API format 选为 OpenAI (Responses)（`openai-responses`）时，连接区与新建向导都显示警告：大多数供应商不支持该格式，不确定时选 OpenAI (Chat Completions)；API Key 与 header 值一律 `type="password"` 且没有查看按钮，提示 “Saved; leave empty to keep it”；API address 一改动，key 与所有 header 值立刻变成必填：key 为空时点保存，API Key 字段直接显示校验错误并获得焦点，不另起 Alert。“Fetch models” 是发现 + 元数据预览：弹窗一打开就用已保存的连接与 key 拉取列表（`POST /providers/discover` 的 `{ alias }` 模式，没有临时 key 模式），连接字段还没应用时直接显示 `connection_not_applied` 等错误，“Fetch again” 重新拉取；另有 “Add manually”。每个模型行有 “Use as” 一组切换按钮（`apps/admin-next/src/components/models/roles/buttons.tsx`，`fieldset` 命名为 “Use <id> as”）：只列该模型能做的工作（Agent、Vision 要 image、Tool），按下态（`aria-pressed`）表示它现在担任这项工作，点一下未按下的就把这项工作交给它（与 Models 页同一组写入；Tool 沿用 Models 页的档位规则），按下态再点不做任何事，撤换只能交给别的模型或在 Models 页恢复继承。测试结果附 First response/total，行内检查与批量测试的规则见上文 `POST /providers/health-check`；担任任一工作的模型禁用删除；列表分页。编辑弹窗里元数据字段带来源标签与匹配来源；勾选 Supports thinking 后出现 thinking levels 复选框，全部不勾即沿用默认档位；compat 三态只显示当前 API 适用的字段；tool-schema 三态（`Automatic` / `Simplified`）对所有 API 都显示——它由运行时读取，不是 compat。草稿行对推理模型多显示一项 “thinking levels”（级别列表或 “default levels”）。草稿的确认规则（“N to confirm”、“Accept these values (N)”、「将按不支持思考添加」提示）见上文「Models 页写端点」；有空缺关键字段的草稿必须进编辑弹窗填写。Providers 页及其弹窗一律不显示原始配置键名或枚举值（用户决定）；所有标签来自 locale key（`apiFormat`、`kind`、`modality`、`compat` 等组）。

两页的写入全部热应用，模型行没有待重启徽标；两页共用待重启横幅与 “Restart now” 按钮（服务于其它 restart 字段，部署方未声明进程监督时隐藏），点击后界面会断开并轮询等待服务恢复。保存反馈在没有待重启字段时为 “Applied”；已有其它待重启字段时为 “Saved, restart required”。

Providers 页的模型编辑对话框保持挂载，打开与关闭交给 Koi 的 `open` 过渡；关闭期间保留模型快照与表单内容，退出动画结束后才由组件库移除弹层。每次打开只按新会话 key 重置内部表单，取消后的草稿不会带入下一次编辑；保存成功或 revision 冲突同样走关闭过渡。

Providers 页的模型复选框由批量测试与批量删除共用，跨分页与供应商保留选择；全选作用于当前供应商的全部模型。“删除所选”确认框显示数量及带供应商的模型清单，调用一次 `POST /providers/models/delete`。选中担任 Agent、Vision 或 Tool 工作的模型时禁用删除并提示先取消勾选或改派工作；选中超过 200 个（服务端单次上限）时同样禁用并提示减少勾选，不拆成多次请求；Chat 引用仍由服务端校验。成功后清除已删除项的选择并刷新配置视图；失败时保留整批选择与错误信息。

删除最后一个模型时保留供应商连接、密钥与 header 配置，模型列表可为空；空供应商不向运行时注册任何模型，仍可再次获取或手动添加模型。

Tool session 详情默认打开 Overview 时间线：按时间合并冻结消息、Invocation 生命周期、Model Call、Tool Call 与 Agent transcript；消息正文和 `send` 参数中的发送内容直接展示，Tool 结果与完整参数按需展开。失败的 Model Call 同时展示稳定错误码，并可展开查看经密钥脱敏的完整 Provider 错误详情。Assistant 文本显式标注为私有推理，只有 `send` Tool 会发往 Telegram；assistant 行的思考过程（CoT）与作为本轮 response 的文本分开展示（折叠的 “Thinking” 区块），Agent transcript 表格与时间线卡都适用。

Invocation 详情页订阅与列表同一个「自动刷新」开关下的 `/api/live/invocations/:id`，每次事件重取 `invocationQuery`，因此骨架屏、当前标签页、展开的 Tool/模型行与滚动位置都不动；重取失败（面板重启、部署、网络抖动）时保留已在屏幕上的数据并继续看流，只有 404（Invocation 已删除）才切到错误页，所以下一次事件或轮询就能恢复。列表侧的刷新规则与 `refetchOnReconnect` 约定见「列表快照分页」。详情页的「自动刷新」与「自动滚动到底部」两个开关在 `apps/admin-next/src/components/invocations/live-controls.tsx`。「自动滚动到底部」默认关闭、同样存在 `surowan-admin-ui`（`invocationAutoScroll`）：打开时立刻滚到页面底部，之后每当 `invocationQuery` 带回**新的**数据（结构共享下对象引用变了，即有新的 Tool/模型调用、发送或状态变化）就再滚一次；滚动挂在一个随变化重新挂载的锚点的 callback ref 上，所以在 React 提交新行之后才量高度。打开页面时的首份数据只标记起点，不会自己跳到底部；开关关着时到达的变化也不补滚。

详情页 Summary 面板在 `resume.available` 为真时显示「Resume」按钮（`apps/admin-next/src/components/invocations/detail-header.tsx`）：一次点击即 `POST /invocations/:id/resume`，不弹确认，成功后提示并跳到新 Invocation；失败用服务端 `message` 提示。无论成败都刷新详情与列表查询，被拒（例如另一位管理员已先续跑）时过期的按钮随即消失。存在续跑关系时，Summary 多出「Resumed from」/「Resumed by」两行链接。

Messages 列表与消息详情的 Revision 在发送者姓名旁显示可复制的发送者 ID（Discord 行是 `host_sender_id`，标为 `Discord user ID`，消息号列显示 `message_no`、详情另列 `discord_message_id`）；Telegram 行：个人账号标为 `Telegram user ID`，匿名/频道身份标为 `Telegram chat ID`。消息自己的那列明确标为 `Telegram message ID`。Invocation 的 Overview 消息卡与 Frozen context 的 Sender 列从冻结快照 `sender.id` 显示 `Telegram sender ID`，不拿当前用户资料替换历史快照；旧快照缺少 ID 时显示 `—` 并隐藏复制按钮。`CopyableValue` 共用剪贴板交互：复制成功/失败显示 toast；浏览器拒绝或不提供剪贴板时提示选中 ID 手动复制，复制不产生 Admin API 写请求。四种语言的文案保持同步。

### Invocation 批改（`/reviews`）

纯前端能力，没有对应的 Admin API 端点、数据库表或服务端状态：

- **本地持久化与跨标签页同步**：Zustand store（`apps/admin-next/src/stores/review.ts`）通过 `persist` 写入浏览器 `localStorage`（key `surowan-admin-review`，`version: 1`），退出登录不会清空。读取与 rehydrate 时对未知版本、损坏 JSON 或字段不匹配的条目做静默清洗与丢弃（保留同批合法条目），绝不触发路由错误边界。模块级监听 `window` 的 `storage` 事件并调用 `persist.rehydrate()`，且正常写操作前同步重读，确保多开标签页批改同一批或不同 Invocation 时互不覆盖。若 `localStorage.setItem` 因配额或浏览器策略抛错，模块标记未落盘内存态、跳过后续写前 `rehydrate()`（且 `getItem` 抛错时保留当前内存态），避免新评论把上一条仅存于内存的评论冲掉，并在连续失败周期内首次弹出错误 toast 告知仅在关闭当前标签页前保留。
- **事件快照与字数上限**：Overview 对话视图里的每个条目（`context_message` 消息气泡、`send`/`send_reply` 回复气泡、步骤组里的 `tool_call`/`agent_message`/`model_call` 步骤；成功的模型调用、工具结果与空的助手轮次默认隐藏，带批改意见时才显示，所以旧锚点不会在页面上丢失）以及详情页摘要下方的 `InvocationReviewPanel`（`apps/admin-next/src/components/review/`，详情视图按 `invocation.id` 设 `key` 以在客户端切换不同运行记录时重置未保存输入框）均可添加、编辑或删除批改意见（支持 `Ctrl/Cmd+Enter` 保存，保存空白即删除；当某次 Invocation 既无事件意见也无整体评价时自动移出草稿）。单条意见、整体评价与全局 Goal 上限均为 4,000 字符；每条事件意见存储与语言无关的结构化字段（`subject` 为工具名 / Agent 角色 / `provider/model` / 发送者名称，以及模型调用的 `attempt`），保存时截取最多 280 字符（超出加 `…`）的短摘录（`send` 取发送文本或 `sticker <ref>`，其余工具调用取 `arguments_json`；Agent 消息取 `text`；Model Call 取 `provider/model · state (error_code)`；Context 消息取发送者与正文/说明），并记录 `timelineEventKey` 锚点与对话视图中的显示序号 `position`（历史消息在前，再按批次依次是消息、步骤与回复）。
- **批改汇总与导出（`/reviews`）**：位于导航 **Activity** 组 `Tool sessions` 之后（`apps/admin-next/src/routes/reviews.tsx`、`apps/admin-next/src/pages/reviews.tsx`）。按 Invocation `createdAt` 升序列出草稿中的每次运行及其按 `position` 排序的事件意见（根据结构化字段渲染当前界面语言的事件标题），支持选择导出用途（`tune` 调优此机器人 / `develop` 开发者反馈）、填写改进目标（Goal）、折叠预览生成的 Markdown、单条编辑/删除或整次运行移出草稿，以及独立确认的「清空草稿」。
- **导出即清空与结构化 JSON 尾块**：`apps/admin-next/src/lib/review-export.ts` 的 `buildReviewMarkdown(draft, generatedAt)` 生成固定英文提示词模板（引导挂载 `surowan-utils` CLI 或 `surowan-mcp` 的本地 Coding Agent 先做只读鉴权检查、拉取审计与当前 Prompt，再按操作员批改语言的原始语种回复；`chatLabel`、`chatRef`、发送者名称、工具名、`provider/model`、`ref` 与时间戳均压平为单行并包裹在反引号数量严格长于内部反引号串的 CommonMark 行内代码跨度中，摘录与 JSON 代码块同样动态加长围栏以防注入），并在文档末尾追加 `## Review data (JSON)` 代码块（`format: "surowan.invocation-review"`、`version: 1`，含英文 `label` 及结构化 `subject`/`attempt`，保留供未来面板重新导入及给 Agent 作结构化输入，当前尚不支持重新导入 UI）。点击「Copy Markdown」或「Download Markdown」（文件名 `surowan-review-YYYYMMDD-HHmmss.md`）均先弹出 `ConfirmDialog`，明确告知导出后将清空本浏览器中的批改草稿且暂不支持重新导入；仅在确认且导出动作完成后才清空草稿并弹出成功 toast——复制模式下若 `navigator.clipboard.writeText` 失败则保留草稿并提示错误，若写入期间其他标签页修改了草稿则保留新草稿并弹出提示 toast。

### 界面文案

- `apps/admin-next/src/locales/en/` 是源目录，`zh-CN/`、`de-DE/`、`ar/` 逐键镜像，键名或嵌套漂移在 `pnpm run check` 报错。注解来自 `apps/admin-next/src/locales/catalog.ts`：`Catalog<T>` 要求镜像 English 的每个键与叶子类型，并额外允许 English 复数基名（`*_one` / `*_other`）的 CLDR 变体后缀；`CompleteCatalog<T>` 要求六种形式齐全，阿拉伯语的文件用它（阿语 CLDR 需要 `zero`/`two`/`few`/`many`）。新增语言只改 `apps/admin-next/src/lib/i18n.ts` 的 `LANGUAGES`/`LANGUAGE_LABELS`/`LANGUAGE_DIRECTIONS` 与 `apps/admin-next/src/locales/resources.ts`。
- 依赖：方向与长文案依赖 Koi 0.6.0 起的能力（`DirectionProvider`、`Icon` 的 `mirrored`、Drawer 的 `start`/`end`、可换行的 Button/Badge/Tag），`@tuuject/koi-react` / `@tuuject/koi-tokens` 的精确版本以 `apps/admin-next/package.json` 为准。
- `count` 驱动的键分两类：English 已用 `_one`/`_other` 的复数族，和 English 仍是单数形式但带 `{{count}}` 的键（如 `'{{count}} model call(s)'`）。Arabic 对两类都给齐六种 CLDR 形式（`Catalog` 允许任意字符串键的 `<key>_zero`…`_other`，`CompleteCatalog` 要求 English 复数族必须全有）；`apps/admin-next/src/locales/catalog.test.ts` 从 English 文本里的 `{{count}}` 推导这些基名，断言 Arabic 六种形式齐全，并按各语言的 `Intl.PluralRules` 校验 `count` 0/1/2/3/11/100 取到的正是对应形式；同时校验插值变量与 `<time>` 等标记在四种语言间一致。调用方按 `count === 1` 手选 one/many 的三对键（`oneModel`/`manyModels`、`onePending`/`manyPending`、`addOne`/`addMany`）在 Arabic 用「标签 + 数字」的中性写法，测试里作为显式例外列出。
- 中文界面用中文术语：Invocation 称「运行」（列表页「运行记录」），Chat 称「会话」，Topic 称「话题」，Conversation Context 称「上下文」，Prompt 称「提示词」，Bucket 称「消息批次」，Sticker 称「贴纸」，Bot 称「机器人」，agent 角色的模型称「主模型」，Hold/Release 称「暂存/放行」，Passkey 称「通行密钥」；登录状态不叫「会话」。德语用正式的无人称祈使式（「Änderungen speichern」），阿拉伯语用 MSA；技术标识（API key、模型/供应商 id、配置键、枚举值、URL、路径、命令、`pwblob://`）与品牌名不翻译。
- 状态、消息与媒体类型、模型调用角色、思考强度经 `apps/admin-next/src/lib/format.ts` 的 `stateLabel` / `kindLabel` / `roleLabel` / `thinkingLevelLabel` 从 `common.*` 目录取文案，不直接渲染枚举原值；目录里没有的值回退为原值。
- 页面只写帮助当前操作的文字：核心内容、单位、空状态、缺失数据提示与操作后果。功能原理、用法和限制不写在页面上，也不出现配置键、文件名、工具名或内部代号。
- 行内元信息用布局间距分隔，不用中间点。

### 语言、方向与双向文本

- 方向的唯一事实源是 `apps/admin-next/src/lib/i18n.ts` 的 `LANGUAGE_DIRECTIONS`（`ar` 为 `rtl`，其余 `ltr`）与 `directionFor()`；`i18n.on('languageChanged')` 在 `document.documentElement` 上同步 `lang` 与 `dir`，`setLanguage()` 只写 `localStorage` 的 `admin-language`，因此切换不需要重载。组件用 `useTextDirection()`（`apps/admin-next/src/components/app-direction.tsx`）读方向；`apps/admin-next/src/main.tsx` 用 Koi 的 `DirectionProvider`（`@tuuject/koi-react` 的 `direction` 入口，自身不渲染元素）包一层，浮动面板的摆放、键盘行为与 Koi 写在自己 portal 上的 `dir` 都读它。CSS 方向仍由 `<html dir lang>` 提供，因此应用不直接依赖 `@base-ui/react/direction-provider`。功能代码里没有 `isArabic`/`i18n.language === 'ar'` 分支。
- 顶栏语言控件是 Koi `Menu`，四个语言各自用本语言名，当前项标记；`Panel preferences` 的 `Select` 列出同一份 `LANGUAGES`。
- 阅读方向相关的样式一律用逻辑属性（`textAlign: 'start'`、`marginInlineStart`、`insetInlineEnd`、`borderInlineEnd*`、`paddingInline*`）。真正物理的东西（安全区 `env(safe-area-inset-*)`、窗口控制条 overlay 的左右内缩）保持物理方向并加一行注释说明原因。
- 两个图表是刻意的 LTR 岛：24 小时「活跃时段」条与 recharts 折线图在阿拉伯语界面里仍是 `dir="ltr"`，时间轴不镜像，也不半镜像；活跃时段图的星期标签列用 `max-content` 随内容（阿语没有 CLDR 缩写，是完整星期名），与刻度行共用一个网格，标签永远在 LTR 岛之外。
- 方向性图标用 Koi `Icon` 的 `mirrored` 属性（`.koi-mirror`，`:dir(rtl)` 下 `transform: scaleX(-1)`）：`apps/admin-next/src/components/icons.tsx` 的 `icon(data, mirrored)` 只为方向性图标传 `true`（前进箭头、退出括号），`NextIcon`/`ForwardIcon` 直接复用 Koi 自己已标记的方向图标。应用里没有自己的镜像类或包装组件，也没有第二个 `scaleX(-1)`。需要同时旋转的图标（展开 chevron）仍用独立 `rotate` 属性，好让镜像的 transform 继续生效。移动端导航 Drawer 用 Koi 的逻辑边 `side="start"`，RTL 下从右侧滑出。Koi 的 Pagination/Breadcrumb chevron、Switch thumb、Tabs 指示器与 Menu/Popover 摆放由设计体系自己处理，应用不做补偿。
- 双向文本规则（`apps/admin-next/src/components/business/bidi-text.tsx`、`apps/admin-next/src/components/business/time-text.tsx`）：技术字符串用 `<TechText>`（`bdi dir="ltr"`，标记隔离，不加控制字符，复制得到原串），时间戳统一用 `<TimeText value=… />`（`TimeText` 内部就是 `TechText` 包住 `formatTime`）在渲染点隔离；用户产出的自由文本在渲染它的元素上加 `dir="auto"`；聊天标题为空时回退的 `telegram_chat_id` 走 `TechText`，不留普通数字串。表格单元格**不用** `unicode-bidi: plaintext`：那会让单元格按各自段落方向对齐，数字/徽章/id 单元格与表头分属两边；列对齐跟随表格方向，技术内容在单元格内隔离即可。译文句子里插入的时间戳用 react-i18next 的 `Trans` + `<time>{{time}}</time>`（四种语言目录都带该标签），由 `components={{ time: <TechText /> }}` 提供隔离，因此选中/复制得到的是原句，不含 FSI/PDI 控制字符；目录里没有保留任何 `isolateLtr` 之类的字符串级控制字符方案。技术输入（URL、API key、模型 id、header、JSON、路径、cron、id、数字）带 `dir="ltr"`，自由文本输入与 textarea 带 `dir="auto"`；阅读用的用户内容（Telegram 消息、memo、Prompt）同样 `dir="auto"`。CodeMirror 里 JSON 固定 LTR，Markdown Prompt 用 `EditorView.perLineTextDirection` 加 `.cm-line { unicode-bidi: plaintext }`，逐行判定方向。表格表头在原始列宽下换行（`TableShell` 的 header class：`white-space: normal` + `hyphens: auto`，词内断行只作最后手段 `overflow-wrap: break-word`），长语言表头按音节折行而不是压到相邻列上；单元格同样带 `hyphens: auto`，坏断词前先按音节断。列宽与表格 `minWidth` 不随语言调整，只有 en 自己就需要的最小宽度例外（`api-keys` 的 Name 列、`stickers` 的 Index state 列）。
- 布局压力测试：德语（长词与文本膨胀）与阿拉伯语（RTL 与双向文本）是设计体系的压力样本。改动界面时用这两种语言人工走查代表性路由（shell、列表、表格、表单与长文编辑器），检查页面不横向溢出、按钮/标签/表头/表格单元格的文本不溢出自身盒子，并检查 RTL 下的侧边栏位置、对话框/菜单/Select 面板落在视口内、语言菜单切换不重载且持久化、技术字符串隔离与输入方向。浏览器冒烟不承担这些检查。语言本身不是需求：不从 Koi 组件内部找缺陷的应用层绕行，Koi 的问题交给设计体系修。

## 数据表

迁移 `src/store/migrations/003_admin.sql`：

| 表 | 用途 |
| --- | --- |
| `admin_users` | 用户名、Argon2id hash、创建/更新/最近登录时间 |
| `admin_sessions` | Token SHA-256 摘要、所属用户、创建/过期/最近活动时间 |

`admin_sessions.user_id` 级联删除；`admin_sessions_expiry_idx` 支撑过期清理。两张表不参与 `purgeExpiredData` 的在线保留窗口（`retention.online_days`）——管理员账号不是会话数据。`last_seen_at` 在认证时刷新，但距上次写入不足 60 秒时不落盘（面板轮询下避免每个请求一次 fsync 写入），显示精度不影响会话语义。

迁移 `src/store/migrations/028_admin_api_keys.sql` 建立 `admin_api_keys`：每行一个程序化 API key，`token_hash` 只存明文的 SHA-256 摘要（UNIQUE），`prefix` 是展示用前缀，`created_at`/`last_used_at`/`revoked_at` 记录生命周期；撤销设置 `revoked_at` 而不删除行，`last_used_at` 在每次通过鉴权时刷新（包括随后被权限面拒绝的请求）。该表与 `admin_users`/`admin_sessions` 一样不参与在线保留清理。语义见「程序化 API 密钥」。

迁移 `src/store/migrations/032_admin_passkeys.sql` 建立 `admin_passkeys` 并给 `admin_users` 补 `webauthn_user_id`（唯一，默认随机 16 字节 hex）：每行一个 WebAuthn 凭据，`credential_id` 全局唯一，`public_key`/`counter` 用于验证与防重放（登录以乐观锁更新 `counter`），`rp_id` 记录注册时的依赖方——key 只对注册它的 `rpId` 生效，换域名后旧 key 不可用；`name` 1–80 字符（CHECK 约束）。`user_id` 级联删除；`createOrResetAccount`（`admin-account` CLI 的落点）在空表建号、已有唯一管理员时改用户名与密码，并总是删除该账号全部 Session，只有 `--revoke-passkeys` 才删除全部 passkey；不触碰 `admin_api_keys`，也不签发 Session。该表不参与在线保留清理。语义见「Passkey 登录与凭据」。

Bot 管理员白名单不是数据库表：迁移 `src/store/migrations/026_drop_bot_admins.sql` 删除了旧表 `bot_admins`（迁移 `008` 引入），唯一事实源是配置文件里的 `telegram.admins`（Discord 是 `discord.admins`，用户 ID 是 Snowflake 字符串）。Admin Panel「Bot admins」页面按 `?host=` 分 Telegram 与 Discord 两个标签（侧栏 Discord 分组的「Bot admins」就是 `/admins?host=discord`），经配置写端点增删对应列表并热应用。Bot 管理员决定谁能执行 `/pause`、`/resume`、`/model`、`/effort` 与 `/cut_topic`，与面板登录账号无关。

迁移 `src/store/migrations/034_dictionary.sql` 建立 `dictionary_entries`（辞典词条）并把 `model_calls` 的 `role` 约束扩展为包含 `tool`（Tool Model 辅助调用）。表结构、索引与作用域约束见 [data-layer.md](data-layer.md#dictionary_entries迁移-034)；注入与工具边界见 [dictionary.md](dictionary.md)。

## 验证

测试命令、覆盖契约与浏览器冒烟范围见 [verification.md](verification.md) 的「静态与单元验证」「Admin Panel 冒烟」与「Admin Panel 浏览器 E2E」三节。
