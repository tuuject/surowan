# Surowan - 20261216 skills CLI 升级到 1.11.0，锁文件迁到 version 2

## 背景

本仓库从接入外部 Skill 起一直把 `skills` CLI 锁在 `1.7.2`，`skills:sync` 用的是 `experimental_sync`。当前最新版是 `1.11.0`（2026-12-14 发布），和 1.7.2 相比有三处与本仓库直接相关的变化：

- 1.9 起 `experimental_sync` 改名为 `sync`，旧名保留为别名。
- `skills-lock.json` 升到 `version: 2`：远端 Skill 的条目会记录拉取时的 `commit`，frozen sync 按这个 commit 拉取，源仓库的 tag 之后再变也能复现；`computedHash` 换了算法，所有条目的哈希都会变。
- 不带 `--frozen-lockfile` 的 sync 不会给已经装好的远端 Skill 补 `commit`，文档给的迁移方法是跑一次 `skills update -p`。

另外，在新建的 worktree 里用 1.7.2 跑 `pnpm install --frozen-lockfile` 时，postinstall 改写了 `skills-lock.json` 中 `surowan-dev-deploy-production`、`surowan-mcp`、`surowan-utils` 三条本地记录的哈希。也就是说 develop 上的锁原本就落后：这三个 Skill 后来改过 `skills/`，但没有重跑 sync 再提交。

## 主要变更

### 1. 升级 CLI，改用 `sync`

`package.json`：

```json
"skills:sync": "skills add ./skills -y -a universal claude-code && skills sync -y --agent claude-code --include .",
```

```json
"skills": "1.11.0",
```

版本继续精确锁定。`pnpm-lock.yaml` 中 `skills@1.11.0` 的依赖换成了 `nostics`、`tar@8.1.8`、`yaml@^2.9.1`；`yaml` 去重到 `2.9.1`，所以 vite 系列条目的 peer 后缀从 `yaml@2.9.0` 变成 `yaml@2.9.1`。`tar@7` 那一串依赖（`chownr`、`minipass`、`minizlib`、`yallist`、`@isaacs/fs-minipass`）随之移除。`scripts/skills-postinstall.ts` 和 `package.json` 的 `skills` 字段不变。

### 2. 锁文件迁到 version 2

改完后先跑 `pnpm run skills:sync`，锁文件变成 `version: 2`，但还有两个问题：远端条目都没有 `commit`；`tuu-agent-doc-antirot` 的 `computedHash` 是空字符串，因为它已安装的文件和 v1 锁里记的哈希对不上。跑一次 `pnpm exec skills update -p -y` 后，CLI 重新拉取了 `tuu-agent-doc-antirot`，其余 6 个远端 Skill 原本就是最新的。现在每条远端记录都有 `commit`：

- `open-code-review`：`de86a3b8461833376ede9c1ad03cf267d9056432`（`ref` 仍为 `v1.14.5`）
- 6 个 `tuu-*`：`fd1de5940fb33bbc3879cb89912ef0838d6b2f4b`（`ref` 仍为 `v0.5.0`）

4 条本地记录只是换成了新算法的哈希，第一节提到的三条过期哈希也一并更正了。

`skills update -p` 还提示 `alibaba/open-code-review` 多了一个 `open-code-review-delegate`。`package.json` 里这一项只列了 `open-code-review`，所以没有安装。

## 验证

```bash
pnpm install --frozen-lockfile        # 升级前（skills 1.7.2），worktree 刚建好
# postinstall 改写了 3 条本地记录的 computedHash（develop 原本的锁漂移）；已 git checkout 还原
pnpm add -D -w --save-exact skills@1.11.0 --ignore-scripts
pnpm run skills:sync
# 锁变成 version 2；远端条目没有 commit，tuu-agent-doc-antirot 的 computedHash 为 ""
pnpm exec skills update -p -y
# Updated tuu-agent-doc-antirot；6 project skill(s) already up to date；远端条目都有了 commit
pnpm run skills:sync                  # 第二次
# 退出码 0；skills-lock.json 与上一步逐字节相同
# 把 .agents/ 和 .claude/skills/ 移走，模拟全新 checkout：
pnpm exec skills sync -y --agent claude-code --include . --frozen-lockfile
# 退出码 0
pnpm run skills:sync
# 退出码 0；skills-lock.json 不变；diff -r 新旧 .agents/skills 无差异；.claude/skills/ 下 11 个软链接指向 ../../.agents/skills/<name>
pnpm install --frozen-lockfile        # 升级后
# 退出码 0；依赖已是最新，输出中没有 postinstall 的 Skill 同步
git diff --check
# 无输出
pnpm vitest run test/conventions
# Test Files 7 passed (7)，Tests 32 passed (32)（含 every repository skill is pinned in skills-lock.json）
pnpm run lint
# 退出码 0；biome lint 与 biome format 均 No fixes applied.
pnpm run check
# 退出码 0
```

未执行：完整的 `pnpm test`（没有改 `src/` 和测试）；`docs:build` / `docs:verify`（没有改 `apps/docs/`）；Docker 镜像构建（依赖层只多了 `skills` 的依赖变化，postinstall 在没有 `.git` 的构建上下文里本来就跳过，交给 PR 上的 `image-smoke`）；Windows 上的 `skills:sync`。

## 提交

```txt
d81830c6 Bump the skills CLI to 1.11.0 and pin remote skills by commit
```
