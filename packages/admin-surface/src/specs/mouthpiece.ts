import type { EndpointSpec } from '../types.ts';

/**
 * Mouthpiece page: one billed call that words the operator's intent in the
 * bot's persona voice. The intent and the reference go to the model provider;
 * the route writes no business data and publishes nothing to any chat: the
 * draft comes back for the operator to publish by hand.
 */
export const MOUTHPIECE_SPECS: readonly EndpointSpec[] = [
  {
    command: 'mouthpiece draft',
    method: 'POST',
    path: 'mouthpiece/drafts',
    body: true,
    access: 'paid',
    confirm: 'paid',
    summary:
      "Draft a message in the bot's persona voice from an intent and optional reference (billed; the draft is only returned, never published)",
  },
];
