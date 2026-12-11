# Surowan - 20261212 Docker 镜像改为直接装 npm 包的构建产物

## 背景

`agent-doc/devlogs/20261211-npm-global-install.md` 加了可发布的 `@tuuject/surowan` 包，它有完整的编译构建（rolldown + `copy-assets.ts` + `write-version.ts`）。但 Docker 镜像仍是另一套做法：

- 运行时拷 `/app/src` 的 TypeScript 源码，靠 Node 的 type stripping 执行 `node /app/src/cli.ts`；
- Dockerfile 自己逐步构建 Admin Panel、`@surowan/image-service`、`@surowan/admin-surface` 和手册，再把各自的 `dist/`、`package.json`、`node_modules` 分别拷进运行时；
- 版本文件由运行时阶段的一段内联脚本写入。

于是同一份代码有两套构建定义，npm 包的打包路径也没有 CI 覆盖。这次让镜像直接装 npm 包的构建产物，构建产物只有一个定义（SSOT）。

镜像体积不是动机：类型擦除后的 JS 和源码大小相近（`dist/src` 5.3 MB，`src` 5.4 MB），镜像原本也只装生产依赖。

## 主要变更

### 1. 三个阶段

`Dockerfile`：

- **assets 阶段（构建机平台）**：安装依赖时多拷一份 `packages/server/package.json`，rolldown 是它的 devDependency。然后运行包自己的构建：

  ```dockerfile
  RUN PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false SUROWAN_ASSET_SOURCE=build-context \
      pnpm --filter @tuuject/surowan run build

  ARG SUROWAN_VERSION
  RUN if [ -n "$SUROWAN_VERSION" ]; then node packages/server/scripts/write-version.ts; fi
  ```

  `prebuild` 已经覆盖 workspace 包、Admin Panel 和手册。`PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN` 用环境变量传入，`prebuild` 里嵌套调用的 pnpm 也会关掉运行前的依赖校验。原来是在每次直接调用时传 `--config.` 参数，但这种参数只对当前这一次调用生效。`ARG` 放在构建之后，换版本时可以复用缓存的构建层。不传版本时，构建上下文里没有 `.git`，版本文件是固定的 Develop 回退值，和原来运行时自行回退的结果相同。

- **builder 阶段（目标平台）**：`pnpm fetch --prod` 预取依赖，再执行：

  ```dockerfile
  RUN pnpm --filter @tuuject/surowan --prod deploy --offline --trust-lockfile --ignore-scripts /srv/surowan \
      && rm /srv/surowan/pnpm-lock.yaml /srv/surowan/pnpm-workspace.yaml
  ```

  `pnpm deploy` 会按包的 `files` 字段拷贝 `dist`、`LICENSE`、`README.md`，并按共享 lockfile 安装一份独立的生产 `node_modules`。它会从共享 lockfile 派生出自己的 lockfile，再按供应链策略重新检查，而这一步要 registry 元数据，离线时会报 `ERR_PNPM_NO_OFFLINE_META`。加 `--trust-lockfile` 是为了和原来 `install --frozen-lockfile --offline` 一样信任已提交的 lockfile。

  deploy 之后在本阶段依次加载 `better-sqlite3`、`sharp`、`@napi-rs/canvas`、`@node-rs/argon2`。这个阶段在目标平台上跑（异构平台走 QEMU），哪个架构的预编译二进制没装上，多架构构建就会直接失败。

- **运行时**：`COPY --from=builder /srv/surowan ./`，`docker-entrypoint.sh` 改为执行 `node /app/dist/src/cli.js`。

### 2. 保留 `node /app/src/cli.ts`

`docker compose exec -u surowan plasticwan node /app/src/cli.ts ...` 是对外的命令：文档、Admin Panel 登录页提示、`surowan-utils` skill 和用户自己的脚本都在用。镜像里保留这个路径，内容是一行转发：

```dockerfile
RUN mkdir /app/src \
    && printf '%s\n' "import '../dist/src/cli.js';" > /app/src/cli.ts \
    && chown -R surowan:surowan /app/src
```

`src/cli.ts` 在顶层读取 `process.argv.slice(2)`，经转发调用时参数不变。镜像里除了这个文件，不再有其他 TypeScript。

### 3. `copy-assets.ts` 的 `build-context` 模式

Docker 构建上下文里没有 `.git`，`git ls-files` 无法使用。`packages/server/scripts/copy-assets.ts` 新增显式开关 `SUROWAN_ASSET_SOURCE=build-context`：在磁盘上遍历同一组白名单目录，同样拒绝非普通文件和 symlink；Git 专属的 `apps/admin-next/public` 未跟踪文件检查在这个模式下跳过。默认值仍是 `git`，`pnpm pack` 的行为不变；其他取值直接报错。

### 4. 其他

- `.dockerignore` 增加 `packages/*/node_modules`、`packages/*/dist`、`packages/server/LICENSE`，开发机上的安装结果和过期构建不会进入上下文。
- `.github/workflows/docs.yml` 的 image-smoke：
  - 用 `SUROWAN_VERSION=1.2.3` 构建，断言编译后的运行时解析出 `v1.2.3` Release；
  - 断言 `/app/package.json` 是 server 包，`/app/dist` 里没有 `.ts`，`/app/src` 下只有 `cli.ts`，手册在 `/app/dist/src/manual`；
  - 新增一步（`shell: bash`，带 pipefail）：经 entrypoint 跑 `doctor`；用默认 CMD 启动 `serve`，等到 `admin_started` 后在容器内请求面板；再按文档写法执行 `docker exec -u surowan ... node /app/src/cli.ts check-config`。
- `apps/docs/content/{zh,en}/docs/developer/service-cli.md` 的“Docker 写法”说明改为编译入口和转发路径；`packages/server/RELEASING.md` 新增 Docker 一节。

## 验证

本机没有 Docker，所以分阶段做了本地模拟：

- 上下文：取干净 checkout 的文件集（`git ls-files -co --exclude-standard`），再按 `.dockerignore` 过滤，确认没有 `.git`、`src/manual`、`apps/docs/package.json`。
- assets：只放 Dockerfile 拷入的那几个 manifest，执行 `pnpm install --frozen-lockfile`，再拷入上下文，在 `build-context` 模式下构建。产物与开发机 git 模式的构建逐字节相同（789 个文件，只有 `dist/version` 不同）；版本回退为 `v0.0.0-develop`，加上 `SUROWAN_VERSION=1.2.3` 后为 `v1.2.3` Release。
- builder：`pnpm fetch --prod` 后离线 deploy 成功（290 个包），原生绑定检查通过；模块缺失时检查会失败。
- runtime：组装出的 `/app` 通过 image-smoke 的内容检查，也通过 npm 冒烟的各项探针：
  - 编译入口和转发路径都能输出 usage；
  - `check-config` 通过；
  - 资源和 skill 目录完整，版本为 v1.2.3；
  - Lottie 渲染正常；
  - `serve` 和面板 JS 正常；
  - migration 全部应用。

第一次模拟时，Admin Panel 的 chunk 数量对不上。排查后发现是模拟脚本经 `sh -c` 拷贝文件时，文件名里带 `$` 的路由文件（如 `contexts_.$conversationId.tsx`）被 shell 展开后丢了，不是 Docker 的问题。改用 `rsync --from0` 后结果一致。

```bash
pnpm run lint            # exit 0
pnpm run check           # exit 0
git diff --check         # exit 0
pnpm vitest run test/conventions test/docs test/manual-links.test.ts test/manual-pack.test.ts test/version.test.ts test/scripts
# Test Files 23 passed (23); Tests 192 passed (192)
pnpm run server:smoke    # npm server smoke test passed（git 模式）
# git 与 build-context 两种模式直接对比：789 个文件全部一致
```

PR #172 的 CI 全部通过。image-smoke（amd64）实际构建了镜像，日志显示：

- 版本依次为 `Packed v0.0.0-develop (Develop)` → `Packed v1.2.3 (Release)`；
- deploy 用时 4 s，原生绑定检查在构建阶段通过；
- `doctor` 输出 `{"status":"ok","runtime":"v24.24.0","fts5_trigram":true,"sharp":true,"ffmpeg":true,"ffprobe":true,"lottie":true,"manual_documents":79,...}`；
- `serve` 启动成功，`docker exec -u surowan ... node /app/src/cli.ts check-config` 返回 ok。

open-code-review 审了一轮，共 7 条：

- 采纳：image-smoke 用固定版本构建并断言版本；加 `shell: bash` 以启用 pipefail；构建期加载原生绑定；把 UID 不对、必然失败的第二个容器检查，换成文档里的 `serve` + `exec` 流程，并加上 `doctor`。
- 不采纳：
  - 为旧的 `static_dir` 路径加兼容 symlink：这个路径从未写进文档，不配置时就会用包内的构建。
  - “build-context 会把未跟踪文件打进镜像”：原镜像会把同一上下文里的整个 `src` 原样带上，白名单比原来更窄；CI 也总是从干净 checkout 构建。

未执行：

- 本机没有 `docker build`。arm64 镜像的构建和原生绑定加载要等合并后 develop 上的 multi-arch `docker-check`。
- 没有实测镜像体积。

## 提交

```txt
4eaec814 Ship the npm package build in the Docker image
```
