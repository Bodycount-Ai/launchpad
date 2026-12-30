import Link from "next/link";
import { SMASH_EDGE } from "@/components/lineup/poster-style";
import { Freshness } from "@/components/token/freshness";
import { LoadError } from "@/components/token/load-error";
import { TaxNote } from "@/components/token/tax-note";
import { CoinRow } from "@/components/lineup/coin-row";
import { formatAge, formatUsd } from "@/lib/format";
import { currentTimeMs } from "@/server/pages/clock";
import {
  LAUNCHES_PAGE_SIZE,
  MAX_LAUNCHES_OFFSET,
  launchesHref,
  loadLaunches,
} from "@/server/pages/launches";
import type { PageAccess } from "@/server/security/page-guard";

/** The data part of the Launches page. `page.tsx` calls guardPage() first and passes the proof. */
export async function LaunchesResults({ access, offset }: { access: PageAccess; offset: number }) {
  const result = await loadLaunches(access, offset);
  const nowMs = currentTimeMs();

  if (!result.ok) {
    return (
      <LoadError
        code={result.error.code}
        retryAfterSeconds={result.error.retryAfterSeconds}
        retryHref={launchesHref(offset)}
      />
    );
  }
  const { tokens, scanned, total, skipped } = result.data;
  const next = offset + LAUNCHES_PAGE_SIZE;
  const hasOlder =
    scanned === LAUNCHES_PAGE_SIZE &&
    next <= MAX_LAUNCHES_OFFSET &&
    (total === null || next < total);

  return (
    <div className="space-y-4">
      {result.stale ? (
        <p className="rounded-xl border border-amber-700/50 bg-amber-950/30 px-3 py-2 text-sm text-amber-300">
          {result.staleCause === "local_budget"
            ? "Bodycount is limiting how often it asks the data source, so this is the last data we received ("
            : "The data source is not responding. Showing the last data we received ("}
          <Freshness
            updatedAt={new Date(result.fetchedAt).toISOString()}
            stale
            staleCause={result.staleCause}
            nowMs={nowMs}
          />
          ).
        </p>
      ) : null}
      {tokens.length === 0 ? (
        <div className="bg-ink-900 space-y-4 rounded-2xl p-6 text-base text-zinc-300">
          <p>
            {offset === 0
              ? "Quiet night. Nobody has dropped one here yet, so be everyone's first."
              : "No Bodycount launches on this page."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/launch"
              prefetch={false}
              className={`bg-accent font-display px-6 py-2.5 text-xl tracking-wide text-zinc-50 hover:brightness-110 ${SMASH_EDGE}`}
            >
              Drop one
            </Link>
            {offset > 0 ? (
              <Link
                href={launchesHref(0)}
                prefetch={false}
                className="border-ink-700 rounded-xl border px-4 py-2 text-sm font-semibold text-zinc-200 hover:bg-white/5"
              >
                Newest launches
              </Link>
            ) : null}
          </div>
        </div>
      ) : (
        <ol aria-label="Launched on Bodycount, newest first" className="space-y-2">
          {tokens.map((token) => (
            <li key={token.address}>
              <CoinRow
                token={token}
                holders={token.market?.holders ?? null}
                launchedHere
                extra={
                  <>
                    Dropped {formatAge(token.deployedAt, nowMs)} · Market cap{" "}
                    {formatUsd(token.market?.marketCapUsd)}
                  </>
                }
              />
            </li>
          ))}
        </ol>
      )}
      {skipped > 0 ? (
        <p className="text-muted text-xs">
          {skipped} {skipped === 1 ? "launch was" : "launches were"} left out because{" "}
          {skipped === 1 ? "it" : "they"} failed validation.
        </p>
      ) : null}
      {offset > 0 || hasOlder ? (
        <nav aria-label="Pages" className="flex gap-2">
          {offset > 0 ? (
            <Link
              href={launchesHref(Math.max(0, offset - LAUNCHES_PAGE_SIZE))}
              prefetch={false}
              className="border-ink-700 rounded-xl border px-4 py-2 text-sm text-zinc-200 hover:bg-white/5"
            >
              Newer
            </Link>
          ) : null}
          {hasOlder ? (
            <Link
              href={launchesHref(next)}
              prefetch={false}
              className="border-ink-700 rounded-xl border px-4 py-2 text-sm text-zinc-200 hover:bg-white/5"
            >
              Older
            </Link>
          ) : null}
        </nav>
      ) : null}
      <p className="text-muted text-xs">
        Listed from Clanker&apos;s token index: launches whose on-chain launch context names
        Bodycount as the platform. Anyone launching through Clanker can set that label, so it does
        not prove who made a token. Each page checks {LAUNCHES_PAGE_SIZE} of Clanker&apos;s API
        launches.
      </p>
      {tokens.length > 0 ? <TaxNote /> : null}
    </div>
  );
}
