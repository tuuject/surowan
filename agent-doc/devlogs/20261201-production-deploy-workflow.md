# Surowan - 20261201 生产部署 workflow 与发布 Skill

## 背景

线上实例此前靠维护者手工升级：先把 develop 快进推到 `main`，等 `docker.yml` 的 `build` 把镜像推到 GHCR，再在本机 `ssh` 到服务器，进入部署目录执行服务器上的 `upgrade.sh`。整个过程没有记录，也没人盯 main 上的 run。仓库里没有任何部署 job，也没有 GitHub environment、variable 或 secret。

这次要做三件事：

1. GitHub Actions 直接连生产执行升级命令。主机、用户、路径和命令都做成不改代码就能修改的变量，SSH 私钥用环境变量注入。
2. 一个本地 Skill，负责把 develop 合进 `main` 并盯 workflow。
3. workflow 失败时，Skill 开 worktree 修复并提 PR。

约束：

- 仓库是公开的，代码里不能出现生产主机或部署路径。
- 历史上 `main` 一直是 develop 的快进（`git log --first-parent origin/main` 与 develop 相同），发布不应该引入合并提交。
- `npm.yml` 已经用 `if: github.repository == 'tuuject/surowan'` 挡住 fork。

## 主要变更

### 1. `deploy.yml`：经 SSH 执行升级命令

新文件 `.github/workflows/deploy.yml` 同时接受 `workflow_call` 和 `workflow_dispatch`。唯一的 job `production` 声明 `environment: production`，所有配置都从这个 environment 读取：

```yaml
# .github/workflows/deploy.yml
        env:
          DEPLOY_SSH_HOST: ${{ vars.DEPLOY_SSH_HOST }}
          DEPLOY_SSH_PORT: ${{ vars.DEPLOY_SSH_PORT || '22' }}
          DEPLOY_SSH_USER: ${{ vars.DEPLOY_SSH_USER }}
          DEPLOY_SSH_KNOWN_HOSTS: ${{ vars.DEPLOY_SSH_KNOWN_HOSTS }}
          DEPLOY_PATH: ${{ vars.DEPLOY_PATH }}
          DEPLOY_COMMAND: ${{ vars.DEPLOY_COMMAND }}
          DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}
```

step 脚本做了这些事：

- 缺必填项时报 `::error title=Production deploy is not configured::`，并列出缺的名字。主机或用户以 `-` 开头、端口不是数字时报 `Invalid deploy target`。
- 私钥经 `printf '%s\n' "$DEPLOY_SSH_KEY" | tr -d '\r' | ssh-add -q -` 进入 step 内的 ssh-agent，不写盘；`trap 'ssh-agent -k > /dev/null' EXIT` 保证 agent 随 step 退出。
- 主机密钥只认 `DEPLOY_SSH_KNOWN_HOSTS`，ssh 参数是 `StrictHostKeyChecking=yes`、`UserKnownHostsFile=$RUNNER_TEMP/deploy_known_hosts`、`GlobalKnownHostsFile=/dev/null`，不做首次信任。
- 路径按 POSIX 单引号转义后拼成 `cd '<path>' && <command>`。命令本身原样传给远端，因为它就是一条 shell 命令。

job 不 checkout 代码，不用第三方 action，顶层 `permissions: {}`，超时 30 分钟。job 级 concurrency 组 `production-deploy` 不取消进行中的部署；排队中的旧部署会被更新的替换，因为升级命令拉的是最新的 `main` 镜像。

### 2. `docker.yml` 在 `build` 之后调用部署

```yaml
# .github/workflows/docker.yml
  deploy:
    needs: build
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    uses: ./.github/workflows/deploy.yml
```

部署 job 放在 Docker run 里，与 `prune-next` 并行，所以盯一个 run 就能看到「测试 → 镜像 → 部署」。没有用 `workflow_run` 触发，原因是它总按默认分支（develop）上的 workflow 文件运行。也没有传 `secrets: inherit`：被调用 workflow 的 job 声明了 environment 后会直接读这个 environment 的 secret，不用把 caller 的仓库级 secret 往下传。

### 3. 发布 Skill `surowan-dev-deploy-production`

`skills/surowan-dev-deploy-production/SKILL.md` 按以下顺序发布：

1. `git fetch`，确认 `origin/develop..origin/main` 为 0，记下 develop 的完整 SHA。之后所有操作都钉在这个 SHA 上。
2. 该 SHA 在 develop 上的 run 必须全绿。
3. `git push origin $DEV:refs/heads/main`，不加 `--force`。
4. 盯 main 上的 Docker、Documentation、npm 三个 run。

Skill 写明了授权边界：触发 Skill 就授权推 `main`、重跑一次瞬时故障、开修复 PR；合并 PR、`--force`、改 environment、SSH 登录生产、回滚都要先问。失败处理按 job 归类：

- `verify`、`build` 的代码问题：用 `tuu-create-feature` 从 `origin/develop` 开 `fix-<症状>` worktree，修复后向 develop 提 PR，不合并。
- 部署配置、主机密钥、服务器上的问题：交还用户，不建议关闭主机密钥校验。
- `prune-next` 和 npm 失败：不影响线上，只报告。

等待逻辑在 `skills/surowan-dev-deploy-production/scripts/wait-runs.sh`。它先等这个 SHA 的 Docker run 在目标分支上登记（Docker 每次推送 main 和 develop 都会跑），再等全部 push run 结束。结束后每个 run 输出一行，没成功的 run 再列出失败的 job。退出码：`0` 全部成功，`1` 有失败或取消，`2` 没有登记，`124` 超时。脚本开头先跑 `gh auth status`，免得凭据失效时空等到超时。

### 4. 文档

- `agent-doc/operations.md`：新增「生产部署」一节，内容包括 environment 变量表、首次配置命令（专用密钥、核对主机指纹、用 `gh api` 把部署分支限制为 `main`、`gh variable/secret set`）、`authorized_keys` 的 `restrict,command=` 建议，以及「main 只接收 develop 快进」的约定。「Docker 部署」里补了 `deploy` job 的说明。
- `agent-doc/verification.md`：说明 `deploy` job 不做验证，补充 `actionlint` 的检查范围。
- `AGENTS.md`：Where to Look 表新增发布一行。

## 验证

部署 step 的脚本用 `yaml` 包从 `deploy.yml` 原样抽出，在本机临时起了一个 sshd（`127.0.0.1:2222`，用临时生成的主机密钥和客户端密钥）。远端路径设为 `…/opt/plastic wan's`，同时含空格和单引号。用 bash 5 逐个场景运行：

```text
success                   exit=0   upgrade.sh 在带空格与引号的目录里执行，参数 --pull 原样到达
crlf key                  exit=0   CRLF 私钥被 tr -d '\r' 处理后可用
upgrade.sh fails with 3   exit=3   远端退出码透传
missing config            exit=1   ::error ... Set vars.DEPLOY_SSH_HOST vars.DEPLOY_PATH secrets.DEPLOY_SSH_KEY ...
bad port                  exit=1   Invalid deploy target
option-like host          exit=1   Invalid deploy target（-oProxyCommand=evil）
pinned host key mismatch  exit=255 Host key verification failed
wrong path                exit=1   cd 失败，升级命令未执行
```

所有场景前后的 ssh-agent 进程数不变（1 → 1，那一个是本机原有的 agent），`$RUNNER_TEMP` 里只出现 `deploy_known_hosts`，私钥没有落盘。

`wait-runs.sh` 对真实的历史 run 跑过：

```bash
wait-runs.sh main eda5521a93b28c74e56efb7473c7b62cc884dff1      # exit=0，npm/Documentation/Docker 均 success
wait-runs.sh develop 232470a8c4f73eaf85504b6916179201dba09174   # exit=1，Docker failure，列出 job verify failure
wait-runs.sh develop 5f24f7819ba19208a4b127ffdf792c84797d84d1   # exit=1，Docker cancelled
WAIT_RUNS_REGISTER_TIMEOUT=1 wait-runs.sh main 0000…0000        # exit=2，no Docker run registered
wait-runs.sh main                                               # exit=64，usage
```

静态检查与仓库验证：

```bash
actionlint -shellcheck shellcheck .github/workflows/docker.yml .github/workflows/deploy.yml   # actionlint 1.7.12 + shellcheck 0.11.0，exit=0
shellcheck skills/surowan-dev-deploy-production/scripts/wait-runs.sh                         # exit=0
git diff --check                                                                             # 无输出
pnpm run lint                                                                                # exit=0
pnpm run check                                                                               # exit=0
pnpm run skills:sync                                                                         # .agents/skills 与 .claude/skills 下出现新 Skill 的软链接
```

未执行：

- 没有运行 `pnpm test`，这次没有改运行时代码。
- `production` environment 尚未配置，deploy job 还没在 GitHub 上真正跑过。合进 develop 后需要先按 operations.md 配好 environment 和分支限制，第一次发布时才算真实验收。
- 被调用 workflow 读取 environment secret、job 级 concurrency 在 GitHub 上的实际行为，只按 GitHub 文档推断，没有实测。
- Skill 的修复流程（开 worktree、提 PR）没有演练。

## 提交

```txt
e94b77f2 Add production deploy workflow and release skill
```
