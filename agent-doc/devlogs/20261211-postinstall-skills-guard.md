# Surowan - 20261211 postinstall 的 Skill 同步在 CI 和非 git checkout 中跳过

## 背景

PR #168 的 `image-smoke` 失败了，失败点是 Docker assets 阶段的 `RUN pnpm install --frozen-lockfile`：

```txt
. postinstall: └  Local path does not exist: /app/skills
/app postinstall: `node scripts/git-hooks.ts --postinstall && pnpm run skills:sync` exited with exit status: 1
```

`28f57bc9 Upgrade project skills [skip ci]` 把 root `postinstall` 从只跑 `node scripts/git-hooks.ts --postinstall` 改成了还要跑 `pnpm run skills:sync`。这一步需要 `skills/` 目录，但 assets 阶段为了缓存依赖层，在 `pnpm install` 之前只拷了 `package.json`、锁文件、`patches/` 和 `scripts/git-hooks.ts`，所以 `skills add ./skills` 找不到源目录，install 失败。那次提交带了 `[skip ci]`，develop 上没跑 Docker 构建，#168 是它之后第一次跑镜像构建的 CI。如果不修，develop 推到 main 时 Docker build 同样会失败。

postinstall 同步 Skill 是要保留的功能。这次的修法沿用了 `8e88b07e` 删掉的 `scripts/skills-sync.ts` 原来的保护：在 CI 和没有 `.git` 的目录中跳过，失败只警告。

## 主要变更

### 1. `scripts/skills-postinstall.ts`

新脚本只负责"要不要跑、失败了怎么办"。同步本身仍然是 `package.json` 里的 `skills:sync`，这样手动运行和 postinstall 用的是同一条命令：

```ts
if (process.env.CI) {
  console.log('skills-postinstall: skipped in CI; run `pnpm run skills:sync` to install agent skills');
} else if (!existsSync(join(root, '.git'))) {
  // ...
} else {
  // pnpm is a .cmd shim on Windows, which only a shell can start.
  const sync = spawnSync('pnpm', ['run', 'skills:sync'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (sync.status !== 0) {
    // ... warn, install continues
  }
}
```

- `.git` 用 `existsSync` 判断，所以 git worktree 里那个 `.git` 文件也算 checkout。这和 `scripts/git-hooks.ts` 的判断一致。
- `.dockerignore` 排除了 `.git`，所以构建上下文里一定没有它。
- builder 阶段的生产安装带 `--ignore-scripts`，本来就不跑 postinstall。

### 2. 接线与文档

- `package.json`：`postinstall` 改为 `node scripts/git-hooks.ts --postinstall && node scripts/skills-postinstall.ts`。
- `Dockerfile`：依赖层把 `scripts/skills-postinstall.ts` 和 `scripts/git-hooks.ts` 一起拷进去，并更新注释。
- `CONTRIBUTING.md`：去掉"`pnpm install` 不再安装 Coding Agent Skill"，改成说明 postinstall 会顺带同步、哪些地方跳过、失败只警告，以及依赖已是最新时要手动运行 `pnpm run skills:sync`。

## 验证

```bash
pnpm install --frozen-lockfile   # 在 worktree（.git 是文件）中
# exit 0；postinstall 先输出 git-hooks，再跑 skills add ./skills，装了 4 个 Skill；git status 中没有被同步改动的受跟踪文件
node scripts/skills-postinstall.ts   # 在只含该脚本、没有 .git 的临时目录中
# skills-postinstall: skipped outside a local git checkout; ...  exit 0
CI=true node scripts/skills-postinstall.ts
# skills-postinstall: skipped in CI; ...  exit 0
env -u CI PATH=/usr/bin:/bin node scripts/skills-postinstall.ts
# skills-postinstall: skills:sync failed (Error: spawnSync pnpm ENOENT)，install continues；exit 0
pnpm vitest run test/conventions
# Test Files 6 passed (6), Tests 30 passed (30)
git diff --check
# exit 0
pnpm run lint
# exit 0
pnpm run check
# exit 0
```

未执行：本机没有 Docker，镜像构建交给 PR 上的 `image-smoke` 和 Docker workflow 验证。改动没碰 `src/`，所以没跑完整的 `pnpm test`。

## 提交

```txt
13673fe6 Skip the postinstall skills sync in CI and outside a git checkout
```
