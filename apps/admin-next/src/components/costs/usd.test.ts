import { describe, expect, test } from 'vitest';
import { formatUsdIn } from './usd.ts';

/** Costs-page amounts: a charge that happened never prints as zero, however small. */
describe('formatUsdIn', () => {
  test('cents from a dollar up and four decimals below', () => {
    expect(formatUsdIn(0, 'en')).toBe('$0.00');
    expect(formatUsdIn(12.3, 'en')).toBe('$12.30');
    expect(formatUsdIn(1, 'en')).toBe('$1.00');
    expect(formatUsdIn(0.0032, 'en')).toBe('$0.0032');
    expect(formatUsdIn(0.0001, 'en')).toBe('$0.0001');
  });

  test('a charge under a hundredth of a cent keeps two significant digits', () => {
    expect(formatUsdIn(0.00002, 'en')).toBe('$0.00002');
    expect(formatUsdIn(0.000024, 'en')).toBe('$0.000024');
    expect(formatUsdIn(0.0000999, 'en')).toBe('$0.0001');
    expect(formatUsdIn(3e-9, 'en')).toBe('$0.000000003');
    expect(formatUsdIn(0.00002, 'de-DE')).toBe('$0,00002');
  });

  test('no positive amount formats as zero', () => {
    for (let exponent = -12; exponent <= 3; exponent += 1) {
      for (const mantissa of [1, 2.5, 4.9, 5, 9.99]) {
        const value = mantissa * 10 ** exponent;
        expect(formatUsdIn(value, 'en'), String(value)).toMatch(/[1-9]/);
      }
    }
  });
});
