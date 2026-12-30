import "server-only";

import { decodeFunctionResult, encodeFunctionData, keccak256 } from "viem";
import type { Abi, Hex } from "viem";
import type {
  TradeBlock,
  TradeSupport,
  TradeSupported,
  TradeUnsupportedReason,
  TradeUnverifiableReason,
} from "@/lib/trade/types";
import {
  decodeBatch,
  encodeBatch,
  erc20Abi,
  factoryAbi,
  hookAbi,
  stateViewAbi,
  taxTokenAbi,
} from "./abi";
import type { BatchResult } from "./abi";
import { buildPoolKey, computePoolId } from "./pool";
import { sqrtPriceAtTick } from "./quote-math";
import { ChainReadError } from "./reader";
import type { ChainReader, ChainSnapshot } from "./reader";
import {
  REGISTRY,
  REGISTRY_ENTRIES,
  type RegistryContract,
  V5_CONFIG_RATE_SCALE,
  V5_HOOK_RATE_SCALE,
  V5_TICK_SPACING,
  ZERO_ADDRESS,
} from "./registry";

/**
 * Decides whether one token is inside the approved trade scope: a Clanker v5 launch token whose
 * pool is paired with native ETH, verified from the chain alone.
 *
 * Input: a token address. That is all. No Clanker API field, pool id, hook address or pair is
 * accepted from the caller, so none can be wrong or hostile. Everything else is derived from the
 * pinned registry (registry.ts) and read at one block from several agreeing endpoints.
 *
 * Order of evidence (each step must hold or the verdict is not `supported`):
 *   1. The chain is Base and the endpoints agree on one block hash (reader). After the last read,
 *      that block must still be the canonical one at its height on every endpoint (`resolve`).
 *   2. Every registry contract still has exactly its pinned runtime code (hash and length).
 *   3. The factory, hook, pool manager, fee escrow and rate scale are wired to each other and to
 *      the registry (no address read from the chain is trusted unless it equals a registry one).
 *   4. `factory.isLaunchToken(token)`; otherwise the token is `unsupported`.
 *   5. The factory's pool id for the token is non-zero, and the hook's pool config for that id
 *      names this token and a quote token.
 *   6. The PoolKey is rebuilt HERE from (token, quote token, registry hook) and hashed; the result
 *      must equal the factory's pool id. This is the independent pool-id recomputation.
 *   7. The quote token is native ETH, the token has 18 decimals, it has no dividend tracker (a
 *      per-token contract called on every transfer and swap, not covered by the registry), and the
 *      pool is initialised with liquidity (StateView).
 *
 * A contradiction between on-chain answers is `unverifiable`, never `unsupported`: we do not know
 * which side is right, so we do not pretend to.
 */

class Unverifiable extends Error {
  constructor(readonly reason: TradeUnverifiableReason) {
    super(reason);
  }
}
class Unsupported extends Error {
  constructor(readonly reason: TradeUnsupportedReason) {
    super(reason);
  }
}

const inconsistent = () => new Unverifiable("inconsistent_onchain_data");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const MIN_ENDPOINTS = 2;
const DEFAULT_REGISTRY_TTL_MS = 60 * 60_000;

function decodeCall(abi: Abi, functionName: string, result: BatchResult | undefined): unknown {
  if (!result || !result.success) throw inconsistent();
  try {
    return decodeFunctionResult({ abi, functionName, data: result.returnData });
  } catch {
    throw inconsistent();
  }
}

function encode(abi: Abi, functionName: string, args?: readonly unknown[]): Hex {
  return encodeFunctionData({ abi, functionName, args });
}

/**
 * The raw pool state a supported verdict was built from, for the quote engine only. It never
 * leaves the server and is never part of the public verdict type. All values are from the same
 * pinned block as the verdict.
 */
export interface PoolDetail {
  sqrtPriceX96: bigint;
  /**
   * The liquidity a BUY trades against first. Normally the pool's active liquidity; for a pool that
   * has never been traded (`atFirstRangeEdge`), the liquidity of the range just below the price.
   */
  liquidity: bigint;
  /**
   * True when the price sits exactly on the upper edge of the first range with nothing active
   * (a token no one has traded yet). Only a buy can trade from here; a sell has no liquidity.
   */
  atFirstRangeEdge: boolean;
  tick: number;
  protocolFee: number;
  lpFee: number;
  /** The hook's stored buy tax, on its config scale (1e8 = 100%). */
  buyTaxRate: number;
  /** The hook's stored sell tax, on its config scale (1e8 = 100%). */
  sellTaxRate: number;
  /** The hook's effective BUY rates at this block, on its 1e24 scale. */
  rates: {
    quoteRate: bigint;
    burnRate: bigint;
    protocolRate: bigint;
    creatorRate: bigint;
    dividendRate: bigint;
    integratorRate: bigint;
    surchargeRate: bigint;
  };
  /**
   * The hook's effective SELL rates at this block (1e24 scale), present only when the caller asked
   * for them (`sellRates: true`). Same shape as `rates`.
   */
  sellRates?: PoolDetail["rates"];
}

export interface ResolveOnSnapshotOptions {
  /** Re-verify every registry contract's code now, ignoring the hourly cache. */
  freshCode?: boolean;
  /**
   * Also read `effectiveFeeRates(poolId, false)` (the sell side) in the same batch, for the sell
   * preview. The buy path never sets it, so its batch and its verdict are unchanged.
   */
  sellRates?: boolean;
}

export interface TradeResolverDeps {
  reader: ChainReader;
  now?: () => number;
  registryTtlMs?: number;
  /**
   * How many independent endpoints must agree. Two unless set; only fork mode (fork.ts) sets 1,
   * because its one endpoint is the local fork. Never below 1.
   */
  minEndpoints?: number;
  /** Tests only: the contracts whose code is checked. Production always uses the pinned registry. */
  registryEntries?: readonly RegistryContract[];
}

export function createTradeResolver({
  reader,
  now = Date.now,
  registryTtlMs = DEFAULT_REGISTRY_TTL_MS,
  minEndpoints = MIN_ENDPOINTS,
  registryEntries = REGISTRY_ENTRIES,
}: TradeResolverDeps) {
  const requiredEndpoints = Math.max(1, minEndpoints);
  let registryVerifiedAt = Number.NEGATIVE_INFINITY;

  /** Every pinned contract must still have exactly the code we reviewed. Cached on success only. */
  async function verifyRegistryCode(snap: ChainSnapshot, fresh: boolean): Promise<void> {
    if (!fresh && now() - registryVerifiedAt < registryTtlMs) return;
    // A fresh (per-quote) check covers only the contracts a quote actually reads (`use: "read"`,
    // which includes the Quoter) and is never cached; the hourly check covers every pinned entry.
    const entries = fresh ? registryEntries.filter((c) => c.use === "read") : registryEntries;
    const codes = await Promise.all(entries.map((c) => snap.code(c.address)));
    entries.forEach((c, i) => {
      const code = codes[i];
      if (
        code === undefined ||
        (code.length - 2) / 2 !== c.codeBytes ||
        keccak256(code) !== c.codeHash
      ) {
        throw new Unverifiable("registry_mismatch");
      }
    });
    if (!fresh) registryVerifiedAt = now();
  }

  async function verify(
    token: `0x${string}`,
    snap: ChainSnapshot,
    block: TradeBlock,
    fresh: boolean,
    withSellRates: boolean,
  ): Promise<{ verdict: TradeSupported; detail: PoolDetail }> {
    if (snap.endpointCount < requiredEndpoints) throw new Unverifiable("insufficient_endpoints");
    await verifyRegistryCode(snap, fresh);

    const batch = async (calls: { target: `0x${string}`; callData: Hex }[]) => {
      const raw = await snap.call(REGISTRY.multicall3.address, encodeBatch(calls));
      let results: BatchResult[];
      try {
        results = decodeBatch(raw);
      } catch {
        throw inconsistent();
      }
      if (results.length !== calls.length) throw inconsistent();
      return results;
    };

    // ---- phase 1: wiring, launch-token status, pool id, decimals --------------------------------
    const F = REGISTRY.factory.address;
    const H = REGISTRY.hook.address;
    const p1 = await batch([
      { target: F, callData: encode(factoryAbi, "hook") },
      { target: F, callData: encode(factoryAbi, "poolManager") },
      { target: F, callData: encode(factoryAbi, "tickSpacing") },
      { target: H, callData: encode(hookAbi, "factory") },
      { target: H, callData: encode(hookAbi, "poolManager") },
      { target: H, callData: encode(hookAbi, "feeEscrow") },
      { target: H, callData: encode(hookAbi, "wired") },
      { target: H, callData: encode(hookAbi, "RATE_SCALE") },
      { target: F, callData: encode(factoryAbi, "isLaunchToken", [token]) },
      { target: F, callData: encode(factoryAbi, "creatorRights", [token]) },
      { target: token, callData: encode(erc20Abi, "decimals") },
      { target: token, callData: encode(taxTokenAbi, "dividend") },
      { target: token, callData: encode(taxTokenAbi, "dividendsEnabled") },
    ]);

    // Wiring: anything the chain says that differs from the registry is a registry problem.
    const wiring = [
      same(decodeCall(factoryAbi, "hook", p1[0]) as string, REGISTRY.hook.address),
      same(decodeCall(factoryAbi, "poolManager", p1[1]) as string, REGISTRY.poolManager.address),
      Number(decodeCall(factoryAbi, "tickSpacing", p1[2])) === V5_TICK_SPACING,
      same(decodeCall(hookAbi, "factory", p1[3]) as string, REGISTRY.factory.address),
      same(decodeCall(hookAbi, "poolManager", p1[4]) as string, REGISTRY.poolManager.address),
      same(decodeCall(hookAbi, "feeEscrow", p1[5]) as string, REGISTRY.feeEscrow.address),
      decodeCall(hookAbi, "wired", p1[6]) === true,
      decodeCall(hookAbi, "RATE_SCALE", p1[7]) === V5_HOOK_RATE_SCALE,
    ];
    if (wiring.some((ok) => !ok)) throw new Unverifiable("registry_mismatch");

    if (decodeCall(factoryAbi, "isLaunchToken", p1[8]) !== true) {
      throw new Unsupported("not_registry_launch_token");
    }
    const rights = decodeCall(factoryAbi, "creatorRights", p1[9]) as { poolId: `0x${string}` };
    const poolId = rights.poolId;
    if (/^0x0*$/.test(poolId)) throw inconsistent();
    const decimals = Number(decodeCall(erc20Abi, "decimals", p1[10]));
    const tokenDividend = decodeCall(taxTokenAbi, "dividend", p1[11]) as string;
    const dividendsEnabled = decodeCall(taxTokenAbi, "dividendsEnabled", p1[12]) as boolean;

    // ---- phase 2: the hook's record of the pool, and the pool's live state ----------------------
    const S = REGISTRY.stateView.address;
    const p2 = await batch([
      { target: H, callData: encode(hookAbi, "poolConfig", [poolId]) },
      { target: H, callData: encode(hookAbi, "effectiveFeeRates", [poolId, true]) },
      { target: S, callData: encode(stateViewAbi, "getSlot0", [poolId]) },
      { target: S, callData: encode(stateViewAbi, "getLiquidity", [poolId]) },
      ...(withSellRates
        ? [{ target: H, callData: encode(hookAbi, "effectiveFeeRates", [poolId, false]) }]
        : []),
    ]);
    const cfg = decodeCall(hookAbi, "poolConfig", p2[0]) as readonly [
      boolean,
      boolean,
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
      unknown,
      unknown,
      number,
      boolean,
      `0x${string}`,
      `0x${string}`,
      { buyTaxRate: number; sellTaxRate: number },
    ];
    const [initialized, tokenIsCurrency0, cfgToken, quoteToken] = cfg;
    const tax = cfg[12];
    if (!initialized || !same(cfgToken, token)) throw inconsistent();

    // The independent recomputation: rebuild the key from (token, quote, registry hook) and hash.
    const key = buildPoolKey({ tokenA: token, tokenB: quoteToken, hooks: REGISTRY.hook.address });
    if (computePoolId(key) !== poolId.toLowerCase()) throw inconsistent();
    if (tokenIsCurrency0 !== same(key.currency0, token)) throw inconsistent();

    if (!same(quoteToken, ZERO_ADDRESS)) throw new Unsupported("not_eth_pair");
    if (decimals !== 18) throw new Unsupported("unsupported_decimals");

    // Dividend trackers: a token that has one calls it on EVERY transfer (and the hook calls it on
    // every swap). It is a separate per-token contract outside the pinned registry, so a token that
    // uses one is not treated as tradeable. Checked on both sides (the token's own record, which is
    // what its transfers use, and the hook's pool record) and on `dividendsEnabled`, because an
    // enabled token with no tracker set yet reverts every transfer.
    const hookDividend = cfg[11];
    if (
      dividendsEnabled ||
      !same(tokenDividend, ZERO_ADDRESS) ||
      !same(hookDividend, ZERO_ADDRESS)
    ) {
      throw new Unsupported("dividend_tracker");
    }

    const slot0 = decodeCall(stateViewAbi, "getSlot0", p2[2]) as readonly [
      bigint,
      number,
      number,
      number,
    ];
    const liquidity = decodeCall(stateViewAbi, "getLiquidity", p2[3]) as bigint;
    if (slot0[0] === BigInt(0)) throw new Unsupported("pool_not_initialized");

    // A pool that has never been traded: Clanker starts the price exactly on the upper edge of its
    // first position (ETH is currency0, the token currency1, so all the token liquidity sits below
    // the price). Nothing is active at that edge, so StateView reads 0, but the first buy moves the
    // price down across the edge at no cost and trades against that position from its first wei.
    // That is accepted only when the chain shows exactly this: the price is the edge tick's own
    // price, the tick is on the pool's spacing, and crossing it downwards adds liquidity. The buy is
    // then estimated against that liquidity, and the Quoter must still reproduce the estimate.
    let activeLiquidity = liquidity;
    let atFirstRangeEdge = false;
    if (liquidity === BigInt(0)) {
      const tick = slot0[1];
      let onEdge = false;
      try {
        onEdge = tick % key.tickSpacing === 0 && sqrtPriceAtTick(tick) === slot0[0];
      } catch {
        onEdge = false;
      }
      if (!onEdge) throw new Unsupported("no_liquidity");
      const [edge] = await batch([
        { target: S, callData: encode(stateViewAbi, "getTickLiquidity", [poolId, tick]) },
      ]);
      const [gross, net] = decodeCall(stateViewAbi, "getTickLiquidity", edge) as readonly [
        bigint,
        bigint,
      ];
      // Crossing downwards subtracts liquidityNet, so the range below adds liquidity when it is < 0.
      if (gross === BigInt(0) || net >= BigInt(0) || -net > gross) {
        throw new Unsupported("no_liquidity");
      }
      activeLiquidity = -net;
      atFirstRangeEdge = true;
    }

    if (
      !Number.isInteger(tax.buyTaxRate) ||
      !Number.isInteger(tax.sellTaxRate) ||
      tax.buyTaxRate < 0 ||
      tax.sellTaxRate < 0 ||
      tax.buyTaxRate > V5_CONFIG_RATE_SCALE ||
      tax.sellTaxRate > V5_CONFIG_RATE_SCALE
    ) {
      throw inconsistent();
    }
    const eff = decodeCall(hookAbi, "effectiveFeeRates", p2[1]) as readonly [
      PoolDetail["rates"],
      boolean,
    ];
    const sellEff = withSellRates
      ? (decodeCall(hookAbi, "effectiveFeeRates", p2[4]) as readonly [PoolDetail["rates"], boolean])
      : null;

    const verdict: TradeSupported = {
      status: "supported",
      token,
      chainId: 8453,
      pair: "ETH",
      poolKey: key,
      poolId,
      factory: REGISTRY.factory.address.toLowerCase() as `0x${string}`,
      hook: REGISTRY.hook.address.toLowerCase() as `0x${string}`,
      poolManager: REGISTRY.poolManager.address.toLowerCase() as `0x${string}`,
      block,
      tax: { buyRate: tax.buyTaxRate, sellRate: tax.sellTaxRate, rateScale: 100_000_000 },
      effectiveBuy: {
        quoteRate: eff[0].quoteRate.toString(),
        burnRate: eff[0].burnRate.toString(),
        surchargeRate: eff[0].surchargeRate.toString(),
        exactOutputRestricted: eff[1],
      },
      checks: [
        "chain_id_8453",
        "endpoints_agree_on_block",
        "registry_code_hashes",
        "factory_hook_wiring",
        "launch_token_of_registry_factory",
        "pool_id_recomputed",
        "hook_pool_config_matches",
        "paired_with_native_eth",
        "decimals_18",
        "no_dividend_tracker",
        "pool_initialized_with_liquidity",
      ],
    };
    const detail: PoolDetail = {
      sqrtPriceX96: slot0[0],
      tick: slot0[1],
      protocolFee: slot0[2],
      lpFee: slot0[3],
      liquidity: activeLiquidity,
      atFirstRangeEdge,
      buyTaxRate: tax.buyTaxRate,
      sellTaxRate: tax.sellTaxRate,
      rates: {
        quoteRate: eff[0].quoteRate,
        burnRate: eff[0].burnRate,
        protocolRate: eff[0].protocolRate,
        creatorRate: eff[0].creatorRate,
        dividendRate: eff[0].dividendRate,
        integratorRate: eff[0].integratorRate,
        surchargeRate: eff[0].surchargeRate,
      },
    };
    if (sellEff) {
      const r = sellEff[0];
      detail.sellRates = {
        quoteRate: r.quoteRate,
        burnRate: r.burnRate,
        protocolRate: r.protocolRate,
        creatorRate: r.creatorRate,
        dividendRate: r.dividendRate,
        integratorRate: r.integratorRate,
        surchargeRate: r.surchargeRate,
      };
    }
    return { verdict, detail };
  }

  /**
   * The verdict for one token on a snapshot the caller already holds, plus the raw pool state when
   * the verdict is `supported`. Never throws for chain or data problems: they become verdicts.
   */
  async function resolveOnSnapshot(
    token: `0x${string}`,
    snap: ChainSnapshot,
    options: ResolveOnSnapshotOptions = {},
  ): Promise<{ verdict: TradeSupport; detail?: PoolDetail }> {
    const addr = token.toLowerCase() as `0x${string}`;
    const block: TradeBlock = {
      number: Number(snap.block.number),
      hash: snap.block.hash,
      timestamp: Number(snap.block.timestamp),
    };
    try {
      return await verify(
        addr,
        snap,
        block,
        options.freshCode === true,
        options.sellRates === true,
      );
    } catch (error) {
      if (error instanceof Unsupported) {
        return { verdict: { status: "unsupported", token: addr, reason: error.reason, block } };
      }
      return { verdict: { status: "unverifiable", token: addr, reason: reasonFor(error) } };
    }
  }

  /**
   * The verdict for one token, on a fresh snapshot. A `supported` or `unsupported` verdict (both
   * statements about the pinned block, and both cached by the caller) is only returned once the
   * pinned block is confirmed still canonical on every endpoint, after the last read.
   */
  async function resolve(token: `0x${string}`): Promise<TradeSupport> {
    const addr = token.toLowerCase() as `0x${string}`;
    let snap: ChainSnapshot;
    try {
      snap = await reader.snapshot();
    } catch (error) {
      return { status: "unverifiable", token: addr, reason: reasonFor(error) };
    }
    const { verdict } = await resolveOnSnapshot(addr, snap);
    if (verdict.status === "unverifiable") return verdict;
    try {
      await snap.confirmCanonical();
    } catch (error) {
      return { status: "unverifiable", token: addr, reason: reasonFor(error) };
    }
    return verdict;
  }

  return { resolve, resolveOnSnapshot };
}

export function reasonFor(error: unknown): TradeUnverifiableReason {
  if (error instanceof Unverifiable) return error.reason;
  if (error instanceof ChainReadError) {
    if (error.kind === "disagreement") return "rpc_disagreement";
    if (error.kind === "chain_mismatch") return "chain_mismatch";
    if (error.kind === "reorged") return "block_reorged";
    return "rpc_unavailable";
  }
  // Anything unexpected is not a verdict about the token: fail closed.
  return "inconsistent_onchain_data";
}
