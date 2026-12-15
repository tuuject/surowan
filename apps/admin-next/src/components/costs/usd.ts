/**
 * A sum of USD charges in the given locale. Cents once it reaches a dollar;
 * below that four decimals, because a quiet day costs fractions of a cent and
 * `$0.00` would read as "nothing was spent". Under a hundredth of a cent (an
 * entry-gate decision costs about $0.00002) it keeps two significant digits
 * instead, so an amount that was charged never reads as zero.
 */
export function formatUsdIn(value: number, locale: string): string {
  const size = Math.abs(value);
  let digits: Intl.NumberFormatOptions = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  if (size > 0 && size < 0.0001) {
    digits = { maximumSignificantDigits: 2 };
  } else if (size > 0 && size < 1) {
    digits = { minimumFractionDigits: 4, maximumFractionDigits: 4 };
  }
  return `$${value.toLocaleString(locale, digits)}`;
}
