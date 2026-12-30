/** Thresholds a person can pick for the top-10 warning, in percent of supply. */
export const CONCENTRATION_THRESHOLDS = [10, 20, 30, 40, 50] as const;
export type ConcentrationThreshold = (typeof CONCENTRATION_THRESHOLDS)[number];
export const DEFAULT_CONCENTRATION_THRESHOLD: ConcentrationThreshold = 30;

export function parseThreshold(value: string | null): ConcentrationThreshold {
  const n = Number(value);
  return (CONCENTRATION_THRESHOLDS as readonly number[]).includes(n)
    ? (n as ConcentrationThreshold)
    : DEFAULT_CONCENTRATION_THRESHOLD;
}

/**
 * The listed wallets the source labels as the creator (its own label, matched loosely as "creator"
 * or "dev"). Only the source's label decides this: Bodycount does not guess who the creator is.
 */
export function creatorHoldings(
  holders: readonly { address: string; percent: number; label: string | null }[],
): { address: string; percent: number }[] {
  return holders
    .filter((h) => h.label !== null && /\b(creator|dev|deployer)\b/i.test(h.label))
    .map((h) => ({ address: h.address, percent: h.percent }));
}
