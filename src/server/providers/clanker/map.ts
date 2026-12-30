import "server-only";

import { BASE_CHAIN_ID } from "@/lib/site";
import { sanitizeDisplayText } from "@/lib/sanitize";
import { tokenImageUrl } from "@/lib/token-image";
import type {
  CandleSeries,
  HoldersSnapshot,
  MarketSnapshot,
  Token,
  TokenMarket,
  TokenTax,
  TradersSnapshot,
  TradesPage,
} from "../types";
import {
  barSchema,
  creatorSearchSchema,
  holdersEnvelopeSchema,
  ohlcvEnvelopeSchema,
  traderSchema,
  tradersEnvelopeSchema,
  poolKey,
  tradeSchema,
  tradesEnvelopeSchema,
  marketEnvelopeSchema,
  marketSchema,
  relatedSchema,
  taxExtensionSchema,
  tokenSchema,
  trendingEnvelopeSchema,
  listEnvelopeSchema,
  extraMetadataSchema,
  launchContextSchema,
  type UpstreamToken,
} from "./schemas";
import type { CreatorTokenPage, PlatformLaunchPage, TokenPage, TrendingList } from "../types";
import { z } from "zod";

/**
 * Tax rates use a scale of 1e8 = 100% (docs: "Launch policy" in the v5 core contracts page), so
 * 1_000_000 is 1%. Returns null for values outside 0..100%.
 */
export const TAX_RATE_SCALE = 1e8;
export function taxRateToPercent(rate: number): number | null {
  if (!Number.isInteger(rate) || rate < 0 || rate > TAX_RATE_SCALE) return null;
  return (rate / TAX_RATE_SCALE) * 100;
}

function mapTax(token: UpstreamToken): TokenTax | null {
  // Only v5 ("clanker_tax") tokens carry tax data in the API; for other types we report null.
  if (token.type !== "clanker_tax") return null;
  const fees = taxExtensionSchema.safeParse(token.extensions).data?.tax?.fees;
  if (!fees || fees.type !== "tax") return null;
  if (typeof fees.buyTaxRate !== "number" || typeof fees.sellTaxRate !== "number") return null;
  const buy = taxRateToPercent(fees.buyTaxRate);
  const sell = taxRateToPercent(fees.sellTaxRate);
  return buy === null || sell === null ? null : { buyPercent: buy, sellPercent: sell };
}

function isoOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

type UpstreamMarket = z.infer<typeof marketSchema>;

/**
 * A market row flagged `isLaunchMarket: true` is a launch-time placeholder: live samples showed a
 * market cap of 0.00013, liquidity of 4e-26 and no price or trades. The flag is undocumented, so we
 * do not interpret it beyond "these figures are not trading data": the whole market becomes null
 * (unavailable) rather than showing placeholder numbers as genuine.
 */
export function mapMarket(
  m: UpstreamMarket | null | undefined,
  holders?: number | null,
): TokenMarket | null {
  if (!m || m.isLaunchMarket === true) return null;
  return {
    marketCapUsd: m.marketCap ?? null,
    priceUsd: m.priceUsd ?? null,
    volume24hUsd: m.volume24h ?? null,
    liquidityUsd: m.liquidityUsd ?? null,
    priceChange1hPercent: m.priceChangePercent1h ?? null,
    priceChange24hPercent: m.priceChangePercent24h ?? null,
    priceChange4hPercent: m.priceChangePercent4h ?? null,
    priceChange12hPercent: m.priceChangePercent12h ?? null,
    buys24h: m.buys24h ?? null,
    sells24h: m.sells24h ?? null,
    buyers24h: m.buyers24h ?? null,
    sellers24h: m.sellers24h ?? null,
    holders: holders ?? m.holders ?? null,
    updatedAt: isoOrNull(m.marketDataUpdatedAt),
  };
}

/**
 * Warning tags, sanitised. If any tag is empty once sanitised (control characters only, for
 * example) the list cannot be shown as complete, so the whole field is unavailable (null) rather
 * than a shorter list that could even read as "no tags". Unknown tags are kept as they are.
 */
export function mapWarnings(raw: readonly string[] | null | undefined): string[] | null {
  if (!raw) return null;
  const tags = raw.map((w) => sanitizeDisplayText(w, 50));
  return tags.some((tag) => tag === "") ? null : tags;
}

/** Validate and map one upstream token. Returns null (token dropped) if it is not acceptable. */
export function mapToken(raw: unknown): Token | null {
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success) return null;
  const t = parsed.data;
  if (t.chain_id !== BASE_CHAIN_ID) return null; // Base only

  const name = sanitizeDisplayText(t.name, 100);
  const symbol = sanitizeDisplayText(t.symbol, 30);
  if (!name || !symbol) return null; // never invent a name or symbol

  return {
    address: t.contract_address.toLowerCase(),
    name,
    symbol,
    imageUrl: tokenImageUrl(t.img_url),
    chainId: t.chain_id,
    launchType: sanitizeDisplayText(t.type, 64),
    pair: t.pair ? sanitizeDisplayText(t.pair, 32) || null : null,
    deployedAt: isoOrNull(t.deployed_at),
    poolAddress: poolKey.safeParse(t.pool_address).success
      ? (t.pool_address as string).toLowerCase()
      : null,
    tax: mapTax(t),
    warnings: mapWarnings(t.warnings),
    market: mapMarket(marketSchema.safeParse(relatedSchema.safeParse(t.related).data?.market).data),
  };
}

export type MapResult<T> = { ok: true; data: T } | { ok: false };

/**
 * Dropped items must never turn schema drift into a quiet empty result. Logs how many items were
 * skipped (counts only, never upstream content). If the source sent items and none survived
 * validation, the response is treated as invalid instead of as an empty list.
 */
function acceptSkips(what: string, received: number, kept: number): boolean {
  const skipped = received - kept;
  if (skipped > 0)
    console.warn(`Clanker ${what}: skipped ${skipped} of ${received} items that failed validation`);
  return !(received > 0 && kept === 0);
}

export function mapList(raw: unknown): MapResult<TokenPage> {
  const env = listEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const tokens: Token[] = [];
  for (const item of env.data.data) {
    const token = mapToken(item);
    if (token) tokens.push(token);
  }
  if (!acceptSkips("list", env.data.data.length, tokens.length)) return { ok: false };
  return {
    ok: true,
    data: {
      tokens,
      nextCursor: env.data.cursor || null,
      total: env.data.total ?? null,
      skipped: env.data.data.length - tokens.length,
    },
  };
}

/** The interface every launch built through Clanker's prepare endpoint records (seen live). */
export const CLANKER_API_INTERFACE = "Clanker API";

/**
 * The launch context a token's on-chain metadata records, as the source mirrors it, or null when it
 * is missing or malformed. Only the exact interface and platform strings are returned; nothing is
 * repaired or guessed.
 */
export function launchContext(raw: unknown): { interface: string; platform: string } | null {
  const ext = extraMetadataSchema.safeParse(
    (raw as { extensions?: unknown } | null | undefined)?.extensions,
  );
  if (!ext.success) return null;
  const entries = ext.data.tax.extraMetadata.filter((e) => e.key === "context");
  if (entries.length !== 1) return null;
  let json: unknown;
  try {
    json = JSON.parse(entries[0]!.value);
  } catch {
    return null;
  }
  const ctx = launchContextSchema.safeParse(json);
  if (!ctx.success || !ctx.data.interface || !ctx.data.platform) return null;
  return { interface: ctx.data.interface, platform: ctx.data.platform };
}

/**
 * A page of the source's "Clanker API" launches, keeping only tokens whose launch context names
 * `platform`. The platform is a label the launcher sent to Clanker, not proof of who launched it.
 */
export function mapPlatformList(raw: unknown, platform: string): MapResult<PlatformLaunchPage> {
  const env = listEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const tokens: Token[] = [];
  let matching = 0;
  for (const item of env.data.data) {
    const ctx = launchContext(item);
    if (!ctx || ctx.interface !== CLANKER_API_INTERFACE || ctx.platform !== platform) continue;
    matching++;
    const token = mapToken(item);
    if (token) tokens.push(token);
  }
  if (!acceptSkips("platform list", matching, tokens.length)) return { ok: false };
  return {
    ok: true,
    data: {
      tokens,
      scanned: env.data.data.length,
      total: env.data.total ?? null,
      skipped: matching - tokens.length,
    },
  };
}

export function mapTrending(raw: unknown): MapResult<TrendingList> {
  const env = trendingEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const entries: TrendingList["entries"] = [];
  let skipped = 0;
  env.data.trending.forEach((pool, index) => {
    const token = mapToken(env.data.tokens[pool.attributes.address.toLowerCase()]);
    if (token) entries.push({ rank: index + 1, token });
    else skipped += 1;
  });
  if (!acceptSkips("trending", env.data.trending.length, entries.length)) return { ok: false };
  return { ok: true, data: { entries, skipped } };
}

export function mapMarketResponse(raw: unknown): MapResult<MarketSnapshot> {
  const env = marketEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  return { ok: true, data: { market: mapMarket(env.data.market, env.data.holders) } };
}

export function mapHolders(raw: unknown): MapResult<HoldersSnapshot> {
  const env = holdersEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const d = env.data;
  // "disabled" means the source keeps no list: an empty list then is not "no holders".
  if (d.status === "disabled" && d.holders.length > 0) return { ok: false };
  return {
    ok: true,
    data: {
      status: d.status,
      count: d.count ?? null,
      top10Percent: d.top10Percent ?? null,
      holders: d.holders.map((h) => ({
        address: h.address.toLowerCase(),
        amount: h.amount,
        percent: Math.min(100, h.percent),
        label: h.label ? sanitizeDisplayText(h.label, 50) || null : null,
      })),
    },
  };
}

export function mapTrades(raw: unknown): MapResult<TradesPage> {
  const env = tradesEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const trades: TradesPage["trades"] = [];
  for (const item of env.data.trades) {
    const p = tradeSchema.safeParse(item);
    if (!p.success) continue;
    trades.push({
      id: sanitizeDisplayText(p.data.id, 200),
      txHash: p.data.txHash.toLowerCase(),
      timestamp: p.data.timestamp,
      maker: p.data.maker.toLowerCase(),
      side: p.data.side,
      amount: p.data.amount,
      priceUsd: p.data.priceUsd ?? null,
      valueUsd: p.data.valueUsd ?? null,
    });
  }
  if (!acceptSkips("trades", env.data.trades.length, trades.length)) return { ok: false };
  if (!env.data.available && trades.length > 0) return { ok: false };
  return {
    ok: true,
    data: { available: env.data.available, trades, nextCursor: env.data.cursor || null },
  };
}

/**
 * Top traders: every row is validated and kept in the source's order (that order IS the
 * ranking for the requested sort; we never re-rank). A single invalid row rejects the whole
 * answer, because dropping it would silently shift the ranks of the rows after it. `period` and `sort` echoed by the source are
 * returned so the caller can reject an answer to a different question.
 */
export function mapTraders(raw: unknown): MapResult<TradersSnapshot> {
  const env = tradersEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const traders: TradersSnapshot["traders"] = [];
  for (const item of env.data.traders) {
    const p = traderSchema.safeParse(item);
    // One bad row rejects the whole answer: dropping it would shift every later rank, and the
    // page would still present the list as the source's own order.
    if (!p.success) return { ok: false };
    traders.push({
      address: p.data.address.toLowerCase(),
      boughtUsd: p.data.boughtUsd,
      soldUsd: p.data.soldUsd,
      volumeUsd: p.data.volumeUsd,
      realizedProfitUsd: p.data.realizedProfitUsd ?? null,
      realizedProfitPercent: p.data.realizedProfitPercent ?? null,
      buys: p.data.buys,
      sells: p.data.sells,
      isBot: p.data.isBot,
      label: p.data.label ? sanitizeDisplayText(p.data.label, 50) || null : null,
    });
  }
  if (!env.data.available && traders.length > 0) return { ok: false };
  return {
    ok: true,
    data: { available: env.data.available, period: env.data.period, sort: env.data.sort, traders },
  };
}

/**
 * Candles: malformed bars (not finite, negative, or low above high) are dropped, the rest are
 * sorted ascending with one bar per time (the later one wins). Gaps are never filled in.
 */
export function mapCandles(raw: unknown): MapResult<CandleSeries> {
  const env = ohlcvEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false };
  const byTime = new Map<number, CandleSeries["candles"][number]>();
  for (const item of env.data.bars) {
    const p = barSchema.safeParse(item);
    if (p.success && p.data.low <= p.data.high) byTime.set(p.data.time, p.data);
  }
  if (!acceptSkips("candles", env.data.bars.length, byTime.size)) return { ok: false };
  const candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  return { ok: true, data: { candles, noMore: env.data.noMore } };
}

/** Addresses only, lower case and de-duplicated, in Clanker's order (newest first). */
export function mapCreatorTokens(raw: unknown): MapResult<CreatorTokenPage> {
  const parsed = creatorSearchSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const t of parsed.data.tokens) {
    const a = t.contract_address.toLowerCase();
    if (seen.has(a)) continue;
    seen.add(a);
    addresses.push(a);
  }
  return {
    ok: true,
    data: { addresses, total: parsed.data.total ?? null, hasMore: parsed.data.hasMore === true },
  };
}
