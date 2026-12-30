import type { Holder } from "@/server/providers/types";

/**
 * Concentration figures Bodycount CALCULATES from the holder rows the source listed (its largest
 * wallets, at most 50). They are arithmetic on that list, not source data. Unavailable (null)
 * unless the list has at least `n` qualifying rows: a share of "the top 10" over fewer wallets
 * would be a different, misleading number.
 *
 * `excludeLabelled` leaves out every wallet the source gives a label (Pool, Vault, Burn, Locker,
 * Creator, ...), which is how the source's own top-10 figure behaved on 6 of 14 live tokens we checked
 * (not documented, and not the case for the rest: see docs/ARCHITECTURE.md).
 */
export function listedShare(
  holders: readonly Holder[],
  n: number,
  { excludeLabelled }: { excludeLabelled: boolean },
): number | null {
  const rows = excludeLabelled ? holders.filter((h) => h.label === null) : holders;
  if (rows.length < n) return null;
  const sum = rows.slice(0, n).reduce((total, h) => total + h.percent, 0);
  return Number.isFinite(sum) ? Math.min(100, sum) : null;
}
