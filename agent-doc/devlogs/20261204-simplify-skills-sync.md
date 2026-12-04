# Surowan - 20261204 用官方 skills CLI 替换 skills-sync 脚本

## 背景

本地 checkout 的 Coding Agent Skill 原来由 `scripts/skills-sync.ts`（160 行）安装：自己把 `skills/` 软链接进 `.agents/skills/` 与 `.claude/skills/`，再调用 `skills experimental_sync` 装外部 Skill，同步后检查锁里缺记录的目录；作为 `postinstall` 运行时还要判断 CI、没有 `.git` 的目录（Docker 构建上下文、源码包），并把失败降级为警告。用户希望去掉这个脚本，直接用 `skills` CLI 官方支持的本地路径安装（`skills add ./my-local-skills`）。

调研 `skills@1.7.2` 源码得到的约束：

- `package.json` 的 `skills` 字段只接受 git 源与 `npm:` 包，本地路径会被拒绝，所以仓库 Skill 不能并进 `experimental_sync`，只能走 `skills add ./skills`。
- `skills add` 对本地源是复制，不是活链接：复制进 canonical 的 `.agents/skills/<name>`，再把 `.claude/skills/<name>` 软链到 canonical。只给一个目标 agent 时 CLI 直接复制进该目录、跳过 `.agents/skills/`，所以必须同时传 `universal` 与 `claude-code`。
- 它把每个 Skill 以 `sourceType: "local"`、`source: "./skills"` 和内容哈希写进 `skills-lock.json`；`experimental_sync` 不清理、也不覆盖这类条目，两条命令可以共存。
- 本地源的 `add` 不发遥测；`experimental_sync` 只在真正安装时发一次计数。

## 主要变更

### 1. `skills:sync` 改为两条官方命令

`package.json`：

```json
"postinstall": "node scripts/git-hooks.ts --postinstall",
"skills:sync": "skills add ./skills -y -a universal claude-code && skills experimental_sync -y --agent claude-code --include ."
```

外部 Skill 的参数与旧脚本一致。旧脚本设置的 `DISABLE_TELEMETRY=1` 没有保留：在 pnpm script 里写环境变量前缀，Windows 的 cmd 不认。

### 2. 不再在 `postinstall` 安装 Skill

`pnpm install` 只安装 git hooks。CI、Docker、源码包的跳过判断随脚本一起删除；新 checkout 或 worktree 装完依赖后手动运行一次 `pnpm run skills:sync`。Dockerfile 的 assets 阶段只复制 `scripts/git-hooks.ts`。

### 3. 锁文件新增 4 条本地记录

`skills-lock.json` 新增 `surowan-dev-bake-product-knowledge`、`surowan-dev-deploy-production`、`surowan-mcp`、`surowan-utils` 四条 `local` 记录，外部条目不变。由于是复制安装，改了 `skills/` 之后要重跑 `pnpm run skills:sync`，并把哈希变化与 Skill 改动一起提交。删除或改名仓库 Skill 时，`add` 不会清理旧副本，要用 `pnpm exec skills remove <name> -y`。

### 4. 文档

`agent-doc/operations.md` 的开发命令、Coding Agent Skills 与镜像结构三处，`AGENTS.md` 的目录说明，`CONTRIBUTING.md` 的安装说明，都按新行为更新。

## 验证

```bash
pnpm install --frozen-lockfile        # 改动前执行：旧 postinstall 生成旧的软链接状态
pnpm run skills:sync                  # 从旧状态迁移
git status --porcelain skills/        # 无输出：替换旧 canonical 软链接时没有跟随链接删掉源目录
# .agents/skills/<仓库 Skill> 变为真实目录，.claude/skills/<仓库 Skill> -> ../../.agents/skills/<name>；外部 Skill 不变
pnpm run skills:sync                  # 第二次：退出码 0，skills-lock.json 与第一次结果一致
# 给 skills/surowan-utils/SKILL.md 追加一行后重跑：副本更新，锁里只有该条 computedHash 变化；还原后重跑恢复
# 临时 skills/zz-temp-skill：sync 安装 → 删除源目录 → pnpm exec skills remove zz-temp-skill -y，
# .agents/skills、.claude/skills 与锁中都不再有它
git diff --check                      # 无输出
pnpm run lint                         # 退出码 0，No fixes applied
pnpm run check                        # 退出码 0
```

`test/` 里没有针对 `package.json` scripts、Dockerfile `COPY` 或 `skills-sync` 的断言。

未执行：`pnpm test`（没有改源码与测试）、Docker 镜像构建、Windows 上的 `skills:sync`。

## 提交

```txt
8e88b07e Install agent skills with the skills CLI directly
```
