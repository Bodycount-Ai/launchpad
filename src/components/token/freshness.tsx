import {
  ageMinutes,
  formatAge,
  formatDuration,
  isOutdated,
  MARKET_FRESH_MINUTES,
} from "@/lib/format";

/**
 * How old the market numbers are. Age comes from the source's own snapshot time (`updatedAt`),
 * not from when we fetched. Older than the source's 20 minute window, or an unknown age, is
 * flagged. `stale` means our cache served old data because the source was failing.
 */
export function Freshness({
  updatedAt,
  stale = false,
  staleCause,
  nowMs,
}: {
  updatedAt: string | null;
  stale?: boolean;
  /** Why old data was served: our own request limit, or the source failing (the default). */
  staleCause?: "local_budget" | "upstream";
  nowMs: number;
}) {
  const outdated = isOutdated(updatedAt, nowMs);
  return (
    <span className={outdated ? "text-amber-400" : "text-zinc-400"}>
      Updated {formatAge(updatedAt, nowMs)}
      {outdated ? " · may be outdated" : ""}
      {stale
        ? staleCause === "local_budget"
          ? " · served from cache because Bodycount is limiting its requests"
          : " · served from cache during a source outage"
        : ""}
    </span>
  );
}

/**
 * One line above a token list instead of a label on every row: the range of ages of the market
 * numbers, plus a legend for the amber "old" beside a price. Rows with no market data are not
 * counted. (The list's "Age" column is time since launch, not the age of these numbers.)
 */
export function MarketDataSummary({
  updatedAts,
  nowMs,
}: {
  /** One entry per row that has market data; null = the source gave no snapshot time. */
  updatedAts: (string | null)[];
  nowMs: number;
}) {
  const ages = updatedAts
    .map((iso) => ageMinutes(iso, nowMs))
    .filter((m): m is number => m !== null);
  const unknown = updatedAts.length - ages.length;
  let text: string;
  if (updatedAts.length === 0) {
    text = "No market data for these tokens.";
  } else if (ages.length === 0) {
    text = "Market data age unknown.";
  } else {
    const lo = formatDuration(Math.min(...ages));
    const hi = formatDuration(Math.max(...ages));
    text =
      lo === hi
        ? `Market data updated ${lo} ago.`
        : `Market data updated between ${lo} and ${hi} ago.`;
    if (unknown > 0) text += ` ${unknown} with unknown age.`;
  }
  return (
    <p className="text-xs text-zinc-400">
      {text} <span className="text-amber-400">&ldquo;old&rdquo;</span> next to a price means older
      than {MARKET_FRESH_MINUTES} minutes (or of unknown age) and may be outdated.
    </p>
  );
}
