import "server-only";

import {
  normalizeAddress,
  normalizeTxHash,
  parseBoundedInt,
  parseEnum,
  parseSearchQuery,
} from "@/lib/validation";
import type { ListTokensParams } from "@/server/providers/types";
import type { TradeTxKind } from "@/lib/trade/types";
import {
  MIN_AMOUNT_IN_WEI,
  SEND_SLIPPAGE_MAX_BPS,
  SELL_SLIPPAGE_DEFAULT_BPS,
  SELL_SLIPPAGE_MAX_BPS,
  SLIPPAGE_DEFAULT_BPS,
  SLIPPAGE_MAX_BPS,
  SLIPPAGE_MIN_BPS,
} from "@/server/trade/config";

export type Parsed<T> = { ok: true; value: T } | { ok: false };

const bad = { ok: false } as const;

/** Reject unknown parameters and repeated ones, so one request has exactly one meaning. */
function strictParams(url: URL, allowed: readonly string[]): URLSearchParams | null {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || seen.has(key)) return null;
    seen.add(key);
  }
  return url.searchParams;
}

const SORTS = ["market-cap", "volume-h24", "deployed-at", "trending"] as const;
const TYPES = ["all", "standard", "tax"] as const;
const DEFAULT_LIMIT = 10;

export function parseListQuery(request: Request): Parsed<ListTokensParams> {
  const params = strictParams(new URL(request.url), ["limit", "cursor", "sortBy", "type", "q"]);
  if (!params) return bad;

  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? DEFAULT_LIMIT : parseBoundedInt(rawLimit, 1, 20);
  if (limit === null) return bad;

  const out: ListTokensParams = { limit };

  const cursor = params.get("cursor");
  if (cursor !== null) {
    if (!/^[A-Za-z0-9_\-+/=.]{1,2048}$/.test(cursor)) return bad;
    out.cursor = cursor;
  }
  const sortBy = params.get("sortBy");
  if (sortBy !== null) {
    const v = parseEnum(sortBy, SORTS);
    if (!v) return bad;
    out.sortBy = v;
  }
  const type = params.get("type");
  if (type !== null) {
    const v = parseEnum(type, TYPES);
    if (!v) return bad;
    out.type = v;
  }
  const q = params.get("q");
  if (q !== null) {
    const v = parseSearchQuery(q);
    if (!v || v.length < 2) return bad;
    out.q = v;
  }
  return { ok: true, value: out };
}

/** No query parameters are accepted at all. */
export function parseNoQuery(request: Request): Parsed<null> {
  return strictParams(new URL(request.url), []) ? { ok: true, value: null } : bad;
}

/**
 * Token address from `/api/tokens/<address>/market`. Read from the pathname because protectedGet
 * hands handlers only the Request. Anything but that exact shape is rejected.
 */
export function parseMarketRequest(request: Request): Parsed<string> {
  const url = new URL(request.url);
  if (!strictParams(url, [])) return bad;
  const parts = url.pathname.split("/");
  // ["", "api", "tokens", "<address>", "market"]
  if (parts.length !== 5 || parts[1] !== "api" || parts[2] !== "tokens" || parts[4] !== "market") {
    return bad;
  }
  const address = normalizeAddress(parts[3]);
  return address ? { ok: true, value: address } : bad;
}

/** Token address from `/api/tokens/<address>/trade-support`; same strictness as the market route. */
export function parseTradeSupportRequest(request: Request): Parsed<`0x${string}`> {
  const url = new URL(request.url);
  if (!strictParams(url, [])) return bad;
  const parts = url.pathname.split("/");
  // ["", "api", "tokens", "<address>", "trade-support"]
  if (
    parts.length !== 5 ||
    parts[1] !== "api" ||
    parts[2] !== "tokens" ||
    parts[4] !== "trade-support"
  ) {
    return bad;
  }
  const address = normalizeAddress(parts[3]);
  return address ? { ok: true, value: address } : bad;
}

export interface TradeQuoteRequest {
  token: `0x${string}`;
  /** Wei of ETH to spend. */
  amountIn: bigint;
  slippageBps: number;
}

/**
 * `/api/tokens/<address>/quote?amountIn=<wei>&slippageBps=<n>`. `amountIn` is a plain decimal wei
 * string (no sign, no leading zero, no exponent, no fraction), at least 0.000001 ETH; it is parsed
 * with BigInt and never passes through a float. `slippageBps` is optional, 10 to 1000. Unknown or
 * repeated parameters are rejected. The upper limit on the amount is server policy, applied by the
 * quote engine (it answers `refused`, not `invalid_request`).
 */
export function parseTradeQuoteRequest(request: Request): Parsed<TradeQuoteRequest> {
  const url = new URL(request.url);
  const params = strictParams(url, ["amountIn", "slippageBps"]);
  if (!params) return bad;
  const parts = url.pathname.split("/");
  // ["", "api", "tokens", "<address>", "quote"]
  if (parts.length !== 5 || parts[1] !== "api" || parts[2] !== "tokens" || parts[4] !== "quote") {
    return bad;
  }
  const token = normalizeAddress(parts[3]);
  if (!token) return bad;

  const rawAmount = params.get("amountIn");
  if (rawAmount === null || !/^[1-9][0-9]{0,24}$/.test(rawAmount)) return bad;
  const amountIn = BigInt(rawAmount);
  if (amountIn < MIN_AMOUNT_IN_WEI) return bad;

  const rawSlippage = params.get("slippageBps");
  const slippageBps =
    rawSlippage === null
      ? SLIPPAGE_DEFAULT_BPS
      : parseBoundedInt(rawSlippage, SLIPPAGE_MIN_BPS, SLIPPAGE_MAX_BPS);
  if (slippageBps === null) return bad;

  return { ok: true, value: { token: token as `0x${string}`, amountIn, slippageBps } };
}

export interface TradeSimulationRequest extends TradeQuoteRequest {
  /** The address the simulation runs as. An unauthenticated claim: it is only ever simulated as. */
  sender: `0x${string}`;
}

/**
 * `/api/tokens/<address>/simulate?amountIn=<wei>&sender=<address>&slippageBps=<n>`. Same strict
 * rules as the quote request, plus a required `sender`: a well-formed, non-zero address. Which
 * addresses may not be a sender (the token, pinned contracts) is decided by the engine, which also
 * knows the token's pool.
 */
export function parseTradeSimulationRequest(request: Request): Parsed<TradeSimulationRequest> {
  const url = new URL(request.url);
  const params = strictParams(url, ["amountIn", "slippageBps", "sender"]);
  if (!params) return bad;
  const parts = url.pathname.split("/");
  if (
    parts.length !== 5 ||
    parts[1] !== "api" ||
    parts[2] !== "tokens" ||
    parts[4] !== "simulate"
  ) {
    return bad;
  }
  const token = normalizeAddress(parts[3]);
  if (!token) return bad;
  const rawAmount = params.get("amountIn");
  if (rawAmount === null || !/^[1-9][0-9]{0,24}$/.test(rawAmount)) return bad;
  const amountIn = BigInt(rawAmount);
  if (amountIn < MIN_AMOUNT_IN_WEI) return bad;
  const rawSlippage = params.get("slippageBps");
  const slippageBps =
    rawSlippage === null
      ? SLIPPAGE_DEFAULT_BPS
      : parseBoundedInt(rawSlippage, SLIPPAGE_MIN_BPS, SLIPPAGE_MAX_BPS);
  if (slippageBps === null) return bad;
  const sender = normalizeAddress(params.get("sender"));
  if (!sender || BigInt(sender) === BigInt(0)) return bad;
  return {
    ok: true,
    value: { token: token as `0x${string}`, amountIn, slippageBps, sender },
  };
}

/**
 * `/api/tokens/<address>/prepare-buy?amountIn=<wei>&sender=<address>&slippageBps=<n>` (Phase 4.5b
 * PR A, fork mode only). Same strict rules as the simulation request, with the D2 send cap on
 * slippage: at most 3% (default 1%).
 */
export function parsePrepareBuyRequest(request: Request): Parsed<TradeSimulationRequest> {
  const url = new URL(request.url);
  const params = strictParams(url, ["amountIn", "slippageBps", "sender"]);
  if (!params) return bad;
  const parts = url.pathname.split("/");
  if (
    parts.length !== 5 ||
    parts[1] !== "api" ||
    parts[2] !== "tokens" ||
    parts[4] !== "prepare-buy"
  ) {
    return bad;
  }
  const token = normalizeAddress(parts[3]);
  if (!token) return bad;
  const rawAmount = params.get("amountIn");
  if (rawAmount === null || !/^[1-9][0-9]{0,24}$/.test(rawAmount)) return bad;
  const amountIn = BigInt(rawAmount);
  if (amountIn < MIN_AMOUNT_IN_WEI) return bad;
  const rawSlippage = params.get("slippageBps");
  const slippageBps =
    rawSlippage === null
      ? SLIPPAGE_DEFAULT_BPS
      : parseBoundedInt(rawSlippage, SLIPPAGE_MIN_BPS, SEND_SLIPPAGE_MAX_BPS);
  if (slippageBps === null) return bad;
  const sender = normalizeAddress(params.get("sender"));
  if (!sender || BigInt(sender) === BigInt(0)) return bad;
  return {
    ok: true,
    value: { token: token as `0x${string}`, amountIn, slippageBps, sender },
  };
}

/**
 * Which kind of sent transaction a status request is about (Phase 4.5b PR C adds the sell and its
 * two exact-amount approvals; the PR #33 follow-up adds the two exact-zero revocations). A transaction only counts as that kind if its target and calldata
 * say so (tx-status.ts); the parameter only says what to check it against.
 */
export const TX_KINDS: readonly TradeTxKind[] = [
  "buy",
  "sell",
  "token_approval",
  "permit2_approval",
  "token_revoke",
  "permit2_revoke",
];

export interface TradeTxStatusRequest {
  hash: `0x${string}`;
  account: `0x${string}`;
  token: `0x${string}`;
  kind: TradeTxKind;
}

/**
 * `/api/tx/<hash>?account=<address>&token=<address>[&kind=<kind>]`: a 32-byte hash, two non-zero
 * addresses, and one of `TX_KINDS` (`buy` when absent, as in PR A).
 */
export function parseTxStatusRequest(request: Request): Parsed<TradeTxStatusRequest> {
  const url = new URL(request.url);
  const params = strictParams(url, ["account", "token", "kind"]);
  if (!params) return bad;
  const parts = url.pathname.split("/");
  if (parts.length !== 4 || parts[1] !== "api" || parts[2] !== "tx") return bad;
  const hash = normalizeTxHash(parts[3]);
  if (!hash) return bad;
  const account = normalizeAddress(params.get("account"));
  const token = normalizeAddress(params.get("token"));
  if (!account || !token || BigInt(account) === BigInt(0) || BigInt(token) === BigInt(0)) {
    return bad;
  }
  const rawKind = params.get("kind");
  const kind = rawKind === null ? "buy" : TX_KINDS.find((k) => k === rawKind);
  if (kind === undefined) return bad;
  return {
    ok: true,
    value: { hash, account, token, kind },
  };
}

export interface SellPreviewRequest {
  token: `0x${string}`;
  /** Token units to sell (18 decimals), not wei of ETH. */
  amountIn: bigint;
  slippageBps: number;
  /** An unauthenticated address claim: only simulated as, and only its public position is read. */
  sender: `0x${string}`;
}

/**
 * `/api/tokens/<address>/sell-preview?amountIn=<token units>&sender=<address>&slippageBps=<n>`.
 * The same strict rules as the simulation request, except: `amountIn` is in the token's base units
 * (18 decimals), and `slippageBps` is 10 to 300, 100 by default (owner decision D2). The ETH limit
 * applies to the expected output and is server policy (the engine answers `refused`).
 */
export function parseSellPreviewRequest(request: Request): Parsed<SellPreviewRequest> {
  return parseSellRequest(request, "sell-preview");
}

/**
 * `/api/tokens/<address>/prepare-sell?...` (Phase 4.5b PR C, fork mode only): exactly the same
 * parameters and bounds as the sell preview (D2: slippage 10 to 300 bps, 100 by default).
 */
export function parsePrepareSellRequest(request: Request): Parsed<SellPreviewRequest> {
  return parseSellRequest(request, "prepare-sell");
}

function parseSellRequest(
  request: Request,
  route: "sell-preview" | "prepare-sell",
): Parsed<SellPreviewRequest> {
  const url = new URL(request.url);
  const params = strictParams(url, ["amountIn", "slippageBps", "sender"]);
  if (!params) return bad;
  const parts = url.pathname.split("/");
  if (parts.length !== 5 || parts[1] !== "api" || parts[2] !== "tokens" || parts[4] !== route) {
    return bad;
  }
  const token = normalizeAddress(parts[3]);
  if (!token) return bad;
  const rawAmount = params.get("amountIn");
  // Token units, not wei: up to 30 digits (10^12 whole tokens, above any Clanker supply).
  if (rawAmount === null || !/^[1-9][0-9]{0,29}$/.test(rawAmount)) return bad;
  const amountIn = BigInt(rawAmount);
  if (amountIn < MIN_AMOUNT_IN_WEI) return bad;
  const rawSlippage = params.get("slippageBps");
  const slippageBps =
    rawSlippage === null
      ? SELL_SLIPPAGE_DEFAULT_BPS
      : parseBoundedInt(rawSlippage, SLIPPAGE_MIN_BPS, SELL_SLIPPAGE_MAX_BPS);
  if (slippageBps === null) return bad;
  const sender = normalizeAddress(params.get("sender"));
  if (!sender || BigInt(sender) === BigInt(0)) return bad;
  return {
    ok: true,
    value: { token: token as `0x${string}`, amountIn, slippageBps, sender },
  };
}
