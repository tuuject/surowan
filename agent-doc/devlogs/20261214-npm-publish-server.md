# Surowan - 20261214 npm workflow 自动暂存 `@tuuject/surowan`

## 背景

`agent-doc/devlogs/20261211-npm-global-install.md` 加了可发布的 `@tuuject/surowan`，但没有接入 `.github/workflows/npm.yml`：npm 只能给已存在的包配置 trusted publisher，第一个版本必须手工发布。

2026-12-14 先把 develop `7a9a2b09` 快进到 main 并部署，再从同一提交手工发布了 `0.0.2`：在一次性 worktree 里把包版本改成 `0.0.2`，用 `SUROWAN_VERSION=0.0.2` 打包，dry-run 检查后由维护者 `npm publish` 同一个 tarball。之后维护者在 npm 上配置了 trusted publisher。这次把 server 包接进 workflow，并去掉文档里「发布后可用」的说明。

发布后观察到的 registry 行为：

- 刚发布时，registry 只显示一个 `0.0.0-stage` 占位版本（`stub: true`，README 写着正式版本在等待 staged release），`latest` 也指向它。几分钟后 `latest` 切到 `0.0.2`，占位版本留在版本列表里。
- packument 更新后，tarball 地址仍然 404 了约 80 秒，之后才能安装。此前查询过这个地址，可能是 CDN 缓存了 404。

## 主要变更

### 1. 运行时版本

`scripts/npm-release.ts` 原来只输出 npm 版本和 dist-tag。server 包还要把运行时版本写进 `dist/version`，所以多输出一个 `runtime_version`：

```ts
    const commit = sha.slice(0, 12);
    // A canary is not a release: the runtime reports it as a Develop build of this commit.
    return {
      version: `0.0.0-canary.${run}.${attempt}.g${commit}`,
      tag: 'canary',
      runtimeVersion: `v0.0.0-develop-${commit}`,
    };
```

稳定 tag 的运行时版本就是 `vMAJOR.MINOR.PATCH`（Release）。canary 若直接用 npm 版本 `0.0.0-canary.…`，运行时解析器会把它判成 Release，所以改用 Develop 通道并带上同样的 12 位提交哈希。`test/npm-release.test.ts` 用 `parseVersion` 断言两种运行时版本的通道。

### 2. 拆成 `build-server` 和 `publish-server`

第一版是一个同时持有 `id-token: write` 的 job。open-code-review 指出：冒烟测试会 `npm install -g` 291 个 registry 包，并执行它们的 lifecycle 脚本，这些代码都能拿到同一个 OIDC 身份；冒烟之后再按文件名挑 tarball，也证明不了暂存的字节就是测过的那份。于是拆成两个 job：

- `build-server`（只有 `contents: read`）：
  1. 改写一次性 checkout 里的包版本，按 `runtime_version` 打一次包；
  2. 核对 tarball 内的 manifest 版本，记录文件名和 SHA-256（作为 job output）；
  3. 在冒烟之前上传 artifact；
  4. 对同一个 tarball 跑 `pnpm run server:smoke`。
- `publish-server`（`needs: build-server`，唯一持有 `id-token: write`）：不 checkout、不跑仓库代码。只装 npm 11.16.0、下载 artifact，用 `sha256sum --check` 核对 digest，然后 dry-run，再带 `--provenance` 执行 `npm stage publish`。

concurrency 从 workflow 级改成 job 级：CLI 的 `publish` 用 `npm-publish` 组，`publish-server` 用 `npm-publish-server` 组，都是 `queue: max`。这样 server 构建慢或超时，不会拖住之后 push 的 CLI 暂存。这一条也来自 review。

CLI 的 `publish` job 仍是原来的单 job 结构，没有改。

### 3. 冒烟测试可以测指定的 tarball

`scripts/npm-server-smoke/main.ts` 新增 `SUROWAN_SMOKE_TARBALL`：设置后跳过打包，直接安装这个 tarball，并要求同时给出打包时用的 `SUROWAN_VERSION`。安装后的 `currentVersion()` 必须等于 `parseVersion(SUROWAN_VERSION)`。原来写死的 `v1.2.3` 改成参数传给 `probeInstalledAssets`。不设置时行为不变。按 review 意见，变量设置了但为空也直接报错，不会退回去重新打包、测成另一个产物。

### 4. 文档

- `apps/docs/content/{zh,en}/docs/guides/installation.md` §8 去掉「发布后可用」和「尚未发布」两句；`packages/server/README.md` 去掉 “Once published”。
- `packages/server/RELEASING.md` 新增 Publishing 一节（两个 job 的分工和审批命令），以及 First release and trusted publisher 一节（0.0.2 的 bootstrap 记录、trusted publisher 应有的配置）。
- `packages/cli/RELEASING.md` 指向 server 的说明；发布 skill 的 workflow 表和失败表加上 server 的两个 job。

### 5. review 中没有采纳的

- 给发布 job 开 `setup-node` 的 pnpm 缓存：CLI 发布 job 也不恢复其他 workflow 写的缓存，保持一致。
- 冒烟里再逐字比对 `dist/version`：说的风险是期望值恰好等于回退值 `v0.0.0-develop`，但 workflow 传入的运行时版本一定带哈希或是 Release，不会等于这个回退值。

## 验证

本地按 workflow 步骤模拟了一次 canary（run 999，提交 `7a9a2b09`）：

```bash
node scripts/npm-release.ts   # 用模拟的 GITHUB_* 环境变量
# version=0.0.0-canary.999.1.g7a9a2b09da07 / tag=canary / runtime_version=v0.0.0-develop-7a9a2b09da07
SUROWAN_VERSION=v0.0.0-develop-7a9a2b09da07 pnpm --filter @tuuject/surowan pack --pack-destination …
# tarball 内 package.json 版本一致；dist/version 为 Version: v0.0.0-develop-7a9a2b09da07 / Channel: Develop
SUROWAN_VERSION=… SUROWAN_SMOKE_TARBALL=… pnpm run server:smoke
# 791 个文件；usage、check-config、资源和版本（Develop）、Lottie、serve 与面板 JS、migration 全部通过；
# 本机没有 FFmpeg，doctor 按预期报 ENOENT
npm stage publish <tgz> --dry-run --access public --tag canary --ignore-scripts
# dry-run 通过；之后 npm stage list @tuuject/surowan 仍为空
```

反例：`SUROWAN_VERSION=v9.9.9` 时，冒烟在版本断言处失败；不设 `SUROWAN_VERSION` 或设为空的 `SUROWAN_SMOKE_TARBALL` 时，开头就报错。

```bash
git diff --check                  # exit 0
pnpm run lint                     # exit 0
pnpm run check                    # exit 0
pnpm test                         # Test Files 631 passed; Tests 3490 passed | 2 skipped
# 采纳 review 意见后重跑：
pnpm exec tsc --noEmit            # exit 0
pnpm test test/npm-release.test.ts       # 19 passed
pnpm test test/conventions               # 7 files, 31 passed
pnpm test test/docs                      # 12 files, 134 passed
```

actionlint 1.7.12 只报了 `queue` 这个它还不认识的 concurrency 键，develop 上原来的 `npm.yml` 也报同样的错，没有其他问题。

registry 上的 `0.0.2`：`dist.shasum` 与本地 tarball 的 sha1 相同。在临时 prefix 里从 registry 全新安装后，`surowan` 能输出 usage，`currentVersion()` 为 `{ version: 'v0.0.2', channel: 'Release' }`。npm 11.20 安装时提示跳过了 `protobufjs`、`@google/genai` 的 postinstall，安装和运行不受影响。

未执行：

- 拆分后的 artifact 上传、下载和 digest 核对步骤没有在本地运行，要到合并后第一次 `main` push 才会实际跑到；真实的 OIDC 暂存与审批也是。
- trusted publisher 的实际配置没有核对：`npm trust list` 需要 OTP。

## 提交

```txt
0a011077 Stage @tuuject/surowan from the npm workflow
```
