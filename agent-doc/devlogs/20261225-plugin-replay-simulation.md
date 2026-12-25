# Surowan - 20261225 插件提供自己的 Replay 模拟

## 背景

[整理现有插件](../design/20261225%20内部插件化架构.md#整理现有插件)五步中的第四步，目标是让闹钟成为完整的插件。

重放历史场景时，工具不能产生真实副作用，所以每个工具都需要一份模拟。闹钟与图片工具的模拟原来写在 Replay 里，核心因此要导入这两个插件的入参 schema，并维护一份写死的工具名单。

本改动基于 `origin/develop` 的 `0fe0d2d3`。

## 主要变更

### 1. 模拟归插件

- 插件可选声明 `simulate(scope)`，按工具名返回入参 schema 与一个同步函数。接口在 `src/plugins/replay.ts`。
- 闹钟的模拟移到 `src/plugins/alarm/replay.ts`，图片的移到 `src/plugins/image/replay.ts`。
- 每次重放重新调用一次 `simulate`。闹钟列表原来是 Replay 状态的一部分，现在在插件的闭包里，每次仍从空开始。
- 入参校验、取消检查、调用记录与拒绝未知工具仍由 Replay 负责。调用是否记为 `synthetic`，由“有没有模拟”决定，核心只保留 Memo 与 `typing` 的名单。

### 2. 图片素材快照

`ReplayRunner` 不再接收图片素材与提示词库，由 `serve` 装载插件时经 `imageLibraries` 传入。它与运行时工具使用的 `image` 桥接分开，模拟的类型里没有提交生成的入口。提示词库仍只在场景能搜索它时读取，图片素材现在也是如此。

### 3. 边界测试

- 核心导入具体插件的豁免清空，规则变成“一处也不允许”。
- 核心可以提到的插件 id 去掉 `alarm`，只剩 `image`。

## 未改动

重放结果、调用记录、错误文案、面板 URL、权限、配置键、数据库与前端都没有变化。结果里的 `memory_and_alarms` 字段是接口的一部分，保留原名。

## 验证

```bash
pnpm run lint && pnpm run check
# 通过
npx vitest run
# 701 files, 3891 passed, 2 skipped
pnpm run admin:build && playwright test 00-auth 01-routes 02-agentation 03-chats-language 04-chat-options
# 66 passed
```

新旧对比：用临时脚本把 `develop` 与本分支的 Replay 工具放在一起，对 3 组素材各发同样的 53 次调用，共 159 次，覆盖闹钟、图片、被拒绝的工具与非法入参。除随机的生成 id 与取消时间外，返回内容、错误文案与调用记录完全一致。

可删除性实测：在临时拷贝里删除闹钟目录和它的注册行，`src` 不改其他代码即通过类型检查。对 `develop` 做同样的删除，会在 `src/orchestration/replay/tools-spec.ts` 报错。

未执行：在真实部署上用真实模型重放；占用固定端口的 `30-dev-mock` e2e。

## 提交

```txt
f16d801c Let plugins simulate their own tools in replay
```
