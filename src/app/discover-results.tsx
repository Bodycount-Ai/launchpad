import { EmptyResults } from "@/components/token/empty-results";
import { Freshness } from "@/components/token/freshness";
import { LoadError } from "@/components/token/load-error";
import { MoversStrip } from "@/components/token/movers-strip";
import { Pager } from "@/components/token/pager";
import { TokenTable } from "@/components/token/token-table";
import { currentTimeMs } from "@/server/pages/clock";
import {
  SORT_NOTES,
  discoverHref,
  loadDiscover,
  sortIgnored,
  type DiscoverQuery,
} from "@/server/pages/discover";
import type { PageAccess } from "@/server/security/page-guard";

/** The data part of the Discover page. `page.tsx` calls guardPage() first and passes the proof. */
export async function DiscoverResults({
  access,
  query,
}: {
  access: PageAccess;
  query: DiscoverQuery;
}) {
  const result = await loadDiscover(access, query);
  const nowMs = currentTimeMs();

  if (!result.ok) {
    return (
      <LoadError
        code={result.error.code}
        retryAfterSeconds={result.error.retryAfterSeconds}
        retryHref={discoverHref(query)}
      />
    );
  }
  const { rows, hasNext, capped, total, skipped } = result.data;
  const sorted = !sortIgnored(query.q);

  return (
    <div className="space-y-4">
      {rows.length > 0 ? <MoversStrip rows={rows} /> : null}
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
      {rows.length === 0 ? (
        <EmptyResults
          q={query.q}
          resetHref={discoverHref({ sortBy: query.sortBy, sort: query.sort })}
          clearTypeHref={
            query.type !== "all" ? discoverHref({ ...query, type: "all", offset: 0 }) : undefined
          }
          firstPageHref={query.offset > 0 ? discoverHref({ ...query, offset: 0 }) : undefined}
        />
      ) : (
        <TokenTable rows={rows} nowMs={nowMs} sortQuery={sorted ? query : undefined} />
      )}
      {skipped > 0 ? (
        <p className="text-muted text-xs">
          {skipped} {skipped === 1 ? "entry was" : "entries were"} left out because{" "}
          {skipped === 1 ? "it" : "they"} failed validation.
        </p>
      ) : null}
      <Pager query={query} shown={rows.length} total={total} hasNext={hasNext} capped={capped} />
      <p className="text-muted text-xs">
        {sorted
          ? SORT_NOTES[query.sortBy]
          : "This search lists an account's launches by launch date, so the column headers do not sort it."}
      </p>
    </div>
  );
}
