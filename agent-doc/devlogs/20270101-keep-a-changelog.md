# Surowan - 20270101 更新日志与自动发布 GitHub Release

## 背景

`v0.1.0` 之后每次发布都打 tag，但正式 tag 没有对应的 GitHub Release：发布说明由 agent 临时起草，再手动建草稿。仓库里也没有更新日志。

维护者要求和 bilisound 一样：沿用 [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/)，并用 GitHub Actions 自动生成。bilisound 的做法是手写 `apps/mobile/CHANGELOG.md`，推 tag 时由 `release.yml` 摘出对应版本的一节作为 Release 说明。这里采用同样的分工：条目由人（或 agent）写，Release 由 CI 生成；不从提交记录或 PR 标题自动拼条目。

## 主要变更

- `CHANGELOG.md`：中文，从 `0.1.0` 开始，内容取自已发布的 v0.1.0 说明。小标题对应规范的六种类型，用词沿用 bilisound（新增内容、修改内容、修正内容），另补弃用内容、移除内容、安全更新。`surowan-client` 单独发版，不记在这里。
- `scripts/release-notes.ts`：打印某个 `vX.Y.Z` 的一节。tag 不是严格的 `vX.Y.Z`、没有这一节或内容为空时报错退出。没有用 bilisound 的 `ffurrer2/extract-release-notes`：自己的脚本可以在本地预览、可以测试，也少一个拿得到仓库内容的第三方 action。脚本不依赖任何包，workflow 里不用装依赖。
- `.github/workflows/github-release.yml`：由 `docker.yml` 在 tag 的镜像推送成功后调用，用这一节创建 GitHub Release 并设为 Latest。Release 已存在时不改动，重跑 workflow 不会覆盖维护者在网页上的编辑。单独成文件是因为 `docker.yml` 接近 20,000 字节的单文件上限（改后 19,724）。
- `docker.yml` 的 `verify` 与 `npm.yml` 的 `build-server`：tag 推送时先运行这个脚本，缺更新日志就在发布镜像和暂存 npm 之前失败。带后缀的 tag（如 `v0.2.0-alpha.1`）以前只有 npm 会拒绝，现在两边都会失败。
- `test/release/changelog.test.ts`：测提取逻辑，并检查 `CHANGELOG.md` 本身：版本从新到旧、日期有效、每个版本有内容、小标题只用六种、比较链接正确。
- `AGENTS.md` 与 `CONTRIBUTING.md`：使用者能察觉的改动在同一个 PR 里写进 `[Unreleased]`。
- 发布 skill：版本号和更新日志要在推 main 之前就位（tag 打在部署的同一个提交上），新增「整理更新日志」一节；去掉手动建 Release 草稿的步骤。

## 验证

```bash
git diff --check                                          # exit 0
pnpm run lint                                             # exit 0
pnpm exec tsc --noEmit                                    # exit 0
pnpm --filter surowan-admin-next run check                # exit 0
pnpm run docs:check                                       # exit 0
pnpm test test/release test/npm-release.test.ts test/conventions <skip-verify、file-token、skills-stale 相关测试>
# 15 files，113 passed
```

- 临时改坏 `CHANGELOG.md`（不在列表里的小标题、新版本没更新比较链接、不存在的日期），对应的检查都会失败；已还原。
- 用假的 `gh` 执行 `github-release.yml` 的脚本：`v0.1.0` 会创建 Release；Release 已存在时只输出提示；`v0.2.0` 因为没有更新日志而失败。
- actionlint 1.7.12 检查三个 workflow：只报 `npm.yml` 原有的 `queue` 键，它还不认识这个键。

未执行：没有跑完整测试（由 CI 的 `verify` 覆盖）；tag 触发的真实流程要到下一次发版才会第一次运行。

## 提交

```txt
f907ba13 Keep a changelog and publish releases from it
```
