import type { discord as discordEn } from '../../en/pages/discord.ts';

export const discord: typeof discordEn = {
  title: 'Discord 设置',
  description: '把塑料碗接到 Discord。',
  connectionTitle: '连接',
  fieldStatus: '状态',
  fieldSince: '自',
  fieldBot: '机器人',
  reason: {
    unauthorized: 'Discord 拒绝了这个 Token。',
    token_unreadable: '无法读取 Token 来源。',
    intent_missing: '没有开启 Message Content Intent。',
    gateway_refused: 'Discord 拒绝了这次连接。',
  },
  guide: {
    disabled: '还没有设置 Token，Discord 处于停用状态。保存机器人 Token 后即可连接。',
    networkErrorTitle: '连不上 Discord',
    networkError: '机器人会一直重试，Discord 恢复可达后自动重新连接。',
    unauthorizedTitle: 'Discord 拒绝了这个 Token',
    unauthorized:
      'Token 已被撤销或填错了。请到 Discord Developer Portal 里应用的 Bot 页面重置 Token，再把新 Token 保存在下方。',
    token_unreadableTitle: '无法读取 Token',
    token_unreadable: '已保存的 Token、它指向的环境变量或命令读取失败。请在下方重新保存 Token。',
    intent_missingTitle: '没有开启 Message Content Intent',
    intent_missing:
      '没有它，Discord 不会把消息文字发给机器人。请打开 Discord Developer Portal，进入你的应用，在 Bot 页面的 Privileged Gateway Intents 里打开 Message Content Intent 并保存，再在下方重新保存一次 Token（选用正在使用的条目即可）以重新连接。',
    gateway_refusedTitle: 'Discord 拒绝了这次连接',
    gateway_refused:
      'Discord 因分片、API 版本或 Intent 设置关闭了会话，重试也不会改变结果。请到 Discord Developer Portal 检查这个应用，再在下方重新保存一次 Token（选用正在使用的条目即可）以重新连接。',
  },
  tokenTitle: '机器人 Token',
  tokenConfigured: '已配置 Token。',
  tokenMissing: '未配置 Token。',
  sectionMissing: '还没有 Discord 设置，保存 Token 后会自动创建。',
  tokenLabel: '新的机器人 Token',
  save: '保存 Token',
  saving: '保存中…',
  saved: 'Discord Token 已保存',
  clear: '清空 Token',
  clearTitle: '清空 Discord 机器人 Token？',
  clearDescription: 'Discord 会停止并断开连接，其他 Discord 设置保留。此操作无法撤销。',
  clearConfirm: '清空 Token',
  cleared: 'Discord Token 已清空',
  readFailed: '读取 Discord 设置失败',
  manageChats: '管理 Discord 频道',
};
