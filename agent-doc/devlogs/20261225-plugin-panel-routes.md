# Surowan - 20261225 插件提供自己的面板接口处理

## 背景

[整理现有插件](../design/20261225%20内部插件化架构.md#整理现有插件)五步中的第二步。闹钟、辞典、网页搜索的面板接口原来写在面板代码里，核心因此要 import 这些插件。约定不变：行为归插件，接口权限表留在核心。

本改动基于 `origin/develop` 的 `7d114f00`。

## 主要变更

### 1. 面板接口契约

新增 `src/plugins/panel.ts`。插件可选声明 `panel`，认领 `/api` 下的一个路径前缀并处理它下面的请求：

| 插件 | 前缀 |
| --- | --- |
| 闹钟 | `alarms` |
| 辞典 | `dictionary` |
| 网页搜索 | `search` |

- 前缀重复、格式不对或占用 `plugins` 时，加载直接失败。
- 鉴权、Origin 与权限表仍由 `AdminServer` 先检查。插件排在核心路由之后，不能接管核心已有的写接口。
- 插件未启用时接口照常回答，因为启用搜索的设置页就靠它。
- 任务接口收窄到插件自己的任务，只能结算，不能创建。
- 后台服务的 `/api/plugins/<id>/…` 走同一个入口，`AdminServer` 只剩一个 `pluginPanel` 选项。

### 2. 辅助模型接口拆出辞典

`PUT /api/tool-model` 设置的是全系统共用的辅助模型，只是历史上写在辞典路由里。现在是核心路由 `src/ingress/admin/routes/tool-model.ts`。

### 3. 公共函数

请求解析、响应、配置文件读取与密钥输入移到 `src/admin-api/`，面板和插件都从这里引用。约 50 个文件只改了 import。

### 4. 边界测试

删掉核心引用闹钟（两处）和辞典（一处）的豁免，余下 6 条：网页搜索 3 条，Replay 的闹钟 1 条、图片 2 条。

## 未改动

面板 URL、权限、状态码、配置键、数据库与前端都没有变化。核心仍为配置校验引用网页搜索的供应商列表，由第三步处理。

## 验证

```bash
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  700 passed (700)
# Tests  3887 passed | 2 skipped (3889)
pnpm run admin:build && playwright test 00-auth 01-routes 02-agentation 03-chats-language 04-chat-options
# 66 passed
```

提交前分两个分片同时跑过一次完整测试，`test/playground/only.test.ts` 与 `test/docs/manual-pack-structure.test.ts` 各有一条超过默认的 5 秒上限；两者单独运行三次均通过，上面是提交后不分片的结果。

未执行：占用固定端口的 `30-dev-mock` e2e；真实部署上的面板操作。

## 提交

```txt
a620508c Let plugins answer their own panel API paths
```
