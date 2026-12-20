/**
 * Pages `telegram` group. English is the source catalog;
 * `zh-CN/pages/telegram.ts` mirrors it key for key.
 */
export const telegram = {
  title: 'Telegram settings',
  description: 'Connect Surowan to Telegram.',
  connectionTitle: 'Connection',
  fieldStatus: 'Status',
  fieldSince: 'Since',
  fieldBot: 'Bot',
  noBot: 'No identity yet',
  status: {
    disabled: 'Disabled',
    connected: 'Connected',
    network_error: 'Network error',
    config_error: 'Configuration error',
  },
  reason: {
    unauthorized: 'The token was rejected.',
    conflict: 'The token is being used by another process.',
    token_unreadable: 'The token source could not be read.',
  },
  tokenTitle: 'Bot Token',
  tokenConfigured: 'A token is configured.',
  tokenMissing: 'No token is configured.',
  sectionMissing: 'No Telegram settings yet. Saving a token creates them.',
  tokenLabel: 'New Bot Token',
  clear: 'Clear token',
  clearTitle: 'Clear the Telegram Bot Token?',
  clearDescription: 'Telegram stops and disconnects. Your other Telegram settings are kept. This cannot be undone.',
  clearConfirm: 'Clear token',
  readFailed: 'Failed to read the Telegram settings',
  bucketTitle: 'Message batches',
  bucketDescription: 'Saving applies from the next batch. A batch that is already collecting keeps its timing.',
  bucketFields: {
    window: {
      label: 'Minimum wait (seconds)',
      help: 'A batch collects for at least this long.',
    },
    max: {
      label: 'Maximum wait (seconds)',
      help: 'Counted from the first message of the batch. Extensions never go past it.',
    },
    bump: {
      label: 'Extension per message (seconds)',
      help: 'Each new message keeps the batch collecting at least this long after it arrives. 0 means no extension.',
    },
  },
  bucketMaxFollowsWindow: 'Same as the minimum wait',
  bucketErrors: {
    integer: 'Enter a whole number of seconds',
    range: 'Must be at most {{max}}',
    belowWindow: 'Must be at least the minimum wait',
  },
  bucketRunning: 'Running: {{value}}',
  triggerKeywordsTitle: 'Trigger keywords',
  triggerKeywordsDescription:
    'Saving applies at once. Keywords match message text or captions, ignoring case. Chats set to Only /ask do not use keywords.',
  triggerKeywordsDescriptionDiscord:
    'Saving applies at once. Keywords match message text, ignoring case. Channels set to Only @mentions do not use keywords.',
  triggerKeywordsLabel: 'Global trigger keywords',
  triggerKeywordsHelp: 'Press Enter or Add; empty entries and case-insensitive duplicates are ignored.',
  triggerKeywordsPlaceholder: 'Enter a keyword',
  triggerKeywordsAdd: 'Add',
  triggerKeywordsEmpty: 'No global keywords configured.',
  triggerKeywordsNone: 'None',
  botMessagesTitle: 'Other bots',
  botMessagesDescription: 'Changing this stops runs in progress.',
  botMessagesLabel: {
    telegram: 'Process messages from other bots',
    discord: 'Process messages from other bots and webhooks',
  },
  botMessagesOn: 'These messages are kept, but never start a reply on their own.',
  botMessagesOff: 'These messages are ignored.',
};
