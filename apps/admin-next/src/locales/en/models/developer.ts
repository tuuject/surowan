export const developer = {
  debugTitle: 'Debug payloads',
  debugDescription: 'Enable only when investigating model calls or image generations.',
  recordLabel: 'Record raw request payloads for debugging',
  recordDescription:
    'Saves the raw requests and responses of model calls and image generations, for troubleshooting on the invocation and generation pages and for replaying invocations. Can use a lot of database space.',
  recordHint:
    'Off by default. Changes apply to new model calls and image generations; turning it off does not clear existing payloads.',
  thinkingLabel: 'Record model thinking',
  thinkingDescription:
    'Saves the model thinking separately, so it can be expanded in the transcript and the timeline. Uses more database space.',
  thinkingHint: 'Off by default. Applies to model replies from now on.',
  agentationTitle: 'UI review',
  agentationDescription: 'Mark up panel elements and copy the notes for a coding agent.',
  agentationLabel: 'Show the Agentation toolbar',
  agentationHint:
    'Off by default. Only signed-in administrators see it. Notes stay in this browser until you copy them.',
  stateMismatch:
    'The file setting differs from the running state ({{status}}). Apply the configuration file on the Settings page.',
  historyTitle: 'Payload history',
  historyDescription:
    'Clear saved model and image generation requests and responses. Other audit records are kept; affected invocations can no longer be replayed.',
  clearButton: 'Clear payloads',
  cleared: 'Cleared debug payloads for {{count}} model calls.',
  clearedImages: 'Also cleared debug payloads for {{count}} image generation attempts.',
  confirmTitle: 'Clear previously recorded raw request payloads?',
  confirmDescription:
    'This cannot be undone. Model and image generation requests and responses are cleared and other audit records are kept; affected invocations can no longer be replayed.',
  confirmClear: 'Confirm clear',
  modelsDevTitle: 'Model details source',
  modelsDevDescription:
    'Where context length, max output, accepted input and prices are looked up when models are added on the Providers page.',
  modelsDevLabel: 'Catalog address',
  modelsDevHint: 'Leave empty to use {{url}}. A mirror must serve the same format. Applies to the next lookup.',
  modelsDevReset: 'Use the default',
  modelsDevMismatch:
    'The file setting differs from the running state, which still looks up {{url}}. Apply the configuration file on the Settings page.',
};
