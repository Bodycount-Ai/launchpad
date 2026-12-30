import "server-only";

import { CHART_CANDLES } from "@/lib/chart";
import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import type { CandleResolution, CandleSeries, ProviderResult } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The chart tab's data: the newest CHART_CANDLES candles at one timeframe. Call it only for a
 * token already confirmed by the list lookup (loadTokenDetail), with the pool address from that
 * lookup. The provider validates the pool, timeframe and count again and serves repeats from its
 * short cache. Requires proof of passing the page guard: see page-guard.ts.
 */
export async function loadCandles(
  _access: PageAccess,
  address: string,
  pool: string,
  resolution: CandleResolution,
): Promise<ProviderResult<CandleSeries>> {
  void _access;
  const token = normalizeAddress(address);
  if (!token) return { ok: false, error: { code: "invalid_request" } };
  return getTokenProvider().getCandles({ token, pool, resolution, countback: CHART_CANDLES });
}
