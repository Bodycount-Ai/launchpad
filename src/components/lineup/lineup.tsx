"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatPercent, formatRate, formatUsd } from "@/lib/format";
import { TAX_NOTE } from "@/lib/site";
import { TRADE_SITE_LINK_PROPS, TRADE_SITE_NAME, tradeSiteBuyUrl } from "@/lib/trade-site";
import { SOLANA_TRADE_SITE_NAME, solanaBuyUrl } from "@/lib/solana";
import { SolStamp } from "@/components/solana/sol-stamp";
import { CoinPicture, TallyIcon, VelvetRope } from "./poster";
import { NOPE_EDGE, SMASH_EDGE, tickerSize } from "./poster-style";

/** One coin as the Lineup shows it. Every figure is the source's; null means it was not reported. */
export interface LineupCoin {
  address: string;
  name: string;
  symbol: string;
  imageUrl: string | null;
  holders: number | null;
  marketCapUsd: number | null;
  change24hPercent: number | null;
  tax: { buyPercent: number; sellPercent: number } | null;
  warnings: string[] | null;
  /** Solana coins have no tax or Clanker warning tags, and Smash opens Jupiter. Default Base. */
  chain?: "base" | "solana";
}

const NOPE_LINES = [
  "Nope. It's not you, it's the chart.",
  "Nope. Next one's cuter.",
  "Nope. Saving yourself for someone better.",
];

/** The line under the coin, chosen by its body count (holders). */
function countLine(holders: number | null): string {
  if (holders === null) return "Body count not reported yet.";
  if (holders === 0) return "Nobody's touched this one yet. Be body #1.";
  if (holders < 10) return `Still shy. ${holders} bodies so far.`;
  if (holders < 100) return `${holders} bodies and warming up.`;
  return `${holders.toLocaleString("en-US")} bodies and counting.`;
}

/**
 * Home, the Lineup: one coin fills the phone screen. Nope shows the next coin; Smash opens the
 * coin on Uniswap in a new tab (Bodycount itself does not buy or sell). Swipe left for
 * Nope and right for Smash; the arrow keys do the same.
 */
export function Lineup({
  coins,
  launchHref = "/launch",
}: {
  coins: LineupCoin[];
  launchHref?: string;
}) {
  const [index, setIndex] = useState(0);
  const [nopeLine, setNopeLine] = useState<string | null>(null);
  const touchX = useRef<number | null>(null);
  const smashLink = useRef<HTMLAnchorElement>(null);
  const coin = coins[index] ?? null;

  const nope = useCallback(() => {
    setNopeLine(NOPE_LINES[index % NOPE_LINES.length]!);
    setIndex((i) => i + 1);
  }, [index]);

  useEffect(() => {
    if (!nopeLine) return;
    const t = setTimeout(() => setNopeLine(null), 1800);
    return () => clearTimeout(t);
  }, [nopeLine]);

  if (!coin) {
    return (
      <section className="bg-accent text-ink-950 flex min-h-[calc(100svh-5.5rem)] flex-col items-center justify-center gap-5 px-6 text-center md:min-h-[44rem]">
        <TallyIcon className="text-ink-950 h-20 w-20" />
        <h2 className="font-display text-5xl tracking-wide uppercase">That&apos;s everyone</h2>
        <p className="max-w-xs text-base font-semibold">
          You&apos;ve seen every coin in tonight&apos;s lineup. Come back later, or drop one and be
          everyone&apos;s first.
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setIndex(0)}
            className="font-display border-ink-950 rounded-lg border-4 bg-zinc-50 px-5 py-2 text-xl tracking-wide uppercase"
          >
            Start again
          </button>
          <Link
            href={launchHref}
            prefetch={false}
            className="font-display bg-ink-950 rounded-lg px-5 py-2.5 text-xl tracking-wide text-zinc-50 uppercase"
          >
            Drop one
          </Link>
        </div>
      </section>
    );
  }

  const href = `/token/${coin.address}`;
  const onSolana = coin.chain === "solana";
  const smashUrl = onSolana ? solanaBuyUrl(coin.address) : tradeSiteBuyUrl(coin.address);
  const smashSite = onSolana ? SOLANA_TRADE_SITE_NAME : TRADE_SITE_NAME;
  const change = coin.change24hPercent;
  return (
    <section
      aria-label="The lineup"
      aria-roledescription="carousel"
      className="bg-accent text-ink-950 relative flex min-h-[calc(100svh-5.5rem)] touch-pan-y flex-col overflow-hidden px-4 pt-4 pb-5 select-none md:min-h-[44rem] md:rounded-3xl"
      onTouchStart={(e) => {
        touchX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        const start = touchX.current;
        touchX.current = null;
        const end = e.changedTouches[0]?.clientX;
        if (start === null || end === undefined) return;
        if (end - start < -70) nope();
        else if (end - start > 70) smashLink.current?.click();
      }}
    >
      <div className="flex items-center justify-between">
        <p className="font-display text-xl tracking-wide uppercase">
          Lineup{" "}
          <span className="text-ink-950/60">
            {index + 1}/{coins.length}
          </span>
        </p>
        <div className="bg-ink-950 rounded-xl border-2 border-zinc-50 px-3 py-1.5 text-right shadow-[4px_4px_0_0_#15100f]">
          <p className="text-[10px] font-bold tracking-[0.2em] text-zinc-300 uppercase">
            Body count
          </p>
          <p className="font-display text-pop flex items-center justify-end gap-1.5 text-3xl leading-none">
            <TallyIcon className="h-6 w-6 text-zinc-50" />
            {coin.holders === null ? "—" : coin.holders.toLocaleString("en-US")}
            <span className="sr-only"> bodies</span>
          </p>
        </div>
      </div>

      <Link
        href={href}
        prefetch={false}
        aria-label={`Open ${coin.name} (${coin.symbol}) for its chart and holders`}
        className="relative my-auto block py-4"
      >
        <CoinPicture key={coin.address} symbol={coin.symbol} imageUrl={coin.imageUrl} />
        <VelvetRope />
      </Link>

      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2
            className={`font-display truncate leading-none tracking-tight uppercase ${tickerSize(coin.symbol)}`}
          >
            {coin.symbol}
          </h2>
          <p className="mt-1 flex items-center gap-2 truncate text-sm font-semibold">
            {onSolana ? <SolStamp /> : null}
            <span className="truncate">{coin.name}</span>
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-display text-4xl leading-none">
            {change === null ? "—" : formatPercent(change)}
          </p>
          <p className="mt-1 text-sm font-semibold">
            {coin.marketCapUsd === null
              ? "Market cap unavailable"
              : `${formatUsd(coin.marketCapUsd)} market cap`}
          </p>
        </div>
      </div>

      <p aria-live="polite" className="mt-3 text-base font-semibold">
        {nopeLine ?? countLine(coin.holders)}{" "}
        <span className="text-ink-950/70">Tap the coin for its chart.</span>
      </p>

      <div className="mt-3 grid grid-cols-[2fr_3fr] gap-3">
        <button
          type="button"
          onClick={nope}
          className={`font-display border-ink-950 bg-zinc-50 py-4 text-3xl tracking-wide uppercase active:translate-y-0.5 ${NOPE_EDGE}`}
        >
          ← Nope
        </button>
        {smashUrl ? (
          <a
            ref={smashLink}
            href={smashUrl}
            {...TRADE_SITE_LINK_PROPS}
            className={`font-display bg-ink-950 py-4 text-center text-3xl tracking-wide text-zinc-50 uppercase active:translate-y-0.5 ${SMASH_EDGE}`}
          >
            Smash →
            <span className="sr-only">
              : buy {coin.symbol} on {smashSite} (opens in a new tab)
            </span>
          </a>
        ) : (
          <span />
        )}
      </div>

      {onSolana ? (
        <p className="mt-3 text-xs font-medium">
          On Solana. No buy or sell tax: a fixed trading fee the creator picked, 1% to 5%, split
          between the creator and Bodycount after Meteora&apos;s share.
        </p>
      ) : (
        <p className="mt-3 text-xs font-medium" title={TAX_NOTE}>
          Tax{" "}
          {coin.tax
            ? `buy ${formatRate(coin.tax.buyPercent)} · sell ${formatRate(coin.tax.sellPercent)}`
            : "not reported"}{" "}
          ·{" "}
          {coin.warnings === null
            ? "warnings unavailable"
            : coin.warnings.length === 0
              ? "no warning tags returned"
              : `warning tags: ${coin.warnings.join(", ")}`}
          . Tax is creator-set and not the total cost of a trade.
        </p>
      )}
    </section>
  );
}
