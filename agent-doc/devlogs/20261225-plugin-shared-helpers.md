# Surowan - 20261225 插件与面板共用的 helper 下沉

## 背景

[内部插件化架构](../design/20261225%20内部插件化架构.md#整理现有插件)合并后，用户决定整理后端越界的插件：前端保持现状，行为归插件，数据表、配置 schema 和接口权限表留在核心。

这是五步中的第一步，只处理方向错误的 import：OAuth 读取客户端元数据时引用了网页抓取插件，闹钟和辞典插件又反过来引用面板的查询 helper。

本改动基于 `origin/develop` 的 `ba73517e`。

## 主要变更

### 1. 公网请求

公网地址校验、连接到已校验地址的请求、限量读取响应体移到 `src/platform/public-http/`，由网页抓取和 OAuth 共用。重定向、字符集识别和 Referer 规则只有网页抓取需要，留在插件里。

地址校验抛出的错误改为 `PublicHttpError`，`WebFetchError` 继承它，审计里的错误码不变。

### 2. 面板查询 helper

`src/ingress/admin/audit/shared.ts` 移到 `src/store/admin-query/`，拆成 `common.ts`、`listing.ts`、`hosts.ts`，对应优化计划的 OPT-3e。83 个引用文件只改了 import。

### 3. 边界测试

- 删掉核心对网页抓取的 import 豁免，以及分层测试里两条插件引用面板的豁免。
- 允许按 id 出现在核心里的插件从 5 个减到 3 个：闹钟、辞典、图片。
- 内置插件列表负责注册，因此可以写插件 id。规则原来漏了这个例外，被网页搜索的 id 掩盖着。
- 平台字面量测试登记了 `store/admin-query/hosts.ts`。代码没变，原先由 `ingress/admin/` 整个目录的豁免覆盖。

## 未改动

面板 URL、权限、错误码、配置和数据库都没有变化。OAuth 仍读取 `web_fetch.allow_proxy_synthetic_addresses`，这个配置键按约定留在核心。

## 验证

```bash
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  700 passed (700)
# Tests  3884 passed | 2 skipped (3886)
```

首次全量运行时 `test/im/host-literals.test.ts` 失败，因为白名单还指着旧路径；登记新路径后重跑，结果如上。

未执行：真实 OAuth 客户端的授权；真实网页抓取。

## 提交

```txt
02267d29 Move helpers that plugins and the panel share below both
```
