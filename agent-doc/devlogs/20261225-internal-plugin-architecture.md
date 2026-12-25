# Surowan - 20261225 内部插件化架构

## 背景

计划中的 Work 模式会把复杂任务交给独立环境执行，再用事件把进度和结果送回 Agent。它的价值还没有验证，所以用户要求先做准备：让实验功能能以独立模块接入，放弃时只删目录和注册行，核心不需要实质修改。

本阶段不实现 Work 的运行时、会话、沙箱和网页托管，也不做第三方插件平台。

本改动基于 `origin/develop` 的 `12551cf3`。审计结论、依赖方向、接入与删除步骤见[架构变更说明](../design/20261225%20内部插件化架构.md)，这里只记改了什么。

## 主要变更

### 1. 插件后台服务

原有的 `definePlugin` 只覆盖一次 Invocation 之内的能力。`src/plugins/service.ts` 增加可选的 `service(host)`，随进程启动和停止，由 `src/plugins/services.ts` 管理。`host` 提供模型调用、任务结算、自己的配置段、密钥解析、数据目录和日志，不提供完整配置与数据库。

服务的任务接口没有 `create`，所以事件只能回到 Agent 委托过的 Conversation。启动失败只停用这一个插件。

### 2. 进度回执

`tasks.report()` 插入一条已结算的子任务行，沿用现有回执队列，Scheduler 与 Invocation 的代码没有变化。迁移 078 给 `long_tasks` 加 `parent_task_id`。未投递的旧进度会被新进度覆盖，任务结算或取消时作废。

### 3. 模型调用审计

辞典合并、MCP 描述、群聊记忆整理、图片资产提取各抄了一份 `model_calls` 的开启、结算与计费代码，现在共用 `src/store/model-calls.ts` 的 `openAuxiliaryModelCall`。插件的模型调用是第 5 个使用者。

### 4. 配置与面板接口

- 配置增加可选的 `plugins` 段，核心不认识其内容，删掉模块后残留的段不会让启动失败。
- `/api/plugins/<id>/…` 在面板鉴权之后分发给对应服务。API key 访问不到。

### 5. 边界测试

`test/conventions/module-boundaries.test.ts` 用白名单冻结核心对具体插件的现有耦合，并拒绝新增；前端 `src/features/<name>` 只能被路由、`nav.ts` 与 locales 引用。

## 未改动

- 仓库内没有插件使用后台服务，用户可见行为不变。
- 前端生产代码没有改动，现有的路由、导航和 locales 已经能容纳独立的 Feature Module。
- 白名单里的旧耦合没有处理。

## 验证

```bash
pnpm run lint && pnpm run check && pnpm run admin:build
# 通过
pnpm vitest run --shard=1/2 --maxWorkers=6   # 与 2/2 同时运行
pnpm vitest run --shard=2/2 --maxWorkers=6
# Test Files  1 failed | 699 passed (700)
# Tests  1 failed | 3883 passed | 2 skipped (3886)
pnpm vitest run test/docs/manual-pack-structure.test.ts
# 连续三次均为 6 passed
```

失败的一项是 `manual-pack-structure.test.ts` 的重新打包用例，超过默认的 5 秒上限。本次改动没有触及它，此前一次不分片的全量运行中也通过。

另在临时拷贝里装入一个假的 Work 模块再删除：删除后源码与装入前逐字节一致；保留它的配置段、数据目录和一条未结算任务，`serve` 仍正常启动，接口返回 404。

未执行：真实 Telegram / Discord 与真实模型供应商上的验收；Admin e2e。

## 提交

```txt
c25b9fa5 Audit auxiliary model calls through one helper
9c07eb69 Let a plugin run in the background without touching the core
```
