# 塑料碗 CLI 重做

## 为什么要做？

目前塑料碗 CLI 存在以下问题：

- CLI 基于 Node.js，通过 npm 分发，用户需要额外安装 Node.js 运行环境。
- CLI 的使用依赖一份较为臃肿的 Skill。随着塑料碗功能的增加，Skill 的维护成本和上下文开销也会随之增加。
- CLI 需要提供更加明确的人类可读输出和 JSON 输出之间的区分。
- CLI 无法直接查询塑料碗 Help Center 中的资料。

塑料碗 CLI 并非真正给人类使用的，其主要使用者是外部 Agent。人类友好模式差不多够用就行，方便无 Agent 环境下 troubleshooting 就行。

## 希望实现什么？

- 用户无需安装 Node.js 即可使用塑料碗 CLI。
- Agent 只需要加载一份非常精简的 Skill，即可自行发现和使用塑料碗提供的能力。
- Agent 可以通过 CLI Help 渐进式地了解可用 API 及其使用方法，而不需要提前加载全部能力的描述。
- Agent 可以通过 CLI 查询塑料碗 Help Center 中的资料。
- CLI 可以跟随 Server 的业务能力演进，减少新增 API 时同步更新 CLI 的必要性。
- 在没有 Agent 的环境下，用户依然可以直接使用 CLI 进行基本管理和故障排查。

## 打算怎么做？

### CLI 的实现与分发

使用 Go 语言重新实现塑料碗 CLI，以原生可执行文件的形式分发，绕开 npm 分发流程。

新 CLI 的命令名是 `surowan-client`。服务端程序的命令 `surowan` 保持不变，两者可以装在同一台机器上。

CLI 的发布节奏不和 Server 绑定。Server 声明一个 server protocol version，现阶段是 1；只有对 API 的原语部分做了 breaking change 才升级。CLI 发现 server protocol version 对不上时，提醒用户升级 CLI。只要 server protocol version 对齐，CLI 就能完整工作，所以现阶段不提示「有新版本可以使用」。

CLI 通过 GitHub Releases 发布，覆盖 Windows（amd64、arm64）、macOS（arm64）、Linux（amd64、arm64、arm32、mips64 大端与小端）。

### API 执行

CLI 不再为每个业务 API 分别设计专用 Command，而是提供通用的 API 执行入口。

例如：

```bash
surowan-client exec get /v1/example
```

可用 API 的列表及其使用说明从 Server 获取。

### 输出格式

默认情况下，CLI 提供人类可读的输出。只有显式添加 `--json` 参数时，才要求以 JSON 格式输出。

例如：

```bash
surowan-client exec get /v1/example --json
```

人类可读输出由 Server 负责决定展示内容及展示方式，CLI 提供通用 Formatter。

目前只需要支持四种 Formatter：

- Text
- Table
- Key-Value
- Markdown

对于暂时没有适合的 Formatter 的数据，可以直接输出 JSON。这时候，加不加 `--json` 的行为是对齐的。

人类可读输出不追求完善的交互体验，以满足基本的管理和故障排查需求为准。

### CLI Help

CLI 通过 Help 渐进式地向 Agent 提供能力描述。

使用 Help 时，需要以友好的格式列举 Server 提供的可用 API、HTTP Method 及其相关说明。

Agent 可以根据实际需求进一步获取具体 API 的使用方法。

### Skill

用户只需要安装一份名为 `surowan` 的 Skill。它只会承担一个职责，就是告诉 Agent 有 MCP Server 和 CLI 这两个入口可以用、两者都可用时优先使用 MCP Server，以及各自怎么看 Help。

具体的业务能力及其使用方法通过 MCP Server 或 CLI 按需获取，不再维护于 Skill 中。

### Help Center

CLI 可以查询 Server 内置的 Help Center 中的资料。

Agent 可以在使用 CLI 的过程中，根据实际需求获取塑料碗的功能介绍及相关使用说明，而不需要依赖官网。

### 旧版 CLI

会直接弃用，并在 npm 一侧执行 unpublish 操作，在符合条件时。

## 还有什么没想清楚？
