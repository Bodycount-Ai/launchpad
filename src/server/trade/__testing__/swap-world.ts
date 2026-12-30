import { keccak256 } from "viem";
import type { Hex } from "viem";
import fixture from "../__fixtures__/swaps-70869286.json";
import { DEFAULT_QUOTE_POLICY } from "../config";
import type { QuotePolicy } from "../config";
import { buildPoolKey, computePoolId } from "../pool";
import { REGISTRY, ZERO_ADDRESS } from "../registry";
import type { RegistryContract } from "../registry";
import type { CallOutcome, SimulatedTransaction } from "../reader";
import { sellSpotOut } from "../quote-math";
import { createSwapEngine } from "../swap";
import {
  buildBuyTransaction,
  decodeBuyCalldata,
  decodeSellCalldata,
  sealSimulation,
} from "../swap-encode";
import type { BuyPlan } from "../swap-encode";
import { CODE, FAKE_REGISTRY, TOKEN, harness, world } from "./chain";
import type { HarnessOptions, World } from "./chain";

/**
 * Shared fixtures for the swap-engine tests: the recorded CLANK pool at block 70869286, a fake
 * chain built from it, and a model of the router's output check. Test-only.
 */

export { fixture };

export const B = (v: string | number) => BigInt(v);
export const BLOCK_TS = fixture.block.timestamp;
export const NOW_MS = (BLOCK_TS + 3) * 1000;
export const SENDER = fixture.sender as `0x${string}`;
export const ROUTER = REGISTRY.universalRouter.address;
export const CONTROL_MIN = B(2) ** B(127);
export const ROUTER_ENTRY: RegistryContract = {
  name: "router",
  address: ROUTER,
  codeHash: keccak256(CODE),
  codeBytes: 5,
  use: "read",
};
export const ENTRIES = [...FAKE_REGISTRY, ROUTER_ENTRY];
/** Permit2 as the registry pins it: a `later` entry, so only the sell preview checks its code. */
export const PERMIT2_ENTRY: RegistryContract = {
  name: "permit2",
  address: REGISTRY.permit2.address,
  codeHash: keccak256(CODE),
  codeBytes: 5,
  use: "later",
};
export const SELL_ENTRIES = [...ENTRIES, PERMIT2_ENTRY];

export const pool = fixture.pool;
export const caseFor = (amountIn: string) => fixture.cases.find((c) => c.amountIn === amountIn)!;
export const ETH_001 = "10000000000000000";

export const tooLittle = (min: bigint, actual: bigint): Hex =>
  `0x8b063d73${min.toString(16).padStart(64, "0")}${actual.toString(16).padStart(64, "0")}`;

/** A world with the recorded CLANK pool at block 70869286 and the recorded Quoter answer. */
export const swapWorld = (amountIn = ETH_001, over: Partial<World> = {}): World =>
  world({
    sqrtPrice: B(pool.sqrtPriceX96),
    liquidity: B(pool.liquidity),
    buyTax: pool.buyTaxRate,
    quoterOut: B(caseFor(amountIn).quote),
    rates: {
      quoteRate: B(pool.rates.quoteRate),
      burnRate: B(pool.rates.burnRate),
      protocolRate: B(pool.rates.protocolRate),
      creatorRate: B(pool.rates.creatorRate),
      dividendRate: B(pool.rates.dividendRate),
      integratorRate: B(pool.rates.integratorRate),
    },
    ...over,
  });

/** A model of the router: runs the swap only as far as the output check, as the real one does. */
export function routerModel(out: bigint, extra?: (tx: SimulatedTransaction) => CallOutcome | null) {
  return (tx: SimulatedTransaction): CallOutcome => {
    const custom = extra?.(tx);
    if (custom) return custom;
    const d = decodeBuyCalldata(tx.data);
    if (!d) return { ok: false, revertData: "0x" };
    return d.swapAmountOutMinimum <= out
      ? { ok: true, data: "0x" }
      : { ok: false, revertData: tooLittle(d.swapAmountOutMinimum, out) };
  };
}

export function engine(
  w: World,
  opts: HarnessOptions & {
    policy?: Partial<QuotePolicy>;
    now?: number | (() => number);
    entries?: RegistryContract[];
    minEndpoints?: number;
  } = {},
) {
  const h = harness(w, { blockTimestamp: BLOCK_TS, ...opts });
  const clock = opts.now ?? NOW_MS;
  const e = createSwapEngine({
    reader: h.reader,
    policy: { ...DEFAULT_QUOTE_POLICY, ...opts.policy },
    now: typeof clock === "function" ? clock : () => clock,
    registryEntries: opts.entries ?? ENTRIES,
    minEndpoints: opts.minEndpoints,
  });
  const run = (
    over: Partial<{
      amountIn: string;
      slippageBps: number;
      sender: `0x${string}`;
      purpose: "preview" | "send";
    }> = {},
  ) =>
    e.simulate({
      token: TOKEN,
      amountIn: B(over.amountIn ?? ETH_001),
      slippageBps: over.slippageBps ?? 100,
      sender: over.sender ?? SENDER,
      ...(over.purpose ? { purpose: over.purpose } : {}),
    });
  return { h, run };
}

export const okEngine = (amountIn = ETH_001, opts: Parameters<typeof engine>[1] = {}) =>
  engine(swapWorld(amountIn), {
    simulate: routerModel(B(caseFor(amountIn).quote)),
    ...opts,
  });

/**
 * A genuine verified-and-sealed buy simulation for the recorded CLANK pool (the only kind of
 * transaction the chain reader will simulate), for tests of the transport and of the capability.
 */
export function sealedBuy(
  amountIn = ETH_001,
  from: `0x${string}` = SENDER,
  minAmountOut = B(caseFor(amountIn).minReceived),
) {
  const token = fixture.token.toLowerCase() as `0x${string}`;
  const poolKey = buildPoolKey({
    tokenA: ZERO_ADDRESS,
    tokenB: token,
    hooks: REGISTRY.hook.address.toLowerCase() as `0x${string}`,
  });
  const plan: BuyPlan = {
    router: REGISTRY.universalRouter.address,
    poolKey,
    poolId: computePoolId(poolKey),
    token,
    amountIn: B(amountIn),
    minAmountOut,
    deadline: B(BLOCK_TS + 120),
  };
  const sim = sealSimulation(from, buildBuyTransaction(plan), plan);
  if (!sim) throw new Error("test fixture does not verify");
  return sim;
}

// ---- sells (Phase 4.5b PR B) ------------------------------------------------------------------
// The recording has no sell cases: these are synthetic answers on the recorded CLANK pool state.
// The Quoter's ETH output is modelled as the spot value less the 2% sell tax and 0.1% of impact.

/** 25,000 CLANK, in token units. */
export const TOKENS_25K = "25000000000000000000000";
export const sellSpot = (amountIn = TOKENS_25K) => sellSpotOut(B(amountIn), B(pool.sqrtPriceX96));
export const sellOut = (amountIn = TOKENS_25K) => (sellSpot(amountIn) * B(9790)) / B(10_000);
/** Far in the future, so an allowance's expiry never matters unless a test sets it. */
export const FAR = 2 ** 47;

/** The CLANK pool with a sell quote, and a sender that holds and has approved enough. */
export const sellWorld = (amountIn = TOKENS_25K, over: Partial<World> = {}): World =>
  swapWorld(ETH_001, {
    quoterOut: sellOut(amountIn),
    balance: B(amountIn),
    tokenAllowance: B(amountIn),
    permit2Amount: B(amountIn),
    permit2Expiration: FAR,
    ...over,
  });

/** The router's output check for a sell, as for a buy: the minimum is checked before settlement. */
export function sellRouterModel(
  out: bigint,
  extra?: (tx: SimulatedTransaction) => CallOutcome | null,
) {
  return (tx: SimulatedTransaction): CallOutcome => {
    const custom = extra?.(tx);
    if (custom) return custom;
    const d = decodeSellCalldata(tx.data);
    if (!d || d.zeroForOne) return { ok: false, revertData: "0x" };
    return d.swapAmountOutMinimum <= out
      ? { ok: true, data: "0x" }
      : { ok: false, revertData: tooLittle(d.swapAmountOutMinimum, out) };
  };
}

export function sellEngine(
  w: World,
  opts: HarnessOptions & {
    policy?: Partial<QuotePolicy>;
    now?: number | (() => number);
    entries?: RegistryContract[];
  } = {},
) {
  const h = harness(w, { blockTimestamp: BLOCK_TS, ...opts });
  const clock = opts.now ?? NOW_MS;
  const e = createSwapEngine({
    reader: h.reader,
    policy: { ...DEFAULT_QUOTE_POLICY, ...opts.policy },
    now: typeof clock === "function" ? clock : () => clock,
    registryEntries: opts.entries ?? SELL_ENTRIES,
  });
  const run = (
    over: Partial<{ amountIn: string; slippageBps: number; sender: `0x${string}` }> = {},
  ) =>
    e.simulate({
      side: "sell",
      token: TOKEN,
      amountIn: B(over.amountIn ?? TOKENS_25K),
      slippageBps: over.slippageBps ?? 100,
      sender: over.sender ?? SENDER,
    });
  /** Phase 4.5b PR C: the same sell with `purpose: "send"` (the prepare-sell route). */
  const runSend = (
    over: Partial<{ amountIn: string; slippageBps: number; sender: `0x${string}` }> = {},
  ) =>
    e.simulate({
      side: "sell",
      token: TOKEN,
      amountIn: B(over.amountIn ?? TOKENS_25K),
      slippageBps: over.slippageBps ?? 100,
      sender: over.sender ?? SENDER,
      purpose: "send",
    });
  return { h, run, runSend };
}

export const okSellEngine = (
  amountIn = TOKENS_25K,
  over: Partial<World> = {},
  opts: Parameters<typeof sellEngine>[1] = {},
) =>
  sellEngine(sellWorld(amountIn, over), {
    simulate: sellRouterModel(sellOut(amountIn)),
    ...opts,
  });
