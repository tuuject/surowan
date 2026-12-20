/**
 * Pages `warnings` group. English is the source catalog; `zh-CN/pages/warnings.ts`
 * mirrors it key for key.
 */
export const warnings = {
  pageDescription: 'System health warnings that need attention, and the history of event warnings.',
  standingTitle: 'Standing warnings',
  eventsTitle: 'Event warnings',
  unreadCount: '{{count, number}} unread',
  unread: 'Unread',
  standing: 'Standing',
  markRead: 'Mark read',
  markedRead: 'Warning marked read',
  clearHistory: 'Clear warning history',
  clearTitle: 'Clear all event warnings?',
  clearDescription:
    'Every event warning, read or unread, is deleted. Standing warnings remain while their conditions are true. This cannot be undone.',
  clearConfirm: 'Clear warnings',
  cleared: 'Cleared {{count, number}} warnings',
  loadFailed: 'Failed to load warnings',
  noStanding: 'No standing warnings.',
  noEvents: 'No event warnings yet.',
  missingFields: 'Missing: {{fields}}',
  invalidApiKeys: 'Invalid keys: {{keys}}',
  mcpDeprecatedAliases: 'Still set on: {{aliases}}',
  mcpUndescribedAliases: 'Servers: <aliases>{{aliases}}</aliases>',
  deprecatedConfigFields: 'Still set: {{fields}}',
  unknownTemplateVariables: 'Unknown: {{names}}',
  templateVariablesGlobal: 'Global prompt',
  templateVariablesChat: 'Chat <chat>{{chat}}</chat>',
  templateVariableDiscordHint:
    'Edit the Markdown file that instructions_file points to for this Discord channel; the Prompts page edits only the global prompt and Telegram Chats.',
  mcpNextReconnect: 'next retry <time>{{time}}</time>',
  lastFailedAt: 'Last failure: <time>{{time}}</time>',
  createdAt: 'Created <time>{{time}}</time>',
  updatedAt: 'Updated <time>{{time}}</time>',
  readAt: 'Read <time>{{time}}</time>',
  severity: {
    warning: 'Warning',
    critical: 'Critical',
  },
  actions: {
    openDeveloper: 'Open Developer',
    openModels: 'Open Models',
    openInvocations: 'Open invocations',
    openSettings: 'Open settings',
    openMcpServers: 'Open MCP servers',
    openTelegram: 'Open Telegram settings',
    openDiscord: 'Open Discord settings',
    openHarness: 'Open run settings',
    openApiKeys: 'Open API keys',
    openPrompts: 'Open Prompts',
  },
  codes: {
    developer_payload_recording: {
      title: 'Raw request payloads are being recorded',
      body: 'Developer recording is enabled, so request and response snapshots of model calls and image generations are stored in the database. Turn it off on the Developer page when you no longer need them.',
    },
    agent_model_missing: {
      title: 'No agent model is configured',
      body: 'The bot ingests messages but cannot start any invocation until the global agent provider, model and thinking level are all set.',
    },
    vision_model_missing: {
      title: 'No vision model is configured',
      body: 'Image understanding and background sticker indexing are unavailable until the vision provider and model are both set.',
    },
    invocation_failure_rate: {
      title: 'Invocation failure rate is above the threshold',
      body: '{{failed}} of the last {{total}} completed invocations failed ({{rate}}%), above the {{threshold}}% threshold.',
    },
    admin_login_failures: {
      title: 'Consecutive administrator sign-in failures',
      body: 'The panel has seen {{count}} consecutive username/password failures.',
    },
    telegram_network_error: {
      title: 'Could not connect to the Telegram server',
      body: 'The bot keeps retrying. It reconnects automatically once Telegram is reachable.',
    },
    telegram_config_error: {
      title: 'Telegram configuration error',
      unauthorized: 'Your Telegram token has been revoked or is invalid',
      conflict: 'This Telegram token is already in use by another program',
      token_unreadable: 'The Telegram token could not be read',
      body: {
        unknown: 'Telegram cannot start with the current token configuration.',
        unauthorized: 'Replace the Bot Token on the Telegram page with a valid one from @BotFather.',
        conflict: 'Another process is polling with this token. Stop it or configure a different token.',
        token_unreadable:
          'The configured token source could not be read. Check the saved token, environment variable or command it points to.',
      },
    },
    discord_network_error: {
      title: 'Could not connect to Discord',
      body: 'The bot keeps retrying. It reconnects automatically once Discord is reachable.',
    },
    discord_config_error: {
      title: 'Discord configuration error',
      unauthorized: 'Your Discord token has been revoked or is invalid',
      token_unreadable: 'The Discord token could not be read',
      intent_missing: 'Message Content Intent is off for the Discord application',
      gateway_refused: 'Discord refused the bot’s session',
      body: {
        unknown: 'Discord cannot start with the current token configuration.',
        unauthorized:
          'Reset the token on the Bot page of the application in the Discord Developer Portal, then save the new one on the Discord page.',
        token_unreadable:
          'The configured token source could not be read. Check the saved token, environment variable or command it points to.',
        intent_missing:
          'Switch on Message Content Intent under Privileged Gateway Intents on the Bot page of the application in the Discord Developer Portal, then save the token again on the Discord page.',
        gateway_refused:
          'Discord closed the session over its sharding, API version or intent settings (close code 4010 to 4013). Check the application in the Discord Developer Portal, then save the token again on the Discord page.',
      },
    },
    discord_send_max_text_length: {
      title: 'The send length limit is above what Discord accepts',
      body: 'The message length limit is {{configured}}, but Discord accepts at most {{limit}} characters, so longer messages are refused on Discord. Telegram keeps using the configured value.',
    },
    api_key_invalid_permissions: {
      title: 'API keys with invalid permissions',
      body: 'One or more API keys have invalid permissions and cannot sign in. Save a mode for each on the API keys page.',
    },
    prompt_template_unknown_variable: {
      title: 'Prompt templates reference unknown variables',
      body: 'Unknown template variable names render as empty text. In a {{#…}} section an unknown name skips the section content; in a {{^…}} section it always includes it. Fix these prompts, or insert a valid variable from the editor menu.',
    },
    config_fields_deprecated: {
      title: 'Deprecated configuration fields still set',
      body: 'These fields are still accepted but have no effect. Remove them from the configuration file.',
      hint: 'To keep the old empty-send fallback, set agent.send_empty_text_strategy to "random_text" instead.',
    },
    mcp_required_deprecated: {
      title: 'Deprecated MCP option still in the configuration',
      body: 'The required flag no longer does anything: startup never waits for an MCP server and every server retries in the background. Remove it from these aliases.',
    },
    mcp_server_unavailable: {
      title: 'MCP servers are unreachable',
      body: 'These configured servers could not be reached and are retrying in the background. Their tools stay hidden until they recover.',
    },
    mcp_description_missing: {
      title: 'Progressive MCP servers without a description',
      body: 'These servers are reachable only through the mcp tool, where the model reads their description to decide whether they can help. Without one it sees just a few tool names. Write a description, or draft one with the tool model, on the MCP servers page.',
    },
    unknown: {
      title: 'Unknown warning: {{code}}',
      body: 'This panel version has no template for the warning code; raw variables follow.',
    },
  },
};
