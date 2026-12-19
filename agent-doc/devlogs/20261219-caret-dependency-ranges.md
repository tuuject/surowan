# Surowan - 20261219 无理由的精确版本依赖改为 `^` 范围

## 背景

一部分依赖写成精确版本（`"grammy": "1.46.0"`），另一部分写 `^`。查过提交历史和文档，仓库从来没有规定依赖要写死版本：

- 第一个提交 `6ee5a4e8` 的 6 个依赖（pi-ai、pi-agent-core、`@modelcontextprotocol/sdk`、grammy、sharp、typebox）一开始就是精确版本，没有说明。之后用 `pnpm add` 加的依赖默认是 `^`。
- 之后的计划沿用了这种写法。Discord Phase 1 实施计划写的是「精确版本锁定，与 `grammy` 的写法一致」（`agent-doc/design/archived/20261204 Discord Host Phase 1 实施计划.md:360`），croner、rolldown、agentation 也只写了「精确版本」，没有给技术理由。
- `3c002e17` 新增的 `packages/server` 照搬了根依赖，`test/conventions/server-package.test.ts` 要求两者一致。

真正有理由的只有少数几个，见第 2 节。

调查时还发现，`renovate.jsonc` 从 2026-11-04 加入以来没有产生过任何 PR、分支或 Dependency Dashboard。GitHub App 装在整个 tuuject org 上（All repositories），配置用 `renovate-config-validator --strict` 校验通过，本地 `--platform=local` 空跑也正常识别出 168 个依赖。原因在 Mend 一侧：按 All repositories 安装时，Mend 默认把仓库置于 Silent 模式，Renovate 会运行，但不开 PR 也不建 issue。维护者在 Mend Developer Portal 里调整设置、关掉 Silent 模式之后，Dependency Dashboard（#181）出现，第一个 PR（#180，vite 安全更新）已经合并。

在 Renovate 没工作的这段时间，精确版本意味着只有手动改版本号才会升级。现在有了 lockfile 与 `--frozen-lockfile`（CI 和 Docker 都用它），实际安装的版本已经固定，`package.json` 再写死一层没有额外好处。

## 主要变更

### 1. 改为 `^`

| 文件 | 依赖 |
| --- | --- |
| `package.json`、`packages/server/package.json` | `@discordjs/rest`、`@discordjs/ws`、`discord-api-types`、`@modelcontextprotocol/sdk`、`@napi-rs/canvas`、`@simplewebauthn/server`、`croner`、`defuddle`、`grammy`、`sharp`、`typebox`、`zod` |
| `package.json`（dev） | `mdast-util-from-markdown` |
| `packages/server/package.json`、`packages/cli/package.json`（dev） | `rolldown` |
| `packages/image-service/package.json` | `sharp`、`zod` |
| `apps/admin-next/package.json` | `@simplewebauthn/browser`、`@tuuject/koi-react`、`@tuuject/koi-tokens`、`agentation`、`recharts`、`sharp`（dev） |

下限都是当前锁定的版本。`discord-api-types`、`defuddle`、`sharp`、koi 是 0.x，`^0.38.62` 只放行 `<0.39.0`，实际只会升 patch。

TypeScript 在根、`apps/docs`、`apps/admin-next` 统一为 `~5.9.3`：TypeScript 不遵循 semver，小版本会带来新的类型错误。`apps/admin-next` 原来写的是 `^5.7.2`，锁文件里也解析到 5.9.3。

### 2. 保留精确版本

| 依赖 | 原因 |
| --- | --- |
| `@rspress/core` | `pnpm-workspace.yaml` 的 `patchedDependencies` 按 `2.0.22` 匹配补丁，Renovate 对它关闭 |
| `@uiw/react-json-view` | `2.0.0-alpha.44` 是预发布版本，alpha 之间没有兼容承诺 |
| `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` | 连续 Context 设计计划写明框架行为按固定版本实测，升级 Pi 后必须重新验证；调研文档直接引用 `dist` 文件的行号 |
| `skills` | 在 `skills:sync` 和 postinstall 里运行；1.7.2 到 1.11.0 之间改过 `skills-lock.json` 的格式和 `computedHash` 算法（见 `20261216-bump-skills-cli.md`） |

这些理由以前散落在 devlog 和归档设计里，`CONTRIBUTING.md:25` 新增「依赖版本」一节把它们列成表，并说明 `packages/server` 的依赖要与根同步、npm 用户安装时没有锁文件。以后新增依赖要写死版本，要把原因补进这张表。

### 3. Renovate 合并 Pi 的两个包

`pi-agent-core` 依赖 `pi-ai ^1.1.0`，两者要一起升。Dashboard 里原本是两个独立的更新，`renovate.jsonc:35` 新增一条规则把它们合进同一个 PR：

```jsonc
{
  "description": "Upgrade the Pi agent packages together",
  "matchPackageNames": ["@earendil-works/pi-agent-core", "@earendil-works/pi-ai"],
  "groupName": "Pi agent packages"
}
```

### 4. 锁文件只改 specifier

`pnpm install --lockfile-only` 只改了 `pnpm-lock.yaml` 里 38 行 `specifier`，没有任何解析版本变化。改完以后，Renovate 的 `rangeStrategy: auto` 对范围内的更新只改锁文件，超出范围才改 `package.json`；仍写死的依赖照常发 bump 版本号的 PR。

## 验证

```bash
pnpm install --lockfile-only
# 退出码 0；Lockfile passes supply-chain policies
git diff -U0 pnpm-lock.yaml | grep -E '^[-+] ' | grep -v 'specifier:'
# 无输出：38 行增删全是 specifier
pnpm install --frozen-lockfile
# 退出码 0
node <renovate 45.41.3>/dist/config-validator.js --strict   # 即 renovate-config-validator，在 worktree 根运行
# Validating renovate.jsonc / Config validated successfully against 1 file(s)
git diff --check
# 无输出
pnpm run lint
# 退出码 0；biome lint 与 biome format 均 No fixes applied.
pnpm run check
# 退出码 0
pnpm test
# Test Files 643 passed (643)；Tests 3558 passed | 2 skipped (3560)
```

rebase 到 `origin/develop`（带入 #180 的 vite 锁文件更新）之后重跑：

```bash
pnpm install --frozen-lockfile
# 退出码 0
git diff origin/develop -U0 -- pnpm-lock.yaml | grep -E '^[-+] ' | grep -vc 'specifier:'
# 0
pnpm run lint && pnpm run check
# 退出码 0
pnpm exec vitest run test/conventions
# Test Files 7 passed (7)；Tests 32 passed (32)（含 server-package 依赖同步检查）
```

未执行：rebase 之后的完整 `pnpm test`（rebase 只带入了 vite 的锁文件变化，本次改动只改 specifier）；`admin:build` 与 `admin:test:e2e`（解析版本没有变化）；Docker 镜像构建和 npm 打包冒烟，交给 PR 上的 CI。

## 提交

```txt
95b0d18c Relax exact dependency pins to caret ranges
```
