import "server-only";

import { createHash } from "node:crypto";
import { CANDLE_STEP_SECONDS } from "@/lib/chart";
import { BASE_CHAIN_ID, LAUNCH_SOURCE } from "@/lib/site";
import { normalizeAddress, parseSearchQuery } from "@/lib/validation";
import { createCache, type Cached, type Loaded } from "../../cache";
import {
  MAX_OFFSET,
  CANDLE_RESOLUTIONS,
  TRADER_PERIODS,
  TRADER_SORTS,
  type CandleParams,
  type CandleSeries,
  type CreatorTokenPage,
  CREATOR_PAGE_SIZE,
  MAX_CREATOR_OFFSET,
  type HoldersSnapshot,
  type ListSortBy,
  type ListTokensParams,
  type MarketSnapshot,
  type ProviderErrorCode,
  type ProviderResult,
  type PlatformLaunchPage,
  PLATFORM_PAGE_SIZE,
  type TokenPage,
  type TokenProvider,
  type TraderPeriod,
  type TradersSnapshot,
  type TraderSort,
  type TradesPage,
  type TrendingList,
} from "../types";
import { createEndpointBudgets, type UpstreamBudget, type UpstreamEndpoint } from "./budget";
import { createClankerHttp, type ClankerHttp } from "./http";
import {
  mapCandles,
  mapCreatorTokens,
  mapHolders,
  CLANKER_API_INTERFACE,
  mapList,
  mapMarketResponse,
  mapPlatformList,
  mapTraders,
  mapTrades,
  mapTrending,
  type MapResult,
} from "./map";
import { poolKey } from "./schemas";

/**
 * Cache lifetimes follow the documented upstream caches (list 2 s, trending 15 s, market 30 s)
 * but are not shorter than 15 s: we never need fresher data than the source's own edge cache gives,
 * and fewer upstream calls keeps us polite while the API's rate limits are unpublished.
 * Stale data is served only when the source is failing, and is marked `stale`.
 */
export const CACHE_POLICY = {
  /** Browsing (no free text): a bounded set of sort/filter/page combinations. */
  list: { ttlMs: 15_000, staleOnErrorMs: 300_000, maxEntries: 300 },
  /** Free-text searches: unbounded key space, so kept apart so they cannot evict browse pages. */
  search: { ttlMs: 15_000, staleOnErrorMs: 300_000, maxEntries: 100 },
  trending: { ttlMs: 15_000, staleOnErrorMs: 300_000, maxEntries: 4 },
  market: { ttlMs: 30_000, staleOnErrorMs: 300_000, maxEntries: 500 },
  /** Upstream caches holders for 60 s. */
  holders: { ttlMs: 60_000, staleOnErrorMs: 300_000, maxEntries: 300 },
  /** Upstream caches the newest page for 10 s, older pages for 5 min. */
  tradesNewest: { ttlMs: 15_000, staleOnErrorMs: 300_000, maxEntries: 300 },
  tradesOlder: { ttlMs: 300_000, staleOnErrorMs: 300_000, maxEntries: 300 },
  /** Upstream caches the forming candle for 15 s. */
  candles: { ttlMs: 15_000, staleOnErrorMs: 300_000, maxEntries: 200 },
  /** Upstream caches a day for 5 min and a week or month for 15 min, each combination on its own. */
  tradersDay: { ttlMs: 300_000, staleOnErrorMs: 300_000, maxEntries: 200 },
  tradersLong: { ttlMs: 900_000, staleOnErrorMs: 900_000, maxEntries: 400 },
  /** A creator's token list changes only when they launch, so a minute is plenty. */
  creator: { ttlMs: 60_000, staleOnErrorMs: 300_000, maxEntries: 200 },
} as const;

/** The platform Bodycount's launches record: the `source` sent in src/server/launch/prepare.ts. */
export const BODYCOUNT_PLATFORM = LAUNCH_SOURCE;

/** Trade cursors we have handed out are remembered this long, at most this many (see getTrades). */
export const CURSOR_REGISTRY = { ttlMs: 900_000, maxEntries: 2000 } as const;

const LIST_SORTS = [
  "market-cap",
  "volume-h24",
  "deployed-at",
  "trending",
  "liquidity",
  "price-percent-h24",
  "tx-h24",
] as const satisfies readonly ListSortBy[];
const LIST_TYPES = ["all", "standard", "tax"] as const;
const CURSOR = /^[A-Za-z0-9_\-+/=.]{1,2048}$/;

type Failure = {
  code: ProviderErrorCode;
  retryAfterSeconds?: number;
  /** True when our own upstream budget refused the call (nothing was sent to the source). */
  local?: true;
};

/**
 * Old data may cover a temporary outage only. A definitive answer (not_found, invalid_request) or a
 * broken response (invalid_upstream, possible schema drift) must reach the caller, not be hidden
 * behind stale numbers.
 */
export const serveStaleOn = (error: Failure) =>
  error.code === "upstream_unavailable" || error.code === "rate_limited";

const fail = (error: Failure): ProviderResult<never> => ({ ok: false, error });
const short = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

function toResult<T>(r: Cached<T, Failure>): ProviderResult<T> {
  if (!r.ok) {
    const { code, retryAfterSeconds } = r.error; // `local` stays internal
    return { ok: false, error: { code, retryAfterSeconds } };
  }
  return {
    ok: true,
    data: r.value,
    stale: r.stale,
    fetchedAt: r.fetchedAt,
    ...(r.stale ? { staleCause: r.staleCause?.local ? "local_budget" : "upstream" } : {}),
  } as ProviderResult<T>;
}

export function createClankerProvider(
  http: ClankerHttp = createClankerHttp(),
  budget: UpstreamBudget = createEndpointBudgets(),
): TokenProvider {
  const lists = createCache<TokenPage, Failure>({ ...CACHE_POLICY.list, serveStaleOn });
  const searches = createCache<TokenPage, Failure>({ ...CACHE_POLICY.search, serveStaleOn });
  const trending = createCache<TrendingList, Failure>({ ...CACHE_POLICY.trending, serveStaleOn });
  const markets = createCache<MarketSnapshot, Failure>({ ...CACHE_POLICY.market, serveStaleOn });
  const holders = createCache<HoldersSnapshot, Failure>({ ...CACHE_POLICY.holders, serveStaleOn });
  const tradesNewest = createCache<TradesPage, Failure>({
    ...CACHE_POLICY.tradesNewest,
    serveStaleOn,
  });
  const tradesOlder = createCache<TradesPage, Failure>({
    ...CACHE_POLICY.tradesOlder,
    serveStaleOn,
  });
  const candles = createCache<CandleSeries, Failure>({ ...CACHE_POLICY.candles, serveStaleOn });
  const tradersDay = createCache<TradersSnapshot, Failure>({
    ...CACHE_POLICY.tradersDay,
    serveStaleOn,
  });
  const tradersLong = createCache<TradersSnapshot, Failure>({
    ...CACHE_POLICY.tradersLong,
    serveStaleOn,
  });

  const platformLaunches = createCache<PlatformLaunchPage, Failure>({
    ...CACHE_POLICY.list,
    serveStaleOn,
  });
  const creators = createCache<CreatorTokenPage, Failure>({
    ...CACHE_POLICY.creator,
    serveStaleOn,
  });

  /**
   * Trade cursors the source gave us (hashed with the token). The source answers a cursor it does
   * not recognise with 502, which our client retries and counts toward the circuit breaker, so a
   * made-up cursor in a URL could open the breaker for everyone. Only cursors we issued are sent.
   * Per process: after a restart or on another instance an old link gets invalid_request and the
   * visitor starts again from the newest page.
   */
  const issuedCursors = new Map<string, number>();
  const cursorKey = (address: string, cursor: string) => short(`${address}|${cursor}`);
  function rememberCursor(address: string, cursor: string | null) {
    if (!cursor) return;
    const key = cursorKey(address, cursor);
    issuedCursors.delete(key);
    issuedCursors.set(key, Date.now() + CURSOR_REGISTRY.ttlMs);
    while (issuedCursors.size > CURSOR_REGISTRY.maxEntries) {
      const oldest = issuedCursors.keys().next().value;
      if (oldest === undefined) break;
      issuedCursors.delete(oldest);
    }
  }
  function cursorIssued(address: string, cursor: string) {
    const expires = issuedCursors.get(cursorKey(address, cursor));
    return expires !== undefined && expires > Date.now();
  }

  /** Fetch, then validate and map. Anything that fails validation is invalid_upstream. */
  async function fetchMapped<T>(
    endpoint: UpstreamEndpoint,
    path: string,
    query: Record<string, string | number | boolean | undefined>,
    map: (raw: unknown) => MapResult<T>,
  ): Promise<Loaded<T, Failure>> {
    // Every cache miss spends from one process-wide budget (see budget.ts). Our own limit is
    // reported like the source's: rate_limited, with the real time until the budget resets.
    const allowance = budget.take(endpoint);
    if (!allowance.ok) {
      return {
        ok: false,
        error: {
          code: "rate_limited",
          retryAfterSeconds: allowance.retryAfterSeconds,
          local: true,
        },
      };
    }
    const response = await http.getJson(path, query);
    if (!response.ok) {
      return {
        ok: false,
        error: { code: response.code, retryAfterSeconds: response.retryAfterSeconds },
      };
    }
    const mapped = map(response.json);
    if (!mapped.ok) {
      console.error(`Clanker response for ${path} failed validation`);
      return { ok: false, error: { code: "invalid_upstream" } };
    }
    return { ok: true, value: mapped.data };
  }

  return {
    async listTokens(params: ListTokensParams) {
      const { limit, cursor, sortBy, sort, offset, type, q } = params;
      if (!Number.isInteger(limit) || limit < 1 || limit > 20)
        return fail({ code: "invalid_request" });
      if (cursor !== undefined && !CURSOR.test(cursor)) return fail({ code: "invalid_request" });
      if (sortBy !== undefined && !LIST_SORTS.includes(sortBy))
        return fail({ code: "invalid_request" });
      if (type !== undefined && !LIST_TYPES.includes(type))
        return fail({ code: "invalid_request" });
      if (sort !== undefined && sort !== "asc" && sort !== "desc")
        return fail({ code: "invalid_request" });
      if (
        offset !== undefined &&
        (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET || cursor !== undefined)
      ) {
        return fail({ code: "invalid_request" });
      }
      const query = q === undefined ? undefined : parseSearchQuery(q);
      // Docs: a text search needs at least 2 letters or digits.
      if (q !== undefined && (!query || query.length < 2)) return fail({ code: "invalid_request" });

      // The key uses only validated values; free text is hashed to keep keys short and uniform.
      // One meaning, one key: "desc" is the source's default, and trending is always highest
      // first, so neither adds a variant. offset 0 is no offset.
      const direction = sort === "asc" && sortBy !== "trending" ? "asc" : "";
      const skip = offset && offset > 0 ? offset : 0;
      const key = [
        "list",
        limit,
        sortBy ?? "",
        direction,
        skip,
        type ?? "",
        short(cursor ?? ""),
        short(query ?? ""),
      ].join("|");
      const cache = query === undefined ? lists : searches;
      return toResult(
        await cache.get(key, () =>
          fetchMapped(
            "list",
            "/api/tokens",
            {
              chainId: BASE_CHAIN_ID,
              limit,
              includeMarket: true,
              cursor,
              sortBy,
              sort: direction || undefined,
              offset: skip || undefined,
              type: type === "all" ? undefined : type,
              q: query ?? undefined,
            },
            mapList,
          ),
        ),
      );
    },

    async listBodycountLaunches(offset: number) {
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > MAX_OFFSET ||
        offset % PLATFORM_PAGE_SIZE !== 0
      )
        return fail({ code: "invalid_request" });
      // `socialInterface` is a documented filter (docs.clanker.world, Public API, GET /api/tokens);
      // "Clanker API" is the interface the prepare endpoint records (seen live 2026-12-18). The
      // source cannot filter by platform, so that is done here, one source page at a time.
      return toResult(
        await platformLaunches.get(`bodycount|${offset}`, () =>
          fetchMapped(
            "list",
            "/api/tokens",
            {
              chainId: BASE_CHAIN_ID,
              limit: PLATFORM_PAGE_SIZE,
              includeMarket: true,
              socialInterface: CLANKER_API_INTERFACE,
              offset: offset || undefined,
            },
            (raw) => mapPlatformList(raw, BODYCOUNT_PLATFORM),
          ),
        ),
      );
    },

    async getTrending() {
      return toResult(
        await trending.get("trending", () =>
          fetchMapped("trending", "/api/tokens/trending", { chainId: BASE_CHAIN_ID }, mapTrending),
        ),
      );
    },

    async getMarket(address: string) {
      const normalized = normalizeAddress(address);
      if (!normalized) return fail({ code: "invalid_request" });
      return toResult(
        await markets.get(`market|${normalized}`, () =>
          fetchMapped(
            "market",
            `/api/tokens/${normalized}/market`,
            { chainId: BASE_CHAIN_ID },
            mapMarketResponse,
          ),
        ),
      );
    },

    async getHolders(address: string) {
      const normalized = normalizeAddress(address);
      if (!normalized) return fail({ code: "invalid_request" });
      return toResult(
        await holders.get(`holders|${normalized}`, () =>
          fetchMapped("holders", `/api/tokens/${normalized}/holders`, {}, mapHolders),
        ),
      );
    },

    async getTrades(address: string, cursor?: string) {
      const normalized = normalizeAddress(address);
      if (!normalized) return fail({ code: "invalid_request" });
      if (cursor !== undefined) {
        if (!CURSOR.test(cursor) || !cursorIssued(normalized, cursor))
          return fail({ code: "invalid_request" });
      }
      const cache = cursor === undefined ? tradesNewest : tradesOlder;
      const result = toResult(
        await cache.get(`trades|${normalized}|${short(cursor ?? "")}`, () =>
          fetchMapped("trades", `/api/tokens/${normalized}/trades`, { cursor }, mapTrades),
        ),
      );
      if (result.ok) rememberCursor(normalized, result.data.nextCursor);
      return result;
    },

    async getTopTraders(address: string, period: TraderPeriod, sort: TraderSort) {
      const normalized = normalizeAddress(address);
      if (!normalized || !TRADER_PERIODS.includes(period) || !TRADER_SORTS.includes(sort))
        return fail({ code: "invalid_request" });
      const cache = period === "day" ? tradersDay : tradersLong;
      return toResult(
        await cache.get(`traders|${normalized}|${period}|${sort}`, () =>
          fetchMapped(
            "traders",
            `/api/tokens/${normalized}/top-traders`,
            { period, sort },
            (raw) => {
              const mapped = mapTraders(raw);
              // An answer about a different period or ranking must never be shown as this one.
              return mapped.ok && (mapped.data.period !== period || mapped.data.sort !== sort)
                ? { ok: false }
                : mapped;
            },
          ),
        ),
      );
    },

    async getCreatorTokens(wallet: string, offset: number) {
      const normalized = normalizeAddress(wallet);
      if (
        !normalized ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > MAX_CREATOR_OFFSET ||
        offset % CREATOR_PAGE_SIZE !== 0
      )
        return fail({ code: "invalid_request" });
      return toResult(
        await creators.get(`creator|${normalized}|${offset}`, () =>
          fetchMapped(
            "creator",
            "/api/search-creator",
            { q: normalized, limit: CREATOR_PAGE_SIZE, offset: offset || undefined, sort: "desc" },
            mapCreatorTokens,
          ),
        ),
      );
    },

    async getCandles(params: CandleParams) {
      const { resolution, countback } = params;
      const token = normalizeAddress(params.token);
      if (!token || !poolKey.safeParse(params.pool).success)
        return fail({ code: "invalid_request" });
      if (!CANDLE_RESOLUTIONS.includes(resolution)) return fail({ code: "invalid_request" });
      if (!Number.isInteger(countback) || countback < 1 || countback > 1000)
        return fail({ code: "invalid_request" });
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (
        params.to !== undefined &&
        (!Number.isInteger(params.to) || params.to < 1 || params.to > nowSeconds)
      )
        return fail({ code: "invalid_request" });
      // `to` must not be in the future (the source answers with an error). Aligning it down to the
      // candle size keeps one key per candle period and still includes the forming candle.
      const step = CANDLE_STEP_SECONDS[resolution];
      const to = Math.floor((params.to ?? nowSeconds) / step) * step;
      const pool = params.pool.toLowerCase();
      const result = toResult(
        await candles.get(`candles|${token}|${short(pool)}|${resolution}|${to}|${countback}`, () =>
          fetchMapped(
            "ohlcv",
            "/api/tokens/ohlcv",
            { network: "base", pool, token, resolution, to, countback },
            mapCandles,
          ),
        ),
      );
      if (!result.ok) return result;
      // The source returns 300 or 1000 candles whatever was asked: keep the newest `countback`.
      return {
        ...result,
        data: { ...result.data, candles: result.data.candles.slice(-countback) },
      };
    },
  };
}
