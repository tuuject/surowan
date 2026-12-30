# Surowan - 20261231 两份 MCP 指南不再是可安装的 Skill

## 背景

`20261231-surowan-skill-merge.md` 把可安装的 Skill 合成了 `surowan` 一份，当时 `skills/surowan-mcp` 与 `skills/surowan-mcp-minimal` 原地保留。它们留在 `skills/` 里就仍会被 `npx skills add tuuject/surowan` 列出、被同步进 `.agents/skills` 与 `.claude/skills`，而用户已经不需要安装它们：在 MCP 上，指南由服务端通过 `surowan_skill_read` 给出。

维护者的决定：这两份不再作为外置的、可安装的 Skill 存在。服务端仍然要下发它们，所以正文保留，只是搬出 `skills/`。

## 主要变更

- 两份指南用 `git mv` 搬到服务端源码里：`src/ingress/admin/mcp/guides/surowan-mcp/`（`SKILL.md` 与 `references/tools.md`）和 `src/ingress/admin/mcp/guides/surowan-mcp-minimal/`（`SKILL.md`）。`skills/` 现在只有 `surowan` 与三个 `surowan-dev-*`。
- `src/ingress/admin/mcp/skills.ts` 的 `SKILL_ROOT`、`MINIMAL_SKILL_ROOT` 改为相对模块自身解析（`join(import.meta.dirname, 'guides', <name>)`），源码树、编译后的 npm 包（`dist/src/ingress/admin/mcp/guides/…`）与 Docker 镜像用同一条相对路径。两个常量与 `MCP_SKILL_NAME`、`MINIMAL_SKILL_NAME` 的名字不变。
- `packages/server/scripts/copy-assets.ts` 的 `assetDirectories` 两项随之修改，git 模式与 build-context 模式共用这个数组。
- MCP 客户端看到的东西不变：名字 `surowan-mcp` / `surowan-mcp-minimal`、资源 URI、`skills/list`、`skills/get`、`surowan_skill_read`、文档 `mcp/skill` 与 `mcp/tools`。唯一的差别是 `skills/surowan-mcp/agents/openai.yaml` 被删除（它是本地安装用的元数据），标准版发布的资源从三个变为两个：`skill://surowan-mcp/SKILL.md` 与 `skill://surowan-mcp/references/tools.md`。`test/admin/mcp.test.ts` 里目录列表的断言相应去掉 `agents`。
- 标准版指南末尾的「独立安装 fallback」一节改为「这份指南从哪里来」：它随服务器版本打包，不需要单独安装，也不需要客户端的 Skill 阅读器或本地文件；endpoint 与凭据由用户配置的说法保留。精简版指南没有同类句子，未改。
- `skills-lock.json` 去掉 `surowan-mcp`、`surowan-mcp-minimal` 两条，其余条目不变；`.agents/skills`、`.claude/skills` 用 `pnpm run skills:sync` 重新生成。
- 手册（中英文同步）`developer/mcp-server.md` 的「资源与 Skills」一节：把「从 `skills/surowan-mcp` 生成资源清单」改为随服务器打包的指南并给出新路径，指向 `tree/main/skills` 的链接改为指向 `tree/main/src/ingress/admin/mcp/guides`。
- `scripts/npm-server-smoke/probes.ts`：
  - 读指南正文的两处路径随搬迁修改。
  - `SKILL_ROOT` 改为从定义它的 `skills.js` 读取。原来从 `dist/src/ingress/admin/mcp/index.js` 读，而构建产物里那个再导出不存在，`server:smoke` 在搬迁之前的 `fd1dc27c` 上就会失败在 `Installed MCP module must export SKILL_ROOT as a string`。这个检查只在推送 `main` 时由 `npm.yml` 运行，之前几轮也没有在本机跑过，所以一直没有暴露。
  - 新增断言：安装后的包里，标准版发布的资源恰好是 `SKILL.md` 与 `references/tools.md`，精简版恰好是 `SKILL.md`。临时让打包漏掉 `references/tools.md` 时，`server:smoke` 在这条断言上失败；还原后通过。

实现由 pi 完成，交回后核对了提交并跑了 OpenCodeReview（`fd1dc27c..34430aaf`，1 条意见，即上面新增的那条断言，已采纳）。没有改的：`agent-doc/design/` 里 6 处提到 `skills/surowan-mcp` 的历史规划文档；`test/admin/display-fields.test.ts` 的 `manuals_packed` 断言依赖 `src/manual` 不存在，而 `server:build` 会生成这个目录，先构建再跑测试会失败，这与本次改动无关，留作后续。

## 验证

```bash
git diff --check origin/develop..HEAD
(cd client && gofmt -l . && go vet ./... && go test ./... -count=1)
pnpm run lint
pnpm run check
# 通过，gofmt 无输出

SUROWAN_CLIENT_E2E=1 pnpm test
# 697 files：3935 passed，2 skipped，0 failed（单独运行）

pnpm run docs:build && pnpm run docs:verify
# 通过：两种语言 158 页、568 个 HTTP 资源

pnpm --filter surowan-admin-next run build
# 通过

pnpm run server:build && pnpm run server:smoke
# 通过：npm server smoke test passed
```

第一次全量测试与 OpenCodeReview 并行运行时，`test/playground/only.test.ts` 有一条 5 秒超时失败；单独重跑全量后通过，上面记录的是单独运行的结果。

未执行：Docker 镜像没有在本机构建，镜像里指南的位置只由 CI 的 `image-smoke` 检查；没有用真实的 MCP 客户端连接验证 `skills/list` 与 `surowan_skill_read`，这两项由 `test/admin` 的测试与 npm 包冒烟检查覆盖。

## 提交

```txt
34430aaf Move the two MCP guides into the server's source tree
433d441a Assert the installed guides publish the files they should
```
