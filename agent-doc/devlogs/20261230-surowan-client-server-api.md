# Surowan - 20261230 surowan-client 阶段 1：服务端的接口目录、Help Center 与展示输出

## 背景

`doc/design/20261230-new-surowan-cli.md` 要用一个 Go 写的瘦客户端 `surowan-client` 取代 Node.js 的 `surowan-utils`：客户端不再给每个业务 API 写专用命令，只有通用的 `exec <method> <path>`，可用 API、用法、Help Center 资料和人类可读输出的展示方式都由 Server 提供。

先例是 `/mcp/minimal` 的 `surowan_help` 加 `surowan_run_read` / `surowan_run_write`，数据来自端点表 `packages/admin-surface/src/specs/*`。但这张表此前只在进程内使用，没有 HTTP 出口；Help Center 的 index / search / read 只是 MCP 工具；展示声明完全不存在。

本次是阶段 1，只做服务端。Go 客户端、分发、精简 Skill 和删除旧 CLI 属于阶段 2，`packages/cli`、`skills/surowan-utils` 与旧 CLI 的手册页面没有改动。

## 主要变更

- 接口目录：新增 `GET /api/catalog`（分组与条数，约 2 KB）、`/api/catalog/groups`、`/api/catalog/search`、`/api/catalog/command`，实现在 `src/ingress/admin/catalog/`。收录范围与 `credential-gate.ts` 放行的范围一致，两边共用 `packages/admin-surface` 的 `isProgrammaticDenied`；`allowed` 按调用方的权限计算，只在程序化分支里处理的路由对面板会话标为 `programmatic_only`。
- 单条详情按 Method 加路径查询，接受模板路径与具体路径。具体路径先确定真正命中的模式，再返回该模式下的全部命令（`PUT /api/telegram` 返回两条），并按 `decimal` / `enum` 校验参数值。详情包含路径参数、查询参数、请求体种类、`confirm`、`null_cleared_by`、`revision_detail` 与文档指针。
- `revision_detail` 只描述 HTTP 行为：`config` 标为 `automatic: true` 并给出一条静态读取（`GET /api/providers` 的 `revision`）；`prompt` 与 `entry` 是 `automatic: false`，步骤写在 `hint` 里，由调用方给出版本值。这与 MCP 入口只代读配置版本的分工一致。
- 文档指针：请求体字段仍然不进目录。每条路由先给手写参考页（`kind: 'reference'`，带章节），再给生成的路由表（`kind: 'route-table'`）。页面归属表和 `HTTP_BODY_OVERRIDES` 从 `scripts/docs/interface-catalog/` 搬到运行时 `src/ingress/admin/catalog/pages/` 与 `catalog/rules.ts`，手册生成器改为读运行时这一份。测试保证每个声明的章节在中英文打包手册里读得到，每条带 body 的可达路由在它的参考页正文里按路径出现。
- Help Center：新增 `GET /api/docs`、`/api/docs/search`、`/api/docs/read`，复用 `src/ingress/admin/mcp/docs/` 的查询；`DocsService` 让标准 `/mcp` 入口与这三条路由共用一份目录和 Skill 快照，`/mcp/minimal` 保留自己的。HTTP 侧不接受 `dry_run`，这是与 MCP 工具唯一的参数差异。
- 展示输出：请求带 `Accept: application/vnd.surowan.display+json` 且路由有声明时，`src/ingress/admin/display/` 在路由分发之后把 2xx 的 JSON 改写成 `{ "blocks": [...] }`，block 有 `text`、`table`、`key-value`、`markdown` 四种，内容都是服务端格式化好的字符串。没带请求头、没有声明、错误响应、非 JSON 响应都原样返回。本次有声明的是 7 条新路由和 15 条排查常用的只读路由，其余保持 JSON。
- 契约版本是 `1`：成功响应体里有 `contract_version`，目录处理函数给出的所有应答都带响应头 `x-surowan-catalog-contract`。
- 新路由在端点表里是 `mcp: false`、`cli: false`：两个 MCP 入口的工具目录不变，旧 CLI 也没有多出命令。
- 手册：中英文新增 `developer/http/interface.md` 讲这套契约；补了 `POST /api/mouthpiece/drafts` 的请求与响应、`PUT /api/discord/bucket-timing` 与 `PUT /api/discord` 的请求体；把清空 Bot Token 的说法改成与实现一致（Keychain 条目保留）。

实现由 pi 完成。OpenCodeReview 审了两次（`7a6596e5..45d1a969` 54 条，`45d1a969..2cec11cc` 34 条），逐条对照代码核实后采纳的意见分三轮修复；未采纳的主要是展示输出的密钥脱敏（展示内容是同一路由同一调用方已能拿到的 JSON 的子集）、让目录的路径校验与每个处理函数的规则完全一致、以及在首次发布前升契约版本。

## 验证

```bash
git diff --check 7a6596e5..HEAD
pnpm run lint
pnpm run check
# 通过

pnpm test
# 716 files：3964 passed，2 skipped，0 failed（单独运行）

pnpm run docs:build && pnpm run docs:verify
# 通过：两种语言各 160 页、574 个 HTTP 资源
```

另用测试夹具起服务，对新路由和有展示声明的路由各请求了带与不带展示请求头两遍，逐项核对了输出。

未执行：`server:smoke`、Docker 镜像构建、真实部署上的请求。OpenCodeReview 第一次运行的行为分析部分执行失败，只有审阅结果。

已知的手册旧账（不是本次引入，未处理）：辞典相关请求体没有写 `host_kind`；虚拟房间一节对幂等键与 `replayed` 的描述只适用于部分路由。

## 提交

```txt
5a2950b8 Let a route render itself as display blocks
45d1a969 Add the interface catalog and Help Center HTTP routes
ba3b16d8 Point the catalog at the reference page, and fix the display gaps
cb340e38 Report the contract a raw HTTP caller needs
2cec11cc Show what the response really said
5eb66b05 Make the revision reads honest, and the display quieter
```
