# Surowan - 20270101 升级 tuuject/skills 到 v0.8.0

## 背景

维护者要求：仓库有 `CHANGELOG.md` 时，每个 PR 在 `[Unreleased]` 补一句话，PR 不决定改动发到哪个版本。规则写在共用的 `tuu-create-feature` 里（tuuject/skills#5），随 `v0.8.0` 发布，这里升级过来。

## 主要变更

`package.json` 的 `skills` 字段把 `tuuject/skills` 的 `ref` 从 `v0.7.0` 改为 `v0.8.0`，`pnpm run skills:sync` 更新 `skills-lock.json`。六个 skill 里只有 `tuu-create-feature` 的内容哈希变了：

- 交付流程要求写 `[Unreleased]` 条目，review PR 时也检查。`AGENTS.md` 说明不用写的改动除外，本仓库只要求使用者能察觉的改动。
- LayerFS 主 checkout 上，PR 合并后用 `update-main.ts` 更新主 checkout，用 `feature-cleanup.ts` 列出可以清理的 feature 挂载。
- `merge-pr.ts --head` 认得只存在于 LayerFS 挂载里的提交。旧版在合并 #241 时因此报「在本地找不到对应的提交」，换 v0.8.0 的脚本后通过。

本次改动使用者察觉不到，没有写 `CHANGELOG.md`。

## 验证

```bash
pnpm run skills:sync                                      # 从 v0.8.0 安装六个 skill
git diff --check                                          # exit 0
pnpm run lint                                             # exit 0
pnpm exec tsc --noEmit                                    # exit 0
pnpm --filter surowan-admin-next run check                # exit 0
pnpm run docs:check                                       # exit 0
pnpm test test/release test/conventions <skills-stale 相关测试>  # 12 files，67 passed
```

`update-main.ts` 在主 checkout 上跑过，快进到 `67204ccb`；`feature-cleanup.ts` 只跑了检查模式。

未执行：没有跑完整测试（没有源码改动）。

## 提交

```txt
516c7dfb Upgrade tuuject/skills to v0.8.0
```
