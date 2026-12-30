---
name: surowan-dev-deploy-production
description: 把 tuuject/surowan 的 develop 发布到线上：确认 develop 的 CI 全绿后把同一个提交快进推到 main，盯 main 上的 Docker（verify（可跳过）→ build → deploy）、npm，以及每次都跑的 Documentation，直到部署结束；失败时读日志归类，代码问题开 worktree 修复并向 develop 提 PR，配置或服务器问题交还用户。用户说「发布」「上线」「部署到生产」「把 develop 合到 main」「release」「重新部署」时使用。仅供有 main 推送权限的维护者在本仓库 checkout 里使用。
---

# 发布到线上

## 授权边界

用户触发本 skill，就授权了：把第 2 步检查过的 develop 提交快进推到 `main`（推送即自动部署到生产）；对确属瞬时故障的失败 run 重跑一次；修复时开 worktree、提交、推 feature 分支、开 PR。

不在授权内，需要时停下来问：`--force` 推 `main`、在 `main` 上直接提交、合并任何 PR、改 GitHub 的 environment / variable / secret、SSH 登录生产服务器、回滚线上。

`main` 只接收 develop 的快进，永远等于某个 develop 提交，所以 develop 上跑过的 CI 结论对 main 的同一个提交成立。部署配置全放 `production` environment 的 secret，不用 variable：仓库公开，run 日志会原样打印 env 块，只有 secret 被遮成 `***`。environment 必须把部署分支限制为 `main`，否则有写权限的人可在任意分支改 `deploy.yml` 拿到 secret；主机密钥只认 `DEPLOY_SSH_KNOWN_HOSTS`，不做首次信任。升级命令不在仓库里，workflow 只看退出码。本 skill 只读这些配置，不改。

## 开始前

- 在本仓库任意 checkout 里执行都行（主目录或任一 worktree）：发布只读写远端分支，不动工作区。
- `git remote get-url origin` 指向 `tuuject/surowan`，`gh auth status` 已登录。否则停下报告。
- 多数 agent 的命令之间不保留 shell 变量：下文的 `$DEV` 一律替换成第 1 步记下的完整 SHA 字面量。
- `scripts/wait-runs.sh`（本 skill 目录下）会阻塞到 run 结束，main 上通常要 15 分钟左右。放进宿主的后台任务里跑（Claude Code 用 Bash 的 `run_in_background`，结束时会收到通知），不要在前台 sleep，也不要每隔几十秒手动查一次。

## 1. 确认要发什么

```bash
git fetch origin develop main
git rev-parse origin/develop origin/main
git rev-list --count origin/develop..origin/main
git log --oneline --first-parent origin/main..origin/develop
```

- develop 与 main 相同：没有要发布的，告诉用户。用户要的是重跑部署时走[重新部署](#重新部署)。
- `origin/develop..origin/main` 不为 0：有人直接动了 main。列出这些提交，停下报告，不推送。
- 其余情况记下 develop 的完整 SHA 作为 `$DEV`。之后所有操作都钉在这个 SHA 上，不再用分支名：等待期间 develop 可能又前进了。

## 2. develop 必须已经全绿

```bash
skills/surowan-dev-deploy-production/scripts/wait-runs.sh develop $DEV
```

- 退出码 `0`：继续。
- `1` 且是 `cancelled`：develop 的 run 共用一个 concurrency 组，更新的推送会取消旧 run，说明 develop 已经前进，回到第 1 步。
- `1` 且是 `failure`：不发布，按[失败处理](#失败处理)修 develop。
- `2`：这个提交没有 develop 的 push run（例如刚推送还没登记、或是从别处来的提交），报告给用户。

## 3. 推 main

```bash
git push origin $DEV:refs/heads/main
```

不加 `--force`。被拒绝说明 main 在这期间变了，回到第 1 步。推送成功后用一两行告诉用户：发布的 SHA 和第 1 步列出的 PR。

## 4. 盯 main 的 workflow

```bash
skills/surowan-dev-deploy-production/scripts/wait-runs.sh main $DEV
```

一次 main 推送触发三个 workflow：Docker 和 npm 总是跑，Documentation 也每次 push 都跑（PR 上才按路径过滤，push 不过滤）。

| Workflow | Job | 失败影响线上吗 |
| --- | --- | --- |
| Docker | `verify`（develop 上同一提交已验证则跳过，job 仍成功）→ `build` → `deploy / production`；`prune-next` 与 `deploy` 并行 | `verify`、`build` 失败则部署不会开始，线上仍是旧版本；`deploy` 失败要看日志判断线上状态；`prune-next` 只清理旧的 next 版本，不影响 |
| Documentation | `verify`（两种 base path） | 不影响 |
| npm | `build-server` → `publish-server`（暂存 `@tuuject/surowan`）。客户端不再是 npm 包：它由 `surowan-client-v*` tag 通过 `client-release.yml` 单独发布为原生二进制 | 不影响 |

`image-smoke` 在 Docker workflow 里，只在 `pull_request` 上跑；它随 PR 的 Docker run 一起被新的推送取消，main 上没有这个 job。

`verify` 的跳过在 job 日志里写明依据：`[skip-verify] skip=true: docker.yml run <id> verified <sha> on develop at <时间>`。跳过的 job 结论是 success，`build` 照常开始；要看这次部署依据哪次验证，读那行日志里的 run 链接。

全部成功时向用户汇报：

- 发布的 SHA 与 PR 列表；
- 这次的 pre-release tag（`gh release list --repo tuuject/surowan --limit 1`），Admin Panel 左下角的版本号应该变成它；
- 升级命令输出的末尾：`gh run view <Docker run id> --repo tuuject/surowan --json jobs --jq '.jobs[] | select(.name | endswith("production")) | .databaseId'` 拿到 job id，再 `gh run view --repo tuuject/surowan --job <job id> --log | tail -n 30`。

仓库是公开的，部署 job 的日志任何人都能看。汇报前用 `grep -c 'DEPLOY_[A-Z_]*: \*\*\*'` 数一下那份日志 env 块里被遮住的 `DEPLOY_*`（设了 `DEPLOY_SSH_PORT` 是 7 个，否则 6 个，端口默认值 `22` 不遮）。少了说明有值以明文出现，通常是被建成了 variable：立刻告诉用户，建议删掉这个 run 的日志（`gh api -X DELETE repos/tuuject/surowan/actions/runs/<run id>/logs`，用户同意后执行）。不要把日志里的配置值抄进回复。

## 失败处理

先看哪个 job、为什么失败：

```bash
gh run view <run id> --repo tuuject/surowan --log-failed | tail -n 200
```

| 失败位置 | 常见原因 | 处理 |
| --- | --- | --- |
| `verify`、Documentation | 测试、lint、构建失败。同一个 SHA 在 develop 上通过过，多半是不稳定测试或「时间炸弹」（见 AGENTS.md 测试规范） | 在修复 worktree 里本地复现。复现不了、且日志显示是网络下载失败、runner 中断这类瞬时故障时，重跑一次 `gh run rerun <run id> --repo tuuject/surowan --failed`，再回到第 4 步。能复现或重跑后仍失败就走[修复流程](#修复流程)。`verify` 里的步骤显示 skipped 不是失败：job 结论是 success，它表示 develop 上同一提交已有成功的 `verify`，依据见 `[skip-verify]` 那行日志 |
| `build` | Dockerfile 或依赖问题；GHCR 推送 5xx；package 权限 | 代码问题走修复流程；GHCR 5xx 可重跑一次；权限问题交还用户 |
| `deploy / production` 报 `Production deploy is not configured` 或 `Invalid deploy target` | `production` environment 缺 secret（建成同名 variable 也算缺，workflow 只读 secret），或值不合法；也可能是 `docker.yml` 没把这个 secret 传给 `deploy.yml` | 先查 environment 里的 secret 名单（`gh api repos/tuuject/surowan/environments/production/secrets --jq '.secrets[].name'`）。名单齐全却在 main 推送时报缺，对照 `docker.yml` 的 `deploy` job 的 `secrets` 列表，漏传就走修复流程；名单不全或值不合法时交还用户，附上报错里列出的名字，配置表在 `agent-doc/operations.md` 的「生产部署」 |
| `deploy / production` 报 `Host key verification failed`、`Permission denied (publickey)`、连接超时 | 服务器换了主机密钥、部署公钥未授权、网络不通 | 交还用户。不要建议关闭主机密钥校验或改用首次信任 |
| `deploy / production` 的升级命令非零退出 | 服务器上的升级脚本失败：拉镜像失败、新容器起不来、迁移报错等 | 读日志里升级命令的输出。是新版本自身的问题（启动或迁移报错指向本次代码）就走修复流程；磁盘、Docker、网络这类服务器问题交还用户。两种情况都告诉用户线上可能停在升级到一半的状态 |
| `deploy / production` 被取消 | 更新的 main 推送接管了部署 | 报告即可，改盯新提交的 run |
| `prune-next`、npm | 清理旧版本失败，或 CLI / server 包暂存失败 | 不影响线上。报告；是代码问题就走修复流程 |

同一个 run 每次发布最多重跑一次，重跑前告诉用户归为瞬时故障的依据。重跑包含 `deploy / production` 时会在生产上再执行一次升级命令。

### 修复流程

1. 按 `tuu-create-feature` 开新 worktree：feature 名 `fix-<症状>`，从最新的 `origin/develop` 开（它包含 `$DEV`）。不从 main 开，PR 也不指向 main。
2. 在 worktree 里复现：从失败日志里取出那条命令（例如 `pnpm test test/<文件>`、`pnpm run admin:build`）。复现不了时，带着日志证据和本地结果报告，不凭猜改代码。
3. 按 `tuu-create-feature` 的「实现需求：做完即交付」修复、验证、提交、写 devlog、推送、开 PR。PR 说明写明是哪次发布的哪个 run 失败（附 run URL）以及线上当前状态。
4. 不合并 PR。把 PR 链接交给用户：PR 合进 develop 后，再触发本 skill 发布。

## 重新部署

只在用户要求时使用：不重建镜像，只在生产上重跑升级命令，例如用户修好服务器之后。

```bash
gh workflow run deploy.yml --repo tuuject/surowan --ref main
gh run list --repo tuuject/surowan --workflow deploy.yml --event workflow_dispatch --limit 1 --json databaseId,url
gh run watch <run id> --repo tuuject/surowan --exit-status
```

`gh run watch` 同样放进后台任务。失败按上表 `deploy / production` 的几行处理。
