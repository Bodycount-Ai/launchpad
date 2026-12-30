import Link from "next/link";
import {
  CANDLE_RESOLUTIONS,
  type CandleResolution,
  type CandleSeries,
} from "@/server/providers/types";
import { CHART_CANDLES, TIMEFRAME_LABELS, buildChart } from "@/lib/chart";
import { UNAVAILABLE, formatAge, formatCount, formatPrice } from "@/lib/format";
import { chartHref } from "@/server/pages/token-query";
import { CandleChart } from "./candle-chart";
import { Freshness } from "./freshness";
import { Unavailable } from "./unavailable";

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="text-sm font-semibold text-zinc-100 tabular-nums">
        {value === UNAVAILABLE ? <Unavailable /> : value}
      </dd>
    </div>
  );
}

/** Where a timeframe link goes. The token page's own chart tab unless a page passes its own. */
export type TimeframeHref = (tf: CandleResolution) => string;

/** Timeframe links (plain links, no script): the current one is marked. */
export function TimeframeNav({
  address,
  current,
  hrefFor,
}: {
  address: string;
  current: CandleResolution;
  hrefFor?: TimeframeHref;
}) {
  return (
    <nav
      aria-label="Chart timeframe"
      className="border-ink-700 bg-ink-950 inline-flex flex-wrap gap-1 rounded-xl border p-1"
    >
      {CANDLE_RESOLUTIONS.map((tf) => (
        <Link
          key={tf}
          href={hrefFor ? hrefFor(tf) : chartHref(address, tf)}
          prefetch={false}
          aria-current={tf === current ? "true" : undefined}
          className={
            tf === current
              ? "text-ink-950 rounded-lg bg-zinc-50 px-3 py-1 text-xs font-bold"
              : "hover:bg-ink-800 rounded-lg px-3 py-1 text-xs font-semibold text-zinc-400 hover:text-zinc-100"
          }
        >
          {TIMEFRAME_LABELS[tf]}
        </Link>
      ))}
    </nav>
  );
}

function iso(seconds: number): string | null {
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * The chart tab for a token whose candles loaded: timeframe links, summary figures, the chart and
 * the caveats. Empty and undrawable series are explicit states, never a blank chart.
 */
export function ChartView({
  series,
  address,
  resolution,
  fetchedAt,
  stale,
  staleCause,
  nowMs,
  hrefFor,
}: {
  series: CandleSeries;
  address: string;
  resolution: CandleResolution;
  fetchedAt: number;
  stale: boolean;
  staleCause?: "local_budget" | "upstream";
  nowMs: number;
  hrefFor?: TimeframeHref;
}) {
  const fetchedIso = new Date(fetchedAt).toISOString();
  const age = (
    <p className="text-xs">
      <span className="text-zinc-400">Chart data fetched {formatAge(fetchedIso, nowMs)}.</span>{" "}
      {stale ? (
        <Freshness updatedAt={fetchedIso} stale staleCause={staleCause} nowMs={nowMs} />
      ) : null}
    </p>
  );
  const { candles } = series;
  const geometry = buildChart(candles, resolution);
  const last = candles[candles.length - 1];
  const lastIso = last ? iso(last.time) : null;

  let body;
  if (candles.length === 0) {
    body = (
      <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
        The data source has no candles for this token at this timeframe. That means no trades were
        recorded in the period, not that the price is zero. Try a longer timeframe.
      </p>
    );
  } else if (!geometry) {
    body = (
      <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
        The candle data could not be drawn safely, so nothing is shown rather than a wrong chart.
      </p>
    );
  } else {
    const high = Math.max(...candles.map((c) => c.high));
    const low = Math.min(...candles.map((c) => c.low));
    body = (
      <>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Cell label="Latest close" value={formatPrice(last.close)} />
          <Cell label="High in window" value={formatPrice(high)} />
          <Cell label="Low in window" value={formatPrice(low)} />
          <Cell label="Candles shown" value={formatCount(candles.length)} />
        </dl>
        <CandleChart candles={candles} resolution={resolution} />
        <p className="text-xs text-zinc-400">
          Top: price (USD). Bottom: volume. Latest candle opened{" "}
          {lastIso ? (
            <time dateTime={lastIso}>{lastIso.slice(0, 16).replace("T", " ")} UTC</time>
          ) : (
            "at an unknown time"
          )}
          {lastIso ? ` (${formatAge(lastIso, nowMs)})` : ""} and may still be forming.
        </p>
      </>
    );
  }

  return (
    <div className="space-y-4">
      <TimeframeNav address={address} current={resolution} hrefFor={hrefFor} />
      {body}
      <p className="text-muted text-xs">
        Newest {CHART_CANDLES} candles
        {series.noMore ? " (the source reports no earlier data)" : ""}; periods without trades are
        left empty
        {geometry?.compressed ? " and long quiet stretches are not drawn to scale" : ""}. Hollow
        candles closed above their open, solid ones below. No zoom or history. Volume is the
        source&apos;s own figure; it does not document the unit, so it is not labelled as USD or
        tokens. Prices are the source&apos;s, not checked by Bodycount. Information, not a trading
        signal.
      </p>
      {age}
    </div>
  );
}
