# 运行与运维

## 运行时依赖

必需：

- Node.js ≥24.0（type stripping 默认开启，直接执行 `.ts`）
- FFmpeg 与 FFprobe
- Python
- `lottie` Python package，提供 `lottie_convert.py`
- Provider API key
- Telegram Bot Token（可选；没有它时 Telegram 停用，只运行 Admin Panel 与 Playground 虚拟房间）

数据层使用 `better-sqlite3`（原生模块，随 `pnpm install` 安装），只用随包发布的 prebuilds：`pnpm-workspace.yaml` 的 `allowBuilds` 在仓库级禁用了它的构建脚本，本地检出与 Docker 构建同样适用，没有匹配当前平台的 prebuild 时不会自动从源码编译（Docker 的生产安装另外带 `--ignore-scripts`）。

macOS（Homebrew）：

```bash
brew install ffmpeg python
python3 -m pip install --user lottie
```

Debian/Ubuntu：

```bash
sudo apt-get install -y ffmpeg python3 python3-pip
python3 -m pip install --user lottie
```

Linux/macOS 要求 `lottie_convert.py` 本身在服务 PATH 中（`pip --user` 装到 `~/.local/bin`，确认它在 PATH 里）。Windows 是次要开发环境：`scoop install ffmpeg-essentials python` 后 `python -m pip install lottie`，运行时通过 Python 执行 `lottie_convert.py`。

安装后确认 `ffmpeg`、`ffprobe`、`lottie_convert.py` 都能解析。TGS 流程先导出 SVG 再交给 Sharp，因此不需要 CairoSVG、Pillow 或 Glaxnimate。

## 初始化开发环境

```bash
# 在仓库根目录执行
pnpm install

# 生成 src/manual/ 用户手册文档包（gitignored）；来源与跳过它的后果见下方「开发命令」
pnpm run manual:prepare

# 本地 Secret 写进仓库根目录的 .env.local（已 gitignore；CLI 启动时自动加载
# .env.local 与 .env，真实环境变量优先、.env.local 压过 .env），或在 shell 里 export。
# 一键生成 dev-data/config.jsonc 与起步 agent-prompt.md（DeepSeek deepseek-flash 同时做 agent 与 vision）：
# 必需 SUROWAN_DEV_CHAT_IDS（逗号分隔）、TELEGRAM_BOT_TOKEN、DEEPSEEK_API_KEY，缺失时打印配置说明并退出；
# 后两者只以 env SecretRef 写入。可选 SUROWAN_DEV_ADMIN_IDS；设置了 BRAVE_API_KEY 才加入 Brave MCP。
# 可选 DISCORD_BOT_TOKEN 与 SUROWAN_DEV_DISCORD_CHANNEL_IDS（逗号分隔的频道 Snowflake，按字符串写入）：任一设置就在 Telegram 旁边加一个 discord 段；
# 列表里有不合法或重复的 ID 时先报错退出，不改写已有的 config.jsonc。
# 已有 config.jsonc 时需加 --force 覆盖；已有 prompt 文件始终保留。
pnpm run dev:seed            # 或 pnpm run dev:seed -- --dir <目录> --force
node src/cli.ts check-config --config dev-data/config.jsonc
node src/cli.ts doctor --config dev-data/config.jsonc
```

`dev-data/config.jsonc`、`dev-data/key.json`、数据库、媒体和备份已由 `.gitignore` 排除（任意位置的 `key.json` 也被排除）。`config.jsonc` 不含 Secret，排查配置时读它即可；Secret 值只在 `key.json`、环境变量或外部命令里，不要读取或复制到受版本控制的示例或文档。

## 开发命令

命令清单见 [AGENTS.md 的 Build, Test, and Development Commands](../AGENTS.md#build-test-and-development-commands)。各命令的用途与边界：

- 包管理器为 pnpm（`pnpm-lock.yaml`）；运行时为 Node.js ≥24，测试运行器为 vitest（`pnpm test`），CLI 入口为 `node src/cli.ts …`。
- `pnpm run manual:prepare`：从 `apps/docs/content/en/docs` 打包英文用户手册 Markdown 与索引到 `src/manual/`，中文正文在 `apps/docs/content/zh/docs`、不进镜像（gitignored，Docker 构建自动执行）；未生成时 Bot 仍可启动，但文档能力退化为 `unknown_space`，`doctor` 判为失败。
- `pnpm run skills:sync`：用官方 `skills` CLI 安装 `skills/` 下的仓库 Skill 与 `package.json` 的 `skills` 字段锁定的外部 Skill（装进 `.agents/skills/`、`.claude/skills/`，均 gitignored；哈希记入 `skills-lock.json`）。`pnpm install` 不再自动执行；何时要手动运行见 [Coding Agent Skills](#coding-agent-skills)。
- `pnpm run check`：严格 TypeScript 检查（runtime/Admin/docs）；文档检查前会准备被忽略的版本元数据、字段参考和示例，不输出编译 JS。
- `pnpm test`：运行全部行为测试。
- `pnpm run lint` / `pnpm run lint:fix`：Biome 检查与格式校验；`lint` 只读，CI 中由 `docker.yml` 与 `docs.yml` 的 `verify` job 运行（`npm.yml`、`deploy.yml`、`docs-screenshots.yml` 不跑），`lint:fix` 写回文件后仍需重跑 `lint`。
- `check-config`：只验证 JSONC Schema、语义与引用，输出配置哈希。
- `doctor`：对已配置运行环境执行真实依赖与外部连接探针；运行方式、输出字段与失败排查见 [Doctor](#doctor)，探针清单见 [验证：Doctor](verification.md#doctor)。
- `serve`：启动服务与 Telegram 连接（可用时）；启动时与运行期间每 24 小时各执行一次保留清理（`purgeExpiredData`，读取当前发布的 `retention.online_days`，失败只记日志不中断进程）。白名单字段可在运行中热应用，其余字段需重启，见 [配置变更](#配置变更)。
- `backup`：执行保留清理、SQLite `VACUUM INTO` 备份与轮换；完整性检查属于独立恢复验证。
- `configure`：`src/tui/` 的交互式配置向导，编辑既有配置的 Provider 与 thinking level，可从 Provider `/models` 拉取可路由模型 ID 后写回原文件。要求已存在可加载的配置且 stdin 是 TTY，非交互环境直接报错退出——agent 不要调用它。
- `admin:build`：构建 `apps/admin-next` 生产 bundle（`apps/admin-next/dist`），供 `serve` 静态托管。
- `admin:test:e2e`：Playwright 浏览器冒烟（`apps/admin-next/e2e`），只验证登录路径与每条路由在生产构建产物、生产 CSP 下能渲染且无报错、无写请求；驱动 `admin:build` 产物与真实 AdminServer 子进程，首次运行前需安装 Chromium；CI 的 Docker workflow 构建后会运行同一套件。命令细节见 [verification.md](verification.md#admin-panel-浏览器-e2e)。
- `admin:dev`：启动 Vite dev server（监听 127.0.0.1:5273），`/api/` 默认代理到 127.0.0.1:8787，也可用 `ADMIN_API_TARGET` 指向已运行的 Admin Panel。
- `admin:dev:mock`：一键启动 E2E 测试后端与 Vite 热更新，打开 http://127.0.0.1:5273 即可调试前端；无需 `serve`、真实配置、Provider/Telegram 凭据或预先 `admin:build`。后端复用 `apps/admin-next/e2e/server.ts`，使用回环随机端口与预置测试数据，临时 SQLite/配置不接触 `dev-data/`；启动后终端打印一行 `ADMIN_DEV_MOCK_CODE pwp_…`，这是测试后端用真实 `pairing create --web` 生成的一次性码，有效一小时、只能用一次。在登录页点「Sign in with a one-time code」粘贴它，就会以 `admin` 登录，不绕过认证。`Ctrl+C` 同时关闭两端并清理临时数据，下次启动重新初始化；5273 被占用则报错退出，不终止已有进程。仅用于本机调试，不对外暴露测试钩子；模型等外部能力仍是测试替身，不代表真实服务验收。 全局 agent 模型也指向这个回环上游，所以嘴替页（`/mouthpiece`）能完整走通：上游按 system prompt 认出草稿请求并返回固定草稿（请求里有中文就回中文），在「我的意思」里写 `mock:fail` 则让上游返回 500，用来看失败状态。
- `docs:*`：独立静态文档站；`dev`/`preview` 监听 127.0.0.1:5274，`build` 输出 `apps/docs/dist`，`verify` 检查生产 HTML/Markdown/llms、截图引用与配对的 HTTP 资源。`docs:screenshots` 构建 Admin Panel 后用 Playwright 重新截取双语文档截图，先写进 `apps/admin-next/.docs-shots-staging/`，通过校验才替换已提交的公开资产，需要人工看图后再提交。维护、截图流水线与部署边界见 [apps/docs/README.md](../apps/docs/README.md)。用户可见行为、配置或运维改变时，同步更新相关指南、示例与测试，不把 `agent-doc/` 自动发布到站点。

## Coding Agent Skills

仓库根目录的 `skills/<name>/` 是仓库发布的 Coding Agent Skill，有两类：`surowan-dev-*`（如 `surowan-dev-deploy-production`）供开发本仓库时使用；`surowan-mcp` 与 `surowan-utils` 供外部 Agent 分别经 MCP Server 与 `surowan-utils` CLI 操作已部署的实例。它们都与 Bot 运行时的 System Skills（`src/system-resources/skills/`、插件目录下的 `skills/`）无关。Docker 镜像会整份复制 `skills/`：AdminServer 的 `/mcp` 在运行时读取其中的 `skills/surowan-mcp` 并发布（`src/ingress/admin/mcp/index.ts` 的 `SKILL_ROOT`）。外部使用者可以直接 `npx skills add tuuject/surowan`（或完整 GitHub URL，`--skill <name>` 只装其中一个）安装。

`pnpm run skills:sync` 就是两条官方 `skills` CLI（[vercel-labs/skills](https://github.com/vercel-labs/skills)，精确锁版本的 devDependency）命令：`skills add ./skills -y -a universal claude-code` 装仓库 Skill，`skills experimental_sync -y --agent claude-code --include .` 装外部 Skill。`pnpm install` 不再安装 Skill——新 checkout/worktree 装完依赖后要手动运行一次。

- 仓库 Skill：`skills/` 下每个含 `SKILL.md` 的目录被**复制**到 `.agents/skills/<name>`（canonical，Codex 等读取的通用目录），`.claude/skills/<name>` 是指向 canonical 的软链接；内容哈希以 `sourceType: "local"`、`source: "./skills"` 记入 `skills-lock.json`。复制不是活链接——改了 `skills/` 后要重跑 `pnpm run skills:sync`，并把 SKILL 改动与 `skills-lock.json` 的哈希变化一起提交。`add` 不清理已删除或改名的仓库 Skill，用 `pnpm exec skills remove <name> -y` 从 `.agents/skills/`、`.claude/skills/` 和锁里一并移除。
- 同时指定 `universal` 与 `claude-code` 两个 agent 才会有 canonical + 软链结构；只传一个目标目录时 CLI 会退化为直接复制进该目录、跳过 `.agents/skills/`。
- 外部 Skill：在 `package.json` 的 `skills` 字段声明（语法见 [skills 字段规范](https://github.com/antfu/skills-npm/blob/main/SPEC.md)），必须用 `ref` 锁定 tag（CLI 以 `git clone --branch` 拉取，不认 commit hash；`skills` 字段不接受本地路径，仓库 Skill 只能走 `skills add`）。`experimental_sync` 把它们装进 `.agents/skills/` 再链接到 `.claude/skills/`，内容哈希写入 `skills-lock.json`；它只同步该字段声明的 Skill，不链接 npm 依赖自带的 Skill，也不碰 `skills add` 装的条目。已安装且 `ref` 未变时不联网；改 `ref` 会重新安装，删掉条目会清理对应 Skill。
- tuuject 各项目共用的开发流程 Skill（`tuu-create-feature` 的 worktree 开发、交付与 PR review，`tuu-review-design-prd` 的 PRD 审阅）来自 [tuuject/skills](https://github.com/tuuject/skills)，按外部 Skill 声明。它们只定流程，本仓库的验证命令、提交与 PR 约定仍以 AGENTS.md 为准；要改流程本身去那个仓库改，发新 tag 后在这里更新 `ref`。
- `.agents/skills/` 与 `.claude/skills/` 是生成目录，已 gitignore；`skills-lock.json` 随 `skills` 字段一起提交。`ref` 没变而哈希变了，说明上游改写了 tag，先审查再提交。
- 个人使用的 Skill 用 `npx skills add -g` 装到用户目录；在仓库内不加 `-g` 安装会改写共享的 `skills-lock.json`。
- 不要删除或手改 `skills-lock.json` 来「重新生成」：CLI 只覆盖锁里有记录的目录，`.agents/skills/<name>` 还在而锁里没有它时，该 Skill 会被跳过（只有一行 `Skipped` 警告，CLI 退出码仍是 0），锁文件从此比 `skills` 字段少一条。这样的锁一旦提交，每个新 checkout 都会装上那个 Skill 并出现 `skills-lock.json` 的 diff。处理办法是删掉那个目录再运行 `pnpm run skills:sync`，锁补全后再提交。
- 安装输出里的 `Agent skills awaiting approval` 来自 pnpm 自己对依赖包内 Skill 的审批（`pnpm approve`），与本机制无关；未经审查不要批准。

## 启动与停止

```bash
node src/cli.ts serve --config dev-data/config.jsonc
```

### Telegram 停用

`telegram` 段可以整段省略，或段内不写 `token`；两者都是 Telegram 停用。服务照常启动并保持运行，Admin Panel 与虚拟房间可用，但没有 grammy 实例、不注册 Bot 命令、不删除 webhook、不启动 ingestion、Sticker 同步、Telegram 启动追赶或任何 Telegram 网络请求。`serve_started` 的 `mode` 为 `disabled`、`bot_id: null`。

停用是运行状态而不是启动形态的开关：在面板 Telegram 设置页保存 token 会启动实例并限量补拉；清空 token 会停止实例并作废排队中的 Telegram Invocation。停用本身不发警告。

- Scheduler 的 due / launch、睡眠跳过、回执压制与 claim、图片 worker 与对账只放行连接已就绪的宿主；Telegram 未就绪（停用、网络异常或配置异常）时，Telegram 的 queued Invocation、到期回执与 queued 图片生成保持原样，不会被跳过或执行；timer 照常到点完成，回执留在 `pending`。启动时的崩溃恢复是例外：它只关闭上个进程留下的工作、不执行任何东西，所以按静态宿主范围运行，Telegram 未就绪时也会把死进程的 running Invocation、带 claimed 回执的 queued Invocation 标记为 `process_restart`，并按 `recovery_age` 过期陈旧 Bucket。`createCoreRuntime` 要求传入的 `LongTaskService` 与运行时绑定的宿主集合一致，否则直接报错。
- 配置应用（Admin「应用配置文件」、`/model`）按本进程绑定的宿主校验工具注册表，Telegram 停用不影响面板与房间。
- `admin` 段必填，`admin.enabled` 省略即为 `true`。只有「面板显式关闭，且 Telegram 与 Discord 都停用」才拒绝启动（`Surowan is useless if neither admin panel is enabled nor telegram is configured, and discord is not configured either`）；只配 Discord 能正常启动，Telegram 或 Discord 处于网络异常或配置异常不算停用，照常启动。

启动成功标志：

```json
{"event":"admin_started","host":"127.0.0.1","port":...}
{"event":"serve_started","mode":"disabled","bot_id":null,"config_hash":"..."}
```

Telegram 正常连接时先包含启动追赶完成，`mode` 为 `connected`、`bot_id` 为真实 Bot：

```json
{"event":"startup_catch_up_completed","updates":0,"stored_messages":0,"invocations":0,"at":"..."}
{"event":"serve_started","mode":"connected","bot_id":"...","config_hash":"...","at":"..."}
```

人工前台运行使用 `Ctrl+C`。服务会：

1. 停止 IM 连接：Telegram 的 long polling、Sticker worker 与 Discord 的 Gateway 会话同时开始停止并都等到结算，其一报错只写脱敏日志、不拖累后面的步骤（在此之前先停掉接管请求 watcher、警告服务与保留清理的定时器）。进程关闭只停连接，不作废已存的工作。
2. 停止 Admin Panel HTTP server（同一端口上的 `/mcp` 一并停止）。
3. 最多等待 Scheduler 30 秒。
4. 停止群聊记忆的 sleeping worker。
5. 清空 Telegram、Playground 与 Discord 三个宿主剩余的 typing 状态。
6. 停止 Image worker 与图片服务（它借用 SQLite 连接，必须在关库前落地中断标记）。
7. 停止 MCP Client。
8. 关闭 SQLite。
9. 删除 `serve.lock`，再回滚 `serve.lock.sqlite` 上的独占事务（内核随即释放互斥锁）。

关闭流程是有预算的：第 3 步最多等 30 秒让进行中的 Invocation 自己收尾，到点后用 `shutdown` 中止剩下的工作并等它们落地，再走后面的关闭步骤。前台 `Ctrl+C` 会等满这段时间；容器部署必须让运行时也等得起——`docker-compose.yml` 模板用 `stop_grace_period: 45s`，而 Docker 默认的 10 秒会在排空途中 `SIGKILL`，那次 Invocation 只能在下一次启动被 `recover()` 记成 `process_restart`（`side_effect_started` 时是 `outcome_unknown`）。单个命令可以用 `docker compose down -t 60` 覆盖超时。

不想等这份预算时，前台再按一次 `Ctrl+C`（或对进程再发一次 `SIGTERM`）会立即退出并跳过剩余收尾（信号监听一直保留到上面第 9 步结束，排空期间同样有效），日志 `shutdown_forced` 带信号名，退出码 130（`SIGINT`）/143（`SIGTERM`）；被跳过的 Invocation 同样留给下次启动的 `recover()` 按 `process_restart` 恢复。

不要启动第二份实例。单实例由 `ServeLock` 在 `data_dir` 的 `serve.lock.sqlite` 上持有的 SQLite `EXCLUSIVE` 事务保证：进程退出时内核自动释放它，崩溃、`SIGKILL`、容器重建都一样，所以不存在需要手工删除的陈旧锁。`serve.lock` 只记录持有者的 PID，供人和 `--takeover` 识别，进程不靠它判断实例是否存活。绕过锁会造成 Telegram long polling 竞争、Discord 双实例重复回复和未知副作用。需要替换运行中的实例时用下面的 `--takeover`。

### Discord 停用

`discord` 段与 `telegram` 段独立（可以只配 Discord、只配 Telegram 或两者同时运行），停用规则相同：整段省略，或段内不写 `token`（解析为空串同样算）都是 Discord 停用。服务照常启动，Admin Panel 与虚拟房间可用，但没有 Gateway 会话、不注册 slash 命令、不启动 Discord ingestion 或任何 Discord 网络请求。`serve_started` 总是带三个 Discord 字段：`discord_mode`（`disabled`、`connected`、`network_error`、`config_error`）、`discord_reason`（仅 `config_error`）与 `discord_bot_id`（未连接为 `null`），Telegram 的 `mode`、`bot_id` 不变：

```json
{"event":"serve_started","mode":"disabled","bot_id":null,"discord_mode":"connected","discord_bot_id":"...","config_hash":"..."}
```

停用同样是运行状态：在面板 Discord 页保存 token 就连上，不需要重启进程；清空 token 停止会话并作废排队中的 Discord Invocation，停用本身不发警告。Scheduler 的就绪规则与 Telegram 相同（Discord 未就绪时它的排队 Invocation、到期回执与排队中的图片生成保持原样，timer 照常到点、回执留在 `pending`；启动时的崩溃恢复按静态宿主范围，Discord 未就绪也会收掉死进程留下的工作）。连接管理器的细节见 [discord-host.md](discord-host.md#连接生命周期)。

**部署注意事项**（Discord 自己的运维面）：

- **网络**：Bot 主动外连，不需要公网地址、入站端口或反向代理。要放行到 `discord.com`（REST 与 Gateway 地址发现）、Gateway 的 WebSocket（`wss`，443，长连接，SDK 自己 resume/重连）与附件 CDN（`cdn.discordapp.com`、`media.discordapp.net`）的出站 HTTPS/WSS；经代理时代理必须支持 WebSocket。`docker-compose.yml` 不需要为 Discord 改动。
- **特权 intent**：在 Discord Developer Portal 的 **Bot → Privileged Gateway Intents** 里打开 **Message Content Intent**。没开时 Discord 以 4014 关闭 Gateway 会话，连接状态是 `config_error`/`intent_missing`，面板与警告页给出说明，`doctor` 直接失败。Server Members 与 Presence 不需要。应用进入 Discord 的验证流程后该 intent 需要 Discord 批准，由运营者按 Discord 的规则处理。
- **Interactions Endpoint URL 必须留空**：填了它，Discord 把 slash 命令发往那个 HTTP 地址，不再走 Gateway，命令永远不会到达。`doctor` 在发现它被设置时输出提示（不算失败，因为消息仍然正常）。
- **频道权限**：Bot 在每个配置的频道里需要 View Channel、Send Messages、Read Message History 与 Attach Files（成员需要 Use Application Commands 才能用命令）。**Read Message History 不是可选项**：图片附件的 CDN 地址带签名且会过期，读图时 Bot 重新取那条消息拿新地址，没有这个权限就读不到图片。Discord 不会报告缺了哪条频道权限，排查时对照频道权限覆盖。
- **没有 409 式的冲突检测**：Telegram 用同一个 token 开两个 long polling 会得到 409（连接状态 `conflict`）。Discord 允许同一个 token 开多个 Gateway 会话，两个进程都会收到事件、都会回复，不会报错；单实例锁只保护同一个 `data_dir`，用另一份配置起的实例发现不了，`--takeover` 也找不到它。本地开发实例必须用另一只 Bot 的 token。
- **slash 命令注册**：每次连上 Discord 都会把命令清单整体重新注册一次（全局应用命令，覆盖式），不需要手工注册；清单只含 Discord 提供的命令。

### 接管已运行的实例

```bash
node src/cli.ts serve --config dev-data/config.jsonc --takeover
```

`--takeover` 用于本地调试时替换同一个 `data_dir` 上的实例。它先完成启动流程中不需要锁的那部分工作（完整 `loadConfig`、配置权限、`key.json` 的 keychain 格式迁移；`admin.enabled` 为 `false` 时还会解析 Telegram 与 Discord 的 token 来源，确认两者没有都停用，默认路径下 token 不可读只表现为连接状态，不阻止接管），通过后向 `data_dir` 写一个 `serve.stop` 请求文件，再等待对方释放互斥锁，日志 `takeover_completed` 的 `stopped` 表示是否停掉了实例，`stopped_pid` 是被停实例的 PID（对方恰好处在拿锁后、写 PID 文件前，或已删 PID 文件、尚未放锁时为 `null`）。被接管的实例在轮询中看到请求后先记录 `takeover_requested`，然后走上面同一套优雅关闭流程（随后出现 `shutdown_requested`）。持有者刚启动时它的 watcher 会把已存在的请求当残留删掉，接管方等待期间发现请求文件消失会重新写入。互斥锁空闲时（含容器重建后留下 `serve.lock` 的情况）接管方直接返回，不会写请求也不会空等；残留的 PID 文件不在这里删（锁外删除可能误删刚拿到锁的新实例的文件），由下一次拿锁覆写。PID 文件只在持锁期间写入或删除：`ServeLock.release` 先删 PID 文件再放锁。

请求是文件而不是信号：Windows 没有可捕获的 `SIGTERM`，只有目标进程自己能跑关闭流程。对方 60 秒内没有释放锁（进程卡住或被暂停）时接管方报错退出，不会强杀；这一步也不会误伤其它进程——写下的请求文件只有持有该 `data_dir` 锁的进程会读，接管方在返回前把它清掉，下次启动时残留的请求文件会被丢弃而不是照做。

两点边界：

- 被接管的进程按正常退出结束（退出码 0，不是重启码 75）。有 supervisor 的部署不要用 `--takeover`：supervisor 会把退出的进程重新拉起，与新实例抢锁。
- 只处理持有**同一 `data_dir` 锁**的实例。用其它 `data_dir`（例如另写一份配置）启动的实例不会被发现，它与新实例的冲突在 Telegram 表现为 long polling 的 409，在 Discord 上没有任何报错（两个实例都会回复）。

### 立即重启与进程监督

Admin Panel 的 Models / Chats 页在有字段等待重启时提供「立即重启」（`POST /api/restart`）。它不是 supervisor，只是请求当前进程优雅退出：走上面同一套关闭流程，然后以退出码 **75**（`EX_TEMPFAIL`，与崩溃区分）退出，由外部把进程重新拉起。重启期间 Admin 页面会断开，界面轮询等待服务恢复；这段时间收到的 Telegram 消息由启动补偿拉取。

只有部署方声明了监督时这个端点才可用：环境变量 `PLASTICWAN_SUPERVISED=1` 未设置时端点返回 409 `restart_unsupported`，界面也不显示按钮。**声明的位置是部署，不是镜像**：`Dockerfile` 故意不设这个变量（镜像无法知道自己会不会带着重启策略跑），`docker-compose.yml` 模板在 `restart: unless-stopped` 旁边设好了；用 `docker run` 的话要自己同时给出 `--restart` 和 `-e PLASTICWAN_SUPERVISED=1`，systemd 则配合 `Restart=always`。裸机前台运行时不要设置它，否则退出后不会有人把 bot 拉起来。

执行前会按启动流程校验磁盘上的配置（权限检查与完整 `loadConfig`）：配置无效时拒绝重启并返回 422，否则进程退出后起不来，bot 就停了。没有「上次可用配置」回退，启动期才失败的情况（SecretRef 解析失败、Pi 升级导致 builtin 模型消失等）仍然需要人工修复。

## 长进程运行约定

- `serve` 是长期进程。Agent 必须使用进程监督器启动，等待 `serve_started`，并通过日志或真实消息验证。
- 同一 `data_dir` 只能有一个实例；`ServeLock` 靠 `data_dir` 里 `serve.lock.sqlite` 上进程存活的 SQLite `EXCLUSIVE` 事务（内核在进程退出时释放）防止双实例和 Telegram long polling 竞争，`serve.lock` 只是记录 PID 的说明文件，不参与存活判断。
- 需要替换同一 `data_dir` 上正在运行的实例时用 `node src/cli.ts serve --config <path> --takeover`：它请求对方优雅退出并等锁释放（对方日志 `takeover_requested`，接管方 `takeover_completed`），不要手动删 `serve.lock` 或强杀进程。
- 修改 `config.jsonc` 后：白名单字段热应用，其余字段必须重启，并对比哈希确认生效，步骤见 [配置变更](#配置变更)。
- 本地人工运行使用 `Ctrl+C` 停止；再按一次 `Ctrl+C`（或再发一次 `SIGTERM`）会跳过收尾立即退出（日志 `shutdown_forced`）。不要用未验证 PID 的强制终止命令。
- Admin Panel 随 `serve` 在同一进程内启动，`admin.enabled` 省略即为 `true`，仅在显式设为 `false` 时不监听；同一监听端口也提供 `/mcp`（Streamable HTTP，Bearer API key），因此关闭 Admin Panel 时 MCP Server 一并停用。`admin.host` 不限制回环，非回环绑定的暴露风险由运维承担。

## 配置变更

白名单字段可以热应用，其余字段不热重载。白名单（agent 模型、Provider 的全部字段——连接字段、模型列表与增删、vision 模型、Prompt、已有 Chat 的 `provider`/`model`/`thinking_level` 覆盖和 `ignored_user_ids`、预算与并发等）在改完文件后，用 Admin Panel 的「Apply config file」、Models / Chats 页的保存操作或 Telegram 的 `/model` 触发一次应用，不必重启；成员的 `/ignoreme`、`/unignoreme` 会写回当前 Chat 的 `ignored_user_ids` 并热应用同一配置文件。没有文件系统 watcher，文件只有在显式应用或配置写入入口被调用时才生效。清单与语义见 [configuration.md](configuration.md#运行时配置热更新)。其它字段（allowlist 的删除与 Topic 范围、MCP、`admin.*`、`vision.max_concurrency` 等）变更后：

```bash
node src/cli.ts check-config --config dev-data/config.jsonc
# 停止旧进程
node src/cli.ts serve --config dev-data/config.jsonc
```

必须确认新 `serve_started.config_hash` 与 `check-config.config_hash` 一致；热应用后则看 `config_reloaded` 日志事件里的 `active_hash` / `file_hash`，避免误判白名单或模型配置是否已生效。Chat 已写入文件但仍出现 `chat_not_allowed` 时，首先检查旧进程是否仍使用旧哈希。

## Doctor

```bash
node src/cli.ts doctor --config dev-data/config.jsonc
```

Doctor 是对已配置运行环境执行的真实依赖检查，不是静态 lint；探针清单与通过标准只在[验证：Doctor](verification.md#doctor)维护。它会产生 `role = 'doctor'` 的模型调用审计并消耗少量 Provider Token；Tool Call 探针按实际选用的模型组合去重，因此新增 Chat 模型覆盖会引入新的探针并消耗相应 Token；入场闸门开启（全局或任意 Chat）时另消耗一次 Decisions API 请求。

输出是一个 JSON 文档。两个字段用来区分「停用」与「故障」：

- `telegram_status` / `telegram_bot_id`：没有 `telegram` 段、没有 token 或 token 解析为空串时是 `"disabled"` / `null`，只跳过 Telegram 探针，其余检查照常；有 token 且 `getMe` 成功时是 `"connected"` / Bot ID 字符串。token 的 SecretRef 无法解析（环境变量未设、jar 无此项、命令失败）时 Doctor 直接报错，不把它当成停用。
- `discord_status` / `discord_bot_id` / `discord_application_id` / `discord_message_content_intent` / `discord_hints`：没有 `discord` 段或没有 token 时是 `"disabled"`、其余为 `null`/空，只跳过 Discord 探针；有 token 时向 Discord 取自身信息与应用信息，成功报告 `"connected"`、Bot ID、应用 ID 与 Message Content intent 状态（`true`）。token 被 Discord 拒绝，或应用没有开启 Message Content intent（Gateway 会拒绝会话，服务永远读不到消息），Doctor 失败；应用设置了 Interactions Endpoint URL 不算失败，但 `discord_hints` 会提示命令因此收不到，并常驻提醒频道权限（View Channel、Send Messages、Read Message History、Attach Files）与双实例没有冲突检测。token 的 SecretRef 无法解析时 Doctor 直接报错，不把它当成停用。Doctor 不连接 Gateway，也不检查具体频道的权限。
- `decision_gate`：闸门开启且探针成功时为 `{ "status": "connected", "model": …, "base_url": … }`，未开启时为 `{ "status": "disabled", … }`。闸门在运行时按「异常一律送入」处理，引用悬空、鉴权失败这类静默失效只有 Doctor 能暴露为失败。

失败时按报错定位：SecretRef 无法解析见[配置：SecretRef](configuration.md#secretref)；媒体依赖缺失见[运行时依赖](#运行时依赖)；手册包缺失运行 `pnpm run manual:prepare`；配置文件与 `data_dir` 的权限要求见[验证：Doctor](verification.md#doctor)。

如需查看配置中 Agent 系统 Prompt 的模板渲染结果：

```bash
node src/cli.ts doctor --config dev-data/config.jsonc --output-agent-prompt
```

该选项仍会执行完整 Doctor 检查；成功 JSON 中增加 `agent_prompt` 字段。输出包含 Prompt 正文，但不会包含 Secret、Chat 记忆或 Chat-specific instructions。不要在共享日志中使用该选项。

## 工具客户端与 MCP Server（面板对齐与 Invocation 查询/重放）

[`packages/cli`](../packages/cli/README.md) 提供工具客户端 `surowan-utils`（npm 包 `@tuuject/surowan-utils`；仓库根与其它工作区仍为 private），覆盖只读检查、当前模型目录、Invocation 查询/媒体导出/重放（含临时模型与 thinking 覆盖），以及与 Admin Panel 等价的全部面板命令（改配置、管 Chat/模型/Prompt、Memo Pad、辞典、群聊记忆、告警、Playground 房间；唯一例外是浏览器专属硬限制 Passkey 注册/登录）。完整命令与选项以该包 README 为准；`surowan-utils commands` 列出面板命令表，其数据源是 `packages/admin-surface/`——新增面板端点必须同时加一行 spec，见 [admin-panel.md](admin-panel.md#cli-与面板能力对齐)。

CLI 只接受 API key：`login` 把 `{endpoint, apiKey}` 保存到本机凭据文件，权限由 key 的模式（`read`/`read_write`/`read_paid`/`all`）决定，账号与密钥管理不在 CLI 内。写/计费操作要求操作员先行确认具体目标、字段与后果，[客户端 Skill](../skills/surowan-utils/references/panel.md) 对此有逐项要求；`--yes` 只是机械闸门，`--dry-run` 用于先看请求。`login` 把 endpoint 与凭据成对保存到本机凭据文件，不提供服务端密钥管理；客户端 `doctor` 发两次只读请求（`/api/key` 与一次 Invocation 列表）检查 Admin API 连通、鉴权与当前 key 权限，不做服务端 Doctor 的 SQLite、媒体、Telegram、Provider 与 MCP 探针。Node.js ≥ 24，无运行时依赖；它与服务端入口 `surowan`（`node src/cli.ts`）不同，不含 serve/check-config/backup/configure 等服务命令，也不包含 SDK 或 Eval 能力。

```bash
npm install -g @tuuject/surowan-utils           # 稳定版（严格 vMAJOR.MINOR.PATCH tag，dist-tag latest）
npm install -g @tuuject/surowan-utils@canary    # main 每次 push 的 canary
```

发布尚未可用（`npm install` 报 404）时改用本地 tarball；也可以直接在源码检出中构建运行：

```bash
pnpm cli:build                         # 等价 pnpm --filter @tuuject/surowan-utils build，输出 packages/cli/dist
pnpm cli:check                         # 对 packages/cli 做 TypeScript 检查（不产出 JS）
pnpm --filter @tuuject/surowan-utils pack --pack-destination "$PWD/dist/npm"   # prepack 先构建，tarball 含 dist 与 README
npm install -g ./dist/npm/tuuject-surowan-utils-<version>.tgz                      # 文件名以实际输出为准
```

`cli:build` 与 `prepack` 共用 CLI workspace 的 `build` 命令（`rolldown -c`），加载 `packages/cli/rolldown.config.ts`，由 `output.cleanDir` 清理旧产物。Rolldown 以 Node.js 24 为目标，将 CLI 与 private workspace 包 `@surowan/admin-surface` 打成单个自包含的 ESM 文件 `dist/bin.js`。发布 manifest 无运行时依赖，`cli:check` 同时检查源码与构建配置，不产出 JS。

```bash
# 首次使用：面板 Manage → API keys 创建密钥，操作员在本机保存凭据并验证连通
surowan-utils login --endpoint http://127.0.0.1:8787 --api-key-stdin   # 从 stdin 读 API key，不落明文日志
surowan-utils doctor --json         # GET /api/key + /api/invocations?limit=1；返回 mode/permissions
surowan-utils commands              # 列出与面板等价的面板命令
surowan-utils harness show --json   # 面板只读视图
surowan-utils harness update --set-json values.history_messages=40 --dry-run --json   # 先看请求
surowan-utils harness update --set-json values.history_messages=40 --json             # 确认后执行

node packages/cli/dist/bin.js invocation list --limit 20 --state completed --chat -1001234567890 --json
surowan-utils invocation get 12345 --json                       # 全局安装后
surowan-utils invocation replay 12345 --json
surowan-utils invocation preflight 12345 --json
surowan-utils invocation prompts 12345 --json
surowan-utils invocation replay 12345 --global-prompt prompt.txt --json
printf '%s' '临时替换的 global prompt' | surowan-utils invocation replay 12345 --global-prompt - --json
```

- 凭据：`login` 把 endpoint 与 key 成对保存到固定路径 `~/.config/surowan-utils/credentials.json`（所有平台一致，与 Bot 的 `config.jsonc`/`key.json` 无关），文件未加密；POSIX 上目录 `0700`、文件 `0600`（更窄权限亦可），拒绝符号链接与不安全权限且不自动修复，Windows 不做 POSIX mode 检查、沿用用户目录 ACL（不承诺 `chmod` 级别的保护）；key 全来源统一为 1–4096 字符且禁空白/控制字符，序列化凭据超过 16384 字节拒绝，写入失败不覆盖旧凭据。`login` 不访问服务器，保存后必须跑 `doctor`。非交互时可用 `--endpoint` 加 `--api-key`/环境变量，或用 `--api-key-stdin`：login 把 stdin 读到 EOF（不是读完一行就停），累计不超过 4098 字节，读取结束后只去掉一个尾部 LF/CRLF，剩余换行/空白/控制字符非法（`invalid_api_key`，退出码 2；受 `--timeout-ms` 约束，超时 `timeout` 退出码 1，不保存），不能与 `--api-key`/环境变量 key 同时给出，不是 `--api-key -`；stdin 读取只限 login 的 key 与 replay 的 `--global-prompt -` / `--group-prompt -`。
- 凭据解析顺序（doctor 与 invocation list/get/replay 相同）：明确参数 > 环境变量 > 保存文件。参数或环境变量显式给出的空串按缺失/非法处理，不回退到下一来源或改为交互提示；endpoint 与 key 都明确给出时完全不读凭据文件（文件损坏或不安全也不影响），只给其一才读文件、文件问题以 `invalid_credentials`（退出码 1）失败。保存的 key 只用于与其规范化 endpoint 一致的地址：endpoint 经 `parseEndpoint` 规范化后不同且未显式给 key 时报 `missing_credential`（不把文件 key 发往别的服务），规范化后一致时仍可复用；参数与环境变量不写回文件。
- `doctor --json` 按同一顺序解析凭据后先 `GET /api/key` 读取权限，再一次 `GET /api/invocations?limit=1`：没有 replay、没有模型/Provider 调用；成功输出 `{status:"ok",endpoint,credential:"api_key",mode,permissions,credential_sources:{endpoint,credential}}`，来源取值为 `argument`/`environment`/`file`；不输出 Invocation 正文，不发送 Telegram、不重试，鉴权仍会更新 key 的 `last_used_at`。失败走既有 JSON stderr 路径：参数/环境变量凭据缺失或不合法退出码 `2`，保存文件无效（`invalid_credentials`）或请求失败退出码 `1`。
- 发布由 `.github/workflows/npm.yml` 承担，独立于 Docker workflow：只有 `tuuject/surowan` 的 push 会发布，`main` 产出 canary（`0.0.0-canary.<run>.<attempt>.g<sha12>`，dist-tag `canary`），严格 `vMAJOR.MINOR.PATCH` tag 产出稳定版（dist-tag `latest`）；版本只在 CI checkout 内改写、不回写源码，用 OIDC 且没有 `NPM_TOKEN`；trusted publisher 只允许 `npm stage publish`，CI 产物进入待审批区，维护者 `npm stage approve`（2FA）后才对外发布。首次发布 bootstrap 与 trusted publisher 配置见 [packages/cli/RELEASING.md](../packages/cli/RELEASING.md#首次发布-bootstrap)：包必须先在 npm 上存在，之后手工打稳定 tag 才走 CI。Docker workflow 用 `GITHUB_TOKEN` 推送的 `v0.0.0-next-*` tag 不会触发它，手推 prerelease tag 会被版本 guard 拒绝。
- API key 只能在面板 Session 下创建：在面板 **Manage → API keys** 页（`/api-keys`）选择四种模式创建并取得唯一一次明文，也在同一页修改权限、rotate 或撤销（Bearer 密钥不能管理密钥，见 [admin-panel.md](admin-panel.md#程序化-api-密钥)）。本地 tarball 或 registry 全局安装后，直接用 `surowan-utils` 调用。
- endpoint 来自明确参数、环境变量或 `login` 保存的凭据文件；明文 `http` 仅允许 loopback（`127.0.0.0/8`、`::1`、`localhost`），远端必须 `https`，URL 不得带凭据、query 或 fragment。
- 请求不跟随重定向、不自动重试；默认超时 login/doctor/list/get 30 秒、replay 300 秒；stdin 读取单独使用同一 `--timeout-ms` 上限，超时返回 `timeout`（退出码 1）且不发送 HTTP 请求；JSON 响应体不设客户端大小上限，完整读取后解析，仍受请求超时约束。
- `--json` 时 stdout 恰好一个 JSON 文档；失败时 stderr 为 `{"error","message"}`（经 key 脱敏）。退出码 `0` 成功、`1` 请求/服务端/replay 失败或保存的凭据文件无效（`invalid_credentials`）、`2` 参数、输入或凭据缺失/不合法。replay 即使返回的 `error` 非空也会把完整结构写在 stdout。
- replay 的行为边界（合成工具、不写生产数据、按 Provider 计费）见 [admin-panel.md](admin-panel.md#invocation-重放)；选项全集与响应形状以 [packages/cli/README.md](../packages/cli/README.md) 与源码为准。
- 源码仓库根目录的 [`surowan-utils` Skill](../skills/surowan-utils/SKILL.md) 面向通过 CLI 访问 Admin API 的外部 Agent：每次任务先运行 `surowan-utils doctor --json`（恰好一次只读请求），只有退出码 `0` 且 `status` 为 `ok` 才读取对应指南并查询或重放；doctor 失败即停止并请操作员用 `login` 修复，不循环重试、不代为执行 `login` 或改动凭据、不直接读取聊天或存储中的 key，`--help` 只用于客户端缺失或命令不匹配时的诊断。`SKILL.md` 是轻量入口，审计、重放与面板写操作的细节分列 `references/invocations.md`、`references/replay.md`、`references/panel.md`，按当前任务加载子文档而不是一次全读。它不是 Bot 的 System Skill。npm 包不内置该 Skill，须按 [CLI Agent Skill](../packages/cli/AGENT-SKILL.md) 用 `npx skills add tuuject/surowan --skill surowan-utils` 安装，或从源码仓库将整个目录（含 `references/` 与 `agents/openai.yaml`）复制/导入宿主并随仓库同步更新。不把服务端源码或 SQLite 访问作为前提。

## 管理员账号与 Passkey（admin-account）

`admin-account` 是**服务端内置 CLI** 的建号与恢复命令，与 `surowan-utils` 不是一回事——后者通过 Admin API 使用 API key，不能离线恢复凭据（面板密码遗失时只能用它重建账号）。

```bash
node src/cli.ts admin-account --config <path> --username <name> [--password-stdin] [--revoke-passkeys]
```

- **前置条件**：先停止**同一 `data_dir`** 的 `serve`。命令经 `ServeLock` 拒绝在运行中的实例上执行（锁被活动进程持有时报错退出，没有 `--takeover`），保证恢复期间的数据库不与运行中的 Bot 竞争。
- **交互模式**：stdin 是 TTY 时隐藏输入新密码并要求重复确认，两遍不一致则报错退出；密码不 echo。
- **非交互模式**：stdin 不是 TTY 时必须显式给 `--password-stdin`，密码从 stdin 管道读取（最多 800 字节、10 秒超时、只去掉一个尾部换行）。**不要把明文密码写进命令行参数**——会进 shell history 与进程列表；请从密码管理器或受限权限文件等安全来源经管道传入。
- **建号与重置**：`admin_users` 为空时创建该用户（不创建登录 Session；面板没有网页建号，另一条首次登录路径是 `pairing create --web`）；已有唯一管理员时把用户名与密码改成新值。表里出现多个管理员时直接报错退出，不猜改哪一个。
- **会话与 Passkey**：每次都注销该账号**全部登录 Session**；Passkey 默认保留，只有显式传 `--revoke-passkeys` 才删除全部 Passkey。
- `admin_api_keys` 不受影响。成功后 stdout 输出 `{ "status": "ok", "username": ..., "created": true|false }`。
- **使用场景**：首次部署还没有管理员、遗失密码、或遗失全部 Passkey 后恢复密码登录。删除或更换公开 URL 之前，应先恢复或设置密码。

## 已配对 Agent 客户端（pairing / clients）

`pairing` 与 `clients` 也是服务端 CLI 命令，管理已配对客户端的**一次性配对码**与身份；`pairing create --web` 另外签发面板登录用的一次性码：

```bash
node src/cli.ts pairing create --config <path> --name <name> --mode <read|read_write|read_paid|all> [--ttl-seconds 60..3600] [--public-key <base64url>]
node src/cli.ts pairing create --config <path> --web [--name <name>] [--ttl-seconds 60..3600]
node src/cli.ts pairing list   --config <path>
node src/cli.ts pairing cancel <pairing-id> --config <path>
node src/cli.ts clients list   --config <path>
node src/cli.ts clients revoke <client-id> --config <path>
```

- **不取 `ServeLock`**：与 `admin-account` 相反，这些命令必须能在 `serve` 运行时执行（这本来就是正常场景）。它们用 `SqliteStore.open(config, false)` 打开数据库、不做迁移；数据目录里还没有应用迁移 `059` 时直接报错，提示先在本版本启动（或重启）一次 `serve`。
- **`pairing create`** 打印一个 JSON 文档：`{ status, code, instance_id, pairing, admin, next }`。`code` 是 `pwp_` 开头的短期一次性码（默认 300 秒，`--ttl-seconds` 限制 60–3600）；`--mode` **必须显式给出**，没有默认授权。`admin` 给出 `host`/`port`/`public_url` 作为连接提示。码的明文只出现在这一次输出里，数据库只存摘要，`pairing list` 不会回显。
- **`pairing create --web`**：签发浏览器登录用的 `web` 票据，输出结构相同，`next` 改为「在浏览器打开面板地址，选 Sign in with a one-time code，在 `expires_at` 前粘贴」。`--name` 可省略（默认 `Admin Panel sign-in`），`--mode` 与 `--public-key` 会被拒绝。没有管理员账号时，会先建一个无密码的 `admin` 再绑定票据，这就是全新部署的首次登录方式；输出里的 `account` 是 `{ username, created }`。有多个账号时报错，不建票据。码在登录页换成一个 Session，用一次即失效；`pairing list`/`cancel` 同样适用，列表项的 `purpose` 区分 `client` 与 `web`。用于忘记密码又没有 Passkey、或在新设备上不想输入密码时，从 SSH 直接签一个登录码；它不改密码，也不注销已有 Session（要重置账号用 `admin-account`）。
- **预绑定公钥**：`surowan-utils auth init` 先在本机生成/复用 `client-key.pem` 并打印公钥，然后在这里用 `--public-key` 创建票据；这样只有那个 key 能领取配对码，同时 agent 不需要把私钥交出去。
- **`pairing list`** 只列仍可用的票据（未消费、未取消、未过期）；**`pairing cancel`** 立即作废，重复取消或未知 id 报错。**`clients list`** 列出全部身份（含已撤销），项为 `{ id, name, fingerprint, mode, permissions, created_at, last_used_at, revoked_at }`；**`clients revoke`** 置 `revoked_at`，对下一次签名请求立即生效，重复撤销报错。
- **失败约定**：同其它服务端命令，stdout 只有一个 JSON 文档，失败时 stderr 为 `{ "status": "error", "error": … }` 并退出 1；`assertConfigPermissions` 与 `loadConfig` 校验照常执行。

典型的远程配对（面板只监听 loopback、没有公网 HTTPS）：

```bash
# 本机：建立只转发面板端口的 SSH 隧道
ssh -N -L 8787:127.0.0.1:8787 user@vps

# VPS：创建一次性码（可以与运行中的 serve 共存）
ssh user@vps 'docker compose exec -u surowan plasticwan node /app/src/cli.ts pairing create --config /config/config.jsonc --name coding-agent --mode read_write'

# 本机：领取配对码并签名后续请求
surowan-utils auth init --json
surowan-utils auth pair --endpoint http://127.0.0.1:8787 --code pwp_…
surowan-utils doctor --json
```

明文 HTTP 仍只能指向 loopback（`parseEndpoint` 的既有规则）；远程访问需要 HTTPS 或这条隧道。撤销时在服务器上运行 `node src/cli.ts clients revoke <client-id> --config <path>`（Docker 部署照上面的写法用 `docker compose exec -u surowan plasticwan node /app/src/cli.ts …`），客户端本地的 `surowan-utils auth logout` 只删除本机文件。

## 日志

用户可见日志写 stdout，格式为单行 JSON；框架 trace 可能写 stderr。至少监控：

- `serve_started`
- `admin_started`（`admin.enabled` 未显式关闭时出现）
- 进程退出与重启次数
- `mcp_server_degraded` / `mcp_server_recovered`（每个降级片段各一条，不按重试刷屏）
- 未脱敏前的错误不得直接输出

消息、Tool 和模型的细节以 SQLite 审计为准，stdout 不为每条 Update 打日志。不要因日志安静就判断 Bot 没有处理消息。

## 本地排障

### Chat not allowed

1. 确认 Chat ID 符号和完整值，Supergroup 通常为负数。
2. 运行 `check-config`。
3. 重启进程。
4. 对比启动配置哈希。
5. 查询 `telegram_updates.allowed` 与 `rejection_reason`。

### Bot 没有回复

沉默可能是成功行为。检查：

1. Update 是否 allowed。
2. Bucket 是否到达 `telegram.bucket_window_seconds` 节拍；同一群内前一个 Invocation 仍在运行时，需等待它结束。
3. Invocation 是否 completed。
4. `sends_used = 0`：Agent 主动不发言。
5. 有 `tool_calls` 时继续检查 `send`/`read_image`/MCP 状态；image-capable Agent 的图片直传失败时检查 Invocation 的 `completion_reason`。
6. 看到成片 `state = failed` 且快速失败：`completion_reason = invocation_error` 表示运行时异常，到日志里搜 `agent_invocation_error` 拿消息与堆栈；`model_error` 才是 Provider 侧问题。若是解不开的 `context_messages`（日志里报 `does not match its schema`），`/cut_topic` 或清空该 Conversation 的 canonical history 能让对话先恢复。

### Discord 不回复或连不上

先看 `serve_started` 的 `discord_mode`（以及 `discord_reason`）或面板 Discord 页、警告页的状态：`config_error` 的 `intent_missing` 是 Message Content intent 没开，`unauthorized` 是 token 被拒（Portal 里重置后在面板重新保存），`gateway_refused` 是 Gateway 拒绝了会话形态，`token_unreadable` 是 SecretRef 取不到值（见 [配置：SecretRef](configuration.md#secretref)）；`network_error` 表示连不上 Discord，会自动退避重试。已连接仍沉默时按顺序查：频道 ID 是否以字符串写在 `discord.chats`、`discord.chats` 里是否带了子区 ID（子区不入库）、Bot 在频道里是否有 View Channel/Send Messages/Read Message History、`at_only` 是否开着而消息没有 @ Bot、命令不工作时 Interactions Endpoint URL 是否为空，然后按上面「Bot 没有回复」的审计顺序查 Invocation；同一个 token 是否另有实例在回复。`doctor` 的 `discord_hints` 会列出这些常见原因。

### 图片或 Sticker 理解失败

- text-only Agent 的普通图片与全部 Sticker：检查 `media_analyses.state/error/failure_count` 和对应 Vision `model_calls`。
- image-capable Agent 的普通图片：检查 Invocation/Agent `model_calls`，不会产生 `read_image`。
- 视频/动画 Sticker 检查 FFmpeg/FFprobe 或 python-lottie 是否在 PATH。
- Sticker 模型是否返回 `report_sticker_analysis` Tool Call。
- 重试成功后确认分析状态和 `read_image` Tool Call 都为 success。

### Serve lock

- 存活只看 `serve.lock.sqlite` 上的 SQLite `EXCLUSIVE` 事务：持有进程一退出（含崩溃、`SIGKILL`）内核就释放它，不存在需要修复或手工删除的 stale lock。
- 正常停止时 `ServeLock.release` 先删 `serve.lock`（PID 文件）再放锁；`serve.lock.sqlite` 文件本身会留在 `data_dir`，不影响下次启动。
- `serve.lock` 只在拿锁失败（`SQLITE_BUSY`）时被读来拼报错，以及被 `--takeover` 读来报告 `stopped_pid`；残留的 PID 文件既不信任也不删除，下次拿锁时覆写。
- 报 `Another serve process holds …` 说明确实有实例持有锁；要替换它用 `--takeover`，不要手动删锁文件或强杀进程。

### Admin Panel 打不开

1. 确认 `admin.enabled` 没有被设为 `false`，且已重启 `serve`。
2. 启动日志中应有一条 `admin_started`，`host`/`port` 与配置一致。
3. 页面返回 503 `admin_bundle_missing`：先 `pnpm run admin:build`（产出 `apps/admin-next/dist`），或修正 `static_dir`；503 响应的 `message` 里带有实际查找的目录绝对路径（`admin_started` 日志只有 host/port）。
4. 忘记密码或遗失 Passkey 时使用内置 CLI 本地重置，见「[管理员账号与 Passkey](#管理员账号与-passkeyadmin-account)」。不要删除 `admin_users` 来重新开放首次设置入口。
5. 登录返回 429 `too_many_attempts`：同一失败键连续 10 次失败后锁定 15 分钟，重启 `serve` 会清空内存计数；失败键的构成见[Admin Panel：认证](admin-panel.md#认证)。

## 备份

手动：

```bash
node src/cli.ts backup --config dev-data/config.jsonc
```

备份前会执行保留清理（与 `serve` 的启动/每日清理是同一个 `purgeExpiredData`），完成后按 `backup_copies` 轮换。打开数据库应用待执行迁移前写出的 `pre-migration-*.sqlite` 副本也按同一 `backup_copies` 份数轮换，但只在这些副本之间进行，不会删除普通 `surowan-*` 备份或其 `.images` 快照。备份文件的完整性和可恢复性验收见[验证：备份与恢复验证](verification.md#备份与恢复验证)；“命令成功”不等于恢复路径已验证。

## 部署方式

推荐使用 Docker 部署：`Dockerfile` + `docker-compose.yml`，镜像由 CI 推到 GHCR，媒体依赖已打进镜像。

也可以像本地开发一样直接在宿主机运行 `node src/cli.ts serve`。仓库不提供对应的服务单元；进程监督、FFmpeg/python-lottie 依赖和定期备份都需要自行准备。

## keychain 文件格式升级（单向）

`key.json` 使用带版本号的 keychain 格式（`{ "version": 1, "entries": { "<name>": { "value", "created_at" } } }`）。`serve`、`configure` 与 `doctor` 启动时把旧的扁平格式（`{ "<name>": "<secret>" }`）一次性原地迁移：原子临时文件加 rename、`0600`、拒绝符号链接，条目名保留，不改动 `config.jsonc`。迁移是单向的——迁移后的文件旧版本程序读不了，且没有备份副本（原子 rename 保证读者只看到旧文件或完整的新文件）；降级前必须手工把文件改回扁平格式或换回旧版本并接受其无法读取新文件。其它读路径遇到旧格式会报出可操作的错误，提示先跑一次 `serve` 或 `configure`。

## Docker 部署

`.github/workflows/docker.yml` 在推送 `main`、`develop` 分支、`v*` tag 以及每个 pull request 上都运行 `verify` job；推送时构建 `linux/amd64` 与 `linux/arm64` 镜像，但只有 `main` 与 `v*` tag 登录并推送到 `ghcr.io/tuuject/surowan`：

- `develop` 由 `docker-check` job 与 `verify` 并行构建，不登录、不推送、不建 release，只用来在进 `main` 前暴露 Dockerfile 与构建上下文问题；`docker-check` 与 `build` 一样构建 `linux/amd64` 与 `linux/arm64` 多架构镜像。pull request 不跑 `docker-check`，由 `.github/workflows/docs.yml` 的 `image-smoke` 在每个 PR 上用同一个 `Dockerfile` 构建镜像，但只是 runner 自身架构的单架构构建。`develop` 的 run 共用一个 concurrency 组，新推送会取消仍在跑的旧 run；PR 的 run 按 `refs/pull/<n>/merge` 分组，同一 PR 的新推送取消旧 run，不与分支或 tag 的 run 共组；`main` 与 `v*` 每个 run 各占一组，既不取消也不排队。
- `main` 与 `v*` 由 `build` job 在 `verify` 通过后构建并推送。`main` 产出 `main` 与 `0.0.0-next-<UTC 时间戳>` tag，镜像推送成功后创建 `v0.0.0-next-<UTC 时间戳>` tag 与 GitHub Pre-release（`GITHUB_TOKEN` 推送的 tag 不会再触发 workflow），随后 `prune-next` job 对镜像 tag、git tag、Pre-release 三者的版本并集只保留最新 20 个（`KEEP`），超出的在三处一起删；删镜像用 `dataaxiom/ghcr-cleanup-action`（连同多架构子 manifest 与 attestation），要求 package 的 Manage Actions access 给本仓库 Admin 角色。与 `prune-next` 并行，`deploy` job 调用 `.github/workflows/deploy.yml` 把这次的 `main` 部署到生产，见[生产部署](#生产部署)。`v*` 产出 `latest` 与 semver tag，不部署。
- 两个构建 job 共用 `type=gha,mode=max` 构建缓存。仓库默认分支是 `develop`，`main` 与 tag 能读到 `develop` 导出的缓存，所以 `docker-check` 虽不产出镜像也照样导出缓存。`setup-buildx-action` 设 `cleanup: false`：托管 runner 用完即弃，post 步骤删 builder 只白耗约半分钟。

镜像结构（`Dockerfile`，三个阶段都基于 `node:24-bookworm-slim`）：

- assets 阶段以 `--platform=$BUILDPLATFORM` 在构建机自身架构上运行：先只复制 manifest、lockfile、patches 与 `scripts/git-hooks.ts`（root `postinstall` 要用；构建上下文没有 `.git`，它直接跳过），再 `pnpm install --frozen-lockfile` → `pnpm run admin:build`、`pnpm --filter @surowan/image-service build` 与 `pnpm --filter @surowan/admin-surface build` → `node scripts/manual-prepare.ts` 把用户手册 Markdown 打包到 `src/manual/`。这些产物都是与架构无关的 JS/Markdown；放在目标架构下跑时，arm64 要在 QEMU 里重做一遍，admin 构建比 amd64 慢约十倍。
- builder 阶段按目标架构运行：先 `pnpm fetch --prod` 把生产依赖按 lockfile 预取进 pnpm store（该层输入只有根 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 与 `patches/`，源码变更而这些文件不变时整层命中缓存），再 `COPY . .` 复制源码、从 assets 取回 `apps/admin-next/dist/`、`packages/image-service/dist/`、`packages/admin-surface/dist/` 与 `src/manual/`，删掉 `apps/docs` 后以 `pnpm install --prod --frozen-lockfile --ignore-scripts --offline` 只从 store 链接 `node_modules`——`--offline` 保证不再下载；原生模块由 pnpm 按目标平台解析预编译包（better-sqlite3 自带 prebuilds 且构建脚本被 `pnpm-workspace.yaml` 拒绝）；`--ignore-scripts` 跳过 image-service 依赖 tsc 的 prepare，所以它的 `dist/` 必须先在 assets 构建；整个阶段不运行任何编译，故不预置 C 工具链。`.dockerignore` 只排除根 `node_modules`、`apps/admin-next/node_modules` 与 `apps/docs/node_modules`，不排除 `packages/*/node_modules`：干净检出（如 CI）里 install 之前不存在 `packages/*/node_modules`（fetch 只写 store 与根 `node_modules/.pnpm`）；本地已安装过依赖的检出里，这些目录会随 `COPY . .` 进入 builder 阶段。
- runtime 阶段用 apt 装 `ffmpeg`（含 `ffprobe`）、`python3` 与 `gosu`，再 pip 装 `lottie`；因此**不需要**在宿主机准备任何媒体依赖。
- runtime 阶段设置 `ENV SUROWAN_OFFICIAL_IMAGE=1`，用来标记官方镜像。Admin Panel 登录页据此显示 `docker compose exec … pairing create --web` 的完整命令；自建镜像没有这个标记，只显示通用提示，见 [admin-panel.md](admin-panel.md#认证)。
- runtime 阶段接受 `SUROWAN_VERSION` build arg，用运行时自己的 `parseVersion` 推出 Channel，在 `/app/version` 写入 `Version: …` / `Channel: …`；版本号解析失败时构建直接失败，而不是让镜像静默回退到 Develop。Channel 不单独传参，所以不会出现「声明的 Channel 与版本格式不符、运行时拒绝整个文件」的情况（例如手动推送的 `v0.0.0-next-*` tag 会正确写成 Staging）。`docker.yml` 的 `main` 构建传 `v0.0.0-next-<UTC 时间戳>`，`v*` tag 构建传 tag 本身；没有 build arg 的本地 `docker build` 不生成该文件，运行时按 Git tag/commit 回退，最终回退到 `v0.0.0-develop`。Admin Panel 左下角显示这个版本号与 Channel。
- runtime 阶段从 builder 复制 `src/`、`node_modules/`、`packages/image-service/` 的 `package.json`、`dist/` 与 `node_modules/`（经 workspace 符号链接解析）、`packages/admin-surface/` 的 `package.json` 与 `dist/`、整个 `skills/`（`/mcp` 运行时读取其中的 `surowan-mcp`）、`apps/admin-next/dist/` 和 `package.json`。`test/`、`agent-doc/`、`dev-data/` 被 `.dockerignore` 排除，镜像里没有这些目录。`apps/docs` 只保留 `content/en/docs` 与 `examples/` 作为手册源参与构建：`.dockerignore` 排除中文正文（`content/zh`）、站点首页与 `_nav.json`、文档站配置、主题与生成产物，assets 生成的 `src/manual/` 经 builder 随 `src/` 进入 runtime；builder 在剪枝前删除 `apps/docs`——残留的目录没有 `package.json`，`pnpm install --prod --frozen-lockfile` 会把它判为 lockfile 过期而失败；镜像不含 Rspress 或文档站目录，该隔离由 `.github/workflows/docs.yml` 的 image-smoke 断言。
- Admin 前端已经构建进 `/app/apps/admin-next/dist`，与 `static_dir` 默认值一致，无需额外配置。
- CI：`main` 与 `v*` 的 `build` job 等 `.github/workflows/docker.yml` 的 `verify` job 通过后才构建并推送镜像，`develop` 的 `docker-check` 与它并行、只构建不推送；各 workflow 实际执行的检查以 workflow 文件为准，对照见[验证：CI 对齐](verification.md#ci-对齐)。`.github/workflows/docs.yml` 的 `image-smoke` job 随该 workflow 在 pull request、推送 `main`/`develop` 与手动触发时运行：以 runner 自身架构的单次 `docker build` 构建镜像，再在容器里断言 `src/manual/` 的手册索引与若干页面在镜像内、`/app/apps/docs` 不存在、`@rspress/core` 无法解析。

运行约定：

| 容器路径 | 用途 |
| --- | --- |
| `/config/config.jsonc` | 配置文件（bind mount） |
| `/config/key.json` | keychain：配置里 `{ "jar": "<name>" }` 引用的 Secret，每个条目带名字、值与创建时间；见[配置：SecretRef](configuration.md#secretref) |
| `/config/*.md` | Prompt 文件；`system_prompt_file`、`instructions_file` 相对配置文件解析，必须和 `config.jsonc` 放在一起 |
| `/data` | `data_dir`、SQLite、媒体缓存与备份 |

Secret 建议用 compose `environment:`/`env_file:` 注入；挂载到 `/app/.env`（容器工作目录）也会被 CLI 加载，但真实环境变量优先，见[配置：`.env` 加载](configuration.md#secretref)。

配置里必须使用容器内路径，而不是宿主机路径：

```jsonc
{
  "data_dir": "/data",
  "paths": {
    "database": "/data/surowan.sqlite",
    "media_cache": "/data/media-cache",
    "backups": "/data/backups",
  },
}
```

启动：

```bash
mkdir -p config data
# 把 config.jsonc 和 prompt 文件放进 ./config/
docker compose up -d
docker compose logs -f          # 确认 serve_started 与 config_hash
```

`docker-entrypoint.sh` 以 root 启动，做三件事后才降权：

1. 按 `PUID`/`PGID`（默认 `1000`）重映射容器内 `surowan` 用户，避免 bind mount 的属主冲突。
2. `chown -R` 挂载卷，并把 `/config`、`/data` 设为 `0700`、`/config/config.jsonc` 与 `/config/key.json` 设为 `0600` —— 这是为了满足 `assertConfigPermissions`（配置文件与其父目录）、keychain（`key.json`）与 `doctor` 对 `data_dir` 的权限检查，宿主机上不必手动 chmod。
3. `exec gosu surowan node /app/src/cli.ts "$@"`。

因为最后一步把参数原样传给 CLI，其它子命令都能用同一镜像跑：

```bash
docker compose run --rm plasticwan check-config --config /config/config.jsonc
docker compose run --rm plasticwan doctor --config /config/config.jsonc
docker compose run --rm plasticwan backup --config /config/config.jsonc
```

注意：`serve` 是长期进程且受 `ServeLock` 约束，同一 `data_dir` 只能有一个实例。上面的一次性命令（`check-config`/`doctor`/`backup`）都不启动 `serve`，可以与运行中的容器共存；但**不要**用 `docker compose run` 再起一个 `serve`。例外是 `admin-account`：它要独占数据库，运行前必须先停止同 `data_dir` 的 Bot 容器（`docker compose stop plasticwan`），否则 `ServeLock` 会拒绝执行，见「[管理员账号与 Passkey](#管理员账号与-passkeyadmin-account)」。`pairing` 与 `clients` 相反，**必须**用 `docker compose exec -u surowan plasticwan node /app/src/cli.ts …` 对运行中的容器执行，不要用 `run --rm`，它们本来就要与 `serve` 共享同一个数据目录。`exec` 不经过 `docker-entrypoint.sh`：镜像里没有 `surowan` 可执行文件，要直接写 `node /app/src/cli.ts`；而且 `exec` 默认是 root，必须用 `-u surowan` 降权，否则 root 打开数据库可能留下 root 所有的 SQLite `-wal`/`-shm` 文件，之后以 `surowan` 用户运行的 `serve` 无法写库。

镜像不自带定时备份。需要定期备份时，用宿主机 cron 等调度器定期执行上面的 `backup` 命令，例如每天一次。

`admin.host` 不限制回环。容器内绑定 `127.0.0.1` 时，Docker 的端口发布转发到容器在 bridge 网络上的地址、够不到 loopback，所以 `docker-compose.yml` 里的 `ports:` 默认是注释掉的；要在容器外直接访问面板，需把 `admin.host` 显式改为 `0.0.0.0` 再取消 `ports:` 注释——这会把面板暴露给宿主网络，TLS 与访问控制由运维承担。更稳妥的访问方式：

- `docker compose exec plasticwan <客户端> http://127.0.0.1:8787/...`（镜像未显式安装 curl，先确认基础镜像里有没有）；
- 让反向代理与容器共享网络命名空间（`network_mode: "service:plasticwan"`），由它承担 TLS 与对外暴露。

配置变更同样按白名单区分：白名单字段可在面板上应用，其余字段改完 `./config/config.jsonc` 后 `docker compose restart`，并比对新日志里的 `config_hash`（热应用则比对 `config_reloaded` 的 `active_hash`）。

## 生产部署

维护者的线上实例由 GitHub Actions 部署。每次推送 `main`，`.github/workflows/docker.yml` 的 `build` 把镜像推到 GHCR 后，`deploy` job 调用 `.github/workflows/deploy.yml`（run 里显示为 `deploy / production`），经 SSH 在生产主机执行 `cd <DEPLOY_PATH> && <DEPLOY_COMMAND>`。升级命令（例如服务器上的 `upgrade.sh`）不在仓库里，由运维自己维护，workflow 只看它的退出码。

- 被调用的 workflow 只看得到调用方传下去的 secret，没传的读成空串且不报错，即使它的 job 声明了 `environment: production`。所以 `docker.yml` 的 `deploy` job 把七个 `DEPLOY_*` secret 按名字逐个传下去，`deploy.yml` 的 `on.workflow_call.secrets` 声明同一份清单。新增部署 secret 时，`deploy.yml` 的 `env`、`workflow_call.secrets` 和 `docker.yml` 的 `secrets` 三处都要加。不用 `secrets: inherit`，免得把仓库其他 secret 也交给部署 job。
- `deploy.yml` 也接受 `workflow_dispatch`：`gh workflow run deploy.yml --ref main` 不重建镜像，只在生产上重跑升级命令。
- 与 `npm.yml` 一样只在 `tuuject/surowan` 运行，fork 推送 `main` 不会尝试部署。
- job 级 concurrency 组 `production-deploy` 不取消进行中的部署；排队中的旧部署会被更新的替换，因为升级命令拉的是最新的 `main` 镜像，只跑最新一次就够了。
- 不 checkout 代码，不用第三方 action，`GITHUB_TOKEN` 没有任何权限；超时 30 分钟。

配置都放在仓库 Settings → Environments 的 `production` environment，换主机、路径或命令都不用改代码。全部是 environment **secret**，不用 variable：仓库公开，run 日志任何人都能看；step 开头会原样打印 env 块，variable 的值以明文出现，只有 secret 会被替换成 `***`。

| Secret | 必填 | 说明 |
| --- | --- | --- |
| `DEPLOY_SSH_HOST` | 是 | 主机名或 IP，不能以 `-` 开头 |
| `DEPLOY_SSH_PORT` | 否 | 默认 `22`，必须是数字 |
| `DEPLOY_SSH_USER` | 是 | 登录用户，不能以 `-` 开头 |
| `DEPLOY_SSH_KNOWN_HOSTS` | 是 | 主机公钥，known_hosts 格式；端口不是 22 时主机名写成 `[host]:port` |
| `DEPLOY_PATH` | 是 | 远端工作目录，由 workflow 加引号 |
| `DEPLOY_COMMAND` | 是 | 在该目录执行的 shell 命令，原样交给远端登录 shell |
| `DEPLOY_SSH_KEY` | 是 | 部署私钥，OpenSSH 格式、无口令 |

缺任何必填项，job 以 `Production deploy is not configured` 失败并列出缺的名字；主机、用户或端口不合法时报 `Invalid deploy target`。同名的 variable 不会被读取，配错类型的表现就是这条报错。日志里任何与这些 secret 相同的文本都会显示成 `***`，包括升级命令输出里出现的主机地址；值很短（例如用户名）时，日志里别处的同样字样也会被遮住。私钥经环境变量交给 step 内的 ssh-agent，不写盘，step 结束时 agent 随之退出。主机密钥只认 `DEPLOY_SSH_KNOWN_HOSTS`（`StrictHostKeyChecking=yes`，不读 runner 的全局 known_hosts），不做首次信任：服务器换了主机密钥时部署失败，要先更新这个 secret。

environment 必须把部署分支限制为 `main`。有写权限的人可以在任意分支改 `deploy.yml` 再手动触发；只有分支限制能让 `production` 的 secret 不交给这种 run。首次配置在维护者本机执行：

```bash
# 专用部署密钥，不复用个人密钥；公钥加进服务器的 authorized_keys
ssh-keygen -t ed25519 -N '' -C surowan-deploy -f ./surowan-deploy
# 采集主机公钥，并与从可信渠道拿到的指纹核对（例如在服务器上 ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub）
ssh-keyscan -t ed25519 <host> > ./known_hosts && ssh-keygen -lf ./known_hosts

gh api -X PUT repos/tuuject/surowan/environments/production --input - <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
gh api -X POST repos/tuuject/surowan/environments/production/deployment-branch-policies -f name=main -f type=branch

# 不带 --body 时 gh 交互式读取值，主机和路径不会留在 shell 历史里
gh secret set DEPLOY_SSH_HOST --env production
gh secret set DEPLOY_SSH_USER --env production
gh secret set DEPLOY_PATH --env production
gh secret set DEPLOY_COMMAND --env production
gh secret set DEPLOY_SSH_KNOWN_HOSTS --env production < ./known_hosts
gh secret set DEPLOY_SSH_KEY --env production < ./surowan-deploy
rm ./surowan-deploy ./known_hosts
```

服务器端可以在 `authorized_keys` 里用 `restrict,command="cd <path> && ./upgrade.sh" ssh-ed25519 …` 把这把密钥锁成只能执行升级命令。这样即使密钥泄露也只能触发升级；此时服务器忽略 workflow 发来的命令，以 `authorized_keys` 里写的为准。

发布流程由仓库 Skill `surowan-dev-deploy-production` 驱动：确认 develop 的 CI 全绿，把同一个提交快进推到 `main`，盯 main 上的 workflow 到部署结束；失败时在新 worktree 修复并向 develop 提 PR。`main` 只接收 develop 的快进，不在 `main` 上直接提交，修复也一律经 develop，所以 main 永远等于某个跑过 CI 的 develop 提交。
