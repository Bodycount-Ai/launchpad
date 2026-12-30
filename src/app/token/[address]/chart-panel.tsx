import { ChartView, TimeframeNav, type TimeframeHref } from "@/components/token/chart-view";
import { ErrorPanel } from "@/components/token/error-panel";
import { LoadError } from "@/components/token/load-error";
import { currentTimeMs } from "@/server/pages/clock";
import { loadCandles } from "@/server/pages/candles";
import { chartHref } from "@/server/pages/token-query";
import type { CandleResolution } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The data part of the chart tab. `page.tsx` calls guardPage() first, confirms the token exists
 * (loadTokenDetail) and only then renders this, passing the proof and the token's pool address.
 */
export async function ChartPanel({
  access,
  address,
  pool,
  resolution,
  hrefFor,
}: {
  access: PageAccess;
  address: string;
  /** From the token lookup; null when the source gave none. */
  pool: string | null;
  resolution: CandleResolution;
  /** Timeframe and retry links; the token page's chart tab when absent (the CSWAP page passes its own). */
  hrefFor?: TimeframeHref;
}) {
  if (!pool) {
    return (
      <ErrorPanel title="No chart for this token">
        The data source gave no pool for this token, so there is no candle data to ask for.
      </ErrorPanel>
    );
  }
  const result = await loadCandles(access, address, pool, resolution);
  if (!result.ok) {
    const nav = <TimeframeNav address={address} current={resolution} hrefFor={hrefFor} />;
    if (result.error.code === "not_found") {
      return (
        <div className="space-y-4">
          {nav}
          <ErrorPanel title="No chart data">
            The data source has no candle data for this token at this timeframe. Another timeframe
            may have some.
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
          retryHref={hrefFor ? hrefFor(resolution) : chartHref(address, resolution)}
        />
      </div>
    );
  }
  return (
    <ChartView
      series={result.data}
      address={address}
      resolution={resolution}
      fetchedAt={result.fetchedAt}
      stale={result.stale}
      staleCause={result.staleCause}
      nowMs={currentTimeMs()}
      hrefFor={hrefFor}
    />
  );
}
