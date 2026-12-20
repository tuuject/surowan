/**
 * Shared copy for the Telegram and Discord connection pages. English is the
 * source catalog; the other locales mirror it key for key.
 */
export const connection = {
  save: 'Save and apply',
  saving: 'Saving…',
  discard: 'Discard changes',
  unchanged: 'No unsaved changes',
  pending_one: '{{count}} unsaved change',
  pending_other: '{{count}} unsaved changes',
  invalid: 'Fix the highlighted fields before saving.',
  conflict:
    'The configuration was changed elsewhere before saving. Choose “Discard changes” to load the latest settings, then edit again.',
  reloadFailed: 'Could not read the latest settings: {{message}}',
  recoveryNeeded:
    'The settings were written but could not be read back. Reload or discard changes to load the saved settings before saving again.',
  sections: {
    navigation: 'Form sections',
    jump: 'Jump to section',
    invalid: ', needs correction',
    changed: ', unsaved changes',
  },
  token: {
    removePlanned: 'The token will be removed when you save.',
    undoRemove: 'Undo removal',
    clearWithChanges_one:
      'The connection stops and disconnects. This cannot be undone. This also removes the token and saves the other {{count}} pending change.',
    clearWithChanges_other:
      'The connection stops and disconnects. This cannot be undone. This also removes the token and saves the other {{count}} pending changes.',
    invalid: 'The token must be a non-empty string without whitespace or control characters (at most 4096 characters).',
    nameReserved: 'Entry name __proto__, constructor or prototype is not allowed.',
    entryMissing: 'The selected keychain entry no longer exists. Choose another entry or enter a new token.',
  },
};
