import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import type { ProviderErrorCode, Token, TokenMarket } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

export type TokenDetail =
  | {
      ok: true;
      token: Token;
      /** Freshest market numbers we have: the market endpoint, else the list row. null = none. */
      market: TokenMarket | null;
      /** True when the market endpoint failed, so the numbers (if any) come from the list row. */
      marketLookupFailed: boolean;
      stale: boolean;
      staleCause?: "local_budget" | "upstream";
    }
  | { ok: false; code: ProviderErrorCode };

/**
 * The source has no "get one token" call. The documented way is a search by token address, but a
 * search also matches wallets and pools, so the result is accepted only if its address is exactly
 * the one requested. Anything else is "not found".
 */
export async function loadTokenDetail(
  _access: PageAccess,
  rawAddress: string,
): Promise<TokenDetail> {
  void _access;
  const address = normalizeAddress(rawAddress);
  if (!address) return { ok: false, code: "invalid_request" };

  const provider = getTokenProvider();
  const [found, market] = await Promise.all([
    provider.listTokens({ limit: 1, q: address }),
    provider.getMarket(address),
  ]);

  if (!found.ok) return { ok: false, code: found.error.code };
  const token = found.data.tokens.find((t) => t.address === address);
  if (!token) return { ok: false, code: "not_found" };

  // The source failing outranks our own limit as the reason to tell the visitor.
  const causes = [found, market].flatMap((r) => (r.ok && r.stale ? [r.staleCause] : []));
  const staleCause = causes.length
    ? causes.includes("upstream") || causes.includes(undefined)
      ? "upstream"
      : "local_budget"
    : undefined;

  return {
    ok: true,
    token,
    market: market.ok ? (market.data.market ?? token.market) : token.market,
    marketLookupFailed: !market.ok,
    stale: found.stale || (market.ok && market.stale),
    staleCause,
  };
}
