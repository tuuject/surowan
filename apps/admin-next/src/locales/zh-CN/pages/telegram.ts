import type { telegram as telegramEn } from '../../en/pages/telegram.ts';

export const telegram: typeof telegramEn = {
  title: 'Telegram 设置',
  description: '把塑料碗接到 Telegram。',
  connectionTitle: '连接',
  fieldStatus: '状态',
  fieldSince: '自',
  fieldBot: '机器人',
  noBot: '尚未取得身份',
  status: {
    disabled: '停用',
    connected: '正常',
    network_error: '网络异常',
    config_error: '配置异常',
  },
  reason: {
    unauthorized: 'Token 被拒绝。',
    conflict: '这个 Token 正被其他进程使用。',
    token_unreadable: '无法读取 Token 来源。',
  },
  tokenTitle: '机器人 Token',
  tokenConfigured: '已配置 Token。',
  tokenMissing: '未配置 Token。',
  sectionMissing: '还没有 Telegram 设置，保存 Token 后会自动创建。',
  tokenLabel: '新的机器人 Token',
  clear: '清空 Token',
  clearTitle: '清空 Telegram 机器人 Token？',
  clearDescription: 'Telegram 会停止并断开连接，其他 Telegram 设置保留。此操作无法撤销。',
  clearConfirm: '清空 Token',
  readFailed: '读取 Telegram 设置失败',
  bucketTitle: '消息批次',
  bucketDescription: '保存后从下一个批次开始生效，正在收集的批次保持原来的时间。',
  bucketFields: {
    window: {
      label: '最短等待（秒）',
      help: '一个批次至少收集这么久。',
    },
    max: {
      label: '最长等待（秒）',
      help: '从批次的第一条消息算起，延长不会超过这个时间。',
    },
    bump: {
      label: '每条消息延长（秒）',
      help: '每条新消息让批次在它到达后至少再收集这么久。填 0 表示不延长。',
    },
  },
  bucketMaxFollowsWindow: '与最短等待相同',
  bucketErrors: {
    integer: '请输入整数秒数',
    range: '不能大于 {{max}}',
    belowWindow: '不能小于最短等待',
  },
  bucketRunning: '运行中：{{value}}',
  triggerKeywordsTitle: '触发关键词',
  triggerKeywordsDescription:
    '保存后立即生效；关键词匹配消息正文或 caption，不区分大小写。设为仅 /ask 唤起的群不使用关键词。',
  triggerKeywordsDescriptionDiscord:
    '保存后立即生效；关键词匹配消息正文，不区分大小写。设为仅 @机器人 唤起的频道不使用关键词。',
  triggerKeywordsLabel: '全局触发关键词',
  triggerKeywordsHelp: '按回车或点「添加」；空内容和不区分大小写的重复关键词会被忽略。',
  triggerKeywordsPlaceholder: '输入关键词',
  triggerKeywordsAdd: '添加',
  triggerKeywordsEmpty: '尚未添加全局关键词。',
  triggerKeywordsNone: '无',
  botMessagesTitle: '其他机器人',
  botMessagesDescription: '修改后会中止正在进行的运行。',
  botMessagesLabel: {
    telegram: '处理其他机器人的消息',
    discord: '处理其他机器人和 Webhook 的消息',
  },
  botMessagesOn: '这些消息会被保存，但不会单独唤起回复。',
  botMessagesOff: '这些消息会被忽略。',
};
