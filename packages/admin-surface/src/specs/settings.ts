import type { EndpointSpec } from '../types.ts';

/**
 * Telegram settings page. The token is write-only: the response only reports
 * whether one is configured. The bucket timing is hot-applied, and a batch
 * already collecting keeps the timing it opened with. Changing whether other
 * bots' messages are processed is hot-applied and stops running Telegram
 * invocations.
 */
export const TELEGRAM_SPECS: readonly EndpointSpec[] = [
  {
    command: 'telegram show',
    method: 'GET',
    path: 'telegram',
    summary:
      'Show the live connection status, whether a token is configured, and the saved and running bucket timing, bot-message and trigger-keyword settings',
  },
  {
    command: 'telegram update',
    method: 'PATCH',
    path: 'telegram',
    body: true,
    revision: 'config',
    nullClearedBy: { token: 'telegram token clear' },
    summary:
      'Save any combination of token, bucket timing, bot-message and trigger-keyword settings, then attempt to hot-apply them; applying a change to process_bot_messages stops running Telegram invocations',
  },
  {
    command: 'telegram bucket-timing',
    method: 'PUT',
    path: 'telegram/bucket-timing',
    body: true,
    revision: 'config',
    summary:
      'Save and hot-apply bucket_window_seconds, bucket_max_seconds and bucket_bump_seconds; null removes an optional field',
  },
  {
    command: 'telegram bot-messages',
    method: 'PUT',
    path: 'telegram/bot-messages',
    body: true,
    revision: 'config',
    summary:
      "Save and hot-apply process_bot_messages (whether other bots' messages are processed); a change stops running Telegram invocations",
  },
  {
    command: 'telegram trigger-keywords',
    method: 'PUT',
    path: 'telegram/trigger-keywords',
    body: true,
    revision: 'config',
    summary:
      'Save and hot-apply the global telegram.participation.trigger_keywords; body is { "trigger_keywords": [...] } or { "trigger_keywords": null } to remove it',
  },
  {
    command: 'telegram token',
    method: 'PUT',
    path: 'telegram',
    body: true,
    revision: 'config',
    nullClearedBy: { token: 'telegram token clear' },
    summary: 'Save a new Bot Token into the keychain',
  },
  {
    command: 'telegram token clear',
    method: 'PUT',
    path: 'telegram',
    fixedBody: { token: null },
    revision: 'config',
    confirm: 'destructive',
    summary:
      'Delete the Bot Token from the configuration; its keychain entry is kept until the Keychain page removes it',
  },
];

/**
 * Discord settings page: the same shape as Telegram's, without a reconnect (the
 * token is hot, so saving it connects at once). The token is write-only: the
 * response only reports whether one is configured. The bucket timing is
 * hot-applied, and a batch already collecting keeps the timing it opened with.
 * Changing whether other bots' and webhooks' messages are processed is
 * hot-applied and stops running Discord invocations.
 */
export const DISCORD_SPECS: readonly EndpointSpec[] = [
  {
    command: 'discord show',
    method: 'GET',
    path: 'discord',
    summary:
      'Show the live Discord connection status, whether a token is configured, and the saved and running bucket timing, bot-message and trigger-keyword settings',
  },
  {
    command: 'discord update',
    method: 'PATCH',
    path: 'discord',
    body: true,
    revision: 'config',
    nullClearedBy: { token: 'discord token clear' },
    summary:
      'Save any combination of Discord token, bucket timing, bot-message and trigger-keyword settings, then attempt to hot-apply them; applying a change to process_bot_messages stops running Discord invocations',
  },
  {
    command: 'discord bucket-timing',
    method: 'PUT',
    path: 'discord/bucket-timing',
    body: true,
    revision: 'config',
    summary:
      'Save and hot-apply the Discord bucket_window_seconds, bucket_max_seconds and bucket_bump_seconds; null removes an optional field',
  },
  {
    command: 'discord bot-messages',
    method: 'PUT',
    path: 'discord/bot-messages',
    body: true,
    revision: 'config',
    summary:
      "Save and hot-apply the Discord process_bot_messages (whether other bots' and webhooks' messages are processed); a change stops running Discord invocations",
  },
  {
    command: 'discord trigger-keywords',
    method: 'PUT',
    path: 'discord/trigger-keywords',
    body: true,
    revision: 'config',
    summary:
      'Save and hot-apply the global discord.participation.trigger_keywords; body is { "trigger_keywords": [...] } or { "trigger_keywords": null } to remove it',
  },
  {
    command: 'discord token',
    method: 'PUT',
    path: 'discord',
    body: true,
    revision: 'config',
    nullClearedBy: { token: 'discord token clear' },
    summary: 'Save a new Discord Bot Token into the keychain and connect with it',
  },
  {
    command: 'discord token clear',
    method: 'PUT',
    path: 'discord',
    fixedBody: { token: null },
    revision: 'config',
    confirm: 'destructive',
    summary:
      'Delete the Discord Bot Token (the connection stops); its keychain entry is kept until the Keychain page removes it',
  },
];

/**
 * Telegram → Sticker sets: the `telegram.sticker_sets` list, hot-applied. A
 * set's Telegram name is fixed once added; only its alias and note change.
 * Adding or removing a set stops running Telegram invocations.
 */
export const STICKER_SET_SPECS: readonly EndpointSpec[] = [
  {
    command: 'sticker-set list',
    method: 'GET',
    path: 'sticker-sets',
    summary: 'List sticker sets with their notes and index progress',
  },
  {
    command: 'sticker-set add',
    method: 'POST',
    path: 'sticker-sets',
    body: true,
    revision: 'config',
    summary: 'Add a Telegram sticker set by name or link, with an alias and an optional note',
  },
  {
    command: 'sticker-set update',
    method: 'PUT',
    path: 'sticker-sets/:alias',
    positional: [{ name: 'alias', kind: 'text' }],
    body: true,
    revision: 'config',
    summary: 'Rename a sticker set alias or edit its note; the Telegram set stays the same',
  },
  {
    command: 'sticker-set remove',
    method: 'DELETE',
    path: 'sticker-sets/:alias',
    positional: [{ name: 'alias', kind: 'text' }],
    revision: 'config',
    confirm: 'destructive',
    summary: 'Remove a sticker set; its index is kept for a later re-add',
  },
];

/** Warnings page: standing warnings are derived, event warnings are stored. */
export const WARNING_SPECS: readonly EndpointSpec[] = [
  {
    command: 'warning list',
    method: 'GET',
    path: 'warnings',
    params: ['limit', 'offset', 'as-of=as_of', 'unread'],
    summary: 'List standing and event warnings with the unread count',
  },
  {
    command: 'warning read',
    method: 'POST',
    path: 'warnings/:id/read',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'Mark one event warning as read',
  },
  {
    command: 'warning clear',
    method: 'DELETE',
    path: 'warnings',
    confirm: 'destructive',
    summary: 'Delete every stored event warning',
  },
];

/**
 * Manage → Bot admins: one host's whitelist, `telegram.admins` unless `host`
 * names Discord's `discord.admins`. A Discord user ID is a string in the body.
 */
export const ADMIN_SPECS: readonly EndpointSpec[] = [
  {
    command: 'bot-admin list',
    method: 'GET',
    path: 'admins',
    params: ['host'],
    summary: 'List the users of one host (Telegram unless host is given) allowed to run Bot admin commands',
  },
  {
    command: 'bot-admin add',
    method: 'POST',
    path: 'admins',
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Add a user to the Bot admin whitelist of host (Telegram unless given): { telegram_user_id } is a number, { discord_user_id } a string',
  },
  {
    command: 'bot-admin remove',
    method: 'DELETE',
    path: 'admins/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    revision: 'config',
    confirm: 'destructive',
    summary: 'Remove a user from the Bot admin whitelist of host (Telegram unless given)',
  },
];
