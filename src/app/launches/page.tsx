import Link from "next/link";
import { Suspense } from "react";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ErrorPanel } from "@/components/token/error-panel";
import { PageRateLimited } from "@/components/token/load-error";
import { launchesHref, parseLaunchesQuery } from "@/server/pages/launches";
import { guardPage } from "@/server/security/page-guard";
import { LaunchesResults } from "./launches-results";

export const metadata = { title: "Launched here" };

export default async function LaunchesPage({ searchParams }: PageProps<"/launches">) {
  // One limiter check per incoming page request, before anything can reach the provider.
  const guard = await guardPage();
  const parsed = parseLaunchesQuery(await searchParams);
  if (!guard.allowed) {
    return (
      <PageRateLimited
        retryAfterSeconds={guard.retryAfterSeconds}
        retryHref={parsed.ok ? launchesHref(parsed.offset) : "/launches"}
      />
    );
  }
  if (!parsed.ok) {
    return (
      <ErrorPanel title="That page is not valid">
        <Link href="/launches" prefetch={false} className="underline">
          Newest launches
        </Link>
      </ErrorPanel>
    );
  }

  return (
    <div className="space-y-6">
      <PosterHeader kicker="Born on Bodycount" title="Launched here">
        <p>
          Every coin dropped on Bodycount, newest first, with its body count right now. Open one to
          see its chart and holders, then smash it or ghost it on Uniswap.
        </p>
      </PosterHeader>
      <Suspense fallback={<LaunchesSkeleton />}>
        <LaunchesResults access={guard.access} offset={parsed.offset} />
      </Suspense>
    </div>
  );
}

/** Placeholder shapes while the list loads. No figures: nothing is shown until data arrives. */
function LaunchesSkeleton() {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">Loading launches…</span>
      <div aria-hidden="true" className="space-y-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="bg-ink-900/60 h-20 animate-pulse rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
