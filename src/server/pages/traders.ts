import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import type {
  ProviderResult,
  TraderPeriod,
  TradersSnapshot,
  TraderSort,
} from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The top traders tab's data for one period and ranking. Call it only for a token already
 * confirmed by the list lookup (loadTokenDetail): failures are not cached, so unknown addresses
 * would each cost an upstream call. The provider validates period and ranking again. Requires
 * proof of passing the page guard: see page-guard.ts.
 */
export async function loadTopTraders(
  _access: PageAccess,
  address: string,
  period: TraderPeriod,
  sort: TraderSort,
): Promise<ProviderResult<TradersSnapshot>> {
  void _access;
  const normalized = normalizeAddress(address);
  if (!normalized) return { ok: false, error: { code: "invalid_request" } };
  return getTokenProvider().getTopTraders(normalized, period, sort);
}
