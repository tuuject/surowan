# Surowan - 20261224 五工具精简版 MCP 入口

## 背景

基于 #209 的 `443b2c6a`。不支持按需加载工具的客户端可能把所有定义都交给模型。此前 `/mcp/minimal` 和 `/mcp/full` 实际都返回 `/mcp` 的完整目录。保留已有连接的标准版行为，精简版单独选用 `/mcp/minimal`。

## 主要变更

- `src/ingress/admin/mcp/minimal.ts` 只列出 `surowan_skill_read`、`surowan_key_show`、`surowan_help`、`surowan_run_read` 和 `surowan_run_write`。按 `JSON.stringify({ tools })` 计算，当前标准目录为 177 个工具、120173 字节，精简目录为 5 个工具、3082 字节。这是目录大小，不是模型输入的实测 token 数。
- `surowan_help` 可按关键词分页搜索，也能用命令名直接查参数、权限、确认条件、版本来源、执行入口和预览示例。来源是标准目录已开放的命令和三个文档查询工具，不接受任意路径。文档命令放在只读入口内。
- 只有 `read` 走只读入口。写入、计费、写入并计费走另一个入口，权限仍由目标命令决定。执行复用原有确认、版本、请求转发、取消和结果转换逻辑。测试遍历 173 条管理命令，比对标准工具与精简命令的预览，并验证另一执行入口拒收。
- 两个入口分别缓存 Skill、文档和握手说明。精简版只发布 `skills/surowan-mcp-minimal/SKILL.md`；原生 Skills、普通工具和 `mcp/skill` 返回同一版正文。npm 与 Docker 共用的资产复制清单、安装探针和中英文手册已更新。
- `401` 质询与 OAuth 元数据支持精简版路径，仍使用同一面板授权。精简版不是新的授权边界。`/mcp` 和 `/mcp/full` 保持标准工具目录，其它未定义的子路径返回 404。

## 验证

```bash
git diff --check
pnpm run lint && pnpm run check
# 通过
pnpm test
# 681 个文件，3779 passed，2 skipped
pnpm run docs:build && pnpm run docs:verify
# 通过，双语 154 页
SUROWAN_VERSION=1.2.3 pnpm run server:build
pnpm --filter @tuuject/surowan pack --ignore-scripts --pack-destination "$PACK_DIR"
# 两版均在 tarball 内，精简版正文与源文件逐字节相同
pnpm --filter @tuuject/surowan --prod deploy --offline --trust-lockfile --ignore-scripts "$DEPLOY_DIR"
# 独立部署目录的 probeInstalledAssets 通过
```

另在仓库外用官方 `@modelcontextprotocol/client` 2.4.0 连接上述编译产物与临时数据库。`auto` 和 `legacy` 各连接两个入口，四组都能通过普通工具读取指南、查询凭据，`SkillsClient` 均返回 `verified: true`。精简版同时验证了命令搜索、精确帮助、只读查询、文档读取及只读凭据拒绝写入。

未执行完整 `server:smoke`、Docker 镜像构建、生产部署或真实 ChatGPT 联调。

## 提交

```txt
5380310e Add a five-tool MCP endpoint with a dedicated operating guide
```
