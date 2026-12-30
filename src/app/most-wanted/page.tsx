import Link from "next/link";
import { Suspense } from "react";
import { PosterHeader } from "@/components/lineup/poster-header";
import { PageRateLimited } from "@/components/token/load-error";
import { guardPage } from "@/server/security/page-guard";
import { MostWantedResults, type BoardChain } from "./most-wanted-results";
import { solanaPageState } from "@/server/solana/page-state";

export const metadata = { title: "Most Wanted" };

export default async function MostWantedPage({ searchParams }: PageProps<"/most-wanted">) {
  // One limiter check per incoming page request, before anything can reach the provider.
  const guard = await guardPage();
  const sp = await searchParams;
  const state = solanaPageState();
  const solanaOn = state === "ready" || state === "ready_no_storage";
  const asked = typeof sp.chain === "string" ? sp.chain : "all";
  const chain: BoardChain = !solanaOn
    ? "base"
    : asked === "base" || asked === "solana"
      ? asked
      : "all";
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/most-wanted" />;
  }
  return (
    <div className="space-y-6">
      <PosterHeader kicker="This week's door list" title="Most Wanted">
        <p>
          The coins everyone&apos;s been with this week. Coins launched in the last 7 days, ranked
          by their body count right now: how many wallets hold them.
        </p>
        <p>
          Want a spot on the board?{" "}
          <Link href="/launch" prefetch={false} className="font-semibold text-zinc-50 underline">
            Drop one
          </Link>
          .
        </p>
      </PosterHeader>
      {solanaOn ? <BoardFilter chain={chain} /> : null}
      <Suspense fallback={<MostWantedSkeleton />}>
        <MostWantedResults access={guard.access} chain={chain} />
      </Suspense>
    </div>
  );
}

/** All, Base or Solana: which coins the board ranks. Plain links. */
function BoardFilter({ chain }: { chain: BoardChain }) {
  const items: [BoardChain, string, string][] = [
    ["all", "All", "/most-wanted"],
    ["base", "Base", "/most-wanted?chain=base"],
    ["solana", "Solana", "/most-wanted?chain=solana"],
  ];
  return (
    <nav aria-label="Chain" className="flex gap-2">
      {items.map(([id, label, href]) => (
        <Link
          key={id}
          href={href}
          prefetch={false}
          aria-current={chain === id ? "page" : undefined}
          className={`font-display rounded-full px-4 py-1.5 text-lg tracking-wide uppercase ${
            chain === id ? "bg-accent text-zinc-50" : "bg-ink-900 text-zinc-300 hover:text-zinc-50"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** Placeholder shapes while the board loads. No figures: nothing is shown until data arrives. */
function MostWantedSkeleton() {
  return (
    <div role="status" className="space-y-2">
      <span className="sr-only">Loading Most Wanted…</span>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} aria-hidden="true" className="bg-ink-900/60 h-16 animate-pulse rounded-2xl" />
      ))}
    </div>
  );
}
