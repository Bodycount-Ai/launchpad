import "server-only";

import { z } from "zod";

/**
 * Zod schemas for the Clanker responses we read. Every field comes from the official docs
 * (docs.clanker.world, Public API) or from live calls on 2026-12-15; see ARCHITECTURE.md.
 *
 * Rules:
 * - Only fields we map are declared; everything else is stripped (Zod object default).
 * - Anything not guaranteed in live samples is optional/nullable, never defaulted.
 * - Strings are length-bounded so a hostile response cannot bloat memory.
 */

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
/** A trending pool key is a 20-byte pool address (v3-era) or a 32-byte Uniswap v4 pool id (seen live). */
const poolKey = z.string().regex(/^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/);
const text = (max: number) => z.string().max(max);
const finite = z.number().finite();

const marketFields = {
  marketCap: finite.nonnegative().nullish(),
  priceUsd: finite.nonnegative().nullish(),
  volume24h: finite.nonnegative().nullish(),
  liquidityUsd: finite.nonnegative().nullish(),
  priceChangePercent1h: finite.nullish(),
  priceChangePercent24h: finite.nullish(),
  priceChangePercent4h: finite.nullish(),
  priceChangePercent12h: finite.nullish(),
  buys24h: finite.nonnegative().nullish(),
  sells24h: finite.nonnegative().nullish(),
  buyers24h: finite.nonnegative().nullish(),
  sellers24h: finite.nonnegative().nullish(),
  holders: finite.nonnegative().nullish(),
  marketDataUpdatedAt: text(40).nullish(),
  /** Seen live on launch-time rows with placeholder figures. Meaning undocumented: see map.ts. */
  isLaunchMarket: z.boolean().nullish(),
};

export const marketSchema = z.object(marketFields);

/** One token as returned in `data[]` of /api/tokens and in `tokens{}` of /api/tokens/trending. */
export const tokenSchema = z.object({
  contract_address: address,
  name: text(500),
  symbol: text(100),
  chain_id: z.number().int(),
  type: text(64),
  pair: text(64).nullish(),
  deployed_at: text(40).nullish(),
  /** Optional and checked in map.ts: a bad value only makes the pool unavailable. */
  pool_address: z.unknown().optional(),
  /** The creator's logo URL. Optional and checked in map.ts: a bad value only hides the logo. */
  img_url: z.unknown().optional(),
  warnings: z.array(text(100)).max(32).nullish(),
  // Optional sections are validated separately (see map.ts): a malformed section becomes null
  // (unavailable) and never drops the whole token.
  extensions: z.unknown().optional(),
  related: z.unknown().optional(),
});
export type UpstreamToken = z.infer<typeof tokenSchema>;

/** The part of `extensions` we read: v5 tax fees. */
export const taxExtensionSchema = z.object({
  tax: z
    .object({
      fees: z
        .object({
          type: text(32).nullish(),
          buyTaxRate: z.number().int().nonnegative().nullish(),
          sellTaxRate: z.number().int().nonnegative().nullish(),
        })
        .nullish(),
    })
    .nullish(),
});

export const relatedSchema = z.object({ market: z.unknown().optional() });

/**
 * The launch's on-chain metadata as the source mirrors it (`extensions.tax.extraMetadata`, seen
 * live 2026-12-18 on v5 tax tokens). The "context" entry holds a JSON string such as
 * {"interface":"Clanker API","platform":"bodycount"}: the same bytes the factory call carried, which
 * for Bodycount launches come from the `source` it sends to Clanker's prepare endpoint.
 */
export const extraMetadataSchema = z.object({
  tax: z.object({
    extraMetadata: z.array(z.object({ key: text(64), value: text(20_000) })).max(32),
  }),
});

export const launchContextSchema = z.object({
  interface: text(64).nullish(),
  platform: text(64).nullish(),
});

/** The list envelope. Items are validated one by one so a single bad token cannot hide a page. */
export const listEnvelopeSchema = z.object({
  data: z.array(z.unknown()).max(100),
  total: finite.nonnegative().nullish(),
  cursor: text(2048).nullish(),
});

export const trendingEnvelopeSchema = z.object({
  trending: z.array(z.object({ attributes: z.object({ address: poolKey }) })).max(100),
  tokens: z.record(z.string().max(100), z.unknown()),
});

export const marketEnvelopeSchema = z.object({
  market: marketSchema.nullable(),
  holders: finite.nonnegative().nullable(),
});

const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

/** GET /api/tokens/{address}/holders (verified live 2026-12-15 on v3, v3.1, v4, v5 and proxy tokens). */
export const holdersEnvelopeSchema = z.object({
  status: z.enum(["enabled", "disabled"]),
  count: finite.nonnegative().nullish(),
  top10Percent: finite.min(0).max(100.0001).nullish(),
  holders: z
    .array(
      z.object({
        address,
        amount: finite.nonnegative(),
        percent: finite.min(0).max(100.0001),
        label: text(100).nullish(),
      }),
    )
    .max(100),
});

/** GET /api/tokens/{address}/trades. Items are validated one by one (see map.ts). */
export const tradesEnvelopeSchema = z.object({
  available: z.boolean(),
  trades: z.array(z.unknown()).max(100),
  cursor: text(2048).nullish(),
});

export const tradeSchema = z.object({
  id: text(200),
  txHash,
  timestamp: z.number().int().positive(),
  maker: address,
  side: z.enum(["buy", "sell"]),
  amount: finite.nonnegative(),
  priceUsd: finite.nonnegative().nullish(),
  valueUsd: finite.nonnegative().nullish(),
});

/** GET /api/tokens/{address}/top-traders (verified live 2026-12-15). Rows are validated one by one. */
export const tradersEnvelopeSchema = z.object({
  available: z.boolean(),
  period: z.enum(["day", "week", "month"]),
  sort: z.enum(["volume", "profit", "loss"]),
  traders: z.array(z.unknown()).max(100),
});

export const traderSchema = z.object({
  address,
  boughtUsd: finite.nonnegative(),
  soldUsd: finite.nonnegative(),
  volumeUsd: finite.nonnegative(),
  realizedProfitUsd: finite.nullish(),
  realizedProfitPercent: finite.nullish(),
  buys: z.number().int().nonnegative(),
  sells: z.number().int().nonnegative(),
  isBot: z.boolean(),
  label: text(100).nullish(),
});

/** GET /api/tokens/ohlcv. Bars are validated one by one (see map.ts). */
export const ohlcvEnvelopeSchema = z.object({
  bars: z.array(z.unknown()).max(1500),
  noMore: z.boolean(),
});

export const barSchema = z.object({
  time: z.number().int().positive(),
  open: finite.nonnegative(),
  high: finite.nonnegative(),
  low: finite.nonnegative(),
  close: finite.nonnegative(),
  volume: finite.nonnegative(),
});

export { poolKey };

/**
 * GET /api/search-creator?q={wallet}. The docs name only `tokens[].contract_address`, `total` and
 * `hasMore`; every other field is stripped. The endpoint has no chain filter, so callers must check
 * each address on Base themselves.
 */
export const creatorSearchSchema = z.object({
  tokens: z.array(z.object({ contract_address: address })).max(100),
  total: finite.nonnegative().nullish(),
  hasMore: z.boolean().nullish(),
});
