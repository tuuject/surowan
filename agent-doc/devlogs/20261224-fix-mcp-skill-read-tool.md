# Surowan - 20261224 用普通 MCP 工具读取完整操作指南

## 背景

`skill://surowan-mcp/SKILL.md` 确实由服务端的 `resources/list` 和 `resources/read` 提供，但不是客户端本地 Skill 阅读器能识别的标识。`develop` 已有 `surowan_docs_read` 和文档 ID `mcp/skill`，不过它会加载整套手册，按字节分页并返回 JSON，且握手说明没有明确告诉 Agent 先读哪一篇。

## 主要变更

- 两种握手（`server/discover`、`initialize`）都要求先调用 `surowan_skill_read`，再用 `surowan_key_show` 检查权限，不再在 instructions 中给出 Skill URI。
- `src/ingress/admin/mcp/docs/tools.ts` 在已有文档工具目录中注册无参数的只读入口。它直接复用 `McpEndpoint` 缓存的 Skill 清单和 `skillFile`，用单个文本块返回完整 Markdown，不加载产品手册，不走 Admin API，不调用模型。额外参数和缺失的 Skill 都返回工具错误。
- `skills/surowan-mcp/SKILL.md` 仍是唯一正文，既有 Resource 与分页文档工具继续可用。同步更新 Skill 索引、客户端提示、中英文手册与生成的工具目录说明。未修改鉴权、管理工具的权限或发布资产路径。
- 测试覆盖只读 API key、OAuth、未认证请求、两种协议、手册损坏与路径参数拒绝。`scripts/npm-server-smoke/probes.ts` 增加安装产物中工具返回值与打包原文的逐字比较。

## 验证

```bash
git diff --check
pnpm run lint && pnpm run check
# 通过
pnpm test
# 680 个文件，3772 passed，2 skipped
pnpm run docs:build && pnpm run docs:verify
# 通过，双语 154 页
SUROWAN_VERSION=1.2.3 pnpm run server:build
pnpm --filter @tuuject/surowan pack --ignore-scripts --pack-destination "$PACK_DIR"
# tarball 中的 SKILL.md 与源码逐字节相同
pnpm --filter @tuuject/surowan --prod deploy --offline --trust-lockfile --ignore-scripts "$DEPLOY_DIR"
# 在仓库外运行 probeInstalledAssets，通过
```

另用临时数据库在上述独立部署目录中调用编译后的 `McpEndpoint`。四种模式各走现代与 Legacy 协议，只用握手和 Tools，8 组都返回完整的 9162 字节，且拒绝传入路径。

未执行完整 `server:smoke`、Docker 镜像构建、线上部署或真实 ChatGPT 客户端联调。

## 提交

```txt
d459ad69 Expose the full Surowan MCP guide through a read-only tool
```
