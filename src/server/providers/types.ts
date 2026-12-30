/**
 * Our own domain types. The UI depends on these, never on a provider's raw response shape.
 *
 * Convention: `null` always means "the source did not report this". It never means zero, false
 * or "none". The UI must render null as unavailable.
 */

export interface TokenMarket {
  marketCapUsd: number | null;
  priceUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  priceChange1hPercent: number | null;
  priceChange24hPercent: number | null;
  /** Also reported by the market endpoint (and some list rows); null when absent. */
  priceChange4hPercent: number | null;
  priceChange12hPercent: number | null;
  buys24h: number | null;
  sells24h: number | null;
  /** Distinct wallets that bought / sold in 24h, when reported. */
  buyers24h: number | null;
  sellers24h: number | null;
  /** Holder count when the source gives one. */
  holders: number | null;
  /** ISO time of the source's market snapshot. */
  updatedAt: string | null;
}

/**
 * Buy/sell tax as percentages (1.5 means 1.5%): the creator-set rate from the API. Clanker's docs
 * describe the tax as including Clanker's own fee (a share of the tax, not an addition to it);
 * whether the API fields equal that documented total is not verified. It is NOT the total cost of a
 * trade: it excludes the launch-time anti-snipe fee, which we do not read, and slippage, price
 * impact and gas apply on top. Never label it as a total; use TAX_NOTE (src/lib/site.ts) wherever
 * it is shown.
 */
export interface TokenTax {
  buyPercent: number;
  sellPercent: number;
}

export interface Token {
  /** Lower-case 0x address. */
  address: string;
  /** Sanitised display text. */
  name: string;
  symbol: string;
  /**
   * The token's logo, from the source's `img_url`, filtered by `tokenImageUrl`
   * (src/lib/token-image.ts): only https URLs on the reviewed image hosts, with ipfs:// mapped to
   * the public gateway. null = no logo reported, or one this app will not load. Decoration only: it
   * says nothing about the token.
   */
  imageUrl: string | null;
  chainId: number;
  /** The source's launch type string (for example "clanker_tax"), shown as-is, never interpreted. */
  launchType: string;
  /** Pair asset symbol as reported (sanitised), if any. */
  pair: string | null;
  /** ISO deployment time, if reported. */
  deployedAt: string | null;
  /**
   * The pool the source tracks for this token: a 20-byte address (v3 era) or a 32-byte Uniswap v4
   * pool id, lower-case. Needed to read candles. null = not reported.
   */
  poolAddress: string | null;
  /**
   * Buy/sell tax. null = not reported. Only Clanker v5 tokens ("clanker_tax") carry tax data;
   * older launch types report none, which is NOT the same as "no tax".
   */
  tax: TokenTax | null;
  /**
   * The source's automated warning tags (sanitised, unknown tags kept). null = the source did not
   * report the field, which is NOT the same as "no warnings". An empty array means it reported none.
   */
  warnings: string[] | null;
  /**
   * null = no usable market data: missing, older than the source's window, or a launch-time
   * placeholder row (`isLaunchMarket`), whose figures are never shown.
   */
  market: TokenMarket | null;
}

export interface TokenPage {
  tokens: Token[];
  /** Opaque cursor for the next page, or null on the last page. */
  nextCursor: string | null;
  /** The source's estimated total, if reported. */
  total: number | null;
  /** Upstream items dropped because they failed validation (never silently repaired). */
  skipped: number;
}

export interface TrendingEntry {
  /** 1-based position in the source's trending ranking. */
  rank: number;
  token: Token;
}

export interface TrendingList {
  entries: TrendingEntry[];
  skipped: number;
}

export interface MarketSnapshot {
  /** null = the source has no recent market row for this token (older than 20 minutes or missing). */
  market: TokenMarket | null;
}

/** One of the token's largest wallets. `label` is the source's own (sanitised) name for it. */
export interface Holder {
  address: string;
  /** Whole tokens. */
  amount: number;
  /** Share of total supply, 0 to 100. */
  percent: number;
  /** Pool, Vault, Creator, a locker or burn address, ... as named by the source; null otherwise. */
  label: string | null;
}

export interface HoldersSnapshot {
  /** "disabled": the source keeps no holder list for this token (the list is then empty). */
  status: "enabled" | "disabled";
  count: number | null;
  /** Share of supply held by the 10 largest wallets (includes labelled pool/vault wallets). */
  top10Percent: number | null;
  /** The source's top 50 at most, largest first. */
  holders: Holder[];
}

export interface Trade {
  id: string;
  /** 0x + 64 hex, lower-case. */
  txHash: string;
  /** Unix seconds. */
  timestamp: number;
  maker: string;
  /** About the token. */
  side: "buy" | "sell";
  /** Whole tokens. */
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
}

export interface TradesPage {
  /** false: the source does not index this chain/token (the list is then empty). */
  available: boolean;
  /** Newest first. Trades of the token's top pool only. */
  trades: Trade[];
  nextCursor: string | null;
}

export const TRADER_PERIODS = ["day", "week", "month"] as const;
export type TraderPeriod = (typeof TRADER_PERIODS)[number];
export const TRADER_SORTS = ["volume", "profit", "loss"] as const;
export type TraderSort = (typeof TRADER_SORTS)[number];

/**
 * One wallet's activity in a token over a period, exactly as the source reports it (it says the
 * figures come from Codex). USD figures are for the period. Nothing here is calculated by us.
 */
export interface Trader {
  /** 0x + 40 hex, lower-case. */
  address: string;
  boughtUsd: number;
  soldUsd: number;
  /** The source's own figure (documented as bought plus sold). */
  volumeUsd: number;
  /**
   * Profit on what the wallet SOLD in the period (negative = loss). null = the source has no
   * figure, which is not zero. A wallet with no sells is reported as 0 by the source.
   */
  realizedProfitUsd: number | null;
  /** The same against the cost of what it sold; null = no figure. */
  realizedProfitPercent: number | null;
  buys: number;
  sells: number;
  /** The source's (Codex's) bot label. */
  isBot: boolean;
  /** As on the holders route (Pool, Creator, ...), sanitised. */
  label: string | null;
}

export interface TradersSnapshot {
  /** false: the source does not index this chain/token (the list is then empty). */
  available: boolean;
  period: TraderPeriod;
  sort: TraderSort;
  /** In the order the source ranks them for `sort`; at most 50. Can be empty. */
  traders: Trader[];
}

export const CANDLE_RESOLUTIONS = ["1", "5", "15", "60", "240", "1D"] as const;
export type CandleResolution = (typeof CANDLE_RESOLUTIONS)[number];

export interface Candle {
  /** Candle open, Unix seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** As reported by the source (its unit is not documented: do not label it USD or tokens). */
  volume: number;
}

export interface CandleSeries {
  /** Ascending by time. Periods without trades have no candle (gaps are real). */
  candles: Candle[];
  /** The source says no earlier data exists. */
  noMore: boolean;
}

export interface CandleParams {
  token: string;
  /** Pool address or v4 pool id, as in `Token.poolAddress`. */
  pool: string;
  resolution: CandleResolution;
  /** 1 to 1000 most recent candles. */
  countback: number;
  /** Unix seconds, not in the future. Default: now. */
  to?: number;
}

export type ProviderErrorCode =
  "invalid_request" | "not_found" | "rate_limited" | "upstream_unavailable" | "invalid_upstream";

export type ProviderResult<T> =
  | {
      ok: true;
      data: T;
      stale: boolean;
      fetchedAt: number;
      /**
       * Why old data was served (only when `stale`): our own upstream budget ran out, or the source
       * itself was failing. Internal: the public API does not expose it.
       */
      staleCause?: "local_budget" | "upstream";
    }
  | { ok: false; error: { code: ProviderErrorCode; retryAfterSeconds?: number } };

/** Offsets past this are never requested (the source answers 400 somewhere beyond 1000). */
export const MAX_OFFSET = 1000;

/** Sorts the list endpoint documents. The public API route accepts only a subset of them. */
export type ListSortBy =
  | "market-cap"
  | "volume-h24"
  | "deployed-at"
  | "trending"
  | "liquidity"
  | "price-percent-h24"
  | "tx-h24";

export interface ListTokensParams {
  limit: number;
  cursor?: string;
  sortBy?: ListSortBy;
  /** Direction; the source's default (and the only one for "trending") is desc. */
  sort?: "asc" | "desc";
  /** Rows to skip, 0 to 1000. Equivalent to following cursors; cannot be combined with `cursor`. */
  offset?: number;
  type?: "all" | "standard" | "tax";
  q?: string;
}

/** What the UI and routes may call. Clanker is the first implementation. */
/** Token addresses Clanker lists for a creator wallet, newest first. Any chain: see map.ts. */
export const CREATOR_PAGE_SIZE = 10;
export const MAX_CREATOR_OFFSET = 200;

export interface CreatorTokenPage {
  addresses: string[];
  total: number | null;
  hasMore: boolean;
}

/**
 * One page of the source's "Clanker API" launches, keeping only those whose on-chain launch context
 * names the platform asked for (see mapPlatformList in clanker/map.ts).
 */
export interface PlatformLaunchPage {
  tokens: Token[];
  /** How many source rows this page covered before filtering (the next page starts after them). */
  scanned: number;
  /** The source's total for its "Clanker API" launches (all platforms), if reported. */
  total: number | null;
  /** Matching rows dropped because they failed validation. */
  skipped: number;
}

/** Source rows read per launches page, and the deepest offset it may ask for. */
export const PLATFORM_PAGE_SIZE = 20;

export interface TokenProvider {
  listTokens(params: ListTokensParams): Promise<ProviderResult<TokenPage>>;
  /** Bodycount launches, newest first; `offset` is a multiple of PLATFORM_PAGE_SIZE up to MAX_OFFSET. */
  listBodycountLaunches(offset: number): Promise<ProviderResult<PlatformLaunchPage>>;
  getTrending(): Promise<ProviderResult<TrendingList>>;
  getMarket(address: string): Promise<ProviderResult<MarketSnapshot>>;
  getHolders(address: string): Promise<ProviderResult<HoldersSnapshot>>;
  /** `cursor` must be one this process issued for the same token (see provider.ts). */
  getTrades(address: string, cursor?: string): Promise<ProviderResult<TradesPage>>;
  getCandles(params: CandleParams): Promise<ProviderResult<CandleSeries>>;
  getTopTraders(
    address: string,
    period: TraderPeriod,
    sort: TraderSort,
  ): Promise<ProviderResult<TradersSnapshot>>;
  /** `offset` is a multiple of CREATOR_PAGE_SIZE, at most MAX_CREATOR_OFFSET. */
  getCreatorTokens(wallet: string, offset: number): Promise<ProviderResult<CreatorTokenPage>>;
}
