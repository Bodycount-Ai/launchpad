import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import type { ProviderResult, TradesPage } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The trades tab's data: the newest page, or the page after `cursor`. Call it only for a token
 * already confirmed by the list lookup (loadTokenDetail). The provider sends a cursor upstream
 * only if this process issued it; anything else is `invalid_request` without an upstream call.
 * Requires proof of passing the page guard: see page-guard.ts.
 */
export async function loadTrades(
  _access: PageAccess,
  address: string,
  cursor?: string,
): Promise<ProviderResult<TradesPage>> {
  void _access;
  const normalized = normalizeAddress(address);
  if (!normalized) return { ok: false, error: { code: "invalid_request" } };
  return getTokenProvider().getTrades(normalized, cursor);
}
