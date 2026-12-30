import { UNVERIFIABLE, isAddr, isNum, isObj, isWei, validFees, validPolicy } from "./quote-view";
import type {
  TradeSellMissing,
  TradeSellPreview,
  TradeSellRefusedReason,
  TradeUnverifiableReason,
} from "./types";

/**
 * Helpers for the read-only SELL preview. Nothing here can approve, sign or send anything. The
 * server's answer is validated again before anything is shown: an answer that is not exactly the
 * documented shape, or is about another token, amount, slippage or seller, is "unavailable".
 */

/** What the user asked for. Every answer is checked against it before anything is shown. */
export interface SellRequestIdentity {
  /** Lower-case 0x address of the token the page is about. */
  token: string;
  /** Decimal token units exactly as sent. */
  amountIn: string;
  slippageBps: number;
  /** Lower-case 0x address of the seller exactly as sent. */
  sender: string;
}

/** The seller address typed by the user, in the one form it is sent in, or null. */
export function parseSellerAddress(text: string): `0x${string}` | null {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return null;
  const lower = t.toLowerCase() as `0x${string}`;
  return /^0x0{40}$/.test(lower) ? null : lower;
}

const SELL_REFUSED: readonly TradeSellRefusedReason[] = [
  "tax_too_high",
  "surcharge_active",
  "price_impact_too_high",
  "insufficient_liquidity",
  "amount_above_limit",
  "shortfall_too_high",
];
const MISSING: readonly TradeSellMissing[] = [
  "token_balance",
  "token_approval_to_permit2",
  "permit2_allowance",
  "permit2_allowance_expiry",
];
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
/**
 * A decimal allowance that fits `bits` bits. Allowances are often far wider than any amount
 * (`isWei`): an "unlimited" ERC-20 approval is the uint256 maximum, and Permit2 allows up to the
 * uint160 maximum. An account with such an approval must still get a usable answer.
 */
const isAllowance = (v: unknown, bits: number): v is string =>
  typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v) && BigInt(v) < BigInt(1) << BigInt(bits);

export function validReadiness(v: unknown): boolean {
  if (!isObj(v) || !isObj(v.permit2Allowance) || !Array.isArray(v.missing)) return false;
  const p = v.permit2Allowance;
  const missing = v.missing as unknown[];
  return (
    isWei(v.balance) &&
    isAllowance(v.tokenAllowanceToPermit2, 256) &&
    isAllowance(p.amount, 160) &&
    isInt(p.expiration) &&
    isInt(p.nonce) &&
    missing.every((m) => MISSING.includes(m as TradeSellMissing)) &&
    new Set(missing).size === missing.length &&
    typeof v.ready === "boolean" &&
    v.ready === (missing.length === 0)
  );
}

/**
 * Validate the sell-preview route's JSON. Returns null for anything that is not exactly the
 * documented shape, which the panel shows as an unusable answer.
 */
export function parseSellPreviewResponse(
  value: unknown,
  expected: SellRequestIdentity,
): TradeSellPreview | null {
  if (!isObj(value) || !isAddr(value.token)) return null;
  if (value.token !== expected.token) return null;
  switch (value.status) {
    case "sell_previewed": {
      const sim = value.simulation;
      const readiness = value.readiness;
      const ok =
        value.side === "sell" &&
        value.sender === expected.sender &&
        // the server never returns the raw sell transaction; refuse an answer that carries one
        !("transaction" in value) &&
        isObj(value.block) &&
        isNum(value.validForSeconds) &&
        value.validForSeconds > 0 &&
        value.validForSeconds <= 60 &&
        isWei(value.amountIn) &&
        value.amountIn === expected.amountIn &&
        isWei(value.expectedOut) &&
        isWei(value.minReceived) &&
        isWei(value.spotOut) &&
        isNum(value.slippageBps) &&
        value.slippageBps === expected.slippageBps &&
        isInt(value.quotedAt) &&
        isInt(value.expiresAt) &&
        (value.expiresAt as number) - (value.quotedAt as number) === value.validForSeconds &&
        isInt(value.deadline) &&
        isNum(value.totalShortfallBps) &&
        value.priceImpactBps === null &&
        validFees(value.fees) &&
        validPolicy(value.policy) &&
        Array.isArray(value.warnings) &&
        value.warnings.every((w) => w === "shortfall_above_warning") &&
        validReadiness(readiness) &&
        isObj(sim) &&
        sim.control === "reproduced_quote" &&
        sim.simulatedOut === value.expectedOut &&
        // the exact sell ran exactly when the seller was ready
        sim.full === ((readiness as { ready: boolean }).ready ? "succeeded" : "skipped_not_ready");
      return ok ? (value as unknown as TradeSellPreview) : null;
    }
    case "refused": {
      const ok =
        value.side === "sell" &&
        Array.isArray(value.reasons) &&
        value.reasons.length > 0 &&
        value.reasons.every((r) => SELL_REFUSED.includes(r as TradeSellRefusedReason)) &&
        validPolicy(value.policy) &&
        (value.fees === undefined || validFees(value.fees)) &&
        (value.totalShortfallBps === undefined || isNum(value.totalShortfallBps));
      return ok ? (value as unknown as TradeSellPreview) : null;
    }
    case "unsupported":
      return typeof value.reason === "string" ? (value as unknown as TradeSellPreview) : null;
    case "unverifiable":
      return UNVERIFIABLE.includes(value.reason as TradeUnverifiableReason)
        ? (value as unknown as TradeSellPreview)
        : null;
    default:
      return null;
  }
}

/** Plain-language text for each refusal. Fixed strings: nothing from the response is echoed. */
export const SELL_REFUSED_TEXT: Record<TradeSellRefusedReason, string> = {
  tax_too_high: "The combined sell tax at this moment is above the preview limit.",
  surcharge_active: "A launch-time surcharge on sells is in force right now.",
  price_impact_too_high: "The price impact of this amount is above the preview limit.",
  insufficient_liquidity: "The pool cannot fill this amount.",
  amount_above_limit: "The ETH this sell would pay out is above the preview's maximum.",
  shortfall_too_high:
    "This sell would get much less than the spot value: more than the tax and price-impact limits together.",
};

/** What the seller would still have to do. This page cannot do any of it. */
export const SELL_MISSING_TEXT: Record<TradeSellMissing, string> = {
  token_balance: "The seller holds fewer tokens than this amount.",
  token_approval_to_permit2: "The seller has not approved Permit2 to move this many tokens.",
  permit2_allowance:
    "The seller has not allowed the Universal Router to use this many tokens through Permit2.",
  permit2_allowance_expiry: "The seller's Permit2 allowance expires before the sell's deadline.",
};
