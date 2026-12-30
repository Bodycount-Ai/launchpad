import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CoinRow } from "@/components/lineup/coin-row";
import { Lineup } from "@/components/lineup/lineup";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ChainSwitch } from "@/components/solana/chain-switch";
import { PageRateLimited } from "@/components/token/load-error";
import { formatUsd } from "@/lib/format";
import { loadSolanaPage, toLineupCoin } from "@/server/pages/solana";
import { guardPage, type PageAccess } from "@/server/security/page-guard";
import { solanaPageState } from "@/server/solana/page-state";

export const metadata = { title: "Solana lineup" };

export default async function SolanaPage() {
  const guard = await guardPage();
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/solana" />;
  }
  const state = solanaPageState();
  if (state === "off" || state === "misconfigured") notFound();
  return (
    <div className="space-y-8">
      <h1 className="sr-only">Bodycount AI on Solana: the Lineup</h1>
      <ChainSwitch current="solana" baseHref="/" solanaHref="/solana" />
      <Suspense fallback={<p className="text-sm text-zinc-400">Loading Solana coins…</p>}>
        <SolanaLineup access={guard.access} />
      </Suspense>
    </div>
  );
}

async function SolanaLineup({ access }: { access: PageAccess }) {
  const page = await loadSolanaPage(access);
  if (page.kind === "needs_setup") {
    return (
      <PosterHeader kicker="Solana" title="The door opens soon">
        <p>
          Solana launches on Bodycount AI open as soon as the one-time setup is done. Coins launched
          here will line up on this page with their body count, just like on Base.
        </p>
      </PosterHeader>
    );
  }
  if (page.kind !== "ready") {
    return (
      <p className="bg-ink-900 rounded-2xl p-6 text-sm text-zinc-300">
        Solana didn&apos;t answer just now. Reload in a moment.
      </p>
    );
  }
  if (page.coins.length === 0) {
    return (
      <PosterHeader kicker="Solana" title="Nobody's here yet">
        <p>
          The Solana lineup fills up with coins launched on Bodycount AI. None yet, so the first one
          gets the whole room.
        </p>
        <Link
          href="/launch/solana"
          prefetch={false}
          className="font-display bg-ink-950 inline-block rounded-lg px-5 py-2.5 text-xl tracking-wide text-zinc-50 uppercase"
        >
          Drop the first one
        </Link>
      </PosterHeader>
    );
  }
  return (
    <>
      <div className="-mx-4 md:mx-0">
        <Lineup coins={page.coins.map(toLineupCoin)} launchHref="/launch/solana" />
      </div>
      <section aria-labelledby="every-sol" className="space-y-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2
              id="every-sol"
              className="font-display text-4xl tracking-wide text-zinc-50 uppercase"
            >
              Every Solana coin
            </h2>
            <p className="text-sm text-zinc-400">
              Every coin launched on Bodycount AI on Solana, newest first, read from Solana itself.
            </p>
          </div>
          <Link
            href="/launch/solana"
            prefetch={false}
            className="bg-accent font-display rounded-lg px-4 py-2 text-base tracking-wide text-zinc-50 uppercase hover:brightness-110"
          >
            Drop one
          </Link>
        </header>
        <div className="space-y-2">
          {page.coins.map((c) => (
            <CoinRow
              key={c.mint}
              chain="solana"
              launchedHere
              token={{
                address: c.mint,
                name: c.name,
                symbol: c.symbol,
                imageUrl: c.imageUrl,
                tax: null,
                warnings: null,
              }}
              holders={c.holders}
              extra={
                c.graduated
                  ? `Graduated · ${c.marketCapUsd === null ? "market cap unavailable" : `${formatUsd(c.marketCapUsd)} market cap`}`
                  : `${Math.floor(c.progressPercent)}% to graduation · ${c.marketCapUsd === null ? "market cap unavailable" : `${formatUsd(c.marketCapUsd)} market cap`}`
              }
            />
          ))}
        </div>
      </section>
    </>
  );
}
