import "server-only";

/**
 * Pure integer maths for the quote preview. No floats anywhere: every amount is a bigint, every
 * ratio is computed by integer division with an explicit rounding direction, and any figure shown
 * to a user as a cost (shortfall, impact, fee) is rounded UP so it can never understate.
 *
 * What the hook does to an exact-input ETH buy (TaxLaunchHook.sol `_beforeSwap` / `_afterSwap`,
 * TaxFeeMath.sol; verified against the real hook, PoolManager and Quoter in Phase 4.2 spikes,
 * including a burn rate set through an `eth_call` state override, to the wei):
 *
 *   q = quoteRate / 1e24     taken from the ETH INPUT before the pool sees it
 *   b = burnRate  / 1e24     taken from the token OUTPUT, as  poolOut * b / (1 - q)
 *
 *   pool input  = A * (1 - q)
 *   pool output = f(pool input)                         (price impact lives here)
 *   user output = poolOut * (1 - q - b) / (1 - q)
 *
 * so at zero price impact the user gets A * spot * (1 - q - b): the combined tax is q + b, ADDITIVE.
 * It is NOT 1 - (1-q)(1-b): the burn is grossed up by 1/(1-q) precisely so the two add.
 * Therefore, with T = q + b and I the pool's price impact,
 *
 *   userOut = A * spot * (1 - T) * (1 - I)       =>   I = 1 - userOut / (A * spot * (1 - T)).
 */

/** 1e24 = 100%, the hook's internal rate scale (checked against the chain by the resolver). */
export const RATE_SCALE = BigInt("1000000000000000000000000");
const BPS = BigInt(10_000);
const PPM = BigInt(1_000_000);
const Q96 = BigInt(2) ** BigInt(96);
const ZERO = BigInt(0);
const ONE = BigInt(1);

export const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - ONE) / b;

/** Hundredths of a basis point (1 ppm) in `part/whole`, rounded up. */
export function centiBpsUp(part: bigint, whole: bigint): bigint {
  if (part <= ZERO) return ZERO;
  return ceilDiv(part * PPM, whole);
}

/** A hook rate (1e24 = 100%) in bps with two decimals, rounded up. */
export function rateToBps(rate: bigint): number {
  return Number(centiBpsUp(rate, RATE_SCALE)) / 100;
}

/** Hundredths-of-bps (integer) to a bps number with two decimals. */
export const fromCenti = (centi: bigint): number => Number(centi) / 100;

/** True if `rate` (1e24 scale) is strictly above `maxBps`. Exact, no rounding. */
export function rateExceedsBps(rate: bigint, maxBps: number): boolean {
  return rate * BPS > BigInt(maxBps) * RATE_SCALE;
}

/** amountIn at the pool's spot price: floor(amountIn * sqrtP^2 / 2^192). ETH is currency0. */
export function spotOut(amountIn: bigint, sqrtPriceX96: bigint): bigint {
  return (amountIn * sqrtPriceX96 * sqrtPriceX96) / (Q96 * Q96);
}

/**
 * A SELL of `amountIn` token units at the pool's spot price, in wei: floor(amountIn * 2^192 /
 * sqrtP^2). ETH is currency0 and the token currency1, so the spot price of the token in ETH is the
 * inverse of the buy direction's. Zero when the price is zero.
 */
export function sellSpotOut(amountIn: bigint, sqrtPriceX96: bigint): bigint {
  const square = sqrtPriceX96 * sqrtPriceX96;
  return square === ZERO ? ZERO : (amountIn * Q96 * Q96) / square;
}

/** floor(out * (10000 - slippageBps) / 10000). */
export function minReceived(out: bigint, slippageBps: number): bigint {
  return (out * (BPS - BigInt(slippageBps))) / BPS;
}

/**
 * The output of an exact-input buy computed independently of the Quoter, assuming the swap stays
 * inside the pool's current liquidity range (constant liquidity L). It follows Uniswap's own
 * rounding (new price rounded up, output rounded down) and the hook's fee order above. It is a
 * cross-check: it reproduces the Quoter to the wei when the assumption holds, and differs when the
 * swap crosses into a range with different liquidity, which is exactly when it must not be used to
 * explain the quote.
 */
export function inRangeEstimate(p: {
  amountIn: bigint;
  sqrtPriceX96: bigint;
  liquidity: bigint;
  quoteRate: bigint;
  burnRate: bigint;
}): bigint {
  const { amountIn, sqrtPriceX96, liquidity, quoteRate, burnRate } = p;
  const poolIn = amountIn - (amountIn * quoteRate) / RATE_SCALE;
  const numerator = liquidity * Q96;
  // getNextSqrtPriceFromAmount0RoundingUp for token0 (ETH) in.
  const next = ceilDiv(numerator * sqrtPriceX96, numerator + poolIn * sqrtPriceX96);
  const poolOut = (liquidity * (sqrtPriceX96 - next)) / Q96;
  return poolOut - (poolOut * burnRate) / (RATE_SCALE - quoteRate);
}

/** How far the independent estimate may differ from the Quoter and still count as a match. */
export function matchesQuoter(estimate: bigint, quoted: bigint): boolean {
  const diff = estimate > quoted ? estimate - quoted : quoted - estimate;
  // 8 wei of rounding, plus one part per trillion.
  return diff <= BigInt(8) + quoted / BigInt("1000000000000");
}

export interface Decomposition {
  /** 1 - out/spot in hundredths of a bp (rounded up): tax and price impact together. */
  totalShortfallCenti: bigint;
  /** I in hundredths of a bp (rounded up), after removing the combined tax T = q + b. */
  priceImpactCenti: bigint;
}

/**
 * Splits the Quoter's output into tax and price impact, or returns null if the numbers are not
 * consistent with the fee model (the output exceeds what spot and tax allow by more than rounding).
 */
export function decompose(p: {
  amountIn: bigint;
  out: bigint;
  sqrtPriceX96: bigint;
  combinedRate: bigint;
}): Decomposition | null {
  const spot = spotOut(p.amountIn, p.sqrtPriceX96);
  if (spot <= ZERO || p.combinedRate < ZERO || p.combinedRate >= RATE_SCALE) return null;
  const spotNet = (spot * (RATE_SCALE - p.combinedRate)) / RATE_SCALE;
  if (spotNet <= ZERO) return null;
  // Rounding slack: 2 wei plus one part per trillion. Beyond that the quote beats the model.
  const slack = BigInt(2) + spotNet / BigInt("1000000000000");
  if (p.out > spotNet + slack || p.out > spot + slack) return null;
  return {
    totalShortfallCenti: centiBpsUp(spot - p.out, spot),
    priceImpactCenti: centiBpsUp(spotNet - p.out, spotNet),
  };
}

/** Uniswap's tick bounds (TickMath.MIN_TICK / MAX_TICK). */
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

/** TickMath's per-bit ratios, 1/sqrt(1.0001)^(2^i) as Q128.128, bit 1 to bit 19 (bit 0 below). */
const TICK_RATIOS = [
  "0xfff97272373d413259a46990580e213a",
  "0xfff2e50f5f656932ef12357cf3c7fdcc",
  "0xffe5caca7e10e4e61c3624eaa0941cd0",
  "0xffcb9843d60f6159c9db58835c926644",
  "0xff973b41fa98c081472e6896dfb254c0",
  "0xff2ea16466c96a3843ec78b326b52861",
  "0xfe5dee046a99a2a811c461f1969c3053",
  "0xfcbe86c7900a88aedcffc83b479aa3a4",
  "0xf987a7253ac413176f2b074cf7815e54",
  "0xf3392b0822b70005940c7a398e4b70f3",
  "0xe7159475a2c29b7443b29c7fa6e889d9",
  "0xd097f3bdfd2022b8845ad8f792aa5825",
  "0xa9f746462d870fdf8a65dc1f90e061e5",
  "0x70d869a156d2a1b890bb3df62baf32f7",
  "0x31be135f97d08fd981231505542fcfa6",
  "0x9aa508b5b7a84e1c677de54f3e99bc9",
  "0x5d6af8dedb81196699c329225ee604",
  "0x2216e584f5fa1ea926041bedfe98",
  "0x48a170391f7dc42444e8fa2",
].map((h) => BigInt(h));
const MAX_UINT256 = BigInt(2) ** BigInt(256) - BigInt(1);
const Q32 = BigInt(2) ** BigInt(32);

/**
 * sqrt(1.0001^tick) * 2^96, exactly as Uniswap's TickMath.getSqrtPriceAtTick computes it (same
 * constants, same rounding up). Throws outside [MIN_TICK, MAX_TICK].
 */
export function sqrtPriceAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) {
    throw new RangeError("tick out of range");
  }
  const abs = Math.abs(tick);
  let price =
    (abs & 1) !== 0
      ? BigInt("0xfffcb933bd6fad37aa2d162d1a594001")
      : BigInt("0x100000000000000000000000000000000");
  for (let bit = 1; bit < 20; bit++) {
    if ((abs & (1 << bit)) !== 0) price = (price * TICK_RATIOS[bit - 1]) >> BigInt(128);
  }
  if (tick > 0) price = MAX_UINT256 / price;
  return (price >> BigInt(32)) + (price % Q32 === ZERO ? ZERO : BigInt(1));
}
