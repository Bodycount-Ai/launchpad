import { tradeCount } from "./format";

/**
 * Figures Bodycount CALCULATES from market numbers the source reported. They are arithmetic on
 * 24h snapshot values, not source data and not advice. Each is null (shown as unavailable) unless
 * every input is a real finite number and the divisor is positive: a missing input is never
 * treated as zero, and nothing is divided by zero.
 */
export interface MarketInputs {
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
}

export interface MarketRatios {
  /** Liquidity as a percentage of market cap. */
  liquidityToMarketCapPercent: number | null;
  /** 24h volume divided by liquidity, as a multiple (1 = the pool's size traded once). */
  volumeToLiquidity: number | null;
  /** Buys as a percentage of all 24h trades (buys + sells). */
  buySharePercent: number | null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** numerator / denominator, or null unless both are finite, numerator >= 0 and denominator > 0. */
export function safeRatio(numerator: unknown, denominator: unknown): number | null {
  if (!isNum(numerator) || !isNum(denominator) || numerator < 0 || denominator <= 0) return null;
  const r = numerator / denominator;
  return Number.isFinite(r) ? r : null;
}

export function marketRatios(m: MarketInputs | null | undefined): MarketRatios {
  if (!m)
    return { liquidityToMarketCapPercent: null, volumeToLiquidity: null, buySharePercent: null };
  const liq = safeRatio(m.liquidityUsd, m.marketCapUsd);
  const trades = tradeCount(m);
  const share = trades !== null && isNum(m.buys24h) ? safeRatio(m.buys24h, trades) : null;
  return {
    liquidityToMarketCapPercent: liq === null ? null : liq * 100,
    volumeToLiquidity: safeRatio(m.volume24hUsd, m.liquidityUsd),
    buySharePercent: share === null ? null : share * 100,
  };
}
