import type { TradeQuote, TradeQuoteRefusedReason, TradeUnverifiableReason } from "./types";

/**
 * Helpers for the read-only quote preview. Nothing here can build or send a transaction. The
 * server's answer is validated again before anything is shown: a response that does not have
 * the expected shape is "unavailable", never a guess.
 */

const WEI_PER_ETH_DIGITS = 18;
const MAX_INPUT_LENGTH = 24;

/**
 * An ETH amount typed by the user, as wei. Decimal digits only, at most 18 decimals, greater than
 * zero. Returns null for anything else (no signs, exponents, separators or whitespace inside).
 */
export function parseEthToWei(text: string): bigint | null {
  const t = text.trim();
  if (t.length === 0 || t.length > MAX_INPUT_LENGTH) return null;
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(t);
  if (!m) return null;
  const frac = (m[2] ?? "").padEnd(WEI_PER_ETH_DIGITS, "0");
  const wei = BigInt(m[1]) * BigInt(10) ** BigInt(WEI_PER_ETH_DIGITS) + BigInt(frac);
  return wei > BigInt(0) ? wei : null;
}

/** A slippage value typed by the user, in whole bps. The server enforces the real bounds. */
export function parseSlippageBps(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,5}$/.test(t)) return null;
  return Number(t);
}

/** Basis points (already two-decimal, rounded up by the server) as a percentage string. */
export function formatBpsAsPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

/** What the user asked for. Every answer is checked against it before anything is shown. */
export interface QuoteRequestIdentity {
  /** Lower-case 0x address of the token the page is about. */
  token: string;
  /** Decimal wei string exactly as sent. */
  amountIn: string;
  slippageBps: number;
}

/** A token address is only ever put in a request path in this exact form. */
const PREVIEW_ADDRESS = /^0x[0-9a-f]{40}$/;
export const isPreviewableAddress = (address: string): boolean => PREVIEW_ADDRESS.test(address);

// Shape checks, shared with the sell preview's parser (sell-view.ts).
export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const isWei = (v: unknown): v is string =>
  typeof v === "string" && /^(0|[1-9]\d{0,40})$/.test(v);
export const isAddr = (v: unknown): v is string =>
  typeof v === "string" && /^0x[0-9a-f]{40}$/.test(v);

const REFUSED: readonly TradeQuoteRefusedReason[] = [
  "tax_too_high",
  "surcharge_active",
  "price_impact_too_high",
  "insufficient_liquidity",
  "amount_above_limit",
];
export const UNVERIFIABLE: readonly TradeUnverifiableReason[] = [
  "rpc_unavailable",
  "rpc_disagreement",
  "chain_mismatch",
  "insufficient_endpoints",
  "registry_mismatch",
  "inconsistent_onchain_data",
  "fixture_mode",
  "block_reorged",
  "stale_chain",
  "quote_failed",
  "price_impact_unverified",
  "policy_misconfigured",
  "busy",
  "quote_expired",
  "calldata_verification_failed",
  "simulation_failed",
  "simulation_mismatch",
];

export function validFees(v: unknown): boolean {
  return (
    isObj(v) &&
    isNum(v.combinedBps) &&
    isNum(v.quoteBps) &&
    isNum(v.burnBps) &&
    isNum(v.surchargeBps)
  );
}
export function validPolicy(v: unknown): boolean {
  return (
    isObj(v) &&
    isNum(v.maxTaxBps) &&
    isNum(v.maxSurchargeBps) &&
    isNum(v.maxPriceImpactBps) &&
    isNum(v.warnPriceImpactBps) &&
    isWei(v.maxAmountInWei)
  );
}

/**
 * Validate the quote route's JSON. Returns null for anything that is not exactly the documented
 * shape, which the panel shows as an unusable answer.
 */
export function parseQuoteResponse(
  value: unknown,
  expected: QuoteRequestIdentity,
): TradeQuote | null {
  if (!isObj(value) || !isAddr(value.token)) return null;
  // The answer must be about the token that was asked for, whatever its status.
  if (value.token !== expected.token) return null;
  switch (value.status) {
    case "quoted": {
      const ok =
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
        Number.isInteger(value.quotedAt) &&
        Number.isInteger(value.expiresAt) &&
        (value.expiresAt as number) - (value.quotedAt as number) === value.validForSeconds &&
        isNum(value.totalShortfallBps) &&
        isNum(value.priceImpactBps) &&
        validFees(value.fees) &&
        validPolicy(value.policy) &&
        Array.isArray(value.warnings) &&
        value.warnings.every((w) => w === "price_impact_above_warning");
      return ok ? (value as unknown as TradeQuote) : null;
    }
    case "refused": {
      const ok =
        Array.isArray(value.reasons) &&
        value.reasons.length > 0 &&
        value.reasons.every((r) => REFUSED.includes(r as TradeQuoteRefusedReason)) &&
        validPolicy(value.policy) &&
        (value.fees === undefined || validFees(value.fees)) &&
        (value.priceImpactBps === undefined || isNum(value.priceImpactBps));
      return ok ? (value as unknown as TradeQuote) : null;
    }
    case "unsupported":
      return typeof value.reason === "string" ? (value as unknown as TradeQuote) : null;
    case "unverifiable":
      return UNVERIFIABLE.includes(value.reason as TradeUnverifiableReason)
        ? (value as unknown as TradeQuote)
        : null;
    default:
      return null;
  }
}

/** Plain-language text for each refusal. Fixed strings: nothing from the response is echoed. */
export const REFUSED_TEXT: Record<TradeQuoteRefusedReason, string> = {
  tax_too_high: "The combined buy tax at this moment is above the preview limit.",
  surcharge_active: "A launch-time anti-snipe surcharge is in force right now.",
  price_impact_too_high: "The price impact of this amount is above the preview limit.",
  insufficient_liquidity: "The pool cannot fill this amount.",
  amount_above_limit: "This amount is above the preview's maximum ETH input.",
};

export const UNVERIFIABLE_TEXT: Record<TradeUnverifiableReason, string> = {
  rpc_unavailable: "The chain could not be read right now.",
  rpc_disagreement: "The chain data sources disagreed, so nothing is shown.",
  chain_mismatch: "A data source was not on Base, so nothing is shown.",
  insufficient_endpoints: "Not enough independent chain data sources are configured.",
  registry_mismatch: "A contract no longer matches what was verified, so nothing is shown.",
  inconsistent_onchain_data: "The on-chain numbers did not add up, so nothing is shown.",
  fixture_mode: "Quotes are not available in test-data mode.",
  block_reorged: "The chain changed while this was checked, so nothing is shown. Try again.",
  stale_chain: "The chain data was out of date, so nothing is shown.",
  quote_failed: "The quote could not be produced or checked.",
  price_impact_unverified:
    "The price impact could not be independently verified, so no figure is shown.",
  policy_misconfigured: "The server's trade settings are invalid, so trade previews are off.",
  busy: "Too many previews are running. Try again in a moment.",
  quote_expired: "The quote ran out of time before it could be checked.",
  calldata_verification_failed: "The transaction could not be verified, so nothing is shown.",
  simulation_failed: "The transaction did not run to completion in a simulation.",
  simulation_mismatch: "The simulation did not match the quote, so nothing is shown.",
};

export const UNSUPPORTED_TEXT =
  "This token is outside what can be previewed: only verified Clanker v5 tokens paired with ETH on Base.";

/** The route's 503 body, `{ error: "unverifiable", reason, retryAfter }`, as an unverifiable result. */
export function parseUnverifiableEnvelope(value: unknown, token: string): TradeQuote | null {
  if (!isObj(value) || value.error !== "unverifiable") return null;
  if (!UNVERIFIABLE.includes(value.reason as TradeUnverifiableReason)) return null;
  if (!isAddr(token)) return null;
  return {
    status: "unverifiable",
    token: token as `0x${string}`,
    reason: value.reason as TradeUnverifiableReason,
  };
}

// ---- expiry ------------------------------------------------------------------------------------

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The server stamps `fetchedAt` after the quote; it may not be earlier than the quote (1 s grace). */
const SERVER_CLOCK_GRACE_MS = 2_000;

/**
 * The server's own time from the route's `fetchedAt`, in ms, or null if it is missing, malformed
 * or earlier than the quote it came with (the answer is then not trusted at all).
 */
export function serverTimeMs(fetchedAt: unknown, quotedAtSeconds: number): number | null {
  if (typeof fetchedAt !== "string" || !ISO_MS.test(fetchedAt)) return null;
  const ms = Date.parse(fetchedAt);
  if (!Number.isFinite(ms)) return null;
  return ms < quotedAtSeconds * 1000 - SERVER_CLOCK_GRACE_MS ? null : ms;
}

/**
 * One answer's place on the server's clock, as an UPPER bound on the server's time, so that a quote
 * can only ever look older than it is, never newer.
 *
 * The server stamps `fetchedAt` after it received the request and before the answer left, so the
 * server's time at receipt is at most `fetchedAt` plus everything that happened between sending the
 * request and receiving the answer: the whole round trip, measured here. (Measuring only the offset
 * `fetchedAt - receipt` would be wrong: the answer's travel time is then absorbed into the offset
 * and a slow answer would be handed that time back.) The round trip also includes the server's own
 * processing, so the bound is loose by that much: a quote can expire a little early, never late.
 */
export interface ExpiryAnchor {
  /** Upper bound on the server's clock (ms since epoch) at the moment of receipt. */
  serverUpperMs: number;
  /** This device's monotonic clock (performance.now) and wall clock (Date.now) at receipt. */
  perfMs: number;
  wallMs: number;
}

/**
 * Both device clocks are read at the send and at the receipt; the longer of the two intervals is
 * the round trip. The wall clock alone could be set backwards, and the monotonic clock may stop
 * while a device sleeps, so the larger reading always wins and neither can shorten the time spent.
 */
export function makeExpiryAnchor(p: {
  serverFetchedMs: number;
  sentPerfMs: number;
  sentWallMs: number;
  receivedPerfMs: number;
  receivedWallMs: number;
}): ExpiryAnchor {
  const roundTrip = Math.max(p.receivedPerfMs - p.sentPerfMs, p.receivedWallMs - p.sentWallMs, 0);
  return {
    serverUpperMs: p.serverFetchedMs + roundTrip,
    perfMs: p.receivedPerfMs,
    wallMs: p.receivedWallMs,
  };
}

/**
 * Milliseconds until the server's `expiresAt` (zero or less: expired). Time since receipt is again
 * the larger of the two device clocks' readings, so setting the device clock forward, or letting it
 * sleep, expires the quote sooner, and setting it backward cannot extend it. The device's idea of
 * the date never enters: only differences of its own readings do.
 */
export function msUntilExpiry(
  expiresAtSeconds: number,
  anchor: ExpiryAnchor,
  nowPerfMs: number,
  nowWallMs: number,
): number {
  const since = Math.max(nowPerfMs - anchor.perfMs, nowWallMs - anchor.wallMs, 0);
  return expiresAtSeconds * 1000 - (anchor.serverUpperMs + since);
}
