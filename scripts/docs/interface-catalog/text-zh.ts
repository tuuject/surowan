import type { CatalogText } from './text-shape.ts';

export const textZh: Omit<CatalogText, 'groups'> = {
  column: {
    method: '方法',
    path: '路径',
    query: '查询参数',
    body: '请求体',
    access: '权限',
    revision: '并发版本',
    confirm: '确认',
    response: '响应',
    summary: '说明',
    tool: '工具名',
    command: '命令',
  },
  none: '—',
  accessValues: {
    session: '面板 Session',
    public: '无需凭据',
    programmaticOnly: '（仅 API 密钥或配对客户端）',
  },
  handWrittenLabel: {
    audit: '审计、续跑与导出接口',
    configuration: '配置、闸门与工具管理接口',
    data: '知识与闹钟数据接口',
    playground: '虚拟群聊与图片接口',
    session: 'HTTP 公共约定',
    interface: '接口目录与展示约定',
  },
  seeAlso: (label, file) => `请求体字段、枚举与错误码见[${label}](${file})。`,
  legend: [
    '**权限**是路由需要的凭据类别。`read`、`write`、`paid`、`write+paid` 是 API key 或已配对客户端必须持有的授权等级：`read` 永远可用，`write+paid` 需要同时具备写与计费授权。`面板 Session` 表示需要浏览器登录的会话；`无需凭据` 表示这条路由完全不要求凭据也能应答。',
    '**并发版本**表示该路由从哪里读 `If-Match`：`config` 是 `config.jsonc` 的修订号（`GET /api/providers` 返回的 `revision`），`prompt` 是 Prompt 内容哈希，`entry` 是目标行自己的修订号，必须先读过该行。',
    '**确认**是服务端认定为破坏性或计费的写操作。CLI 的 `--yes` 与 MCP 工具的 `confirm` 是这两类客户端表达操作者同意的方式；有的路由改为要求请求体里一个显式字段做同一个决定——`PUT /api/model` 与 `PUT /api/chats/:id` 的 `abort_running: true`，不发就是 `409 model_in_use`。',
    '**请求体**与**响应**只说明形态：`json` 是默认，`binary` 返回字节流，`text` 返回纯文本或事件流。`required` 表示处理器会解析一个 JSON 对象，没有请求体就是 `400`。字段、枚举、单位与错误码见本组手写页面。',
    '路径里的 `:name` 是单个路径段。数字 ID 用十进制字符串；其余 ID 是不透明字符串——Memo 是 `mem_…`，虚拟群聊素材是 32 位十六进制，生图素材是 UUID——必须原样复用接口返回的值。含 `/` 的模型 ID 需要百分号编码。**查询参数**列是 HTTP 参数名，不是命令行 flag。',
  ],
  pages: {
    audit: {
      title: 'HTTP 接口目录：审计与续跑',
      description: '从当前源码的 Admin 接口表生成的审计、Invocation、消息、Context 与运行控制接口清单。',
      intro: '本页由同一提交的 Admin 接口表自动生成，覆盖审计读取、Invocation 续跑与运行控制。',
    },
    configuration: {
      title: 'HTTP 接口目录：配置、闸门与工具',
      description: '从当前源码的 Admin 接口表生成的 Provider、模型、Prompt、Chat、闸门、Telegram 与 MCP 管理接口清单。',
      intro: '本页由同一提交的 Admin 接口表自动生成，覆盖会写入 `config.jsonc` 的管理接口。',
    },
    data: {
      title: 'HTTP 接口目录：知识与闹钟',
      description: '从当前源码的 Admin 接口表生成的 Memo、群聊记忆、辞典、一次性提醒与定时任务接口清单。',
      intro: '本页由同一提交的 Admin 接口表自动生成，覆盖数据库里人工可编辑的数据。',
    },
    playground: {
      title: 'HTTP 接口目录：虚拟群聊与图片',
      description: '从当前源码的 Admin 接口表生成的虚拟房间、生图、素材与提示词素材接口清单。',
      intro: '本页由同一提交的 Admin 接口表自动生成，覆盖虚拟群聊与图片功能。',
    },
    session: {
      title: 'HTTP 接口目录：面板 Session 与凭据',
      description: '面板 Session、一次性码登录、Passkey、API key 与 Keychain 接口清单，以及每条路由需要的凭据类别。',
      intro:
        '本页列出面板 Session、Passkey、API key 与 Keychain 的接口及其凭据类别。`无需凭据` 的行在 Session 闸门之前就被应答——用户名密码或一次性码登录、Passkey 登录流程、会话探测、登出与配对领取——所以没有凭据也能用。其余每一行都需要浏览器登录的面板会话；除配对领取外，API key 与已配对客户端在所有这些路由上都会收到 403（配对领取在凭据闸门之前处理，会忽略任何凭据）。Passkey 行需要配置 `admin.public_url`，否则返回 `404 passkeys_disabled`；它们的 verify 调用还需要对应 options 调用下发的挑战 Cookie，并且 `Origin` 必须等于该公开地址。',
    },
    interface: {
      title: 'HTTP 接口目录：接口目录与 Help Center',
      description: '由当前源码的 Admin 接口表生成的接口目录与 Help Center 接口清单，供精简 CLI 在运行时发现可用能力。',
      intro:
        '本页由同一提交的 Admin 接口表自动生成，覆盖接口目录与 Help Center 路由。它们都是只读的，也不会成为 MCP 工具。Help Center 路由对应标准 `/mcp` 端点的 `surowan_docs_index`、`surowan_docs_search` 与 `surowan_docs_read`：参数、上限与缓存目录都相同。接口目录路由没有对应的 MCP 工具。在 `/mcp/minimal` 上，`surowan_help` 用来发现命令，`surowan_run_read` 用来执行命令（包括文档查询），它不浏览目录。两个端点加载的是同一份打包手册，所以读取 `manual/...` 文档的结果与 HTTP 一致，只有 Skill 文档不同。展示不是一个单独的 API：支持的路由在请求带上展示媒体类型时返回 blocks。契约本身（请求参数、响应结构、展示请求头与 blocks 格式）见[接口目录与展示约定](interface.md)。',
    },
  },
  mcp: {
    title: 'MCP 工具目录',
    description: '反向 MCP Server 当前暴露的全部工具，按工具名、接口、权限与确认要求列出。',
    intro: [
      '本页由当前提交的反向 MCP Server 工具目录自动生成：业务工具名由服务端从同一张 Admin 接口表派生，超过 64 字符会截断，重名会加序号后缀。不对应 `/api` 路由的只读文档工具见文末。',
      '账号、凭据、API key 与 Keychain 整类排除，`/api` 与 `/mcp` 都不提供对应工具。每个业务工具都接受 `dry_run`，此外只加自己那条路由需要的参数：有请求体就有 `body`，要并发版本就有 `if_match`，破坏性或计费操作才有 `confirm`，再加上该路由的路径段与查询参数。工具的 Schema 设了 `additionalProperties: false`，没声明的参数会被拒绝而不是被忽略。协议、鉴权与资源见 [MCP Server](mcp-server.md)。',
    ],
  },
  cli: {
    title: '客户端 CLI 命令目录',
    description: 'surowan-utils 从同一张 Admin 接口表派生的通用命令清单。',
    intro: [
      '本页由当前提交的 Admin 接口表自动生成，列出的是**通用**命令，即 `PANEL_SPECS` 那部分，一条命令对应一个 `/api` 路由。它不是 CLI 的全部：仅面板 Session 的路由没有命令，`invocation list`、`models list`、`login`、`auth`、`doctor`、`commands` 等专用命令见[客户端 CLI](client-cli.md)。',
      '两条命令可以共用一个路由——`telegram token` 与 `telegram token clear` 都是 `PUT /api/telegram`，后者带固定请求体——所以各自占一行。本表与 `surowan-utils commands --json` 对齐；纯文本的 `commands` 只打印命令、方法与说明三列。**并发版本**列是命令自动填入 `If-Match` 的方式：`config` 从 `GET /api/providers` 读取，`prompt` 读取该 Prompt 的当前哈希，`entry` 要求显式 `--if-match`。',
    ],
  },
  sourceSummary: '说明列是接口表里的原文（英文），有意不翻译：它是路由自己的一句话描述。',
  excludedRoutes: (count) =>
    `未暴露为工具的 ${count} 条接口属于账号、凭据、API key 或 MCP 排除项；它们的 HTTP 形式见[面板 Session 与凭据目录](http/endpoints-session.md)。`,
};
