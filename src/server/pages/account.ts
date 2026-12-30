import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { loadDiscover } from "@/server/pages/discover";
import type { ProviderResult, TokenTax } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/** How many tokens the account page checks: one Discover page, ranked by 24h volume. */
export const KNOWN_TOKEN_COUNT = 20;

/** A token the account page checks, with the facts that must show wherever a token is shown. */
export interface KnownTokenFacts {
  /** Lower-case 0x address. */
  address: string;
  name: string;
  symbol: string;
  tax: TokenTax | null;
  warnings: string[] | null;
}

export interface KnownTokenSet {
  tokens: KnownTokenFacts[];
}

/**
 * The bounded list of tokens the account page checks balances for: the top tokens by 24h volume
 * from the same cached list the Discover page uses (no extra upstream call of its own). It is a
 * list Bodycount knows about, NOT everything a wallet might hold. Requires proof of passing the
 * page guard: see page-guard.ts.
 */
export async function loadKnownTokens(access: PageAccess): Promise<ProviderResult<KnownTokenSet>> {
  const result = await loadDiscover(access, {
    sortBy: "volume-h24",
    sort: "desc",
    type: "all",
    offset: 0,
  });
  if (!result.ok) return result;
  const seen = new Set<string>();
  const tokens: KnownTokenFacts[] = [];
  for (const { token } of result.data.rows) {
    const address = normalizeAddress(token.address);
    if (!address || seen.has(address) || tokens.length >= KNOWN_TOKEN_COUNT) continue;
    seen.add(address);
    tokens.push({
      address,
      name: token.name,
      symbol: token.symbol,
      tax: token.tax,
      warnings: token.warnings,
    });
  }
  return { ...result, data: { tokens } };
}
