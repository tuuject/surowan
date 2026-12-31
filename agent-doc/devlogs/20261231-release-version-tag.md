# Surowan - 20261231 发布流程加入版本 tag

## 背景

2026-12-31 发布 `v0.1.0`，项目从这里进入 alpha 阶段。维护者的决定：以后发版本都要打 tag。

发布 skill `surowan-dev-deploy-production` 此前只覆盖「develop 快进到 main 并部署」，版本号只有自动生成的 `v0.0.0-next-<时间戳>`。`docker.yml` 与 `npm.yml` 早就支持 `v*` tag，但除了 8 月试发布的 `v0.0.1`，这条路径没有再用过；`0.0.2` 是手工发布到 npm 的，没有 tag。

## 主要变更

`skills/surowan-dev-deploy-production/SKILL.md`：

- 新增第 5 步「打版本 tag」：
  - 版本号由用户给出或确认，tag 打在 `main` 上已经部署成功的提交上，格式严格是 `vX.Y.Z`。带后缀的 tag（如 `v0.1.0-alpha.1`）会被 `scripts/npm-release.ts` 拒绝，却仍匹配 `docker.yml` 的 `v*`，所以 alpha / beta 写在发布说明里，不写进 tag。
  - tag 触发 Docker（完整 `verify`，再推送 `X.Y.Z`、`X.Y`、`latest`）与 npm（以 `latest` 暂存 `@tuuject/surowan`），不触发部署。生产跑的是 `main` 镜像，Admin Panel 仍显示 `v0.0.0-next-*`。
  - workflow 不为正式 tag 建 GitHub Release，由 agent 建草稿，用户发布。
  - 代码问题导致 tag 上的 run 失败时不移动 tag，修复后发下一个 patch 版本。
- 授权边界：版本号确认后可以推 tag、建 Release 草稿；移动或删除已推送的 `v*` tag、发布草稿、批准 npm 暂存不在授权内。
- 第 1 步：develop 与 main 相同时，用户要发版本就确认 main 的 run 全绿后直接打 tag。
- workflow 表补上 `client.yml`（推送 main 也会触发），失败表同步。

`skills-lock.json` 由 `pnpm run skills:sync` 更新了这个 skill 的 hash。

## 验证

```bash
git diff --check                                          # exit 0
pnpm run lint                                             # exit 0
pnpm exec tsc --noEmit                                    # exit 0
pnpm --filter surowan-admin-next run check                # exit 0
pnpm run docs:check                                       # exit 0
pnpm test test/conventions test/npm-release.test.ts       # 11 files，61 passed
```

第 5 步的命令在 `v0.1.0`（`26bc0c39`）上实际执行过：

- `wait-runs.sh v0.1.0 <sha>` 退出码 0：[Docker](https://github.com/tuuject/surowan/actions/runs/52901528628) 与 [npm](https://github.com/tuuject/surowan/actions/runs/52901528671) 都成功。
- GHCR 上 `0.1.0`、`0.1`、`latest` 指向同一个 digest。发布之前 `latest` 返回 404。
- npm 暂存了 `@tuuject/surowan@0.1.0`，dist-tag 为 `latest`。
- `gh release create … --verify-tag --draft --latest` 建出了草稿。

未执行：没有跑完整测试（只改了 skill 文档与 lock）；npm 暂存的批准和 Release 草稿的发布留给维护者。

## 提交

```txt
ae0bf7d6 Tag each release in the deploy skill
```
