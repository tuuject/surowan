import type { warnings as warningsEn } from '../../en/pages/warnings.ts';

export const warnings: typeof warningsEn = {
  pageDescription: '需要处理的常态警告，以及事件警告的历史记录。',
  standingTitle: '常态警告',
  eventsTitle: '事件警告',
  unreadCount: '{{count, number}} 条未读',
  unread: '未读',
  standing: '常态',
  markRead: '标为已读',
  markedRead: '警告已标为已读',
  clearHistory: '清空警告历史',
  clearTitle: '清空全部事件警告？',
  clearDescription: '所有事件警告（无论已读还是未读）都会被删除。常态警告在条件解除前仍会显示。此操作无法撤销。',
  clearConfirm: '清空警告',
  cleared: '已清空 {{count, number}} 条警告',
  loadFailed: '加载警告失败',
  noStanding: '当前没有常态警告。',
  noEvents: '还没有事件警告。',
  missingFields: '缺少：{{fields}}',
  invalidApiKeys: '非法密钥：{{keys}}',
  mcpDeprecatedAliases: '仍设置于：{{aliases}}',
  mcpUndescribedAliases: '服务器：<aliases>{{aliases}}</aliases>',
  deprecatedConfigFields: '仍设置：{{fields}}',
  unknownTemplateVariables: '未知：{{names}}',
  templateVariablesGlobal: '全局提示词',
  templateVariablesChat: '会话 <chat>{{chat}}</chat>',
  templateVariableDiscordHint:
    '请编辑该 Discord 频道的 instructions_file 所指向的 Markdown 文件；提示词页只编辑全局提示词和 Telegram 会话。',
  mcpNextReconnect: '下次重试 <time>{{time}}</time>',
  lastFailedAt: '最近失败：<time>{{time}}</time>',
  createdAt: '创建于 <time>{{time}}</time>',
  updatedAt: '更新于 <time>{{time}}</time>',
  readAt: '已读于 <time>{{time}}</time>',
  severity: {
    warning: '警告',
    critical: '严重',
  },
  actions: {
    openDeveloper: '打开开发者页',
    openModels: '打开模型页',
    openInvocations: '打开运行记录',
    openSettings: '打开设置',
    openMcpServers: '打开 MCP 服务器',
    openTelegram: '打开 Telegram 设置',
    openDiscord: '打开 Discord 设置',
    openHarness: '打开运行参数',
    openApiKeys: '打开 API 密钥',
    openPrompts: '打开提示词',
  },
  codes: {
    developer_payload_recording: {
      title: '正在记录原始请求报文',
      body: '开发者录制已开启，模型调用与生图的请求和响应快照会写入数据库。不再需要时请到开发者页关闭。',
    },
    agent_model_missing: {
      title: '未配置主模型',
      body: '机器人仍会接收消息，但在模型页设置主模型和思考强度之前不会开始任何运行。',
    },
    vision_model_missing: {
      title: '未配置图片识别模型',
      body: '在模型页设置图片识别模型之前，看图与贴纸索引都不可用。',
    },
    invocation_failure_rate: {
      title: '运行失败率超过阈值',
      body: '最近 {{total}} 次完成的运行中有 {{failed}} 次失败（{{rate}}%），超过 {{threshold}}% 的阈值。',
    },
    admin_login_failures: {
      title: '连续管理员登录失败',
      body: '面板已连续 {{count}} 次登录失败，用户名或密码错误。',
    },
    telegram_network_error: {
      title: '未能成功连接 Telegram 服务器',
      body: '机器人会持续重试，Telegram 恢复后会自动重连。',
    },
    telegram_config_error: {
      title: 'Telegram 配置异常',
      unauthorized: '你的 Telegram Token 已被吊销或无效',
      conflict: '这个 Telegram Token 正在被其他程序使用',
      token_unreadable: '无法读取 Telegram Token',
      body: {
        unknown: '当前 Token 配置无法启动 Telegram。',
        unauthorized: '请到 Telegram 页换一个 @BotFather 提供的有效机器人 Token。',
        conflict: '另一个进程正在用这个 Token 收消息。请停掉它，或换一个 Token。',
        token_unreadable: '无法读取配置的 Token 来源，请检查保存的 Token、环境变量或命令。',
      },
    },
    discord_network_error: {
      title: '无法连接 Discord 服务器',
      body: '机器人会持续重试，Discord 恢复可达后自动重新连接。',
    },
    discord_config_error: {
      title: 'Discord 配置异常',
      unauthorized: '你的 Discord Token 已被撤销或无效',
      token_unreadable: '无法读取 Discord Token',
      intent_missing: 'Discord 应用没有开启 Message Content Intent',
      gateway_refused: 'Discord 拒绝了机器人的会话',
      body: {
        unknown: '当前的 Token 配置无法启动 Discord。',
        unauthorized: '请到 Discord Developer Portal 里应用的 Bot 页面重置 Token，再在 Discord 页面保存新的 Token。',
        token_unreadable: '无法读取已配置的 Token 来源。请检查已保存的 Token，或它指向的环境变量、命令。',
        intent_missing:
          '请到 Discord Developer Portal 里应用的 Bot 页面，在 Privileged Gateway Intents 下打开 Message Content Intent，再回到 Discord 页面重新保存一次 Token。',
        gateway_refused:
          'Discord 因分片、API 版本或 Intent 设置关闭了会话（关闭码 4010 到 4013）。请到 Discord Developer Portal 检查这个应用，再在 Discord 页面重新保存 Token。',
      },
    },
    discord_send_max_text_length: {
      title: '发送字数上限超过了 Discord 能接受的范围',
      body: '消息字数上限设为 {{configured}}，但 Discord 最多接受 {{limit}} 个字符，更长的消息在 Discord 上会被拒绝。Telegram 仍按设置的值生效。',
    },
    api_key_invalid_permissions: {
      title: 'API 密钥权限无效',
      body: '有 API 密钥的权限无效，暂时无法使用。请到 API 密钥页为它们保存一个权限模式。',
    },
    prompt_template_unknown_variable: {
      title: '提示词模板引用了未知变量',
      body: '未知的模板变量名会渲染为空文本。未知名称写在 {{#…}} 区块中会跳过该区块内容，写在 {{^…}} 区块中则总是包含其内容。请修正这些提示词，或从编辑器菜单插入有效变量。',
    },
    config_fields_deprecated: {
      title: '配置中仍有已废弃字段',
      body: '这些字段仍会被接受但已无任何效果，请从配置文件中删除。',
      hint: '要保留原来的空文本兜底行为，请改设 agent.send_empty_text_strategy 为 "random_text"。',
    },
    mcp_required_deprecated: {
      title: '配置里仍有已废弃的 MCP 选项',
      body: 'required 字段已经不再生效：启动不再等待 MCP 服务器，所有服务器都在后台自行重试。请从以下别名中删除它。',
    },
    mcp_server_unavailable: {
      title: 'MCP 服务器不可达',
      body: '以下配置中的服务器暂时连不上，正在后台自动重试。恢复之前它们的 Tool 不会提供给模型。',
    },
    mcp_description_missing: {
      title: '渐进式 MCP 服务器缺少描述',
      body: '这些服务器只能通过 mcp 工具使用，模型要靠描述判断它们能做什么；没有描述时只能看到几个工具名。请在「MCP 服务器」页填写描述，或用工具模型起草一份。',
    },
    unknown: {
      title: '未知警告：{{code}}',
      body: '当前面板版本没有这个警告的模板，下面是原始数据。',
    },
  },
};
