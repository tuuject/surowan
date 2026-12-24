import type { ApiKeyMode } from '@/lib/api/admin.ts';

/**
 * Read is always granted on the consent screen; write and paid are two
 * independent extras. The server still takes one of four modes, so the two
 * checkboxes fold into the mode it expects.
 */
export function consentMode(write: boolean, paid: boolean): ApiKeyMode {
  if (write && paid) {
    return 'all';
  }
  if (write) {
    return 'read_write';
  }
  if (paid) {
    return 'read_paid';
  }
  return 'read';
}
