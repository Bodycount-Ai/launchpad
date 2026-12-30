import { UNAVAILABLE, formatCount, formatMultiple, formatPercent, formatShare } from "@/lib/format";
import { marketRatios } from "@/lib/analysis";
import type { TokenMarket } from "@/server/providers/types";
import { Unavailable } from "./unavailable";

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-ink-800 bg-ink-900/60 rounded-xl border p-3">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-1 text-base text-zinc-100 tabular-nums">
        {value === UNAVAILABLE ? <Unavailable /> : value}
      </dd>
    </div>
  );
}

/** Buys against sells as one bar. Drawn with SVG attributes only (no inline style). */
function BuySellBar({ buySharePercent }: { buySharePercent: number }) {
  const buy = Math.min(100, Math.max(0, buySharePercent));
  return (
    <svg
      viewBox="0 0 100 3"
      preserveAspectRatio="none"
      role="img"
      aria-label={`Buys are ${buy.toFixed(1)}% of 24h trades and sells ${(100 - buy).toFixed(1)}%`}
      className="h-2 w-full rounded-sm"
    >
      <rect x="0" y="0" width="100" height="3" className="fill-zinc-700" />
      <rect x="0" y="0" width={buy} height="3" className="fill-zinc-300" />
    </svg>
  );
}

/**
 * Price change windows, 24h trading activity and three ratios Bodycount calculates from them.
 * Neutral on purpose: no good/bad colouring, no score, no advice (risk indicators are a later
 * stage). Missing inputs give "Unavailable", never 0.
 */
export function MarketAnalysis({ market }: { market: TokenMarket }) {
  const r = marketRatios(market);
  return (
    <section aria-labelledby="analysis-heading" className="space-y-4">
      <h2 id="analysis-heading" className="text-sm font-medium text-zinc-300">
        Market analysis
      </h2>

      <div className="space-y-2">
        <h3 className="text-xs text-zinc-400">Price change</h3>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Cell label="1h" value={formatPercent(market.priceChange1hPercent)} />
          <Cell label="4h" value={formatPercent(market.priceChange4hPercent)} />
          <Cell label="12h" value={formatPercent(market.priceChange12hPercent)} />
          <Cell label="24h" value={formatPercent(market.priceChange24hPercent)} />
        </dl>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs text-zinc-400">Trading activity, last 24 hours</h3>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Cell label="Buys" value={formatCount(market.buys24h)} />
          <Cell label="Sells" value={formatCount(market.sells24h)} />
          <Cell label="Unique buyers" value={formatCount(market.buyers24h)} />
          <Cell label="Unique sellers" value={formatCount(market.sellers24h)} />
        </dl>
        {r.buySharePercent !== null ? (
          <div className="space-y-1">
            <BuySellBar buySharePercent={r.buySharePercent} />
            <p className="text-muted text-xs">
              Buys {formatShare(r.buySharePercent)} · Sells {formatShare(100 - r.buySharePercent)}{" "}
              of trades
            </p>
          </div>
        ) : null}
      </div>

      <div className="space-y-2">
        <h3 className="text-xs text-zinc-400">Calculated by Bodycount</h3>
        <dl className="grid gap-3 md:grid-cols-3">
          <Ratio
            label="Liquidity ÷ market cap"
            value={formatShare(r.liquidityToMarketCapPercent)}
            formula="liquidity ÷ market cap × 100"
          />
          <Ratio
            label="24h volume ÷ liquidity"
            value={formatMultiple(r.volumeToLiquidity)}
            formula="24h volume ÷ liquidity"
          />
          <Ratio
            label="Buy share of trades"
            value={formatShare(r.buySharePercent)}
            formula="buys ÷ (buys + sells) × 100"
          />
        </dl>
        <p className="text-muted text-xs">
          These are simple calculations from the figures above, not data from the source. They
          describe the last 24 hours only, use the source&apos;s own volume figure (which pools it
          covers is not documented), and are not advice. A figure is unavailable when an input is
          missing or its divisor is zero.
        </p>
      </div>
    </section>
  );
}

function Ratio({ label, value, formula }: { label: string; value: string; formula: string }) {
  return (
    <div className="border-ink-800 bg-ink-900/60 rounded-xl border p-3">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-1 text-base text-zinc-100 tabular-nums">
        {value === UNAVAILABLE ? <Unavailable /> : value}
      </dd>
      <dd className="text-muted mt-1 font-mono text-xs">{formula}</dd>
    </div>
  );
}
