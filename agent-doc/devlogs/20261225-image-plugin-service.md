# Surowan - 20261225 图片生成改为插件后台服务

## 背景

[整理现有插件](../design/20261225%20内部插件化架构.md#整理现有插件)五步中的最后一步，目标是让图片生成成为完整的插件。

图片插件原来只有工具与 Skill。调用供应商的后台、素材库、面板接口与回执都在核心的 `src/image` 与 `src/ingress/admin`，由 `serve` 单独装配，再经一条图片专用通道交给插件。

本改动基于 `origin/develop` 的 `05230858`。

## 主要变更

### 1. 代码归位

- `src/image` 整体移入 `src/plugins/image`，面板接口与模型发现移入其下的 `panel/`。
- 新增 `background.ts`，作为插件的后台服务启动图片生成。启动到一半失败时，已运行的后台会被停掉。
- `serve`、面板、配置热更新、Replay 与上下文构建不再认识图片插件。

### 2. 后台服务契约

`PluginService` 增加可选成员，都不含图片专用的概念：

- `enabledFor`：某个 Conversation 是否得到该插件的工具与 Skill。
- `prepareConfig`：检查候选配置，与配置同步发布。任一服务拒绝，整份配置都不生效。
- `pictures`：发送工具按生成 id 取图。
- `panel`、`simulate`：需要运行中状态时，取代插件定义里的同名声明。

`PluginTaskScope` 增加 `atInvocationQuota`，插件据此在付费前判断本次 Invocation 的上限，不再查询任务表。

### 3. 访问核心数据

图片的数据表与配置段按约定留在核心，服务必须能读到。插件定义写明 `coreData: true` 后，`PluginHost.core` 才提供数据库连接、当前配置与宿主就绪状态。边界测试固定只有图片插件可以声明。

### 4. 边界测试

- `src/image` 从分层表中移除。
- 新增规则：核心不得拿插件 id 与字面量比较，图片也不例外。

### 5. 开发者文档

中英文的扩展与图片接口两页去掉“生图桥”的说法，图片插件的宿主补上 Discord。

## 行为差异

- 图片生成装配失败时只停用该插件，不再阻止启动。
- 图片后台与其他插件服务一起停止，共用 40 秒上限。原来是先等其他插件最多 30 秒，再等图片最多 30 秒。
- 图片任务的 `long_tasks.created_by_user_id` 现在记录发起人，原来为空。图片功能不读取它。
- `image_service_*` 日志多了 `plugin_id` 字段，启动时多一行 `plugin_service_started`，图片服务的启动时机略晚。
- 会创建一个空目录 `<data_dir>/plugins/image`。

## 未改动

面板 URL、接口权限、配置键、数据库结构、模型看到的工具与文案、前端。

## 验证

```bash
pnpm run lint && pnpm run check
# 通过
npx vitest run
# 702 个文件，3899 通过，2 跳过
pnpm run admin:build && playwright test 00-auth 01-routes 02-agentation 03-chats-language 04-chat-options
# 66 通过
```

新旧对比：用临时脚本分别启动 `develop` 与本分支的真实 `serve` 进程，接上假的模型与图片供应商，走同一套流程：面板开关与素材管理、房间开启生图前后、连续提交直到超出上限、回执与发送、供应商拒绝、生成途中重启、最后关闭。比较接口响应、发给模型与供应商的全部请求、数据库里的任务、回执、生成、费用与工具记录。除时间、耗时与随机 id 外，差异只有上文列出的启动日志与空目录。房间里没有发起人 id，因此这次对比看不到第三条差异。

可删除性实测：在临时拷贝里删除 `src/plugins/image` 与它的注册行，`src` 不改其他代码即通过类型检查，其余插件正常加载。

未执行：真实 Telegram / Discord 与真实图片供应商上的验收；占用固定端口的 `30-dev-mock` e2e。

## 提交

```txt
0a597e9d Run image generation as a service of its own plugin
```
