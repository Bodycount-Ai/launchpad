import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ErrorPanel } from "@/components/token/error-panel";
import { MarketAnalysis } from "@/components/token/market-analysis";
import { HoldersPanel } from "./holders-panel";
import { TradesPanel } from "./trades-panel";
import { ChartPanel } from "./chart-panel";
import { TradersPanel } from "./traders-panel";
import { NewTokenPage } from "./new-token-page";
import { SolanaCoinPage } from "./solana-coin-page";
import { isSolanaAddress } from "@/lib/solana";
import { loadSolanaCoinPage } from "@/server/pages/solana";
import { TaxFacts, WarningFacts } from "@/components/token/risk-facts";
import { TokenTabs } from "@/components/token/token-tabs";
import { Freshness } from "@/components/token/freshness";
import { LoadError, PageRateLimited } from "@/components/token/load-error";
import { Unavailable } from "@/components/token/unavailable";
import { DEFAULT_TIMEFRAME } from "@/lib/chart";
import { EXPLORER_LINK_PROPS, EXPLORER_NAME, explorerAddressUrl } from "@/lib/explorer";
import { formatCount, formatPercent, formatPrice, formatUsd, UNAVAILABLE } from "@/lib/format";
import { CoinPicture, TallyIcon, VelvetRope } from "@/components/lineup/poster";
import { tickerSize } from "@/components/lineup/poster-style";
import { TradeSiteButtons } from "@/components/lineup/trade-site-buttons";
import { normalizeAddress } from "@/lib/validation";
import { currentTimeMs } from "@/server/pages/clock";
import { loadTokenDetail } from "@/server/pages/token-detail";
import { loadNewToken } from "@/server/pages/new-token";
import { TOKEN_TABS, parseTokenQuery } from "@/server/pages/token-query";
import { guardPage } from "@/server/security/page-guard";

export const metadata: Metadata = { title: "Token" };

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-0.5 truncate text-base font-semibold text-zinc-100 tabular-nums">
        {value === UNAVAILABLE ? <Unavailable /> : value}
      </dd>
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <p role="status" className="bg-ink-900/60 animate-pulse rounded-2xl p-6 text-sm text-zinc-400">
      {label}
    </p>
  );
}

export default async function TokenPage({ params, searchParams }: PageProps<"/token/[address]">) {
  // One limiter check per incoming page request, before anything can reach the provider.
  const guard = await guardPage();
  const { address } = await params;
  const query = parseTokenQuery(await searchParams);
  const retryHref = `/token/${normalizeAddress(address) ?? ""}`;
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref={retryHref} />;
  }
  if (isSolanaAddress(address)) {
    // A Bodycount coin on Solana: read from Solana itself, never from Clanker.
    const sol = await loadSolanaCoinPage(guard.access, address);
    if (sol.kind === "ready") return <SolanaCoinPage coin={sol.coin} links={sol.links} />;
    if (sol.kind === "unavailable")
      return <LoadError code="upstream_unavailable" retryHref={`/token/${address}`} />;
    notFound();
  }
  if (!query.ok) {
    return (
      <ErrorPanel title="That page address is not valid">
        <Link href={retryHref || "/"} prefetch={false} className="underline">
          Reset
        </Link>
      </ErrorPanel>
    );
  }

  const detail = await loadTokenDetail(guard.access, address);
  if (!detail.ok) {
    if (detail.code === "invalid_request") notFound();
    if (detail.code === "not_found") {
      // Clanker may not list a brand-new token for a few minutes. If Base itself shows a Clanker
      // v5 launch token here, show what the chain says instead of "not found".
      const valid = normalizeAddress(address);
      const fresh = valid
        ? await loadNewToken(guard.access, valid)
        : ({ kind: "not_found" } as const);
      if (fresh.kind === "on_chain") return <NewTokenPage view={fresh} />;
      if (fresh.kind === "unverifiable")
        return <LoadError code="upstream_unavailable" retryHref={retryHref} />;
      notFound();
    }
    return <LoadError code={detail.code} retryHref={retryHref} />;
  }

  const { token, market } = detail;
  const nowMs = currentTimeMs();

  const tab = query.value.tab;
  // The chart opens with the overview: a terminal starts on the price. Holders, trades and top
  // traders keep to their own data, so those tabs make no candle request.
  const showChart = tab === "overview" || tab === "chart";
  const explorer = explorerAddressUrl(token.address);

  return (
    <div className="space-y-6">
      <header className="bg-accent text-ink-950 -mx-4 -mt-6 space-y-5 px-4 pt-4 pb-6 sm:-mt-8 md:mx-0 md:mt-0 md:rounded-3xl md:p-6">
        <div className="flex items-start justify-between gap-3">
          <Link
            href="/"
            prefetch={false}
            className="font-display text-xl tracking-wide uppercase hover:underline"
          >
            ← Lineup
          </Link>
          <div className="bg-ink-950 rounded-xl border-2 border-zinc-50 px-3 py-1.5 text-right shadow-[4px_4px_0_0_#15100f]">
            <p className="text-[10px] font-bold tracking-[0.2em] text-zinc-300 uppercase">
              Body count
            </p>
            <p className="font-display text-pop flex items-center justify-end gap-1.5 text-3xl leading-none">
              <TallyIcon className="h-6 w-6 text-zinc-50" />
              {market?.holders == null ? "—" : formatCount(market.holders)}
              <span className="sr-only"> bodies</span>
            </p>
          </div>
        </div>

        <div className="relative mx-auto max-w-[19rem] pb-6">
          <CoinPicture symbol={token.symbol} imageUrl={token.imageUrl} />
          <VelvetRope />
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="min-w-0">
            <span className="block truncate text-sm font-bold">{token.name}</span>{" "}
            <span
              className={`font-display block truncate leading-none tracking-tight uppercase ${tickerSize(token.symbol)}`}
            >
              {token.symbol}
            </span>
          </h1>
          {market ? (
            <div className="text-right">
              <p className="font-display text-4xl leading-none tabular-nums">
                {market.priceUsd === null ? <Unavailable /> : formatPrice(market.priceUsd)}
              </p>
              <p className="mt-1 text-sm font-bold">
                {formatPercent(market.priceChange24hPercent)} in 24h
              </p>
            </div>
          ) : null}
        </div>

        <TradeSiteButtons address={token.address} symbol={token.symbol} />

        {market ? (
          <div className="bg-ink-950 space-y-3 rounded-2xl p-4">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <Stat label="Market cap" value={formatUsd(market.marketCapUsd)} />
              <Stat label="24h volume" value={formatUsd(market.volume24hUsd)} />
              <Stat label="Liquidity" value={formatUsd(market.liquidityUsd)} />
              <Stat label="Holders" value={formatCount(market.holders)} />
            </dl>
            <p className="text-xs text-zinc-400">
              <Freshness
                updatedAt={market.updatedAt}
                stale={detail.stale}
                staleCause={detail.staleCause}
                nowMs={nowMs}
              />
            </p>
          </div>
        ) : (
          <p className="bg-ink-950 rounded-2xl p-4 text-sm text-zinc-400">
            No recent market data is available for this token from the source.
          </p>
        )}
        {detail.marketLookupFailed ? (
          <p className="text-xs font-semibold">
            The live market lookup failed. Any figures shown come from the token list instead.
          </p>
        ) : null}

        <div className="space-y-1 text-xs font-medium">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="border-ink-950/40 rounded-md border px-1.5 py-0.5 font-mono">
              {token.launchType}
            </span>
            {token.pair ? <span>Pair {token.pair}</span> : null}
            {token.deployedAt ? <span>Deployed {token.deployedAt.slice(0, 10)}</span> : null}
          </p>
          <p className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono break-all">{token.address}</span>
            {explorer ? (
              <a href={explorer} {...EXPLORER_LINK_PROPS} className="font-bold underline">
                {EXPLORER_NAME}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </p>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
        {showChart ? (
          <section
            aria-labelledby="chart-heading"
            className="border-ink-800 bg-ink-900/60 min-w-0 space-y-3 rounded-2xl border p-4 lg:col-start-1"
          >
            <h2 id="chart-heading" className="text-sm font-semibold text-zinc-200">
              Price chart
            </h2>
            <Suspense fallback={<Loading label="Loading chart…" />}>
              <ChartPanel
                access={guard.access}
                address={token.address}
                pool={token.poolAddress}
                resolution={query.value.tf ?? DEFAULT_TIMEFRAME}
              />
            </Suspense>
          </section>
        ) : null}

        <aside
          aria-label="Tax and warnings"
          className="min-w-0 space-y-6 lg:col-start-2 lg:row-span-2 lg:row-start-1"
        >
          <div className="border-pop/30 bg-ink-900/60 space-y-5 rounded-2xl border p-4">
            <section aria-labelledby="tax-heading" className="space-y-2">
              <h2
                id="tax-heading"
                className="text-xs font-semibold tracking-wider text-zinc-400 uppercase"
              >
                Tax
              </h2>
              <TaxFacts token={token} />
            </section>
            <section
              aria-labelledby="warn-heading"
              className="border-ink-800 space-y-2 border-t pt-4"
            >
              <h2
                id="warn-heading"
                className="text-xs font-semibold tracking-wider text-zinc-400 uppercase"
              >
                Warning tags
              </h2>
              <WarningFacts warnings={token.warnings} />
            </section>
          </div>
        </aside>

        <div className="min-w-0 space-y-4 lg:col-start-1">
          <TokenTabs
            address={token.address}
            current={tab === "chart" ? "overview" : tab}
            tabs={TOKEN_TABS.filter((t) => t !== "chart")}
          />

          {tab === "traders" && query.value.period && query.value.sort ? (
            <section aria-labelledby="traders-heading" className="space-y-3">
              <h2 id="traders-heading" className="sr-only">
                Top traders
              </h2>
              <Suspense fallback={<Loading label="Loading traders…" />}>
                <TradersPanel
                  access={guard.access}
                  address={token.address}
                  period={query.value.period}
                  sort={query.value.sort}
                />
              </Suspense>
            </section>
          ) : tab === "trades" ? (
            <section aria-labelledby="trades-heading" className="space-y-3">
              <h2 id="trades-heading" className="sr-only">
                Recent trades
              </h2>
              <Suspense fallback={<Loading label="Loading trades…" />}>
                <TradesPanel
                  access={guard.access}
                  address={token.address}
                  cursor={query.value.cursor}
                />
              </Suspense>
            </section>
          ) : tab === "holders" ? (
            <section aria-labelledby="holders-heading" className="space-y-3">
              <h2 id="holders-heading" className="sr-only">
                Holders
              </h2>
              <Suspense fallback={<Loading label="Loading holders…" />}>
                <HoldersPanel access={guard.access} address={token.address} />
              </Suspense>
            </section>
          ) : market ? (
            <MarketAnalysis market={market} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
