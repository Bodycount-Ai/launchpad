import { formatAge, formatAgeShort, isOutdated } from "@/lib/format";
import type { TokenMarket } from "@/server/providers/types";
import { Unavailable } from "./unavailable";

/**
 * Compact age of a token's market numbers (for example "55m"). Amber when older than the source's
 * 20 minute window or of unknown age; the legend is shown once above the list (MarketDataSummary).
 */
export function AgeCell({ market, nowMs }: { market: TokenMarket | null; nowMs: number }) {
  if (!market) return <Unavailable title="No recent market data from the source" />;
  const outdated = isOutdated(market.updatedAt, nowMs);
  return (
    <span
      className={outdated ? "text-amber-400" : "text-zinc-400"}
      title={`Updated ${formatAge(market.updatedAt, nowMs)}${outdated ? " · may be outdated" : ""}`}
    >
      {formatAgeShort(market.updatedAt, nowMs)}
      {outdated ? <span className="ml-1 text-xs">· old</span> : null}
    </span>
  );
}

/**
 * How long ago the token launched (for example "3d"), from the source's reported deployment time.
 * This is the list's "Age" column. Unavailable when the source gives no launch time; never guessed.
 */
export function LaunchAgeCell({ deployedAt, nowMs }: { deployedAt: string | null; nowMs: number }) {
  if (!deployedAt || formatAgeShort(deployedAt, nowMs) === "?") {
    return <Unavailable title="The source gives no launch time" />;
  }
  return (
    <span className="text-zinc-400" title={`Launched ${formatAge(deployedAt, nowMs)}`}>
      {formatAgeShort(deployedAt, nowMs)}
    </span>
  );
}

/**
 * A small amber "old" beside a price whose market numbers are older than the source's 20 minute
 * window or of unknown age. Nothing when the numbers are fresh or there are none.
 */
export function MarketOldMark({ market, nowMs }: { market: TokenMarket | null; nowMs: number }) {
  if (!market || !isOutdated(market.updatedAt, nowMs)) return null;
  return (
    <span
      className="ml-1 text-xs font-normal text-amber-400"
      title={`Market data updated ${formatAge(market.updatedAt, nowMs)} · may be outdated`}
    >
      · old
    </span>
  );
}
