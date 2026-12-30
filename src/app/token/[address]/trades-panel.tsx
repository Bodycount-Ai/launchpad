import Link from "next/link";
import { ErrorPanel } from "@/components/token/error-panel";
import { LoadError } from "@/components/token/load-error";
import { TradesView } from "@/components/token/trades-view";
import { currentTimeMs } from "@/server/pages/clock";
import { tradesHref } from "@/server/pages/token-query";
import { loadTrades } from "@/server/pages/trades";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The data part of the trades tab. `page.tsx` calls guardPage() first, confirms the token exists
 * (loadTokenDetail) and only then renders this, passing the proof.
 */
export async function TradesPanel({
  access,
  address,
  cursor,
}: {
  access: PageAccess;
  address: string;
  cursor?: string;
}) {
  const result = await loadTrades(access, address, cursor);
  if (!result.ok) {
    if (result.error.code === "not_found") {
      return (
        <ErrorPanel title="No trade data">
          The data source has no trade information for this token.
        </ErrorPanel>
      );
    }
    if (cursor && result.error.code === "invalid_request") {
      // Not a fault: Bodycount only follows cursors it handed out itself, and forgets them.
      return (
        <ErrorPanel title="This page of older trades is no longer available">
          <Link href={tradesHref(address)} prefetch={false} className="underline">
            Back to the newest trades
          </Link>
        </ErrorPanel>
      );
    }
    return (
      <LoadError
        code={result.error.code}
        retryAfterSeconds={result.error.retryAfterSeconds}
        retryHref={tradesHref(address, cursor)}
      />
    );
  }
  return (
    <TradesView
      page={result.data}
      address={address}
      cursor={cursor}
      fetchedAt={result.fetchedAt}
      stale={result.stale}
      staleCause={result.staleCause}
      nowMs={currentTimeMs()}
    />
  );
}
