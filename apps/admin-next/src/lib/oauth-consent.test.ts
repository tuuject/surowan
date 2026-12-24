import { describe, expect, test } from 'vitest';
import { consentMode } from './oauth-consent.ts';

describe('consentMode', () => {
  test('folds the two optional extras into the four modes', () => {
    expect(consentMode(false, false)).toBe('read');
    expect(consentMode(true, false)).toBe('read_write');
    expect(consentMode(false, true)).toBe('read_paid');
    expect(consentMode(true, true)).toBe('all');
  });
});
