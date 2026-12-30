import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import type { HoldersSnapshot, ProviderResult } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The holders tab's data. Call it only for a token already confirmed by the list lookup
 * (loadTokenDetail): failures are not cached, so unknown addresses would each cost an upstream
 * call. Requires proof of passing the page guard: see page-guard.ts.
 */
export async function loadHolders(
  _access: PageAccess,
  address: string,
): Promise<ProviderResult<HoldersSnapshot>> {
  void _access;
  const normalized = normalizeAddress(address);
  if (!normalized) return { ok: false, error: { code: "invalid_request" } };
  return getTokenProvider().getHolders(normalized);
}
