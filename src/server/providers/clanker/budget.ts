import "server-only";

/**
 * A process-wide cap on how many requests we send to the upstream API per window, counted at the
 * point where a cache MISS would call out. Cache hits never reach it.
 *
 * Why: Clanker publishes no rate limit, and sortable lists, filters and pages multiply the number
 * of distinct cache keys (and free-text searches are unbounded). The page limiter bounds one visitor;
 * this bounds the whole process, so many visitors (or many keys) cannot add up to an upstream
 * flood. When it runs out, callers get `rate_limited` with the REAL time until the window resets
 * (never an invented wait), and the cache may serve recent stale data instead.
 *
 * The numbers are a conservative guess, not a published limit. Per process: serverless instances
 * do not share it (docs/SECURITY.md).
 */
export interface BudgetOptions {
  /** Upstream calls allowed per window. */
  max: number;
  windowMs: number;
  now?: () => number;
}

export type BudgetResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export const DEFAULT_UPSTREAM_BUDGET = { max: 60, windowMs: 60_000 } as const;

/** The upstream endpoints we call, each with its own budget (see createEndpointBudgets). */
export const UPSTREAM_ENDPOINTS = [
  "list",
  "trending",
  "market",
  "holders",
  "trades",
  "ohlcv",
  "traders",
  "creator",
] as const;
export type UpstreamEndpoint = (typeof UPSTREAM_ENDPOINTS)[number];

/**
 * Calls per minute per endpoint, and an overall ceiling across all of them. These are conservative
 * guesses, NOT published Clanker limits (none are published), and they are per process.
 * Separate buckets mean one noisy surface (for example distinct searches on `list`) cannot starve
 * the others (the token page's market, holders, trades and candles).
 */
export const DEFAULT_ENDPOINT_BUDGETS: {
  perEndpoint: Record<UpstreamEndpoint, number>;
  overall: number;
  windowMs: number;
} = {
  perEndpoint: {
    list: 40,
    trending: 10,
    market: 40,
    holders: 30,
    trades: 40,
    ohlcv: 40,
    traders: 30,
    creator: 20,
  },
  overall: 100,
  windowMs: 60_000,
};

export function createBudget({ max, windowMs, now = Date.now }: BudgetOptions) {
  let windowStart = now();
  let used = 0;
  return {
    take(): BudgetResult {
      const t = now();
      if (t - windowStart >= windowMs) {
        windowStart = t;
        used = 0;
      }
      if (used >= max) {
        return {
          ok: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000)),
        };
      }
      used += 1;
      return { ok: true };
    },
  };
}

/** What the provider spends from: one `take` per upstream call, named by endpoint. */
export interface UpstreamBudget {
  take(endpoint: UpstreamEndpoint): BudgetResult;
}

/**
 * One bucket per endpoint plus an overall ceiling. A call must fit in both. The real wait reported
 * is the one of the bucket that refused. (A call the overall ceiling refuses has already used one
 * unit of its endpoint bucket; the overall ceiling is full for the rest of the window, so nothing
 * could use that unit anyway.)
 */
export function createEndpointBudgets(
  config: typeof DEFAULT_ENDPOINT_BUDGETS = DEFAULT_ENDPOINT_BUDGETS,
  now: () => number = Date.now,
): UpstreamBudget {
  const overall = createBudget({ max: config.overall, windowMs: config.windowMs, now });
  const buckets = Object.fromEntries(
    UPSTREAM_ENDPOINTS.map((e) => [
      e,
      createBudget({ max: config.perEndpoint[e], windowMs: config.windowMs, now }),
    ]),
  ) as Record<UpstreamEndpoint, ReturnType<typeof createBudget>>;
  return {
    take(endpoint) {
      const own = buckets[endpoint].take();
      if (!own.ok) return own;
      return overall.take();
    },
  };
}
