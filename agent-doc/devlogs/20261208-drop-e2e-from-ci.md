# Surowan - 20261208 CI 不再运行 Admin Panel 浏览器 E2E

## 背景

`.github/workflows/docker.yml` 的 `verify` job 在 PR、push `main`/`develop` 与 `v*` tag 上都会跑：lint、`pnpm run check`、全量 `pnpm test`、`pnpm run admin:build`，然后安装 Playwright Chromium（`--with-deps`）并运行 `pnpm run admin:test:e2e`。

用户决定 GitHub Actions 只保留单元测试（vitest），Playwright 浏览器冒烟只在本地机器上运行，作为 agent 开发流程的一环。`main` 的 `build` job `needs: verify`，所以 E2E 原本也是发布与部署的前置门槛；去掉后这道门槛由「提交前本地跑过」承担。

## 主要变更

### 1. `docker.yml` 的 `verify` job

删除 `Install Playwright chromium` 与 `Admin panel E2E` 两步，在 `Build admin panel` 前留一条注释说明 E2E 改为本地运行：

```yaml
      # The admin panel's Playwright E2E is not run in CI: agents run
      # `pnpm run admin:test:e2e` locally before committing frontend changes.
      - name: Build admin panel
        run: pnpm run admin:build
```

保留 `admin:build`：它是面板的生产构建检查，不是 E2E，`pnpm run check` 的 tsc 不覆盖 Vite 构建本身。其他 workflow 未改：`docs-screenshots.yml` 只手动触发、产出截图 artifact，不是测试；`docs.yml` 的 `image-smoke` 是镜像构建与内容断言，不是浏览器 E2E。

### 2. 文档同步

- `agent-doc/verification.md`：「CI 对齐」表中 `docker.yml` 一行改为不运行 `admin:test:e2e`，并把浏览器 E2E 加进「不在 workflow 里执行、需在本地完成」的清单；「Admin Panel 浏览器 E2E」一节开头写明只在本地运行；删掉 `30-dev-mock` 说明里「CI 同样跑整套」与 `test:e2e` 说明里 CI 用 `--with-deps` 补依赖的句子。
- `agent-doc/operations.md`：`admin:test:e2e` 条目由「CI 的 Docker workflow 构建后会运行同一套件」改为 GitHub Actions 不运行。
- `AGENTS.md`、`CONTRIBUTING.md`、`apps/admin-next/README.md`：在前端改动的验证要求处注明 CI 不跑这一层，只能在本地跑。
- `skills/surowan-dev-deploy-production/SKILL.md`：修复流程里「从失败日志取出的命令」示例由 `pnpm run admin:test:e2e` 换成 `pnpm run admin:build`，因为 CI 日志里不会再出现前者。

## 验证

```bash
ruby -ryaml -e 'd=YAML.load_file(".github/workflows/docker.yml"); p d["jobs"]["verify"]["steps"].map{|s| s["name"] || s["uses"]}'
# ["actions/checkout@…", "Setup pnpm", "Setup Node", "Install dependencies", "Lint", "TypeScript check", "Tests", "Build admin panel"]
pnpm run lint
# exit 0
pnpm run check
# exit 0
pnpm test test/file-token-limit.test.ts
# Test Files 1 passed (1), Tests 4 passed (4)
git diff --check
# exit 0
```

未执行：`actionlint`（本机未安装）；完整 `pnpm test`、`pnpm run admin:test:e2e`（没有代码改动）；workflow 改动的实际效果以本 PR 的 `Docker / verify` 为准。

## 提交

```txt
e0c6066b Stop running admin E2E in CI
```
