import type { admins as adminsEn } from '../../en/pages/admins.ts';

/** Mirrors `en/pages/admins.ts` key for key; the annotation fails the build on drift. */
export const admins: typeof adminsEn = {
  adminAdded: '机器人管理员已添加',
  adminRemoved: '机器人管理员已移除',
  colActions: '操作',
  hostSwitch: '平台',
  telegram: {
    invalidUserId: '请输入 1–15 位数字的 Telegram 用户 ID。',
    addDescription: '输入要管理机器人的账号的 Telegram 用户 ID。',
    userIdPlaceholder: '例如 123456789',
  },
  discord: {
    invalidUserId: '请输入 17–19 位数字的 Discord 用户 ID。',
    addDescription: '输入要管理机器人的账号的 Discord 用户 ID。',
    userIdPlaceholder: '例如 123456789012345678',
  },
  addAdmin: '添加机器人管理员',
  loadingAdmins: '正在加载机器人管理员…',
  emptyAdmins: '还没有机器人管理员。',
  addTitle: '添加机器人管理员',
  adding: '添加中…',
  add: '添加',
  remove: '移除',
  removeTitle: '移除管理员 {{id}}？',
  removeDescription: '该用户将无法再使用机器人命令，立即生效。',
  removeConfirm: '移除管理员',
};
