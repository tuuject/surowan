# 参与贡献

感谢你愿意改进塑料碗。提交 Issue 的注意事项见 [README](README.md#参与贡献)；本文面向要修改代码的人。

## 准备环境

先按[宿主机运行](apps/docs/content/zh/docs/guides/installation.md)准备 Node.js 24+、pnpm 与媒体依赖，并完成依赖安装和本地配置。项目使用 TypeScript ESM，Node.js 直接执行 `.ts`，没有单独的编译步骤。

## 常用命令

```bash
pnpm run check   # 严格 TypeScript 检查（runtime / Admin / docs）
pnpm test        # 全部行为测试
pnpm run lint

# 两个独立的前端开发入口
pnpm run admin:dev   # 管理面板，127.0.0.1:5273，需配合运行中的 Bot/Admin 后端
pnpm run docs:dev    # 文档站，127.0.0.1:5274
```

生产管理面板通过 `pnpm run admin:build` 构建，由 Bot 服务托管。改动管理面板前端时，还要运行 `pnpm run admin:build` 与 `pnpm run admin:test:e2e`（登录与逐路由渲染冒烟；新增或改名路由需同步 `apps/admin-next/e2e/01-routes.e2e.ts` 的路由表）；CI 不跑这一层，只能在本地跑。只改可见文案或 locale 键值不需要跑浏览器套件。

`pnpm run skills:sync` 把仓库 Skill 装进 `.agents/skills/`、`.claude/skills/`，并同步锁定版本的外部 Skill。`pnpm install` 实际安装依赖时，root `postinstall` 会顺带运行它；CI 和没有 `.git` 的目录（Docker 构建上下文、源码包）会跳过，同步失败只警告。依赖已是最新时 pnpm 不跑 `postinstall`，所以改了 `skills/` 或 `package.json` 的 `skills` 字段之后，要手动运行一次 `pnpm run skills:sync`。

`skills sync` 只凭锁里的 `ref` 和 Skill 目录是否存在判断外部 Skill 是否已装，不比对内容。所以 `skills:sync` 先运行 `scripts/skills-stale.ts --drop`，删掉锁定 commit 与上次同步时不同的外部 Skill 目录，让随后的同步重新下载；同步后 `--record` 把各外部 Skill 的 commit 记到 `.agents/skills/.synced-commits.json`（不入库）。没有这份记录的 checkout 第一次会把外部 Skill 全部重装一遍。

## 依赖版本

依赖默认写 `^` 范围，实际安装的版本由 `pnpm-lock.yaml` 锁定（CI 与 Docker 都用 `--frozen-lockfile`）。Renovate 按 `renovate.jsonc` 每周一开 PR：范围内的更新只改锁文件，超出范围才改 `package.json`。下面这些依赖是例外：

| 依赖 | 写法 | 原因 |
| --- | --- | --- |
| `@rspress/core` | 精确 | `pnpm-workspace.yaml` 的 `patchedDependencies` 按精确版本匹配补丁。Renovate 对它关闭，升级时手动重新生成补丁 |
| `@uiw/react-json-view` | 精确 | 预发布（alpha）版本之间没有兼容承诺 |
| `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` | 精确 | Agent 运行时依赖按版本实测过的框架行为（事件流、Provider 适配等），升级后要重新验证。两者一起升 |
| `skills` | 精确 | 在 `skills:sync` 与 postinstall 里运行，小版本也改过 `skills-lock.json` 的格式和哈希 |
| `typescript` | `~` | TypeScript 不遵循 semver，小版本会带来新的类型错误 |

新增依赖要写死版本时，把原因补进这张表。`packages/server` 是发布到 npm 的包，它的运行时依赖必须等于根 `package.json` 加上被打包的 workspace 包的依赖（`test/conventions/server-package.test.ts` 检查），改根依赖时要同步改。npm 用户安装时没有锁文件，会装到范围内的最新版本。

## 提交检查（pre-commit）

`.githooks/pre-commit` 拒绝超过 5,000 Token（按 `字节数 / 4` 估算，即单文件最多 20,000 字节）的文件，保证 Coding Agent 总能一次读完整个文件。`pnpm install` 实际安装依赖时由 root `postinstall` 把 `core.hooksPath` 指向 `.githooks`（没有 `.git` 的目录跳过，冲突只警告）；依赖已是最新时 pnpm 不跑 `postinstall`，已有 checkout 手动执行一次 `pnpm run hooks:install`。`core.hooksPath` 已指向别处，或默认 hooks 目录里已有非 `.sample` 的 hook 时，脚本不会覆盖，只报告冲突。

- 只检查本次提交的暂存内容（新增、修改、类型变更），不看工作区：未暂存的改动与未跟踪文件不影响提交，删除超限文件总能提交；`git commit -a` 与 `git commit <path>` 检查的是 Git 即将提交的那份 index。完成合并时只检查内容与 `MERGE_HEAD` 也不同的路径，即本次解决冲突或合并改写的文件。
- 不检查的文件：Git 判定为二进制的文件（`.gitattributes` 的 `binary` 或含 NUL 字节），以及 `scripts/file-token-limit.ts` 中 `IGNORED` 列出的锁文件、`*.gen.ts` 代码生成、`patches/*.patch`、全部 Markdown（`**/*.md` 与 `**/*.mdx`，含 `agent-doc/` 与系统 Prompt 分区；维护者决定文档不设上限、不为上限拆分），和整个 `agent-doc/`（`research/` 下的 `measurements.json`、`verification.json` 是脚本抓取的数据）。除此之外只有工具生成、无人手改的文件才能加入 `IGNORED`；手写文件超限就拆分。
- 拒绝时的错误信息列出每个超限文件的 Token 数、字节数与超出量，并按源码、测试与其他文件分别给出拆分步骤。

## 更新日志

[CHANGELOG.md](CHANGELOG.md) 按 [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) 手写，读者是部署和使用塑料碗的人。使用者能察觉的改动（功能、行为、配置、升级步骤、修复），在同一个 PR 里往 `[Unreleased]` 加一条。内部重构、测试、CI、开发文档和不影响使用者的依赖更新不用写。

- 说清楚使用者得到了什么、要做什么，不照抄提交或 PR 标题；有对应的 Issue 或 PR 就在末尾写 `#编号`。
- 小标题只用这六种，对应规范里的类型，没有内容的不写：`新增内容`（Added）、`修改内容`（Changed）、`弃用内容`（Deprecated）、`移除内容`（Removed）、`修正内容`（Fixed）、`安全更新`（Security）。
- 不兼容的改动要写明升级时怎么处理。

发版前把 `[Unreleased]` 下的内容移到新的 `## [X.Y.Z] - YYYY-MM-DD` 一节，并更新文件末尾的比较链接，格式由 `test/release/changelog.test.ts` 检查。推送 `vX.Y.Z` tag 后，CI 在镜像发布成功之后用这一节的内容自动创建 GitHub Release；没有这一节时，镜像和 npm 包都不会发布。`node scripts/release-notes.ts vX.Y.Z` 可以预览将要发布的说明。

## 仓库结构

```text
src/                    Bot 运行时、调度、上下文、工具与 SQLite
apps/admin-next/        React 管理面板
apps/docs/              中文使用文档与安全配置示例
packages/image-service/ 图片生成核心包
agent-doc/              开发日志、调查、调研与设计归档（历史资料）
scripts/                维护及验证脚本
skills/                 Coding Agent Skill 源（不是 Bot 的 System Skill）
test/                   行为测试
```

## 约定

仓库约定由 `test/conventions/`、`test/im/` 的边界测试、`tsconfig.json`、`biome.json` 与 `.githooks/` 强制执行，[AGENTS.md](AGENTS.md) 只留最小入口。提交 PR 时请说明行为变化、数据库/配置影响和验证结果。
