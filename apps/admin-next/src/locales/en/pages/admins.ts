/**
 * Pages `admins` group. English is the source catalog; `zh-CN/pages/admins.ts`
 * mirrors it key for key.
 */
export const admins = {
  adminAdded: 'Bot admin added',
  adminRemoved: 'Bot admin removed',
  colActions: 'Actions',
  hostSwitch: 'Platform',
  /** What differs between the hosts: how a user ID looks and where it comes from. */
  telegram: {
    invalidUserId: 'Enter a Telegram user ID of 1–15 digits.',
    addDescription: 'Enter the numeric Telegram user ID of the account that should control the bot.',
    userIdPlaceholder: 'e.g. 123456789',
  },
  discord: {
    invalidUserId: 'Enter a Discord user ID of 17–19 digits.',
    addDescription: 'Enter the Discord user ID of the account that should control the bot.',
    userIdPlaceholder: 'e.g. 123456789012345678',
  },
  addAdmin: 'Add bot admin',
  loadingAdmins: 'Loading bot admins…',
  emptyAdmins: 'No bot admins configured.',
  addTitle: 'Add bot admin',
  adding: 'Adding…',
  add: 'Add',
  remove: 'Remove',
  removeTitle: 'Remove admin {{id}}?',
  removeDescription: 'They can no longer run bot commands. This applies immediately.',
  removeConfirm: 'Remove admin',
};
