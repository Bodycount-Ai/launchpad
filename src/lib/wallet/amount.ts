/**
 * Format a token amount from its smallest unit, with BigInt arithmetic only (never floating
 * point, so large balances keep every digit). The fraction is truncated, not rounded, so a shown
 * figure is never more than the wallet holds. A non-zero amount that would show as zero is shown
 * as "< 0.000001" rather than "0": only a real zero reads "0".
 */
export function formatUnits(value: bigint, decimals: number, maxFraction = 6): string {
  if (value < BigInt(0) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new RangeError("invalid amount");
  }
  const base = BigInt(10) ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, "0");
  const shown = fraction.slice(0, maxFraction).replace(/0+$/, "");
  if (whole === BigInt(0) && shown === "" && value > BigInt(0)) {
    return `< 0.${"0".repeat(Math.max(0, Math.min(maxFraction, decimals) - 1))}1`;
  }
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return shown ? `${grouped}.${shown}` : grouped;
}

/**
 * Every digit of an amount, with no grouping and no truncation ("1234.5"), for putting a read
 * amount back into an input field. Callers check that parsing it gives the same value back.
 */
export function formatUnitsExact(value: bigint, decimals: number): string {
  if (value < BigInt(0) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new RangeError("invalid amount");
  }
  const base = BigInt(10) ** BigInt(decimals);
  const whole = (value / base).toString();
  const fraction = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
