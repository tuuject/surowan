# Surowan - 20261211 服务端打包为 `@tuuject/surowan`，支持 npm 全局安装

## 背景

目标是让服务端可以用一条 `npm install -g` 装好，宿主机只需要 Node.js ≥24 和用户自己装的 FFmpeg/FFprobe。改动前，不用 Docker 的唯一方式是 Git checkout 加 pnpm 的源码安装。

有两个前提要先解决：

- Lottie 渲染原来依赖 Python 的 `lottie_convert.py`。这一项已经在 `agent-doc/devlogs/20261211-bundled-lottie-renderer.md` 里换成了随 Node 依赖安装的 `@napi-rs/canvas`，本分支叠在它上面。
- 仓库一直直接执行 TypeScript（type stripping），但 Node 拒绝对 `node_modules` 下的 `.ts` 做 type stripping（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），所以发布的包里必须是 JS。

源码大量用 `import.meta.dirname` 拼资源路径（migrations、prompts、system-resources、插件 skills、手册、Admin Panel、MCP skill、版本文件），因此产物必须保持源码目录结构。最终选了 rolldown 的 `preserveModules`；这样已经够用，没有上 rspack。

## 主要变更

### 1. 新包 `packages/server`

`packages/server/package.json` 是可发布的 `@tuuject/surowan`：

- `bin` 是 `surowan: ./dist/src/cli.js`，`files` 只有 `dist`、`LICENSE`、`README.md`，`engines.node >=24.0.0`。
- `dependencies` 等于根 `package.json` 的运行时依赖去掉 `@surowan/*`，再并上这些私有 workspace 包自己的运行时依赖。原生模块（`better-sqlite3`、`sharp`、`@napi-rs/canvas`、`@node-rs/argon2`）都保持为普通依赖，由 npm 按平台装预编译二进制。
- `prebuild` 依次构建 `@surowan/image-service`、`@surowan/admin-surface`、Admin Panel、手册。手册生成器依赖 `admin-surface` 的 `dist`，所以 workspace 包要排在前面。
- `prepack` 跑完整构建，`pnpm pack` 拿到的一定是新产物。

`packages/server/rolldown.config.ts`：

```ts
const standaloneEntries: readonly string[] = ['src/capabilities/media/lottie-render.ts'];

export default defineConfig({
  input: ['src/cli.ts', ...standaloneEntries].map((entry) => join(repositoryRoot, entry)),
  // ...
  external: (id) => {
    // ...
    return !id.startsWith('@surowan/');
  },
  output: { dir: 'dist', format: 'esm', preserveModules: true, preserveModulesRoot: repositoryRoot, cleanDir: true },
});
```

- `preserveModulesRoot` 设为仓库根，`src/a/b.ts` 就输出到 `dist/src/a/b.js`，各处 `import.meta.dirname` 拼出的相对路径保持不变。
- `@surowan/*` 打进产物，其余依赖全部 external。
- Lottie 子进程入口不在 `cli.ts` 的 import 图里，要显式声明为入口。`image.ts` 按自身扩展名拼脚本路径，编译后自然指向 `lottie-render.js`。

### 2. 资源复制与版本文件

`packages/server/scripts/copy-assets.ts` 不扫描 `src` 目录树，因为本地被 ignore 的文件可能是凭据或数据库：

- 只复制 `git ls-files` 列出的白名单目录（`packages/server/scripts/copy-assets.ts:37`），插件 skills 用 `:(glob)src/plugins/*/skills/**`，新增插件不会漏掉。普通的 `src/plugins/*/skills` pathspec 实测一个文件也匹配不到。
- 每个文件先 `lstat` 确认是普通文件，再用 `realpath` 确认路径上没有 symlink，防止被替换成 symlink 的已跟踪文件把仓库外的内容打进包。
- `src/manual` 是生成产物，只接受普通的 `.md` 文件，遇到其他条目直接报错。
- `apps/admin-next/public` 里有未跟踪或被 ignore 的文件时拒绝构建，因为 Vite 会把这个目录原样复制进面板产物。
- 根目录 `LICENSE` 复制到 `packages/server/LICENSE`（已加入 `.gitignore`），满足 Apache-2.0 §4(a)。

`packages/server/scripts/write-version.ts` 按 Docker 镜像的格式写 `dist/version`。设置了 `SUROWAN_VERSION` 时，先用运行时同一个 `parseVersion` 校验；没设置时按源码 checkout 的 tag/Git 规则解析。

### 3. 安装冒烟 `scripts/npm-server-smoke/`

`pnpm run server:smoke`（入口 `scripts/npm-server-smoke.ts`，沿用 `scripts/audit.ts` → `scripts/audit/main.ts` 的写法）在临时目录里完整走一遍发布路径：

- 用 `SUROWAN_VERSION=1.2.3` 打包。安装前先从 tarball 里读出 `package.json`，检查没有 `private`、`workspaces`、install 生命周期脚本和 `workspace:` 依赖；确认没有 `.ts` 源码，`LICENSE` 和根目录的一致。
- `npm install -g --prefix <临时目录>`，不碰本机真正的全局 prefix。检查 `better-sqlite3` 没有 `build/` 目录，确认用的是预编译二进制。
- 已安装的二进制：usage、`check-config`；所有资源路径都在临时 prefix 内并且存在；手册、核心 system skills（不含插件时也非空）、插件 skills、MCP skill catalog 都能加载；运行时版本为 `v1.2.3 Release`；三个原生依赖都从临时 prefix 里解析。
- Lottie：用已安装的 `createLottieCommand` 生成命令并执行，渲染出的 16×8 PNG 首像素为纯红。
- `serve`：在空闲端口启动，等到 `admin_started`，拉取 HTML 和其中引用的每个 script，检查状态码、JavaScript MIME 和内容非空。静态处理器对缺失资源会回落到 `index.html` 并返回 200，所以只检查 HTML 不够。
- 已应用的 `schema_migrations` 要和 checkout 里的 migration 文件列表完全一致。
- `doctor`：本机有 FFmpeg/FFprobe 时要求退出码为 0；没有时只接受 `spawn ffmpeg ENOENT` 这一种失败。
- 所有子进程放在独立进程组里，带硬超时；SIGINT/SIGTERM 时杀掉整个进程组并清理临时目录。环境变量去掉 `NODE_PATH`、`NODE_OPTIONS` 和 `npm_config_*`。只支持 POSIX。

脚本最初是一个 758 行（28,809 bytes）的文件，提交时被 pre-commit 的单文件 token 上限拦下，于是按职责拆成 `main.ts`（流程）、`process.ts`（子进程与信号）、`probes.ts`（安装后探针）、`server.ts`（serve 生命周期），每个文件都在 10 KB 以内。

### 4. 其他

- `test/conventions/server-package.test.ts`：server 包的依赖必须等于根依赖去掉 `@surowan/*` 再并上 workspace 包的依赖，同名依赖版本冲突时报错。
- `src/ingress/admin/mcp/index.ts`：`SKILL_ROOT` 改为导出，冒烟直接用安装后模块解析出的路径，不再自己拼。
- 根 `package.json` 增加 `server:build`、`server:smoke`；`tsconfig.json` 把 `packages/server/**/*.ts` 纳入类型检查。
- `apps/docs/content/{zh,en}/docs/guides/installation.md`：新增第 8 节“npm 全局安装（发布后可用）”，原来的宿主机源码安装顺延为第 9 节。
- `packages/server/RELEASING.md` 记录构建、打包、冒烟和 `SUROWAN_VERSION` 规则；`packages/server/README.md` 是 npm 页面上的说明。

## 验证

```bash
pnpm run lint
# exit 0
pnpm run check
# exit 0
pnpm vitest run test/conventions
# Test Files 7 passed (7); Tests 31 passed (31)
pnpm test
# Test Files 631 passed (631); Tests 3489 passed | 2 skipped (3491)
git diff --check
# exit 0
pnpm run server:smoke
# Tarball: 2152669 bytes, 791 files; manifest and LICENSE: ok
# ...
# Installed standalone Lottie child process rendered a valid red PNG: ok
# Admin Panel HTML and referenced JavaScript: ok
# All packaged migrations match the applied SQLite records; better-sqlite3 prebuild: ok
# {"status":"error","error":"spawn ffmpeg ENOENT"}
# doctor reached the expected missing system media tool; the standalone Lottie probe already passed
# npm server smoke test passed
```

另外手动给冒烟进程发 SIGINT：退出码 130，临时目录被删除，没有残留的 pack 进程。

open-code-review 审了两轮（第一轮 17 条，第二轮 12 条）。大部分已修复：LICENSE、资源白名单、prebuild 顺序、安装前校验 manifest、版本断言、核心 skills 单独断言、JS 资源检查、migration 对照源码列表、进程组硬超时、端口竞争、限定 POSIX、symlink 与手册/public 泄漏防护、环境隔离、信号处理、`SKILL_ROOT`。有两条 high 不需要在本分支里改：

- “`better-sqlite3` 会在 npm 安装时编译”：误报。13.x 的 `package.json` 设置了 `"gypfile": false`，实测 `npm install better-sqlite3@13.0.3` 直接加载预编译二进制，没有 `build/` 目录；冒烟里加了这条断言。
- “npm 构建仍依赖 Python Lottie”：由下层的 bundled Lottie 分支解决。

已知现象：npm 11 安装时会对 `@google/genai`（空的 preinstall）和 `protobufjs`（postinstall 版本检查）给出 allow-scripts 警告，不影响安装结果。

未执行：

- 没有发布到 npm，也没有接入 `.github/workflows/npm.yml`；需要维护者先给这个包配置 npm trusted publishing。
- CI 里还没有跑 `server:smoke` 的 job。
- 本机没有 FFmpeg/FFprobe，`doctor` 只覆盖到 SQLite/sharp 探针为止，缺失的媒体工具按预期报 `ENOENT`。
- 本机没有 Docker；只在 Linux x64 上验证过，macOS、linux arm64 和 musl 没有实测。
- 没有加 npm-shrinkwrap，间接依赖的版本由安装时的 registry 决定。

## 提交

```txt
3c002e17 Package the server as @tuuject/surowan for npm global installs
```
