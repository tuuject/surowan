import type { BotCommandMessages } from './index.ts';

/** US English; concise enough for Telegram and Discord command descriptions. */
export const enUS: BotCommandMessages = {
  adminSuffix: ' (admin only)',
  adminByDefaultSuffix: ' (admin only by default)',
  hostTerms: {
    accountId: {
      'telegram-numeric-id': 'Telegram numeric ID',
      'discord-user-id': 'Discord user ID',
    },
    cutPoint: {
      message: 'this message',
      now: 'now',
    },
  },
  describe: {
    ask: 'Explicitly wake the bot to answer this message',
    help: 'Show the commands you can use',
    pause: 'Pause interaction in this chat',
    resume: 'Resume interaction in this chat',
    status: "Show the current model, thinking effort and today's token usage",
    model: 'View or switch the agent model',
    effort: "View or set the thinking effort for this chat's model",
    cutTopic: (cutPoint) => `Cut history up to ${cutPoint} and earlier; affects new sessions only`,
    rebuildContext: "Discard and rebuild this topic's continuous Context, keeping chat history",
    whoami: (accountId) => `Show your ${accountId}`,
    allowlist: 'Add this chat to the allowlist and apply it immediately',
    ignoreme: 'Ask the bot to ignore your messages in this Chat',
    unignoreme: 'Ask the bot to read your messages in this Chat again',
    ignorethem: "Make the bot ignore a member's messages in this Chat",
    unignorethem: "Make the bot read a member's messages in this Chat again",
  },
  helpAdminHeading: 'Admin commands:',
  ignoredHelpHint:
    'The bot is ignoring your messages in this Chat; send /unignoreme to resume normal message handling.',
  denied: 'Only administrators of this bot can use this command.',
  unavailable: 'This command is unavailable on this platform.',
  unknownSender: 'Could not identify the sender.',
  configFailed: 'The configuration could not be applied; details were written to the operator log.',
  alreadyAllowlisted: 'This chat is already on the allowlist.',
  configApplyUnavailable: 'Runtime configuration apply is unavailable.',
  invalidChatId: (id) => `Invalid Chat ID: ${id}`,
  configWrittenApplyFailed: (message) => `Wrote config.jsonc, but applying it failed: ${message}`,
  allowlistFailed: (message) => `Failed to add the chat to the allowlist: ${message}`,
  allowlistAdded: 'Added this chat to the allowlist; the configuration applied immediately.',
  restartRequired: (count) => `Other configuration changes require a restart to take effect: ${count}.`,
  ignoreUnknownSender: 'Could not identify the sender; send the command from a personal account.',
  chatNotFound: 'This Chat was not found in the configuration.',
  updateIgnoredFailed: (message) => `Failed to update the ignore list: ${message}`,
  ignoredDone:
    'The bot will now ignore your messages in this Chat; the configuration applied immediately. Send /unignoreme to resume normal message handling.',
  unignoredDone: 'The bot will read your messages in this Chat again; the configuration applied immediately.',
  memberTargetRequired: (command) =>
    `Say which member you mean: put their numeric ID or @username after /${command}, or reply with /${command} to a message they sent from a personal account.`,
  memberTargetUnknown: (username, command) =>
    `Could not find ${username}: the bot only knows members whose messages it has stored. Use their numeric ID, or reply to one of their messages with /${command}.`,
  memberTargetIsBot: 'That is the bot itself; it cannot be added to or removed from the ignore list.',
  memberIgnoredDone: (member) =>
    `The bot will now ignore messages from ${member} in this Chat; the configuration applied immediately.`,
  memberUnignoredDone: (member) =>
    `The bot will read messages from ${member} in this Chat again; the configuration applied immediately.`,
  selfIgnoreHint: 'Members can also send /ignoreme or /unignoreme to manage their own ignore status.',
  otherChangesDetailed: (paths) => `Also applied other changes from the configuration file: ${paths}`,
  otherChangesCounted: (count) => `Also applied other configuration changes from the file: ${count}.`,
  modelUnavailable: 'Runtime model switching is unavailable.',
  invalidPage: 'Invalid page number.\n',
  invalidIndex: 'Invalid index.\n',
  stoppedOldModelRuns: (count) =>
    `Stopped sessions still using the old model: ${count}. Messages they were handling will receive no reply.`,
  resetModelFailed: (message) => `Reset failed: ${message}`,
  switchModelFailed: (message) => `Switch failed: ${message}`,
  notConfigured: 'not configured',
  inheritedGlobalSuffix: ' (inherited from global)',
  modelResetDone: (target) =>
    `Cleared this chat's model override; now following global ${target}. Applied immediately.`,
  modelSwitched: (target) => `Switched this chat to: ${target}. Written to config.jsonc and applied immediately.`,
  thinkingReset: (level) => `Thinking effort was reset to the weakest level for this model: ${level}`,
  noModelConfigured: 'This chat has no model configured, so thinking effort cannot be viewed or changed.',
  modelNotRegistered: (label) => `Model ${label} is not registered, so thinking effort cannot be viewed or changed.`,
  invalidEffort: (argument) => `Invalid thinking effort: ${argument}.`,
  effortUnsupported: (label, level, supported) =>
    `${label} does not support thinking effort ${level}. Available: ${supported}`,
  effortSetFailed: (message) => `Setting failed: ${message}`,
  effortSet: (level) =>
    `Set this chat's thinking effort to: ${level}. Written to config.jsonc; takes effect on the next agent session.`,
  effortResetFailed: (message) => `Reset failed: ${message}`,
  effortResetDone: (level) =>
    `Cleared this chat's thinking-effort override; now following global ${level}. Takes effect on the next agent session.`,
  menuModelLine: (label) => `Chat model: ${label}`,
  menuEffortLine: (level, inherited) => `Thinking effort: ${level}${inherited ? ' (inherited from global)' : ''}`,
  menuAvailableLine: (supported, thinks) =>
    `Available: ${supported}${thinks ? '' : ' (this model does not support thinking)'}`,
  effortMenuHowTo: (thinks) =>
    thinks
      ? 'Use /effort <level> to set this chat’s effort, or /effort default to inherit the global value'
      : 'Use /effort default to inherit the global value',
  modelListHeading: (page, pageCount, total) => `Available models (page ${page}/${pageCount}, total: ${total}):`,
  modelListOption: (index, provider, model, name) => `${index}. ${provider} / ${model} (${name})`,
  modelListNickname: (index, nickname) => `${index}. ${nickname}`,
  modelMenuHowTo:
    'Use /model <number> to switch, /model page <n> to turn pages, /model default to clear this chat’s override',
  modelListOmitted: (count) => `…and ${count} more models omitted.`,
  statusChatTokens: (tokens) => `This chat's token usage today: ${tokens}`,
  statusGlobalTokens: (used, max, percentage) => `Global token usage today: ${used} / ${max} (${percentage})`,
  statusRead: (tokens) => `Read: ${tokens}`,
  statusWrite: (tokens) => `Write: ${tokens}`,
  statusCacheRead: (tokens) => `Cache read: ${tokens}`,
  statusCacheWrite: (tokens) => `Cache write: ${tokens}`,
  statusPaused: 'Interaction: paused',
  contextNotEstablished: 'Context: not yet established',
  contextLine: (topicId, messages, sends) =>
    `Context${topicId === null ? '' : ` #${topicId}`}: messages kept: ${messages} (replies: ${sends})`,
  contextsOmitted: (count) => `…and ${count} more topic contexts omitted.`,
  lastCleanupNotYet: 'Last cleanup: not yet run',
  lastCleanupAt: (time) => `Last cleanup: ${time}`,
  participationActive: 'Interaction: within active hours',
  participationSilent: (askSupported) =>
    `Interaction: quiet (only mentions of or replies to the bot, configured keywords${
      askSupported ? ', or /ask' : ''
    } trigger)`,
  participationAttentionUntil: (until) => `Interaction: attention window until ${until}`,
  participationAskOnly: 'Participation mode: only /ask wakes the bot',
  participationMentionOnly: 'Participation mode: only mentions of the bot wake it',
  paused: 'Paused interaction in this chat. Send /resume to resume.',
  pausedByMember: 'Paused interaction in this chat. An administrator of this bot can send /resume to resume.',
  resumed: 'Resumed interaction in this chat.',
  cutTopicDone: (cutPoint) =>
    `Cut the history up to ${cutPoint} and earlier, and cleared this topic's continuous Context.`,
  rebuildNotStored: 'This Chat is not stored yet; there is no continuous Context to rebuild.',
  rebuildNoContext: 'This topic has no continuous Context yet; nothing to rebuild.',
  rebuildDone:
    'Stopped the current Invocation and discarded the continuous Context; the next invocation will rebuild it from recent chat history.',
  unknownCommand: 'Unknown command.',
  notInServer: 'This command can only be used in a server channel.',
  channelNotEnabled: 'This channel is not enabled.',
  threadNotSupported: 'This command is not supported in threads or forum posts.',
  commandFailed: 'The command failed; please try again later.',
  commandNotRun: 'The command was not run.',
};
