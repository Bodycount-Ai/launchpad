import "server-only";

import { sanitizeDisplayText } from "@/lib/sanitize";
import type { TradeBlock } from "@/lib/trade/types";
import type { TokenTax } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";
import { getTokenNames, getTradeSupport } from "@/server/trade";

/**
 * A token Clanker's API does not list (yet), described from Base alone. It is shown only when the
 * trade resolver verifies, from the pinned registry, that the address is a Clanker v5 launch token
 * paired with native ETH; everything else stays "not found". Name and symbol are the token's own
 * name() and symbol(), sanitised, display only.
 */
export type NewTokenView =
  | {
      kind: "on_chain";
      address: `0x${string}`;
      name: string | null;
      symbol: string | null;
      /** The creator-set rates the hook stores, as percentages (not a total trading cost). */
      tax: TokenTax;
      /** A launch (anti-snipe) surcharge is in force at the read block. */
      surchargeActive: boolean;
      block: TradeBlock;
    }
  /** Base could not be checked just now (busy, an endpoint down, settings): try again. */
  | { kind: "unverifiable" }
  /** Not a Clanker v5 native-ETH launch token, as far as the chain shows. */
  | { kind: "not_found" };

const RATE_TO_PERCENT = 1_000_000; // 1e8 = 100%

/** Passing Base faults: worth a "try again". Anything else (no RPC settings, fixtures, a registry
 * or data problem) cannot be settled by retrying, so the page stays "not found" as before. */
const TRANSIENT = new Set(["busy", "rpc_unavailable", "rpc_disagreement", "block_reorged"]);

export async function loadNewToken(
  _access: PageAccess,
  address: `0x${string}`,
): Promise<NewTokenView> {
  void _access;
  const support = await getTradeSupport(address);
  if (support.status === "unsupported") return { kind: "not_found" };
  if (support.status === "unverifiable") {
    return TRANSIENT.has(support.reason) ? { kind: "unverifiable" } : { kind: "not_found" };
  }
  const names = await getTokenNames(address);
  const clean = (text: string | null | undefined, max: number) => {
    const out = text ? sanitizeDisplayText(text, max) : "";
    return out.length > 0 ? out : null;
  };
  return {
    kind: "on_chain",
    address: support.token,
    name: clean(names?.name, 80),
    symbol: clean(names?.symbol, 20),
    tax: {
      buyPercent: support.tax.buyRate / RATE_TO_PERCENT,
      sellPercent: support.tax.sellRate / RATE_TO_PERCENT,
    },
    surchargeActive: support.effectiveBuy.surchargeRate !== "0",
    block: support.block,
  };
}
