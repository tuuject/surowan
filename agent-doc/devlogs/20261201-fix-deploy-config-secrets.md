# Surowan - 20261201 生产部署配置全部改读 secret

## 背景

`deploy.yml` 第一版把 `DEPLOY_SSH_HOST`、`DEPLOY_SSH_USER`、`DEPLOY_SSH_KNOWN_HOSTS`、`DEPLOY_PATH`、`DEPLOY_COMMAND`（以及可选的 `DEPLOY_SSH_PORT`）设计成 environment variable，只有 `DEPLOY_SSH_KEY` 是 secret。第一次发布时，维护者先把它们都建成了 secret，workflow 读不到，报 `Production deploy is not configured`；改成 variable 后，`workflow_dispatch` 重新部署成功。

问题出在这次成功的 run 上。仓库是公开的，run 日志任何人都能看。GitHub Actions 在每个 step 开头原样打印 `env:` 块：variable 是明文，只有 secret 会被替换成 `***`。那次 run 的 `Run upgrade command` step 里，生产主机地址以明文出现在 4 行日志里（env 块中的 `DEPLOY_SSH_HOST` 与 `DEPLOY_SSH_KNOWN_HOSTS`）。另外，脚本在连接前 `echo` 了 `cd $DEPLOY_PATH && $DEPLOY_COMMAND`，部署路径和命令也在日志里。维护者不希望生产 IP 公开，要求所有部署参数都是 secret。

代码修改之前先做了处置：

- 删除了那次 run 的日志（`DELETE /repos/tuuject/surowan/actions/runs/46605239650/logs`，之后再读返回 404）。同时用不打印值的方式检查了本次发布涉及的另外三个 run（`46599238910`、`46595817489`、`46593806689`），日志里都没有出现主机地址。
- 用 `gh variable get <name> | gh secret set <name>` 把五个 variable 复制成同名 environment secret，值不落盘、不进输出，然后删掉这五个 variable。从这时起，到本提交发布前，重新部署会因读不到 variable 而以 `Production deploy is not configured` 失败。这一步发生在 SSH 之前，日志里只有名字。

## 主要变更

### 1. `deploy.yml` 只读 secret

`.github/workflows/deploy.yml:31-37` 的七个配置全部改为 `secrets.*`。缺配置的检查合并成一个循环，报错里的名字也随之改成 `secrets.*`：

```yaml
# .github/workflows/deploy.yml
          DEPLOY_SSH_HOST: ${{ secrets.DEPLOY_SSH_HOST }}
          DEPLOY_SSH_PORT: ${{ secrets.DEPLOY_SSH_PORT || '22' }}
          DEPLOY_SSH_USER: ${{ secrets.DEPLOY_SSH_USER }}
          DEPLOY_SSH_KNOWN_HOSTS: ${{ secrets.DEPLOY_SSH_KNOWN_HOSTS }}
          DEPLOY_PATH: ${{ secrets.DEPLOY_PATH }}
          DEPLOY_COMMAND: ${{ secrets.DEPLOY_COMMAND }}
          DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}
        # ...
          for name in DEPLOY_SSH_HOST DEPLOY_SSH_USER DEPLOY_SSH_KNOWN_HOSTS DEPLOY_PATH DEPLOY_COMMAND DEPLOY_SSH_KEY; do
            [ -n "${!name}" ] || missing+=("secrets.$name")
          done
```

连接前的提示行（`.github/workflows/deploy.yml:67`）只打印提交：`echo "Deploying $GITHUB_SHA"`。变成 secret 后，路径和命令打印出来也只会是 `***`，没有信息量。文件头注释（`:7-9`）写明为什么全部用 secret。

secret 被注册为日志遮罩后，升级命令输出或 ssh 报错里出现的主机地址也会显示成 `***`。ssh 的参数和主机密钥校验都没有改。

`docker.yml` 的 `deploy` job 仍然用 `uses: ./.github/workflows/deploy.yml` 调用，不加 `secrets: inherit`。被调用的 job 自己声明了 `environment: production`，environment secret 由它直接读取。`DEPLOY_SSH_KEY` 本来就是走这条路径读取的。

### 2. 运维文档与发布 Skill

- `agent-doc/operations.md` 的「生产部署」：配置表去掉「类型」列，统一为 secret，并说明原因（公开仓库、env 块明文打印）。另外补了两点：建成同名 variable 等于没配；与 secret 相同的文本在日志里都会被遮住，值很短时别处的同样字样也会被遮。首次配置的命令改为 `gh secret set`，不带 `--body`，交互式输入，主机和路径不留在 shell 历史里。
- `skills/surowan-dev-deploy-production/SKILL.md`：部署配置描述改为「全部是 secret」；失败表里「缺变量」改为「缺 secret（建成同名 variable 也算缺）」。第 4 步汇报前新增一项检查：数 env 块里被遮住的 `DEPLOY_*` 行（设了端口是 7 行，否则 6 行），数量不够说明有值以明文出现。发现后立刻告诉用户，经同意后删除该 run 的日志，并且不把日志里的配置值抄进回复。

## 验证

本机没有 actionlint 和 shellcheck。临时用 `gh release download` 把它们下载到 scratchpad：actionlint 的 tarball 对照官方 checksums 文件校验通过；shellcheck 的发布页没有提供 checksum 文件，没有校验。

```bash
actionlint -shellcheck shellcheck .github/workflows/docker.yml .github/workflows/deploy.yml
# actionlint 1.7.12 + shellcheck 0.11.0，exit=0
```

部署 step 的脚本用 sed 从 `deploy.yml` 原样抽出，用 bash 5.3 按 Actions 的方式运行：每个 env 键都定义，未配置的为空串。各场景结果如下：

```text
all missing                  exit=1    Set secrets.DEPLOY_SSH_HOST secrets.DEPLOY_SSH_USER secrets.DEPLOY_SSH_KNOWN_HOSTS secrets.DEPLOY_PATH secrets.DEPLOY_COMMAND secrets.DEPLOY_SSH_KEY in the production environment.
key missing                  exit=1    Set secrets.DEPLOY_SSH_KEY in the production environment.
bad port                     exit=1    Invalid deploy target
option-like host             exit=1    Invalid deploy target（-oProxyCommand=evil）
full config, refused port    exit=255  只输出 "Deploying 0123abcd" 与 ssh 的 Connection refused
```

最后一个场景的输出里，`DEPLOY_PATH`、`DEPLOY_COMMAND` 的值出现 0 次。所有场景前后 ssh-agent 进程数不变（1 → 1），`$RUNNER_TEMP` 里只有 `deploy_known_hosts`。

```bash
git diff --check     # 无输出
biome lint .         # exit=0
biome format .       # exit=0
pnpm run check       # exit=0
```

未执行：

- 没有运行 `pnpm test`，这次没有改运行时代码。
- 在 GitHub 上实际读取 environment secret、以及遮罩效果，要等本提交发布到 `main` 后的那次 `deploy / production` 才能验收。发布 Skill 新增的 env 块遮罩计数就是这次验收的检查项。
- `production` environment 仍未设置部署分支限制（只允许 `main`），需要维护者另行配置。

## 提交

```txt
503a7729 Read all production deploy settings from secrets
```
