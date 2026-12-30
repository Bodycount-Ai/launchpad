import Link from "next/link";
import { Suspense } from "react";
import { DiscoverNav } from "@/components/token/discover-nav";
import { ErrorPanel } from "@/components/token/error-panel";
import { PageRateLimited } from "@/components/token/load-error";
import { SORT_LABELS, discoverHref, parseDiscoverQuery } from "@/server/pages/discover";
import { guardPage } from "@/server/security/page-guard";
import { DiscoverResults } from "./discover-results";
import { LineupSection } from "./lineup-section";
import { ChainSwitch } from "@/components/solana/chain-switch";
import { solanaPageState } from "@/server/solana/page-state";

export default async function DiscoverPage({ searchParams }: PageProps<"/">) {
  // One limiter check per incoming page request, before anything can reach the provider.
  const guard = await guardPage();
  const parsed = parseDiscoverQuery(await searchParams);
  if (!guard.allowed) {
    return (
      <PageRateLimited
        retryAfterSeconds={guard.retryAfterSeconds}
        retryHref={parsed.ok ? discoverHref(parsed.value) : "/"}
      />
    );
  }
  if (!parsed.ok) {
    return (
      <ErrorPanel title="That search is not valid">
        <Link href="/" prefetch={false} className="underline">
          Reset
        </Link>
      </ErrorPanel>
    );
  }
  const query = parsed.value;

  return (
    <div className="space-y-8">
      <h1 className="sr-only">Bodycount AI: the Lineup, one coin at a time</h1>
      {solanaPageState() !== "off" && solanaPageState() !== "misconfigured" ? (
        <ChainSwitch current="base" baseHref="/" solanaHref="/solana" />
      ) : null}
      <div className="-mx-4 -mt-6 sm:-mt-8 md:mx-0 md:mt-0">
        <Suspense fallback={<LineupSkeleton />}>
          <LineupSection access={guard.access} />
        </Suspense>
      </div>
      <section aria-labelledby="every-coin" className="space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2
              id="every-coin"
              className="font-display text-4xl tracking-wide text-zinc-50 uppercase"
            >
              Every coin
            </h2>
            <p className="text-sm text-zinc-400">
              The body count is how many wallets hold a coin. Search, sort and open any of them.
            </p>
          </div>
          <Link
            href="/launch"
            prefetch={false}
            className="bg-accent font-display rounded-lg px-4 py-2 text-base tracking-wide text-zinc-50 uppercase hover:brightness-110"
          >
            Drop one
          </Link>
        </header>
        <p className="sr-only">
          {SORT_LABELS[query.sortBy]}
          {query.sortBy !== "trending"
            ? query.sort === "asc"
              ? ", lowest first"
              : ", highest first"
            : ""}
          .
        </p>
        <DiscoverNav query={query} />
        <Suspense fallback={<TokenGridSkeleton />}>
          <DiscoverResults access={guard.access} query={query} />
        </Suspense>
      </section>
    </div>
  );
}

/** The Lineup's shape while its coins load. No figures: nothing is shown until data arrives. */
function LineupSkeleton() {
  return (
    <div
      role="status"
      className="bg-accent/80 min-h-[calc(100svh-5.5rem)] animate-pulse md:min-h-[44rem] md:rounded-3xl"
    >
      <span className="sr-only">Loading the lineup…</span>
    </div>
  );
}

/** Placeholder shapes while the list loads. No figures: nothing is shown until data arrives. */
function TokenGridSkeleton() {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">Loading tokens…</span>
      <div aria-hidden="true" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className="border-ink-800 bg-ink-900/60 h-28 animate-pulse rounded-2xl border lg:h-14"
          />
        ))}
      </div>
    </div>
  );
}
