import "server-only";

import { MAX_JOB_COST, type RpcLimits } from "./rpc-budget";

/**
 * Which Base RPC endpoints the trade registry reads from. `BASE_RPC_URLS` is a comma-separated
 * list of https URLs; it is read here and nowhere else, and the URLs are never logged, returned or
 * put in an error (provider URLs often carry an API key in the path).
 *
 * Verification needs at least TWO endpoints on different hosts, because "supported" requires that
 * independent endpoints agree. Every entry must be on its own host: a repeated URL or host makes
 * the whole setting invalid. Two hostnames run by one operator (two subdomains, or two domains)
 * cannot be told apart from the URLs alone, so they are accepted and each gets its own budget;
 * choosing independent operators is the deployer's job. The built-in default is two public endpoints. They are independent
 * operators but still third parties: agreement between them is evidence, not proof, and they can
 * be rate limited. For anything beyond testing, set `BASE_RPC_URLS` to endpoints you trust.
 */
export const DEFAULT_RPC_URLS = [
  "https://mainnet.base.org",
  "https://base-rpc.publicnode.com",
] as const;

export const MAX_ENDPOINTS = 4;

export type RpcConfig = { ok: true; urls: string[] } | { ok: false };

/** An https URL with no credentials, a real DNS name (not an IP literal) and no fragment. */
function parseEndpoint(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
  if (!url.hostname.includes(".") || /^[\d.]+$/.test(url.hostname) || url.hostname.includes(":")) {
    return null;
  }
  return url;
}

/** Pure, so it can be tested without touching `process.env`. */
export function parseRpcUrls(value: string | undefined): RpcConfig {
  const raw = value === undefined || value.trim() === "" ? [...DEFAULT_RPC_URLS] : value.split(",");
  if (raw.length > MAX_ENDPOINTS) return { ok: false };
  const urls: string[] = [];
  const hosts = new Set<string>();
  for (const item of raw) {
    const url = parseEndpoint(item);
    if (!url) return { ok: false };
    const normalised = url.toString();
    // The WHATWG parser already lower-cases the host; lower-case again so the check never depends
    // on that, and drop every trailing dot, so "a.example.com." and "a.example.com.." count as the
    // same host as "a.example.com" (the URL parser keeps the dots). A repeated URL (however it was
    // written) or a repeated host is refused outright: two entries on one host
    // are one source, not two, and a repeated entry would share one budget while every job sends
    // to it twice, so every quote would fail partway.
    const host = url.hostname.toLowerCase().replace(/\.+$/, "");
    if (urls.includes(normalised) || hosts.has(host)) return { ok: false };
    urls.push(normalised);
    hosts.add(host);
  }
  // Every entry is now its own host, so "two hosts" is "two entries".
  return hosts.size >= 2 ? { ok: true, urls } : { ok: false };
}

/**
 * `BASE_RPC_URLS` plus, when set, `BASE_RPC_PRIVATE_URL`: one keyed endpoint (such as a free
 * Alchemy app) kept as a dashboard secret, so its key never sits in the repo or the config.
 */
export function joinRpcSettings(urls: string | undefined, privateUrl: string | undefined) {
  const priv = privateUrl?.trim();
  if (!priv) return urls;
  const base = urls === undefined || urls.trim() === "" ? [...DEFAULT_RPC_URLS].join(",") : urls;
  return `${base},${priv}`;
}

export function readRpcConfig(): RpcConfig {
  return parseRpcUrls(joinRpcSettings(process.env.BASE_RPC_URLS, process.env.BASE_RPC_PRIVATE_URL));
}

// ---- quote policy (Phase 4.2) ------------------------------------------------------------------

export interface QuotePolicy {
  /** Cap on the combined effective buy tax (quote-side plus burn), in bps. */
  maxTaxBps: number;
  /** Cap on the launch surcharge alone, in bps, checked independently of the combined tax. */
  maxSurchargeBps: number;
  /** A quote with more price impact than this is refused (bps). */
  maxPriceImpactBps: number;
  /** A quote with more price impact than this carries a warning (bps). */
  warnPriceImpactBps: number;
  /** The largest ETH input accepted, in wei. */
  maxAmountInWei: bigint;
}

const ETH = BigInt("1000000000000000000");

/** The owner-approved Phase 4.2 policy. Nothing here is a recommendation about any token. */
export const DEFAULT_QUOTE_POLICY: QuotePolicy = {
  maxTaxBps: 500,
  maxSurchargeBps: 0,
  maxPriceImpactBps: 1500,
  warnPriceImpactBps: 300,
  maxAmountInWei: ETH,
};

/**
 * Settings may only tighten or modestly loosen the policy: a typo can never lift a limit to
 * "everything". Anything above a ceiling, or not a plain non-negative integer, makes the whole
 * policy invalid, and an invalid policy means no quotes at all (never a silent default).
 */
export const QUOTE_POLICY_CEILINGS = {
  maxTaxBps: 2_000,
  maxSurchargeBps: 500,
  maxPriceImpactBps: 3_000,
  maxAmountInWei: ETH * BigInt(10),
} as const;

/** Slippage is a request parameter, not server policy. */
export const SLIPPAGE_DEFAULT_BPS = 100;
export const SLIPPAGE_MIN_BPS = 10;
export const SLIPPAGE_MAX_BPS = 1_000;
/**
 * A buy prepared for a wallet to SEND (Phase 4.5b PR A, owner decision D2): the slippage a person
 * may choose is capped at 3% (the default stays 1%), and the router deadline is 60 seconds after
 * the timestamp of the block the transaction was simulated at. Previews keep the limits above.
 */
export const SEND_SLIPPAGE_MAX_BPS = 300;
export const SEND_DEADLINE_SECONDS = 60;
/**
 * Sells (Phase 4.5b PR B, owner decision D2): 1% by default and at most 3%. Tighter than the buy
 * preview's 10%, because a sell's price impact cannot be split from its tax here (see quote.ts).
 */
export const SELL_SLIPPAGE_DEFAULT_BPS = 100;
export const SELL_SLIPPAGE_MAX_BPS = 300;
/**
 * Phase 4.5b PR C: how long an exact Permit2 approval for one sell lasts, counted from the pinned
 * block's timestamp. Short on purpose (30 minutes, reviews/v1-buy-sell-route.md): a forgotten
 * approval should lapse soon. It always outlasts the sell's 60-second deadline.
 */
export const PERMIT2_APPROVAL_SECONDS = 1_800;
/** Below this the amount is dust: 0.000001 ETH. */
export const MIN_AMOUNT_IN_WEI = BigInt("1000000000000");

export type QuotePolicyConfig = { ok: true; policy: QuotePolicy } | { ok: false };

const INTEGER = /^(?:0|[1-9][0-9]{0,24})$/;

function readInteger(raw: string | undefined, fallback: bigint, ceiling: bigint): bigint | null {
  if (raw === undefined || raw.trim() === "") return fallback;
  const text = raw.trim();
  if (!INTEGER.test(text)) return null;
  const value = BigInt(text);
  return value > ceiling ? null : value;
}

/** Pure, so it can be tested without touching `process.env`. */
export function parseQuotePolicy(env: Record<string, string | undefined>): QuotePolicyConfig {
  const d = DEFAULT_QUOTE_POLICY;
  const c = QUOTE_POLICY_CEILINGS;
  const tax = readInteger(env.TRADE_MAX_TAX_BPS, BigInt(d.maxTaxBps), BigInt(c.maxTaxBps));
  const surcharge = readInteger(
    env.TRADE_MAX_SURCHARGE_BPS,
    BigInt(d.maxSurchargeBps),
    BigInt(c.maxSurchargeBps),
  );
  const impact = readInteger(
    env.TRADE_MAX_IMPACT_BPS,
    BigInt(d.maxPriceImpactBps),
    BigInt(c.maxPriceImpactBps),
  );
  const warn = readInteger(
    env.TRADE_WARN_IMPACT_BPS,
    BigInt(d.warnPriceImpactBps),
    BigInt(c.maxPriceImpactBps),
  );
  const amount = readInteger(env.TRADE_MAX_ETH_IN_WEI, d.maxAmountInWei, c.maxAmountInWei);
  if (
    tax === null ||
    surcharge === null ||
    impact === null ||
    warn === null ||
    amount === null ||
    warn > impact ||
    amount < MIN_AMOUNT_IN_WEI
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    policy: {
      maxTaxBps: Number(tax),
      maxSurchargeBps: Number(surcharge),
      maxPriceImpactBps: Number(impact),
      warnPriceImpactBps: Number(warn),
      maxAmountInWei: amount,
    },
  };
}

export function readQuotePolicy(): QuotePolicyConfig {
  return parseQuotePolicy(process.env);
}

// ---- RPC budgets and backoff (reliability hardening) ---------------------------------------------

/**
 * Self-imposed defaults for ONE server process. They are NOT provider limits: no public Base RPC
 * provider's actual limit has been verified for this project, and providers change them without
 * notice. They are chosen so that one process stays modest towards each endpoint and so that the
 * in-flight caps, not the budget, decide what happens in a short burst:
 *
 * - 300 requests a minute (5 a second, sustained) per endpoint. A trade-support lookup costs about
 *   6 requests per endpoint once the hourly registry check is cached, a quote about 16, a
 *   simulation about 18 and a sell preview about 20 (each including the canonical-block re-read),
 *   so this sustains roughly 50 lookups, 18 quotes, 16 simulations or 15 sell previews a minute.
 * - A burst of 120 per endpoint: enough for every in-flight job to hold a full reservation at once
 *   when they are quotes or simulations (4 slots x 20 + 2 lookup slots x 17 = 114). Four sell
 *   previews at once (4 x 22 + 2 x 17 = 122) can exceed it by 2; the job that does not fit is
 *   refused as `busy` before it makes any request (fail closed), never answered with data.
 * - Backoff from 2 s, doubling for each new cooldown window with no success in between, capped at
 *   60 s. Failures inside a running window (parallel requests) count once.
 * - 2 trade-support lookups at once.
 *
 * Operators with a paid endpoint should set these from their plan. Every value is validated; an
 * invalid one disables trade reads entirely (`policy_misconfigured`), never a silent default.
 */
export const DEFAULT_RPC_LIMITS: RpcLimits = {
  requestsPerMinute: 300,
  burst: 120,
  backoffBaseMs: 2_000,
  backoffMaxMs: 60_000,
  supportMaxInFlight: 2,
};

export const RPC_LIMIT_BOUNDS = {
  requestsPerMinute: { min: 1, max: 60_000 },
  // A burst smaller than the costliest job would refuse that job forever.
  burst: { min: MAX_JOB_COST, max: 10_000 },
  // Floors, so a mistaken setting cannot keep hammering a provider that is refusing every request
  // (100 ms allowed about 400 requests a minute to such an endpoint; 1 s / 10 s allows a handful).
  backoffBaseMs: { min: 1_000, max: 600_000 },
  backoffMaxMs: { min: 10_000, max: 3_600_000 },
  supportMaxInFlight: { min: 1, max: 32 },
} as const;

export type RpcLimitsConfig = { ok: true; limits: RpcLimits } | { ok: false };

function readBounded(
  raw: string | undefined,
  fallback: number,
  bounds: { min: number; max: number },
): number | null {
  if (raw === undefined || raw.trim() === "") return fallback;
  const text = raw.trim();
  if (!/^(?:0|[1-9][0-9]{0,9})$/.test(text)) return null;
  const n = Number(text);
  return n < bounds.min || n > bounds.max ? null : n;
}

/** Pure, so it can be tested without touching `process.env`. */
export function parseRpcLimits(env: Record<string, string | undefined>): RpcLimitsConfig {
  const d = DEFAULT_RPC_LIMITS;
  const b = RPC_LIMIT_BOUNDS;
  const limits = {
    requestsPerMinute: readBounded(
      env.TRADE_RPC_REQUESTS_PER_MINUTE,
      d.requestsPerMinute,
      b.requestsPerMinute,
    ),
    burst: readBounded(env.TRADE_RPC_BURST, d.burst, b.burst),
    backoffBaseMs: readBounded(env.TRADE_RPC_BACKOFF_BASE_MS, d.backoffBaseMs, b.backoffBaseMs),
    backoffMaxMs: readBounded(env.TRADE_RPC_BACKOFF_MAX_MS, d.backoffMaxMs, b.backoffMaxMs),
    supportMaxInFlight: readBounded(
      env.TRADE_SUPPORT_MAX_IN_FLIGHT,
      d.supportMaxInFlight,
      b.supportMaxInFlight,
    ),
  };
  const values = Object.values(limits);
  if (values.some((v) => v === null)) return { ok: false };
  const ok = limits as RpcLimits;
  if (ok.backoffMaxMs < ok.backoffBaseMs) return { ok: false };
  return { ok: true, limits: ok };
}

export function readRpcLimits(): RpcLimitsConfig {
  return parseRpcLimits(process.env);
}
