import "server-only";

import { decodeFunctionResult, encodeFunctionData, keccak256 } from "viem";
import type { Hex } from "viem";
import type {
  TradeBlock,
  TradePoolKey,
  TradeQuote,
  TradeQuoteFees,
  TradeQuotePolicy,
  TradeQuoteRefusedReason,
  TradeQuoteWarning,
  TradeSellQuote,
  TradeSellQuoted,
  TradeSellRefusedReason,
  TradeSellWarning,
  TradeUnverifiableReason,
} from "@/lib/trade/types";
import { quoterAbi } from "./abi";
import {
  MIN_AMOUNT_IN_WEI,
  SELL_SLIPPAGE_MAX_BPS,
  SLIPPAGE_MAX_BPS,
  SLIPPAGE_MIN_BPS,
} from "./config";
import type { QuotePolicy } from "./config";
import {
  RATE_SCALE,
  centiBpsUp,
  decompose,
  fromCenti,
  inRangeEstimate,
  matchesQuoter,
  minReceived,
  rateExceedsBps,
  rateToBps,
  sellSpotOut,
  spotOut,
} from "./quote-math";
import { ChainReadError } from "./reader";
import type { ChainReader, ChainSnapshot } from "./reader";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import type { RegistryContract } from "./registry";
import { createTradeResolver, reasonFor } from "./resolve";
import type { PoolDetail } from "./resolve";

/**
 * The quote preview for an exact-input buy of a verified Clanker v5 token with native ETH.
 *
 * It is a read-only calculation and produces a number to show a person, nothing more: no calldata,
 * router, approval, signature or transaction exists in this module, and a later phase must quote
 * and verify again on the server before building anything.
 *
 * Everything happens on ONE pinned block from one snapshot, so the support verdict, the hook's fee
 * rates, the pool's price and liquidity and the Quoter's answer all describe the same state:
 *
 *   1. The block is not stale against this server's clock.
 *   2. Every contract this quote reads (the registry's `read` entries, Quoter included) still has
 *      exactly its pinned code. Checked on EVERY quote; there is no cache.
 *   3. The token is re-verified from scratch (support verdict), including the dividend rule.
 *   4. The hook's fee rates are internally consistent with its stored tax: quote-side + burn equals
 *      buy tax + surcharge, the quote-side rate equals the sum of its parts, the pool charges no
 *      LP or protocol fee. Anything else is `unverifiable`, never guessed.
 *   5. Policy, each limit checked on its own: the combined tax (quote-side + burn) against the cap,
 *      and the launch surcharge against its own cap. Either one refuses.
 *   6. The Quoter is read-only-called (`tryCall`; both endpoints must agree, a revert included).
 *      `NotEnoughLiquidity` is an answer (`refused`); any other revert is `unverifiable`.
 *   7. The quote is split into tax and price impact (quote-math.ts). The split is only reported if
 *      an independent constant-liquidity calculation reproduces the Quoter's output; if it cannot
 *      (the trade crosses liquidity ranges, or the fee model is wrong) the result is `unverifiable`
 *      and NO impact figure is given.
 *   8. Price impact against its own cap (refuse) and warning level.
 *   9. After the last read, the pinned block must still be the canonical block at its height on
 *      every endpoint (`confirmCanonical`), or the result is `unverifiable` (`block_reorged`).
 */

export interface QuoteRequest {
  token: `0x${string}`;
  /** Wei of ETH to spend. */
  amountIn: bigint;
  slippageBps: number;
}

/** An exact-input sell: `amountIn` is in the token's 18-decimal units, not wei of ETH. */
export interface SellQuoteRequest {
  token: `0x${string}`;
  amountIn: bigint;
  slippageBps: number;
}

export const QUOTE_TTL_SECONDS = 15;
/** A pinned block older than this (seconds) against our clock means a lagging or lying endpoint. */
export const MAX_BLOCK_AGE_SECONDS = 60;
/** A block this far in the future means our clock or the endpoint is wrong. */
export const MAX_BLOCK_AHEAD_SECONDS = 30;

const ZERO = BigInt(0);
const TEN_16 = BigInt(10) ** BigInt(16);

const selectorOf = (signature: string): Hex =>
  keccak256(new TextEncoder().encode(signature)).slice(0, 10) as Hex;
const UNEXPECTED_REVERT_BYTES = selectorOf("UnexpectedRevertBytes(bytes)");
const NOT_ENOUGH_LIQUIDITY = selectorOf("NotEnoughLiquidity(bytes32)");

/**
 * What a Quoter revert means. The Quoter wraps any failure of the simulated swap in
 * `UnexpectedRevertBytes(bytes reason)` (V4Quoter.sol `parseQuoteAmount`); the only inner error
 * that is a statement about the pool rather than a failure is `NotEnoughLiquidity(poolId)` for OUR
 * pool id. Everything else, including a malformed wrapper, is "other".
 */
export function classifyQuoterRevert(
  revertData: Hex,
  poolId: `0x${string}`,
): "not_enough_liquidity" | "other" {
  if (!revertData.toLowerCase().startsWith(UNEXPECTED_REVERT_BYTES)) return "other";
  const body = revertData.slice(10);
  if (body.length < 128 || !/^[0-9a-fA-F]*$/.test(body)) return "other";
  if (BigInt(`0x${body.slice(0, 64)}`) !== BigInt(32)) return "other";
  const lengthBig = BigInt(`0x${body.slice(64, 128)}`);
  if (lengthBig > BigInt(1024)) return "other";
  const length = Number(lengthBig);
  // Strict ABI layout: offset word, length word, payload padded to a 32-byte boundary, no extra.
  if (body.length !== 128 + Math.ceil(length / 32) * 64) return "other";
  const payload = body.slice(128, 128 + length * 2);
  const padding = body.slice(128 + length * 2);
  if (/[^0]/.test(padding)) return "other";
  if (length !== 36 || !`0x${payload}`.toLowerCase().startsWith(NOT_ENOUGH_LIQUIDITY)) {
    return "other";
  }
  return payload.slice(8).toLowerCase() === poolId.slice(2).toLowerCase()
    ? "not_enough_liquidity"
    : "other";
}

function policyView(p: QuotePolicy): TradeQuotePolicy {
  return {
    maxTaxBps: p.maxTaxBps,
    maxSurchargeBps: p.maxSurchargeBps,
    maxPriceImpactBps: p.maxPriceImpactBps,
    warnPriceImpactBps: p.warnPriceImpactBps,
    maxAmountInWei: p.maxAmountInWei.toString(),
  };
}

function feesView(d: PoolDetail): TradeQuoteFees {
  return feesOf(d.rates);
}

function feesOf(r: PoolDetail["rates"]): TradeQuoteFees {
  return {
    combinedBps: rateToBps(r.quoteRate + r.burnRate),
    quoteBps: rateToBps(r.quoteRate),
    burnBps: rateToBps(r.burnRate),
    surchargeBps: rateToBps(r.surchargeRate),
  };
}

/** The hook's rates must agree with its own stored config and with each other, or we do not quote. */
function ratesAreConsistent(d: PoolDetail): boolean {
  return ratesMatchTax(d, d.rates, d.buyTaxRate);
}

/**
 * The same checks for one side's rates against that side's stored tax (1e8 scale). For the SELL
 * side the relation "quote-side + burn = tax + surcharge" is the hook's documented rate rule
 * (TaxFeeMath.rates), verified live for buys only; if the real hook ever answers otherwise for a
 * sell, the sell preview is `unverifiable` (fail closed), never guessed.
 */
function ratesMatchTax(d: PoolDetail, r: PoolDetail["rates"], taxRate: number): boolean {
  const combined = r.quoteRate + r.burnRate;
  if (r.quoteRate < ZERO || r.burnRate < ZERO || r.surchargeRate < ZERO) return false;
  if (combined >= RATE_SCALE) return false;
  const parts =
    r.protocolRate + r.creatorRate + r.dividendRate + r.integratorRate + r.surchargeRate;
  return (
    r.quoteRate === parts &&
    // Dividend tokens are unsupported; a dividend share here would contradict the verdict.
    r.dividendRate === ZERO &&
    // buy tax (1e8 scale) * 1e16 = 1e24 scale; the surcharge ADDS to it (TaxFeeMath.rates).
    combined === BigInt(taxRate) * TEN_16 + r.surchargeRate &&
    r.surchargeRate % TEN_16 === ZERO &&
    d.lpFee === 0 &&
    d.protocolFee === 0 &&
    d.sqrtPriceX96 > ZERO &&
    d.liquidity > ZERO
  );
}

export interface QuoteEngineDeps {
  reader: ChainReader;
  policy: QuotePolicy;
  now?: () => number;
  /** Agreeing endpoints the token check needs: two unless set; only fork mode sets 1 (resolve.ts). */
  minEndpoints?: number;
  /** Tests only. Production always uses the pinned registry. */
  registryEntries?: readonly RegistryContract[];
}

export function createQuoteEngine({
  reader,
  policy,
  now = Date.now,
  minEndpoints,
  registryEntries,
}: QuoteEngineDeps) {
  const resolver = createTradeResolver({ reader, now, minEndpoints, registryEntries });
  const policyOut = policyView(policy);

  const unverifiable = (token: `0x${string}`, reason: TradeUnverifiableReason): TradeQuote => ({
    status: "unverifiable",
    token,
    reason,
  });

  /** Validates a request the way the route does; the engine refuses to run on anything else. */
  function checkRequest(request: QuoteRequest): void {
    const { amountIn, slippageBps } = request;
    if (
      amountIn < MIN_AMOUNT_IN_WEI ||
      !Number.isInteger(slippageBps) ||
      slippageBps < SLIPPAGE_MIN_BPS ||
      slippageBps > SLIPPAGE_MAX_BPS
    ) {
      throw new RangeError("invalid quote request");
    }
  }

  async function quote(request: QuoteRequest): Promise<TradeQuote> {
    checkRequest(request);
    const token = request.token.toLowerCase() as `0x${string}`;
    if (request.amountIn > policy.maxAmountInWei) {
      return { status: "refused", token, reasons: ["amount_above_limit"], policy: policyOut };
    }
    let snap: ChainSnapshot;
    try {
      snap = await reader.snapshot();
    } catch (error) {
      return unverifiable(token, reasonFor(error));
    }
    const { result } = await quoteOnSnapshot(snap, request);
    if (result.status === "unverifiable") return result;
    // After the last read: the pinned block must still be canonical on every endpoint.
    try {
      await snap.confirmCanonical();
    } catch (error) {
      return unverifiable(token, reasonFor(error));
    }
    return result;
  }

  /**
   * The whole quote on a snapshot the caller already holds, so a caller that goes on to build and
   * simulate a transaction does so on exactly the same pinned block. `poolKey` is the chain-derived
   * key of the verified pool, present only when the result is `quoted`. It does NOT confirm that
   * the block is still canonical: the caller does that after its own last read.
   */
  async function quoteOnSnapshot(
    snap: ChainSnapshot,
    request: QuoteRequest,
  ): Promise<{ result: TradeQuote; poolKey?: TradePoolKey }> {
    checkRequest(request);
    const token = request.token.toLowerCase() as `0x${string}`;
    const { amountIn, slippageBps } = request;
    if (amountIn > policy.maxAmountInWei) {
      return {
        result: { status: "refused", token, reasons: ["amount_above_limit"], policy: policyOut },
      };
    }
    const result = await quoteChecked(snap, token, amountIn, slippageBps);
    return result.status === "quoted" ? { result, poolKey: lastPoolKey.get(result) } : { result };
  }

  /** Pool keys of quoted results, by object identity (not part of the public result type). */
  const lastPoolKey = new WeakMap<object, TradePoolKey>();

  async function quoteChecked(
    snap: ChainSnapshot,
    token: `0x${string}`,
    amountIn: bigint,
    slippageBps: number,
  ): Promise<TradeQuote> {
    const block: TradeBlock = {
      number: Number(snap.block.number),
      hash: snap.block.hash,
      timestamp: Number(snap.block.timestamp),
    };
    const nowSeconds = Math.floor(now() / 1000);
    const age = nowSeconds - block.timestamp;
    if (age > MAX_BLOCK_AGE_SECONDS || age < -MAX_BLOCK_AHEAD_SECONDS) {
      return unverifiable(token, "stale_chain");
    }

    // 2 + 3: code of every contract read here, now, then the whole support verdict.
    const { verdict, detail } = await resolver.resolveOnSnapshot(token, snap, { freshCode: true });
    if (verdict.status !== "supported") return verdict;
    if (!detail) return unverifiable(token, "inconsistent_onchain_data");

    // 4: the hook's numbers must be self-consistent.
    if (!ratesAreConsistent(detail)) return unverifiable(token, "inconsistent_onchain_data");
    const fees = feesView(detail);
    const combinedRate = detail.rates.quoteRate + detail.rates.burnRate;

    // 5: policy. Each limit is its own check; every one that fails is reported.
    const reasons: TradeQuoteRefusedReason[] = [];
    if (rateExceedsBps(detail.rates.surchargeRate, policy.maxSurchargeBps)) {
      reasons.push("surcharge_active");
    }
    if (rateExceedsBps(combinedRate, policy.maxTaxBps)) reasons.push("tax_too_high");
    if (reasons.length > 0) {
      return { status: "refused", token, reasons, block, fees, policy: policyOut };
    }

    try {
      // The Quoter must be bound to the pinned PoolManager, or its answer says nothing about it.
      const wired = decodeFunctionResult({
        abi: quoterAbi,
        functionName: "poolManager",
        data: await snap.call(
          REGISTRY.quoter.address,
          encodeFunctionData({ abi: quoterAbi, functionName: "poolManager" }),
        ),
      });
      if (String(wired).toLowerCase() !== REGISTRY.poolManager.address.toLowerCase()) {
        return unverifiable(token, "registry_mismatch");
      }

      // 6: the quote itself, exactly the pool the support verdict recomputed.
      const key = verdict.poolKey;
      if (key.currency0.toLowerCase() !== ZERO_ADDRESS) {
        return unverifiable(token, "inconsistent_onchain_data");
      }
      const outcome = await snap.tryCall(
        REGISTRY.quoter.address,
        encodeFunctionData({
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: key, zeroForOne: true, exactAmount: amountIn, hookData: "0x" }],
        }),
      );
      if (!outcome.ok) {
        return classifyQuoterRevert(outcome.revertData, verdict.poolId) === "not_enough_liquidity"
          ? {
              status: "refused",
              token,
              reasons: ["insufficient_liquidity"],
              block,
              fees,
              policy: policyOut,
            }
          : unverifiable(token, "quote_failed");
      }
      let amountOut: bigint;
      try {
        const [out] = decodeFunctionResult({
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          data: outcome.data,
        });
        amountOut = out;
      } catch {
        return unverifiable(token, "quote_failed");
      }
      if (amountOut <= ZERO) return unverifiable(token, "quote_failed");

      // 7: split tax from price impact, but only with an independent confirmation.
      const split = decompose({
        amountIn,
        out: amountOut,
        sqrtPriceX96: detail.sqrtPriceX96,
        combinedRate,
      });
      if (!split) return unverifiable(token, "inconsistent_onchain_data");
      const estimate = inRangeEstimate({
        amountIn,
        sqrtPriceX96: detail.sqrtPriceX96,
        liquidity: detail.liquidity,
        quoteRate: detail.rates.quoteRate,
        burnRate: detail.rates.burnRate,
      });
      if (!matchesQuoter(estimate, amountOut)) {
        return unverifiable(token, "price_impact_unverified");
      }

      // 8: price impact limits (basis points with two decimals, so compare in hundredths).
      const impactBps = fromCenti(split.priceImpactCenti);
      if (split.priceImpactCenti > BigInt(policy.maxPriceImpactBps) * BigInt(100)) {
        return {
          status: "refused",
          token,
          reasons: ["price_impact_too_high"],
          block,
          fees,
          priceImpactBps: impactBps,
          policy: policyOut,
        };
      }
      const warnings: TradeQuoteWarning[] = [];
      if (split.priceImpactCenti > BigInt(policy.warnPriceImpactBps) * BigInt(100)) {
        warnings.push("price_impact_above_warning");
      }

      const quoted: TradeQuote = {
        status: "quoted",
        token,
        chainId: 8453,
        pair: "ETH",
        side: "buy",
        mode: "exact_input",
        poolId: verdict.poolId,
        block,
        quotedAt: nowSeconds,
        expiresAt: nowSeconds + QUOTE_TTL_SECONDS,
        validForSeconds: QUOTE_TTL_SECONDS,
        amountIn: amountIn.toString(),
        expectedOut: amountOut.toString(),
        slippageBps,
        minReceived: minReceived(amountOut, slippageBps).toString(),
        spotOut: spotOut(amountIn, detail.sqrtPriceX96).toString(),
        fees,
        totalShortfallBps: fromCenti(split.totalShortfallCenti),
        priceImpactBps: impactBps,
        warnings,
        policy: policyOut,
        checks: [
          ...verdict.checks,
          "block_fresh",
          "registry_code_fresh",
          "fee_rates_consistent",
          "tax_within_policy",
          "surcharge_within_policy",
          "quoter_bound_to_pool_manager",
          "endpoints_agree_on_quote",
          "impact_reproduced_independently",
          "price_impact_within_policy",
        ],
      };
      lastPoolKey.set(quoted, key);
      return quoted;
    } catch (error) {
      if (error instanceof ChainReadError) return unverifiable(token, reasonFor(error));
      return unverifiable(token, "inconsistent_onchain_data");
    }
  }

  // ---- sells (Phase 4.5b PR B) ------------------------------------------------------------------

  const sellUnverifiable = (
    token: `0x${string}`,
    reason: TradeUnverifiableReason,
  ): TradeSellQuote => ({ status: "unverifiable", token, reason });

  /** Pool keys of quoted sells, by object identity (not part of the public result type). */
  const sellPoolKey = new WeakMap<object, TradePoolKey>();

  /**
   * The quote for an exact-input SELL of `amountIn` token units for native ETH, on a snapshot the
   * caller already holds. Every buy check that does not depend on the direction applies unchanged
   * (fresh block, fresh code, full re-verification, Quoter bound to the pinned PoolManager, both
   * endpoints agreeing on the Quoter's answer, a revert classified the same way). What differs:
   *
   *   - the hook's SELL rates are read in the same batch and must be consistent with its stored
   *     sell tax; the tax and surcharge caps apply to them
   *   - the Quoter runs with `zeroForOne = false` (token in, ETH out)
   *   - the output may not exceed the spot value of the input (a fee can only reduce it)
   *   - the expected ETH output may not exceed the policy's ETH maximum (`amount_above_limit`)
   *   - NO price-impact figure: how the hook splits a sell's fee is unverified, so the shortfall
   *     against spot is reported whole, and limited by the tax cap plus the impact cap together
   *   - slippage is at most 3% (owner decision D2)
   */
  async function quoteSellOnSnapshot(
    snap: ChainSnapshot,
    request: SellQuoteRequest,
  ): Promise<{ result: TradeSellQuote; poolKey?: TradePoolKey }> {
    const { amountIn, slippageBps } = request;
    if (
      amountIn < MIN_AMOUNT_IN_WEI ||
      !Number.isInteger(slippageBps) ||
      slippageBps < SLIPPAGE_MIN_BPS ||
      slippageBps > SELL_SLIPPAGE_MAX_BPS
    ) {
      throw new RangeError("invalid sell quote request");
    }
    const token = request.token.toLowerCase() as `0x${string}`;
    const result = await quoteSellChecked(snap, token, amountIn, slippageBps);
    return result.status === "quoted" ? { result, poolKey: sellPoolKey.get(result) } : { result };
  }

  async function quoteSellChecked(
    snap: ChainSnapshot,
    token: `0x${string}`,
    amountIn: bigint,
    slippageBps: number,
  ): Promise<TradeSellQuote> {
    const block: TradeBlock = {
      number: Number(snap.block.number),
      hash: snap.block.hash,
      timestamp: Number(snap.block.timestamp),
    };
    const nowSeconds = Math.floor(now() / 1000);
    const age = nowSeconds - block.timestamp;
    if (age > MAX_BLOCK_AGE_SECONDS || age < -MAX_BLOCK_AHEAD_SECONDS) {
      return sellUnverifiable(token, "stale_chain");
    }

    const { verdict, detail } = await resolver.resolveOnSnapshot(token, snap, {
      freshCode: true,
      sellRates: true,
    });
    if (verdict.status !== "supported") return verdict;
    const rates = detail?.sellRates;
    if (!detail || !rates) return sellUnverifiable(token, "inconsistent_onchain_data");
    if (!ratesMatchTax(detail, rates, detail.sellTaxRate)) {
      return sellUnverifiable(token, "inconsistent_onchain_data");
    }
    const fees = feesOf(rates);
    const combinedRate = rates.quoteRate + rates.burnRate;
    const refused = (
      reasons: TradeSellRefusedReason[],
      totalShortfallBps?: number,
    ): TradeSellQuote => ({
      status: "refused",
      token,
      side: "sell",
      reasons,
      block,
      fees,
      ...(totalShortfallBps === undefined ? {} : { totalShortfallBps }),
      policy: policyOut,
    });

    const reasons: TradeSellRefusedReason[] = [];
    if (rateExceedsBps(rates.surchargeRate, policy.maxSurchargeBps)) {
      reasons.push("surcharge_active");
    }
    if (rateExceedsBps(combinedRate, policy.maxTaxBps)) reasons.push("tax_too_high");
    if (reasons.length > 0) return refused(reasons);
    // A token no one has traded yet has no liquidity above its price, so nothing can be sold.
    if (detail.atFirstRangeEdge) return refused(["insufficient_liquidity"]);

    try {
      const wired = decodeFunctionResult({
        abi: quoterAbi,
        functionName: "poolManager",
        data: await snap.call(
          REGISTRY.quoter.address,
          encodeFunctionData({ abi: quoterAbi, functionName: "poolManager" }),
        ),
      });
      if (String(wired).toLowerCase() !== REGISTRY.poolManager.address.toLowerCase()) {
        return sellUnverifiable(token, "registry_mismatch");
      }

      const key = verdict.poolKey;
      if (key.currency0.toLowerCase() !== ZERO_ADDRESS || key.currency1.toLowerCase() !== token) {
        return sellUnverifiable(token, "inconsistent_onchain_data");
      }
      const outcome = await snap.tryCall(
        REGISTRY.quoter.address,
        encodeFunctionData({
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: key, zeroForOne: false, exactAmount: amountIn, hookData: "0x" }],
        }),
      );
      if (!outcome.ok) {
        return classifyQuoterRevert(outcome.revertData, verdict.poolId) === "not_enough_liquidity"
          ? refused(["insufficient_liquidity"])
          : sellUnverifiable(token, "quote_failed");
      }
      let amountOut: bigint;
      try {
        const [out] = decodeFunctionResult({
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          data: outcome.data,
        });
        amountOut = out;
      } catch {
        return sellUnverifiable(token, "quote_failed");
      }
      if (amountOut <= ZERO) return sellUnverifiable(token, "quote_failed");

      // The output can never beat the spot value of the input (fees and price movement only take
      // away). Two wei of rounding plus one part per trillion, as for buys; beyond that the
      // Quoter's answer does not describe this pool and nothing is shown.
      const spot = sellSpotOut(amountIn, detail.sqrtPriceX96);
      if (spot <= ZERO) return sellUnverifiable(token, "inconsistent_onchain_data");
      const slack = BigInt(2) + spot / BigInt("1000000000000");
      if (amountOut > spot + slack) return sellUnverifiable(token, "inconsistent_onchain_data");
      const shortfallCenti = amountOut >= spot ? ZERO : centiBpsUp(spot - amountOut, spot);
      const totalShortfallBps = fromCenti(shortfallCenti);

      // Limits that need the output: the ETH it pays out, and the shortfall against spot.
      const after: TradeSellRefusedReason[] = [];
      if (amountOut > policy.maxAmountInWei) after.push("amount_above_limit");
      const combinedCenti = centiBpsUp(combinedRate, RATE_SCALE);
      const HUNDRED = BigInt(100);
      if (shortfallCenti > BigInt(policy.maxTaxBps + policy.maxPriceImpactBps) * HUNDRED) {
        after.push("shortfall_too_high");
      }
      if (after.length > 0) return refused(after, totalShortfallBps);
      const warnings: TradeSellWarning[] = [];
      if (shortfallCenti > combinedCenti + BigInt(policy.warnPriceImpactBps) * HUNDRED) {
        warnings.push("shortfall_above_warning");
      }

      const quoted: TradeSellQuoted = {
        status: "quoted",
        token,
        chainId: 8453,
        pair: "ETH",
        side: "sell",
        mode: "exact_input",
        poolId: verdict.poolId,
        block,
        quotedAt: nowSeconds,
        expiresAt: nowSeconds + QUOTE_TTL_SECONDS,
        validForSeconds: QUOTE_TTL_SECONDS,
        amountIn: amountIn.toString(),
        expectedOut: amountOut.toString(),
        slippageBps,
        minReceived: minReceived(amountOut, slippageBps).toString(),
        spotOut: spot.toString(),
        fees,
        totalShortfallBps,
        priceImpactBps: null,
        warnings,
        policy: policyOut,
        checks: [
          ...verdict.checks,
          "block_fresh",
          "registry_code_fresh",
          "sell_fee_rates_consistent",
          "sell_tax_within_policy",
          "sell_surcharge_within_policy",
          "quoter_bound_to_pool_manager",
          "endpoints_agree_on_quote",
          "output_within_spot_value",
          "output_within_eth_limit",
          "shortfall_within_policy",
        ],
      };
      sellPoolKey.set(quoted, key);
      return quoted;
    } catch (error) {
      if (error instanceof ChainReadError) return sellUnverifiable(token, reasonFor(error));
      return sellUnverifiable(token, "inconsistent_onchain_data");
    }
  }

  return { quote, quoteOnSnapshot, quoteSellOnSnapshot };
}
