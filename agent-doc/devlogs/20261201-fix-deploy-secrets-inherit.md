# Surowan - 20261201 把生产部署 secret 传给被调用的 deploy workflow

## 背景

#142 把生产部署的七个配置全部改为 `production` environment secret。`b708015d` 发布到 `main` 后，Docker run（`46613019259`）的 `deploy / production` 失败，报错列出了全部六个必填项：

```text
##[error]Set secrets.DEPLOY_SSH_HOST secrets.DEPLOY_SSH_USER secrets.DEPLOY_SSH_KNOWN_HOSTS secrets.DEPLOY_PATH secrets.DEPLOY_COMMAND secrets.DEPLOY_SSH_KEY in the production environment.
```

当时 environment 里这六个 secret 都在，部署分支限制也已经设为 `main`。在此之前，直接 `workflow_dispatch` 触发的 `deploy.yml` 能读到 environment secret `DEPLOY_SSH_KEY` 并部署成功。区别在调用方式：`docker.yml` 的 `deploy` job 用 `uses: ./.github/workflows/deploy.yml` 调用，没有传任何 secret。#142 和最初的部署 PR 都认为被调用 job 声明了 `environment: production` 就能直接读到，这个判断没有实测过，结果是错的。

GitHub 的 [Reusing workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) 写明：被调用 workflow 要用 environment secret，job 上要声明 `environment`，但「The caller workflow must still pass the secret. Use `secrets: inherit` or pass the secret by name」，「You can pass a secret by name even if it only exists in the environment」，并且「If the caller workflow doesn't pass an environment secret, the secret resolves to an empty string in the reusable workflow. The workflow run doesn't show an error.」

这次失败发生在 SSH 之前，生产服务器没有收到任何命令。`b708015d` 相对上一次部署（`9f9b29ab`）只改了 workflow 和文档，线上运行的代码没有差别。所有 secret 都是空值，日志里没有可泄露的内容。

## 主要变更

### 1. 按名字传 secret

`.github/workflows/docker.yml` 的 `deploy` job 把七个 `DEPLOY_*` secret 逐个传给 `deploy.yml`。`.github/workflows/deploy.yml` 在 `on.workflow_call.secrets` 声明同一份清单，全部为 `required: false`：缺失的仍然由 step 里的检查一起报名字，不会在调用时被 GitHub 拦下、只报第一个。

```yaml
# .github/workflows/docker.yml
  deploy:
    needs: build
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    uses: ./.github/workflows/deploy.yml
    secrets:
      DEPLOY_SSH_HOST: ${{ secrets.DEPLOY_SSH_HOST }}
      DEPLOY_SSH_PORT: ${{ secrets.DEPLOY_SSH_PORT }}
      # ...
      DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}
```

没有用 `secrets: inherit`：它会把仓库的其他 secret（例如 npm 发布凭据）也交给部署 job，部署只需要这七个。`DEPLOY_SSH_PORT` 未设置时传下去的是空串，`deploy.yml` 里的 `secrets.DEPLOY_SSH_PORT || '22'` 照旧回落到 `22`。`workflow_dispatch` 路径不经过 `docker.yml`，行为不变。

### 2. 文档与发布 Skill

- `agent-doc/operations.md` 的「生产部署」新增一条：被调用 workflow 只看得到调用方传下去的 secret；新增部署 secret 时，`deploy.yml` 的 `env`、`workflow_call.secrets` 和 `docker.yml` 的 `secrets` 三处都要加；不用 `secrets: inherit` 的理由。
- `skills/surowan-dev-deploy-production/SKILL.md` 的失败表：`Production deploy is not configured` 先查 environment 的 secret 名单。名单齐全却在 main 推送时报缺，对照 `docker.yml` 的 `secrets` 列表，漏传就走修复流程，而不是交还用户。

## 验证

actionlint 与 shellcheck 用的是上一篇（`20261201-fix-deploy-config-secrets.md`）下载到 scratchpad 的同一份二进制。

```bash
actionlint -shellcheck shellcheck .github/workflows/docker.yml .github/workflows/deploy.yml
# actionlint 1.7.12 + shellcheck 0.11.0，exit=0
```

负向检查：在一个临时 git 仓库里复制两个 workflow，把 `docker.yml` 传的一个名字改成 `DEPLOY_SSH_HOSTT`，actionlint 报错：

```text
.github/workflows/docker.yml:177:7: secret "DEPLOY_SSH_HOSTT" is not defined in "./.github/workflows/deploy.yml" reusable workflow. defined secrets are "DEPLOY_COMMAND", "DEPLOY_PATH", "DEPLOY_SSH_HOST", "DEPLOY_SSH_KEY", "DEPLOY_SSH_KNOWN_HOSTS", "DEPLOY_SSH_PORT", "DEPLOY_SSH_USER" [workflow-call]
```

也就是说，传了对方没声明的名字会被 actionlint 拦住；少传一个不会。所以用 sed 抽出三处名单比对，三者一致：

```text
env:           DEPLOY_COMMAND DEPLOY_PATH DEPLOY_SSH_HOST DEPLOY_SSH_KEY DEPLOY_SSH_KNOWN_HOSTS DEPLOY_SSH_PORT DEPLOY_SSH_USER
workflow_call: （同上）
docker.yml:    （同上）
```

部署 step 的脚本没有改动。用上一篇的场景脚本重跑：全缺、缺私钥、端口非法、`-oProxyCommand=…` 主机均 exit=1；配置齐全、端口拒绝连接时 exit=255，路径和命令出现 0 次。ssh-agent 进程数前后不变。

```bash
git diff --check     # 无输出
biome lint .         # exit=0
biome format .       # exit=0
pnpm run check       # exit=0
```

未执行：

- 没有运行 `pnpm test`，这次没有改运行时代码。
- 按名字传 environment secret 的实际效果，以及日志遮罩，要等本提交发布到 `main` 后的那次 `deploy / production` 才能验收。验收时数 env 块里遮成 `***` 的 `DEPLOY_*` 行，未设置端口时应为 6 行。

## 提交

```txt
afe857c8 Pass production deploy secrets to the called deploy workflow
```
