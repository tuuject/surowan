# Surowan - 20261226 skills:sync 先删掉过期的外部 Skill

## 背景

`dfac2537` 把 `tuuject/skills` 从 `v0.5.0` 升到 `v0.7.0`。在另一个 checkout 里 pull 到这个提交后运行 `pnpm run skills:sync`，输出是 `Nothing to sync.`，退出码 0，`.agents/skills/tuu-create-feature` 仍是 `v0.5.0` 的文件。

原因在 `skills@1.11.0` 的 `sync`（`dist/_chunks/sync.mjs`）：它认为一个 git 源已经装好，只要锁里有同 `source`、同 `ref` 且带 `via` 的条目，并且对应的 Skill 目录存在。它不比对目录内容和 `computedHash`。pull 下来的锁已经写着新 `ref`，旧目录还在，两个条件都满足。`package.json` 里没列 `skills` 的源（`tuuject/skills`）更宽：该源只要有任意一个 Skill 目录存在就算装好，所以只删 `tuu-create-feature` 一个目录也不会重装。

`skills install` 会比对内容并还原，但它会把锁条目里的 `"via": "."` 删掉，不能直接换进 `skills:sync`。

## 主要变更

### 1. `scripts/skills-stale.ts`

`skills:sync` 在两条 CLI 命令前后各运行它一次：

```json
"skills:sync": "node scripts/skills-stale.ts --drop && skills add ./skills -y -a universal claude-code && skills sync -y --agent claude-code --include . && node scripts/skills-stale.ts --record"
```

- `--record`：同步后，把锁里每个外部 Skill（带 `via` 和 `commit` 的条目）的 commit 写进 `.agents/skills/.synced-commits.json`。`.agents/skills/` 已在 `.gitignore` 里，这份记录不入库。
- `--drop`：同步前，删掉目录存在、但记录的 commit 与锁里不同的外部 Skill 目录，随后的 `skills sync` 就会重新下载。没有记录的 checkout 第一次会把外部 Skill 全部重装一遍。

`./skills` 复制来的仓库 Skill 在锁里没有 `commit`，不受影响：`skills add` 每次都会覆盖它们。Skill 名不匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$` 的锁条目会被忽略，避免拼出 `.agents/skills/` 之外的路径。

没有选「每次同步前把外部 Skill 全删掉」：`postinstall` 每次都会重新下载，断网时会留下一个没有外部 Skill 的 checkout。

### 2. Biome 不再检查 `.agents/` 与 `.claude/`

`tuu-create-feature` 从 `v0.6.0` 起带 TypeScript 脚本。装上之后 `pnpm run lint`（`biome check --write .`）在 `.agents/skills/` 与 `.claude/skills/` 下报 20 处 `useBlockStatements` 并以退出码 1 结束，`--write` 还会改写安装好的 Skill 文件。`biome.json` 的 `files.includes` 加上 `!!.agents` 与 `!!.claude`。

### 3. 文档

`CONTRIBUTING.md` 的 `skills:sync` 说明补了一段，讲这一步和记录文件。

## 验证

```bash
pnpm run skills:sync                  # 第一次，没有记录
# skills-stale: removed 7 个外部 Skill；sync 重新安装；写出 .synced-commits.json；skills-lock.json 不变
pnpm run skills:sync                  # 第二次
# 没有删除任何目录，Nothing to sync.，退出码 0，记录还在
# 把 skills-lock.json 换成 e261e81e 的版本、package.json 的 ref 改回 v0.5.0 后运行：
# 删掉 6 个 tuu Skill 并重装，tuu-create-feature 下没有 scripts/
# 再把两个文件还原成 v0.7.0（等同于 pull 到 dfac2537）后运行：
# 删掉 6 个 tuu Skill 并重装，tuu-create-feature/scripts/lib/ 存在；git status 里 skills-lock.json 无改动
pnpm run lint
# Checked 2153 files，No fixes applied.（加排除之前：退出码 1）
pnpm run check
# 退出码 0
pnpm exec vitest run test/scripts test/conventions
# Test Files 14 passed (14)，Tests 93 passed (93)
git diff --check
# 无输出
```

未执行：完整的 `pnpm test`（没有改 `src/`）；断网时的 `skills:sync`；Windows 上的 `skills:sync`；Docker 镜像构建（没有 `.git` 的构建上下文里 `postinstall` 跳过 Skill 同步，`Dockerfile` 没有复制新脚本）。

## 提交

```txt
019098f6 Drop stale external skills before skills sync
```
