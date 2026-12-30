import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import {
  CREATOR_PAGE_SIZE,
  MAX_CREATOR_OFFSET,
  type ProviderErrorCode,
  type Token,
} from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

export { CREATOR_PAGE_SIZE, MAX_CREATOR_OFFSET };

export type CreatorTokens =
  | {
      ok: true;
      /** Tokens from this page of Clanker's list that Bodycount found on Base, in Clanker's order. */
      tokens: Token[];
      /** Addresses on this page that are not listed on Base (another chain), or could not be looked up. */
      notShown: number;
      lookupFailed: boolean;
      total: number | null;
      hasMore: boolean;
      stale: boolean;
    }
  | { ok: false; code: ProviderErrorCode };

/**
 * The tokens Clanker lists for a creator wallet. Clanker's creator search has no chain filter and
 * documents only each token's address, so every address is looked up in the Base token list (the
 * same exact-address match the token page uses) and only a match is shown. A token on another
 * chain, or one the lookup could not confirm, is counted in `notShown`, never guessed.
 */
export async function loadCreatorTokens(
  _access: PageAccess,
  rawWallet: string,
  offset: number,
): Promise<CreatorTokens> {
  void _access;
  const wallet = normalizeAddress(rawWallet);
  if (!wallet) return { ok: false, code: "invalid_request" };
  const provider = getTokenProvider();
  const page = await provider.getCreatorTokens(wallet, offset);
  if (!page.ok) return { ok: false, code: page.error.code };

  const addresses = page.data.addresses.slice(0, CREATOR_PAGE_SIZE);
  const found = await Promise.all(addresses.map((q) => provider.listTokens({ limit: 1, q })));
  const tokens: Token[] = [];
  let lookupFailed = false;
  let stale = page.stale;
  found.forEach((r, i) => {
    if (!r.ok) {
      lookupFailed = true;
      return;
    }
    stale ||= r.stale;
    const token = r.data.tokens.find((t) => t.address === addresses[i]);
    if (token) tokens.push(token);
  });
  return {
    ok: true,
    tokens,
    notShown: addresses.length - tokens.length,
    lookupFailed,
    total: page.data.total,
    hasMore: page.data.hasMore,
    stale,
  };
}
