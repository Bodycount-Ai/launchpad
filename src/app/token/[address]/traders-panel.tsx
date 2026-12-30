import { ErrorPanel } from "@/components/token/error-panel";
import { LoadError } from "@/components/token/load-error";
import { TradersNav, TradersView } from "@/components/token/traders-view";
import { currentTimeMs } from "@/server/pages/clock";
import { tradersHref } from "@/server/pages/token-query";
import { loadTopTraders } from "@/server/pages/traders";
import type { TraderPeriod, TraderSort } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The data part of the top traders tab. `page.tsx` calls guardPage() first, confirms the token
 * exists (loadTokenDetail) and only then renders this, passing the proof.
 */
export async function TradersPanel({
  access,
  address,
  period,
  sort,
}: {
  access: PageAccess;
  address: string;
  period: TraderPeriod;
  sort: TraderSort;
}) {
  const result = await loadTopTraders(access, address, period, sort);
  if (!result.ok) {
    const nav = <TradersNav address={address} period={period} sort={sort} />;
    if (result.error.code === "not_found") {
      return (
        <div className="space-y-4">
          {nav}
          <ErrorPanel title="No trader data">
            The data source has no trader information for this token.
          </ErrorPanel>
        </div>
      );
    }
    return (
      <div className="space-y-4">
        {nav}
        <LoadError
          code={result.error.code}
          retryAfterSeconds={result.error.retryAfterSeconds}
          retryHref={tradersHref(address, period, sort)}
        />
      </div>
    );
  }
  return (
    <TradersView
      snapshot={result.data}
      address={address}
      period={period}
      sort={sort}
      fetchedAt={result.fetchedAt}
      stale={result.stale}
      staleCause={result.staleCause}
      nowMs={currentTimeMs()}
    />
  );
}
