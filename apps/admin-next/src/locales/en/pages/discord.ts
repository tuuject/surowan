/**
 * Pages `discord` group. English is the source catalog;
 * `zh-CN/pages/discord.ts` mirrors it key for key.
 */
export const discord = {
  title: 'Discord settings',
  description: 'Connect Surowan to Discord.',
  connectionTitle: 'Connection',
  fieldStatus: 'Status',
  fieldSince: 'Since',
  fieldBot: 'Bot',
  reason: {
    unauthorized: 'Discord rejected the token.',
    token_unreadable: 'The token source could not be read.',
    intent_missing: 'Message Content Intent is off.',
    gateway_refused: 'Discord refused the connection.',
  },
  guide: {
    disabled: 'No token is set, so Discord is off. Save a bot token to connect.',
    networkErrorTitle: 'Cannot reach Discord',
    networkError: 'The bot keeps retrying and reconnects on its own once Discord is reachable.',
    unauthorizedTitle: 'Discord rejected the token',
    unauthorized:
      'The token was revoked or is wrong. Reset it on the Bot page of your application in the Discord Developer Portal, then save the new token below.',
    token_unreadableTitle: 'The token could not be read',
    token_unreadable:
      'The saved token, environment variable or command it points to could not be read. Save the token again below.',
    intent_missingTitle: 'Message Content Intent is off',
    intent_missing:
      'Without it Discord withholds message text. In the Discord Developer Portal, open your application, go to Bot, switch on Message Content Intent under Privileged Gateway Intents and save. Then save the token below again (picking the entry already in use is enough) to reconnect.',
    gateway_refusedTitle: 'Discord refused the connection',
    gateway_refused:
      'Discord closed the session over its sharding, API version or intent settings, and retrying will not change that. Check the application in the Discord Developer Portal, then save the token below again (picking the entry already in use is enough) to reconnect.',
  },
  tokenTitle: 'Bot token',
  tokenConfigured: 'A token is configured.',
  tokenMissing: 'No token is configured.',
  sectionMissing: 'No Discord settings yet. Saving a token creates them.',
  tokenLabel: 'New bot token',
  save: 'Save token',
  saving: 'Saving…',
  saved: 'Discord token saved',
  clear: 'Clear token',
  clearTitle: 'Clear the Discord bot token?',
  clearDescription: 'Discord stops and disconnects. Your other Discord settings are kept. This cannot be undone.',
  clearConfirm: 'Clear token',
  cleared: 'Discord token cleared',
  readFailed: 'Failed to read the Discord settings',
  manageChats: 'Manage Discord channels',
};
