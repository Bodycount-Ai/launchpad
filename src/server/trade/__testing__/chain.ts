import { decodeFunctionData, encodeFunctionResult, keccak256 } from "viem";
import type { Abi, Hex } from "viem";
import { expect } from "vitest";
import {
  erc20Abi,
  erc20ReadAbi,
  factoryAbi,
  hookAbi,
  multicall3Abi,
  permit2ReadAbi,
  quoterAbi,
  stateViewAbi,
  taxTokenAbi,
} from "../abi";
import { buildPoolKey, computePoolId } from "../pool";
import { ChainReadError } from "../reader";
import type {
  CallOutcome,
  ChainReadErrorKind,
  ChainReader,
  ChainSnapshot,
  SimulatedTransaction,
} from "../reader";
import { REGISTRY, ZERO_ADDRESS } from "../registry";
import type { RegistryContract } from "../registry";

/**
 * A fake chain for the resolver and quote-engine tests: it answers the registry's reads (as one
 * Multicall3 batch) and the Quoter, with a knob for every answer so each can be corrupted.
 * Test-only: nothing in the application imports it.
 */

export type Addr = `0x${string}`;
export const lc = (a: string) => a.toLowerCase() as Addr;
export const TOKEN = lc("0xd08ff437a674571d7661a0d8ae9e324a6725cccc");
export const USDC = lc("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");

// ---- a fake chain that answers the registry's reads, with knobs to corrupt each answer --------

export interface World {
  factoryHook: string;
  factoryPoolManager: string;
  tickSpacing: number;
  hookFactory: string;
  hookPoolManager: string;
  feeEscrow: string;
  wired: boolean;
  rateScale: bigint;
  isLaunch: boolean;
  /** pool id the factory reports for the token; default is the correct recomputed one. */
  rightsPoolId?: Hex;
  decimals: number | "fail";
  /** The token's own dividend tracker (what its transfers call) and its `dividendsEnabled` flag. */
  tokenDividend: Addr;
  dividendsEnabled: boolean;
  /** The dividend tracker the hook records for the pool. */
  hookDividend: Addr;
  quote: Addr;
  cfgInitialized: boolean;
  cfgToken: string;
  cfgTokenIsCurrency0?: boolean;
  buyTax: number;
  sellTax: number;
  sqrtPrice: bigint;
  /** StateView slot0 tick. Default 0, whose own price is the default `sqrtPrice` (2^96). */
  tick: number;
  liquidity: bigint;
  /** StateView getTickLiquidity at slot0's tick: `[liquidityGross, liquidityNet]`. */
  tickLiquidity: readonly [bigint, bigint];
  surcharge: bigint;
  exactOutputRestricted: boolean;
  failCalls: Set<string>;
  /** The hook's effective BUY rates (1e24 scale). `quoteRate` should equal the sum of its parts. */
  rates: {
    quoteRate: bigint;
    burnRate: bigint;
    protocolRate: bigint;
    creatorRate: bigint;
    dividendRate: bigint;
    integratorRate: bigint;
  };
  /**
   * The hook's effective SELL rates (asked for with `isBuy = false`), and the sell surcharge.
   * Default: the 2% sell tax split evenly between protocol and creator.
   */
  sellRates: World["rates"];
  sellSurcharge: bigint;
  /** The sender's token balance, its allowance to Permit2, and Permit2's to the router. */
  balance: bigint;
  tokenAllowance: bigint;
  permit2Amount: bigint;
  permit2Expiration: number;
  permit2Nonce: number;
  /** StateView slot0 protocolFee and lpFee. */
  protocolFee: number;
  lpFee: number;
  /** The Quoter's immutable pool manager. */
  quoterPoolManager: string;
  /** What `quoteExactInputSingle` returns, as `[amountOut, gasEstimate]`. */
  quoterOut: bigint;
  /** If set, the Quoter call reverts with this data (an answer every endpoint agreed on). */
  quoterRevert?: Hex;
  /** If set, the Quoter call fails like an unreachable or disagreeing endpoint. */
  quoterError?: ChainReadErrorKind;
}

export const world = (over: Partial<World> = {}): World => ({
  factoryHook: REGISTRY.hook.address,
  factoryPoolManager: REGISTRY.poolManager.address,
  tickSpacing: 200,
  hookFactory: REGISTRY.factory.address,
  hookPoolManager: REGISTRY.poolManager.address,
  feeEscrow: REGISTRY.feeEscrow.address,
  wired: true,
  rateScale: BigInt("1000000000000000000000000"),
  isLaunch: true,
  decimals: 18,
  tokenDividend: ZERO_ADDRESS,
  dividendsEnabled: false,
  hookDividend: ZERO_ADDRESS,
  quote: ZERO_ADDRESS,
  cfgInitialized: true,
  cfgToken: TOKEN,
  buyTax: 1_000_000,
  sellTax: 2_000_000,
  sqrtPrice: BigInt(2) ** BigInt(96),
  tick: 0,
  liquidity: BigInt(1_000),
  tickLiquidity: [BigInt(0), BigInt(0)],
  surcharge: BigInt(0),
  exactOutputRestricted: false,
  failCalls: new Set(),
  rates: {
    quoteRate: BigInt(10) ** BigInt(22),
    burnRate: BigInt(0),
    protocolRate: BigInt(5) * BigInt(10) ** BigInt(21),
    creatorRate: BigInt(5) * BigInt(10) ** BigInt(21),
    dividendRate: BigInt(0),
    integratorRate: BigInt(0),
  },
  sellRates: {
    quoteRate: BigInt(2) * BigInt(10) ** BigInt(22),
    burnRate: BigInt(0),
    protocolRate: BigInt(10) ** BigInt(22),
    creatorRate: BigInt(10) ** BigInt(22),
    dividendRate: BigInt(0),
    integratorRate: BigInt(0),
  },
  sellSurcharge: BigInt(0),
  balance: BigInt(0),
  tokenAllowance: BigInt(0),
  permit2Amount: BigInt(0),
  permit2Expiration: 0,
  permit2Nonce: 0,
  protocolFee: 0,
  lpFee: 0,
  quoterPoolManager: REGISTRY.poolManager.address,
  quoterOut: BigInt(0),
  ...over,
});

export const correctId = (quote: Addr) =>
  computePoolId(buildPoolKey({ tokenA: TOKEN, tokenB: quote, hooks: REGISTRY.hook.address }));

export function answer(w: World, target: Addr, data: Hex): { success: boolean; returnData: Hex } {
  const ok = (abi: Abi, functionName: string, result: unknown) => ({
    success: true,
    returnData: encodeFunctionResult({ abi, functionName, result: result as never }),
  });
  const abi: Abi | null =
    target === lc(REGISTRY.factory.address)
      ? factoryAbi
      : target === lc(REGISTRY.hook.address)
        ? hookAbi
        : target === lc(REGISTRY.stateView.address)
          ? stateViewAbi
          : target === TOKEN
            ? ([...erc20Abi, ...erc20ReadAbi, ...taxTokenAbi] as Abi)
            : target === lc(REGISTRY.permit2.address)
              ? (permit2ReadAbi as Abi)
              : null;
  if (!abi) return { success: false, returnData: "0x" };
  const { functionName, args } = decodeFunctionData({ abi, data });
  if (w.failCalls.has(functionName)) return { success: false, returnData: "0x" };
  const poolId = correctId(w.quote);
  switch (functionName) {
    case "hook":
      return ok(abi, functionName, w.factoryHook);
    case "poolManager":
      return ok(
        abi,
        functionName,
        target === lc(REGISTRY.factory.address) ? w.factoryPoolManager : w.hookPoolManager,
      );
    case "tickSpacing":
      return ok(abi, functionName, w.tickSpacing);
    case "factory":
      return ok(abi, functionName, w.hookFactory);
    case "feeEscrow":
      return ok(abi, functionName, w.feeEscrow);
    case "wired":
      return ok(abi, functionName, w.wired);
    case "RATE_SCALE":
      return ok(abi, functionName, w.rateScale);
    case "isLaunchToken":
      return ok(abi, functionName, w.isLaunch);
    case "creatorRights":
      return ok(abi, functionName, {
        originalCreator: ZERO_ADDRESS,
        currentCreator: ZERO_ADDRESS,
        pendingCreator: ZERO_ADDRESS,
        creatorFeeRecipient: ZERO_ADDRESS,
        poolId: w.rightsPoolId ?? poolId,
        metadataEditable: false,
      });
    case "decimals":
      return w.decimals === "fail"
        ? { success: false, returnData: "0x" }
        : ok(abi, functionName, w.decimals);
    case "dividend":
      return ok(abi, functionName, w.tokenDividend);
    case "dividendsEnabled":
      return ok(abi, functionName, w.dividendsEnabled);
    case "poolConfig":
      return ok(abi, functionName, [
        w.cfgInitialized,
        w.cfgTokenIsCurrency0 ?? false,
        w.cfgToken,
        w.quote,
        ZERO_ADDRESS,
        ZERO_ADDRESS,
        {
          protocolTaxShare: 0,
          minimumProtocolFeeRate: 0,
          maximumProtocolFeeRate: 0,
          protocolFeeRecipient: ZERO_ADDRESS,
        },
        { startTotalFeeRate: 0, windowSeconds: 0 },
        0,
        false,
        ZERO_ADDRESS,
        w.hookDividend,
        {
          buyTaxRate: w.buyTax,
          sellTaxRate: w.sellTax,
          creatorAllocationShare: 0,
          burnAllocationShare: 0,
          dividendAllocationShare: 0,
          integratorAllocationShare: 0,
          minimumDividendHolding: BigInt(0),
        },
      ]);
    case "effectiveFeeRates": {
      const isBuy = (args as readonly unknown[])[1] === true;
      return ok(abi, functionName, [
        isBuy
          ? { ...w.rates, surchargeRate: w.surcharge }
          : { ...w.sellRates, surchargeRate: w.sellSurcharge },
        w.exactOutputRestricted,
      ]);
    }
    case "balanceOf":
      return ok(abi, functionName, w.balance);
    case "allowance":
      return target === TOKEN
        ? ok(abi, functionName, w.tokenAllowance)
        : ok(abi, functionName, [w.permit2Amount, w.permit2Expiration, w.permit2Nonce]);
    case "getSlot0":
      return ok(abi, functionName, [w.sqrtPrice, w.tick, w.protocolFee, w.lpFee]);
    case "getLiquidity":
      return ok(abi, functionName, w.liquidity);
    case "getTickLiquidity":
      return ok(abi, functionName, w.tickLiquidity);
    default:
      return { success: false, returnData: "0x" };
  }
}

export const CODE: Hex = "0x6080604052";
export const FAKE_REGISTRY: RegistryContract[] = [
  {
    name: "x",
    address: "0x1111111111111111111111111111111111111111",
    codeHash: keccak256(CODE),
    codeBytes: 5,
    use: "read",
  },
];

export interface Harness {
  reader: ChainReader;
  snapshots: number;
  codeReads: number;
  calls: { to: string; data: string }[];
  /** Every simulated transaction, in order. */
  simulations: SimulatedTransaction[];
  /** Every Quoter call, with its decoded arguments. */
  quoteCalls: { to: string; data: string; args: unknown }[];
  /** How many times a snapshot's pinned block was re-checked (`confirmCanonical`). */
  confirms: number;
  /** Every snapshot read, in order, by kind (to assert the canonical check comes last). */
  order: ("call" | "tryCall" | "simulate" | "code" | "confirm")[];
}

export interface HarnessOptions {
  endpointCount?: number;
  code?: Hex;
  rawCall?: (to: Addr, data: Hex) => Hex;
  /** The code at one address (default: `code`, or the shared fake code). */
  codeFor?: (address: Addr) => Hex | undefined;
  /** Unix seconds of the pinned block. */
  blockTimestamp?: number;
  /** The snapshot itself fails (no endpoint reachable, endpoints disagree, ...). */
  snapshotError?: ChainReadErrorKind;
  /** Answers a simulated transaction. Without it, any simulation is a test failure. */
  simulate?: (tx: SimulatedTransaction) => CallOutcome | Promise<CallOutcome>;
  /** The post-read canonical check fails like this (`reorged`, `unavailable`, ...). */
  confirmError?: ChainReadErrorKind;
}

export function harness(w: World, opts: HarnessOptions = {}): Harness {
  const h: Harness = {
    snapshots: 0,
    codeReads: 0,
    calls: [],
    quoteCalls: [],
    simulations: [],
    confirms: 0,
    order: [],
    reader: null as never,
  };
  const quoter = lc(REGISTRY.quoter.address);
  h.reader = {
    async snapshot(): Promise<ChainSnapshot> {
      h.snapshots += 1;
      if (opts.snapshotError) throw new ChainReadError(opts.snapshotError);
      return {
        block: {
          number: BigInt(70808004),
          hash: `0x${"ab".repeat(32)}`,
          timestamp: BigInt(opts.blockTimestamp ?? 1797351976),
        },
        endpointCount: opts.endpointCount ?? 2,
        async call(to, data) {
          h.order.push("call");
          h.calls.push({ to, data });
          if (opts.rawCall) return opts.rawCall(to as Addr, data);
          if (lc(to) === quoter) {
            // Only `poolManager()` is read through `call`; the quote itself uses `tryCall`.
            const { functionName } = decodeFunctionData({ abi: quoterAbi, data });
            expect(functionName).toBe("poolManager");
            return encodeFunctionResult({
              abi: quoterAbi,
              functionName: "poolManager",
              result: w.quoterPoolManager as Addr,
            });
          }
          expect(lc(to)).toBe(lc(REGISTRY.multicall3.address));
          const subs = decodeFunctionData({ abi: multicall3Abi, data }).args![0] as unknown as {
            target: Addr;
            callData: Hex;
          }[];
          return encodeFunctionResult({
            abi: multicall3Abi,
            functionName: "aggregate3",
            result: subs.map((s) => answer(w, lc(s.target), s.callData)),
          });
        },
        async tryCall(to, data): Promise<CallOutcome> {
          h.order.push("tryCall");
          expect(lc(to)).toBe(quoter);
          const decoded = decodeFunctionData({ abi: quoterAbi, data });
          expect(decoded.functionName).toBe("quoteExactInputSingle");
          h.quoteCalls.push({ to, data, args: decoded.args });
          if (w.quoterError) throw new ChainReadError(w.quoterError);
          if (w.quoterRevert) return { ok: false, revertData: w.quoterRevert };
          return {
            ok: true,
            data: encodeFunctionResult({
              abi: quoterAbi,
              functionName: "quoteExactInputSingle",
              result: [w.quoterOut, BigInt(150_000)],
            }),
          };
        },
        async simulateTransaction(tx): Promise<CallOutcome> {
          h.order.push("simulate");
          h.simulations.push(tx);
          if (!opts.simulate) throw new Error("unexpected simulation");
          return opts.simulate(tx);
        },
        async code(address) {
          h.order.push("code");
          h.codeReads += 1;
          return opts.codeFor?.(lc(address)) ?? opts.code ?? CODE;
        },
        async confirmCanonical() {
          h.order.push("confirm");
          h.confirms += 1;
          if (opts.confirmError) throw new ChainReadError(opts.confirmError);
        },
      };
    },
  };
  return h;
}
