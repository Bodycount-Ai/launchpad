import "server-only";

import { encodeAbiParameters, encodeFunctionData } from "viem";
import type { Hex } from "viem";
import type { TradePoolKey } from "@/lib/trade/types";
import { universalRouterAbi } from "./abi";
import { computePoolId } from "./pool";
import { REGISTRY, V5_POOL_FEE, V5_TICK_SPACING, ZERO_ADDRESS } from "./registry";

/**
 * Calldata for ONE shape of transaction: a Universal Router `execute` that buys a verified Clanker
 * v5 token with native ETH, exact input, through a single Uniswap v4 pool. Nothing here can sign,
 * send or approve anything; the output is bytes to be verified and SIMULATED (`eth_call`).
 *
 *   execute(commands = 0x10, inputs = [abi.encode(actions = 0x06 0c 0f, params)], deadline)
 *     V4_SWAP (0x10), with the allow-revert flag (0x80) NOT set
 *     SWAP_EXACT_IN_SINGLE (0x06): (poolKey, zeroForOne = true, amountIn, amountOutMinimum,
 *                                    minHopPriceX36 = 0, hookData = "")
 *     SETTLE_ALL (0x0c):           (currency = ETH, maxAmount = amountIn)  pays from msg.value
 *     TAKE_ALL (0x0f):             (currency = token, minAmount = amountOutMinimum)
 *   msg.value = amountIn
 *
 * TAKE_ALL pays `msgSender()`, so THERE IS NO RECIPIENT FIELD to get wrong: the tokens go to the
 * address that sends the transaction (checked on a simulation: the whole output reached the
 * sender, and the router kept no ETH or tokens). Permit2 is not involved (ETH needs no approval).
 * Sources: Universal Router 2.1.2 (UniversalRouter.sol, Dispatcher.sol) and v4-periphery
 * (V4Router.sol, IV4Router.sol), Sourcify-verified; a live simulation on two Base endpoints
 * reproduced the Quoter's output to the wei (docs/TRADE-SIMULATION.md).
 *
 * Two independent implementations of the byte layout live here and must agree:
 *   - `buildBuyTransaction` uses viem's ABI encoder.
 *   - `goldenBuyCalldata` writes the same bytes word by word, with no encoder.
 * `verifyBuyTransaction` requires the two to be byte-identical, and then decodes the bytes again
 * (`decodeBuyCalldata`) to check every field against the plan that was meant.
 */

export type Addr = `0x${string}`;

export const V4_SWAP_COMMAND = "0x10";
export const BUY_ACTIONS = "0x060c0f";
/** The same three actions for a sell; only their parameters differ (see `SellPlan`). */
export const SELL_ACTIONS = "0x060c0f";
/** execute(bytes,bytes[],uint256). The 2-argument overload and executeSigned are never used. */
export const EXECUTE_SELECTOR = "0x3593564c";

const UINT128_MAX = (BigInt(1) << BigInt(128)) - BigInt(1);
const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);
const ZERO = BigInt(0);

export interface BuyPlan {
  /** The router: always the pinned registry entry, never from a request or the Clanker API. */
  router: Addr;
  /** The pool: chain-derived by the resolver. */
  poolKey: TradePoolKey;
  /** The pool id the quote was made for (the chain's, as the resolver verified it). */
  poolId: Hex;
  /** The token being bought; must be currency1 of the pool. */
  token: Addr;
  /** Wei of ETH: the swap's exact input and the transaction's value. */
  amountIn: bigint;
  /** The swap's minimum output, enforced on-chain twice (swap step and TAKE_ALL). */
  minAmountOut: bigint;
  /** Unix seconds; the router reverts after it. */
  deadline: bigint;
}

/**
 * An exact-input SELL of the token for native ETH through the same pinned router and pool
 * (Phase 4.5b PR B). Same layout as a buy, with the direction and currencies reversed:
 *
 *   execute(commands = 0x10, inputs = [abi.encode(actions = 0x06 0c 0f, params)], deadline)
 *     SWAP_EXACT_IN_SINGLE (0x06): (poolKey, zeroForOne = false, amountIn, amountOutMinimum, 0, "")
 *     SETTLE_ALL (0x0c):           (currency = token, maxAmount = amountIn)  paid by the sender
 *                                  through Permit2 (`permit2.transferFrom`), never by msg.value
 *     TAKE_ALL (0x0f):             (currency = ETH, minAmount = amountOutMinimum)  to the sender
 *   msg.value = 0
 *
 * Built and simulated only; this app never asks for, signs or sends a Permit2 approval.
 */
export interface SellPlan {
  side: "sell";
  router: Addr;
  poolKey: TradePoolKey;
  poolId: Hex;
  /** The token being sold; must be currency1 of the pool. */
  token: Addr;
  /** Token units: the swap's exact input and SETTLE_ALL's maximum. */
  amountIn: bigint;
  /** Wei of ETH: the swap's minimum output, enforced on-chain twice (swap step and TAKE_ALL). */
  minAmountOut: bigint;
  /** Unix seconds; the router reverts after it. */
  deadline: bigint;
}

/** Either kind of plan. A plan with no `side` is a buy (the Phase 4.3 shape, unchanged). */
export type SwapPlan = BuyPlan | SellPlan;

const isSellPlan = (plan: SwapPlan): plan is SellPlan => "side" in plan && plan.side === "sell";

export interface BuiltTransaction {
  to: Addr;
  value: bigint;
  data: Hex;
}

// ---- the viem-based builder ---------------------------------------------------------------------

const keyComponents = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;

export function buildBuyTransaction(plan: BuyPlan): BuiltTransaction {
  assertPlanRanges(plan);
  const swap = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "poolKey", type: "tuple", components: keyComponents },
          { name: "zeroForOne", type: "bool" },
          { name: "amountIn", type: "uint128" },
          { name: "amountOutMinimum", type: "uint128" },
          { name: "minHopPriceX36", type: "uint256" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    [
      {
        poolKey: plan.poolKey,
        zeroForOne: true,
        amountIn: plan.amountIn,
        amountOutMinimum: plan.minAmountOut,
        minHopPriceX36: ZERO,
        hookData: "0x",
      },
    ],
  );
  const settle = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }],
    [ZERO_ADDRESS, plan.amountIn],
  );
  const take = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }],
    [plan.token, plan.minAmountOut],
  );
  const input = encodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes[]" }],
    [BUY_ACTIONS, [swap, settle, take]],
  );
  const data = encodeFunctionData({
    abi: universalRouterAbi,
    functionName: "execute",
    args: [V4_SWAP_COMMAND, [input], plan.deadline],
  });
  return { to: plan.router, value: plan.amountIn, data };
}

export function buildSellTransaction(plan: SellPlan): BuiltTransaction {
  assertPlanRanges(plan);
  const swap = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "poolKey", type: "tuple", components: keyComponents },
          { name: "zeroForOne", type: "bool" },
          { name: "amountIn", type: "uint128" },
          { name: "amountOutMinimum", type: "uint128" },
          { name: "minHopPriceX36", type: "uint256" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    [
      {
        poolKey: plan.poolKey,
        zeroForOne: false,
        amountIn: plan.amountIn,
        amountOutMinimum: plan.minAmountOut,
        minHopPriceX36: ZERO,
        hookData: "0x",
      },
    ],
  );
  const settle = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }],
    [plan.token, plan.amountIn],
  );
  const take = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }],
    [ZERO_ADDRESS, plan.minAmountOut],
  );
  const input = encodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes[]" }],
    [SELL_ACTIONS, [swap, settle, take]],
  );
  const data = encodeFunctionData({
    abi: universalRouterAbi,
    functionName: "execute",
    args: [V4_SWAP_COMMAND, [input], plan.deadline],
  });
  return { to: plan.router, value: ZERO, data };
}

/** Builds either kind of plan with viem's encoder. */
export function buildTransaction(plan: SwapPlan): BuiltTransaction {
  return isSellPlan(plan) ? buildSellTransaction(plan) : buildBuyTransaction(plan);
}

// ---- the encoder-free golden layout -------------------------------------------------------------

const hexWord = (n: bigint): string => n.toString(16).padStart(64, "0");
const addrWord = (a: string): string => a.slice(2).toLowerCase().padStart(64, "0");
const padRight = (h: string): string => h + "0".repeat((64 - (h.length % 64)) % 64);
/** `bytes` as ABI-encoded: a length word, then the data padded to a whole word. */
const bytesEncoding = (h: string): string => hexWord(BigInt(h.length / 2)) + padRight(h);
const sizeOf = (h: string): bigint => BigInt(h.length / 2);

/**
 * The exact calldata for a plan, written word by word from the layout documented above. No ABI
 * library is involved, so a bug in one implementation cannot hide in the other.
 */
export function goldenBuyCalldata(plan: BuyPlan): Hex {
  assertPlanRanges(plan);
  const k = plan.poolKey;
  const swapTuple =
    hexWord(BigInt(32)) + // offset of the tuple (it contains `bytes`, so it is dynamic)
    addrWord(k.currency0) +
    addrWord(k.currency1) +
    hexWord(BigInt(k.fee)) +
    hexWord(BigInt(k.tickSpacing)) +
    addrWord(k.hooks) +
    hexWord(BigInt(1)) + // zeroForOne
    hexWord(plan.amountIn) +
    hexWord(plan.minAmountOut) +
    hexWord(ZERO) + // minHopPriceX36
    hexWord(BigInt(10 * 32)) + // offset of hookData within the tuple: ten head words
    hexWord(ZERO); // hookData length
  const settle = addrWord(ZERO_ADDRESS) + hexWord(plan.amountIn);
  const take = addrWord(plan.token) + hexWord(plan.minAmountOut);
  const e0 = bytesEncoding(swapTuple);
  const e1 = bytesEncoding(settle);
  const e2 = bytesEncoding(take);
  const o0 = BigInt(3 * 32);
  const o1 = o0 + sizeOf(e0);
  const o2 = o1 + sizeOf(e1);
  const paramsArray = hexWord(BigInt(3)) + hexWord(o0) + hexWord(o1) + hexWord(o2) + e0 + e1 + e2;
  const actions = bytesEncoding(BUY_ACTIONS.slice(2));
  const input0 =
    hexWord(BigInt(64)) + hexWord(BigInt(64) + sizeOf(actions)) + actions + paramsArray;
  const commands = bytesEncoding(V4_SWAP_COMMAND.slice(2));
  const inputs = hexWord(BigInt(1)) + hexWord(BigInt(32)) + bytesEncoding(input0);
  const head =
    hexWord(BigInt(96)) + hexWord(BigInt(96) + sizeOf(commands)) + hexWord(plan.deadline);
  return `${EXECUTE_SELECTOR}${head}${commands}${inputs}` as Hex;
}

/**
 * The exact calldata for a SELL plan, word by word, with no ABI library. Kept as its own function
 * (not a flag on the buy layout) so the direction, the settle currency and the take currency are
 * each written out where a reader can check them against the layout at `SellPlan`.
 */
export function goldenSellCalldata(plan: SellPlan): Hex {
  assertPlanRanges(plan);
  const k = plan.poolKey;
  const swapTuple =
    hexWord(BigInt(32)) +
    addrWord(k.currency0) +
    addrWord(k.currency1) +
    hexWord(BigInt(k.fee)) +
    hexWord(BigInt(k.tickSpacing)) +
    addrWord(k.hooks) +
    hexWord(ZERO) + // zeroForOne = false: token (currency1) in, ETH (currency0) out
    hexWord(plan.amountIn) +
    hexWord(plan.minAmountOut) +
    hexWord(ZERO) + // minHopPriceX36
    hexWord(BigInt(10 * 32)) +
    hexWord(ZERO); // hookData length
  const settle = addrWord(plan.token) + hexWord(plan.amountIn);
  const take = addrWord(ZERO_ADDRESS) + hexWord(plan.minAmountOut);
  const e0 = bytesEncoding(swapTuple);
  const e1 = bytesEncoding(settle);
  const e2 = bytesEncoding(take);
  const o0 = BigInt(3 * 32);
  const o1 = o0 + sizeOf(e0);
  const o2 = o1 + sizeOf(e1);
  const paramsArray = hexWord(BigInt(3)) + hexWord(o0) + hexWord(o1) + hexWord(o2) + e0 + e1 + e2;
  const actions = bytesEncoding(SELL_ACTIONS.slice(2));
  const input0 =
    hexWord(BigInt(64)) + hexWord(BigInt(64) + sizeOf(actions)) + actions + paramsArray;
  const commands = bytesEncoding(V4_SWAP_COMMAND.slice(2));
  const inputs = hexWord(BigInt(1)) + hexWord(BigInt(32)) + bytesEncoding(input0);
  const head =
    hexWord(BigInt(96)) + hexWord(BigInt(96) + sizeOf(commands)) + hexWord(plan.deadline);
  return `${EXECUTE_SELECTOR}${head}${commands}${inputs}` as Hex;
}

// ---- decoding the bytes again --------------------------------------------------------------------

export interface DecodedBuy {
  selector: string;
  commands: string;
  actions: string;
  poolKey: { currency0: Addr; currency1: Addr; fee: number; tickSpacing: number; hooks: Addr };
  zeroForOne: boolean;
  swapAmountIn: bigint;
  swapAmountOutMinimum: bigint;
  minHopPriceX36: bigint;
  hookDataLength: bigint;
  settleCurrency: Addr;
  settleMaxAmount: bigint;
  takeCurrency: Addr;
  takeMinAmount: bigint;
  deadline: bigint;
}

/** Word indices (after the 4-byte selector) of the one layout this app produces. */
const W = {
  offCommands: 0,
  offInputs: 1,
  deadline: 2,
  commandsLen: 3,
  commandsData: 4,
  inputsLen: 5,
  offInput0: 6,
  input0Len: 7,
  offActions: 8,
  offParams: 9,
  actionsLen: 10,
  actionsData: 11,
  paramsLen: 12,
  p0: 13,
  p1: 14,
  p2: 15,
  swapLen: 16,
  swapOffset: 17,
  key0: 18,
  key1: 19,
  fee: 20,
  tickSpacing: 21,
  hooks: 22,
  zeroForOne: 23,
  amountIn: 24,
  amountOutMin: 25,
  minHop: 26,
  hookDataOff: 27,
  hookDataLen: 28,
  settleLen: 29,
  settleCurrency: 30,
  settleMax: 31,
  takeLen: 32,
  takeCurrency: 33,
  takeMin: 34,
} as const;
const TOTAL_WORDS = 35;
export const BUY_CALLDATA_BYTES = 4 + TOTAL_WORDS * 32;

/**
 * Reads the fields of calldata in exactly the layout above, or returns null for anything of another
 * length or shape (it never guesses at a different encoding). Use `verifyBuyTransaction` to
 * compare it against a plan.
 */
export function decodeBuyCalldata(data: string): DecodedBuy | null {
  if (!/^0x[0-9a-f]*$/.test(data) || data.length !== 2 + BUY_CALLDATA_BYTES * 2) return null;
  const body = data.slice(10);
  const w = (i: number) => body.slice(i * 64, i * 64 + 64);
  const n = (i: number) => BigInt(`0x${w(i)}`);
  const addr = (i: number): Addr | null =>
    /^0{24}/.test(w(i)) ? (`0x${w(i).slice(24)}` as Addr) : null;
  const key0 = addr(W.key0);
  const key1 = addr(W.key1);
  const hooks = addr(W.hooks);
  const settleCurrency = addr(W.settleCurrency);
  const takeCurrency = addr(W.takeCurrency);
  if (!key0 || !key1 || !hooks || !settleCurrency || !takeCurrency) return null;
  const fee = n(W.fee);
  const tickSpacing = n(W.tickSpacing);
  if (fee > BigInt(0xffffff) || tickSpacing > BigInt(0xffffff)) return null;
  return {
    selector: data.slice(0, 10),
    commands: `0x${w(W.commandsData).slice(0, 2)}${n(W.commandsLen) === BigInt(1) ? "" : "??"}`,
    actions: `0x${w(W.actionsData).slice(0, 6)}`,
    poolKey: {
      currency0: key0,
      currency1: key1,
      fee: Number(fee),
      tickSpacing: Number(tickSpacing),
      hooks,
    },
    zeroForOne: n(W.zeroForOne) === BigInt(1),
    swapAmountIn: n(W.amountIn),
    swapAmountOutMinimum: n(W.amountOutMin),
    minHopPriceX36: n(W.minHop),
    hookDataLength: n(W.hookDataLen),
    settleCurrency,
    settleMaxAmount: n(W.settleMax),
    takeCurrency,
    takeMinAmount: n(W.takeMin),
    deadline: n(W.deadline),
  };
}

/**
 * A sell uses exactly the same 35-word layout as a buy (same commands, actions and parameter
 * shapes), so it is read by the same strict decoder; `verifySellTransaction` then checks the
 * direction and the currencies.
 */
export function decodeSellCalldata(data: string): DecodedBuy | null {
  return decodeBuyCalldata(data);
}

// ---- verification --------------------------------------------------------------------------------

function assertPlanRanges(plan: SwapPlan): void {
  if (
    plan.amountIn <= ZERO ||
    plan.amountIn > UINT128_MAX ||
    plan.minAmountOut <= ZERO ||
    plan.minAmountOut > UINT128_MAX ||
    plan.deadline <= ZERO ||
    plan.deadline > UINT256_MAX
  ) {
    throw new RangeError("swap plan out of range");
  }
}

declare const VERIFIED: unique symbol;

/**
 * A transaction that has passed `verifyBuyTransaction` or `verifySellTransaction` against a plan,
 * together with the sender it would be simulated from. This is the ONLY thing the chain reader's
 * funded `eth_call` (the snapshot's simulation method) accepts: the type is branded, and
 * `isVerifiedSimulation` checks at run time that the object was minted by `sealSimulation` below
 * (a module-private registry, so a look-alike object, a cast or a spread copy is refused).
 * `sealSimulation` reads its inputs once into a frozen snapshot and refuses any target or plan router
 * other than the registry's pinned Universal Router and any sender that is the zero address, the
 * router, the hook or the token. A generic "run any call with any value" capability therefore does
 * not exist on the snapshot. See `sealSimulation` for what it does NOT enforce.
 */
export interface VerifiedSimulation {
  readonly from: Addr;
  readonly to: Addr;
  readonly value: bigint;
  readonly data: Hex;
  readonly [VERIFIED]: true;
}

const SEALED = new WeakSet<object>();

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX_DATA = /^0x([0-9a-fA-F]{2})*$/;
const HEX_WORD = /^0x[0-9a-fA-F]{64}$/;

const isAddress = (v: unknown): v is Addr => typeof v === "string" && HEX_ADDRESS.test(v);
const isBigint = (v: unknown): v is bigint => typeof v === "bigint";
const isInteger = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/**
 * Read every field of the inputs EXACTLY ONCE into primitives, check their types, and return frozen
 * plain copies. Nothing after this reads the caller's objects again, so a getter or a Proxy that
 * answers one value to the verifier and another to the sealing step cannot change what is sealed
 * (time-of-check/time-of-use). Any getter that throws, or any field of the wrong type, refuses.
 */
function snapshotInputs(
  from: unknown,
  tx: unknown,
  plan: unknown,
): { from: Addr; tx: Readonly<BuiltTransaction>; plan: Readonly<SwapPlan> } | null {
  try {
    if (typeof from !== "string" || !HEX_ADDRESS.test(from)) return null;
    if (typeof tx !== "object" || tx === null) return null;
    if (typeof plan !== "object" || plan === null) return null;
    const t = tx as Record<string, unknown>;
    const to = t.to;
    const value = t.value;
    const data = t.data;
    if (!isAddress(to) || !isBigint(value) || typeof data !== "string" || !HEX_DATA.test(data)) {
      return null;
    }
    const q = plan as Record<string, unknown>;
    // A buy plan has no `side` at all; a sell plan says "sell". Anything else is refused.
    const hasSide = "side" in q;
    const side = hasSide ? q.side : undefined;
    if (hasSide && side !== "sell") return null;
    const router = q.router;
    const poolKey = q.poolKey;
    const poolId = q.poolId;
    const token = q.token;
    const amountIn = q.amountIn;
    const minAmountOut = q.minAmountOut;
    const deadline = q.deadline;
    if (typeof poolKey !== "object" || poolKey === null) return null;
    const k = poolKey as Record<string, unknown>;
    const currency0 = k.currency0;
    const currency1 = k.currency1;
    const fee = k.fee;
    const tickSpacing = k.tickSpacing;
    const hooks = k.hooks;
    if (
      !isAddress(router) ||
      typeof poolId !== "string" ||
      !HEX_WORD.test(poolId) ||
      !isAddress(token) ||
      !isBigint(amountIn) ||
      !isBigint(minAmountOut) ||
      !isBigint(deadline) ||
      !isAddress(currency0) ||
      !isAddress(currency1) ||
      !isInteger(fee) ||
      !isInteger(tickSpacing) ||
      !isAddress(hooks)
    ) {
      return null;
    }
    const fields = {
      router,
      poolKey: Object.freeze({ currency0, currency1, fee, tickSpacing, hooks }),
      poolId: poolId as Hex,
      token,
      amountIn,
      minAmountOut,
      deadline,
    };
    return {
      from: from as Addr,
      tx: Object.freeze({ to, value, data: data as Hex }),
      plan: Object.freeze(side === "sell" ? { side: "sell" as const, ...fields } : fields),
    };
  } catch {
    return null;
  }
}

/**
 * Verify `tx` against `plan` and, only if there are no problems, seal it for simulation.
 *
 * What this capability enforces by itself: the target and the plan's router are the pinned router,
 * the transaction is the verified buy or sell for the plan (pinned hook, recomputed pool id,
 * golden calldata, value equals input for a buy and zero for a sell), and the sender is a
 * well-formed address that is not the zero address, the router, the hook or the token. What it does
 * NOT enforce, because only the engine (`swap.ts`, its sole permitted caller, enforced by a source
 * guard) knows them: the policy's 1 ETH maximum, the minimum input, the full `senderIsForbidden` list (every pinned contract), that the
 * plan came from a fresh quote on the same block, and the deadline policy. Those stay engine checks.
 */
export function sealSimulation(
  from: Addr,
  tx: BuiltTransaction,
  plan: SwapPlan,
): VerifiedSimulation | null {
  const snap = snapshotInputs(from, tx, plan);
  if (!snap) return null;
  // From here on only the frozen snapshot is used: the caller's objects are never read again.
  const frozen = snap.plan;
  const problems = isSellPlan(frozen)
    ? verifySellTransaction(snap.tx, frozen)
    : verifyBuyTransaction(snap.tx, frozen);
  if (problems.length > 0) return null;
  // The sender is an unauthenticated claim, but it can never be one of the contracts this
  // transaction touches, nor the zero address (the engine checks this too; the capability does not
  // rely on its caller).
  const sender = snap.from.toLowerCase();
  if (
    sender === ZERO_ADDRESS ||
    sender === REGISTRY.universalRouter.address.toLowerCase() ||
    sender === REGISTRY.hook.address.toLowerCase() ||
    sender === snap.plan.token.toLowerCase()
  ) {
    return null;
  }
  const sealed = Object.freeze({
    from: snap.from,
    to: snap.tx.to,
    value: snap.tx.value,
    data: snap.tx.data,
  }) as unknown as VerifiedSimulation;
  SEALED.add(sealed);
  return sealed;
}

export function isVerifiedSimulation(x: unknown): x is VerifiedSimulation {
  return typeof x === "object" && x !== null && SEALED.has(x);
}

/**
 * Everything that must be true of the transaction that is about to be simulated (and, in a later
 * phase, shown to a person). Returns the list of violations; an empty list means all hold.
 *
 *  - the target is the pinned router, and ETH value equals the swap's input
 *  - the plan itself is sound: the pool is (ETH, token) with the fixed Clanker v5 fee and spacing,
 *    its hook is the pinned registry hook and its recomputed id equals the quoted pool id,
 *    the swap buys the token (zeroForOne), amounts are positive and fit a uint128
 *  - the calldata is byte-identical to the independently written golden layout
 *  - decoding it again gives exactly the plan: one V4_SWAP command with the allow-revert flag
 *    clear; exactly the actions swap, settle-all, take-all; no hook data and no per-hop price floor;
 *    the swap, settle and take amounts and currencies are the planned ones; the minimum output is
 *    the same in the swap and in TAKE_ALL; the deadline is the planned one
 */
export function verifyBuyTransaction(tx: BuiltTransaction, plan: BuyPlan): string[] {
  const problems: string[] = [];
  const k = plan.poolKey;
  if (tx.to.toLowerCase() !== plan.router.toLowerCase()) problems.push("target is not the router");
  // Both the plan's router and the target must be the pinned registry router. The plan is built by
  // the caller, so comparing the target with `plan.router` alone would let a caller choose the
  // target by choosing the plan.
  const pinnedRouter = REGISTRY.universalRouter.address.toLowerCase();
  if (plan.router.toLowerCase() !== pinnedRouter) {
    problems.push("plan router is not the pinned registry router");
  }
  if (tx.to.toLowerCase() !== pinnedRouter) {
    problems.push("target is not the pinned registry router");
  }
  if (tx.value !== plan.amountIn) problems.push("value is not the swap's input");
  if (k.currency0.toLowerCase() !== ZERO_ADDRESS) problems.push("pool input is not native ETH");
  if (k.currency1.toLowerCase() !== plan.token.toLowerCase()) {
    problems.push("pool output is not the token");
  }
  // The hook is the pinned registry hook, and the key hashes to exactly the pool that was quoted:
  // a key from anywhere else (another hook, another pair) cannot pass, whatever the caller built.
  if (k.hooks.toLowerCase() !== REGISTRY.hook.address.toLowerCase()) {
    problems.push("pool hook is not the pinned registry hook");
  }
  if (computePoolId(k).toLowerCase() !== plan.poolId.toLowerCase()) {
    problems.push("pool id differs from the quoted pool id");
  }
  if (k.fee !== V5_POOL_FEE || k.tickSpacing !== V5_TICK_SPACING) {
    problems.push("pool fee or tick spacing is not the Clanker v5 pair type");
  }
  if (plan.minAmountOut > plan.amountIn * BigInt(10 ** 18) * BigInt(10 ** 18)) {
    // a sanity ceiling only: output per wei of input above 1e36 is not a real price
    problems.push("minimum output is implausible");
  }
  let golden: Hex | null = null;
  try {
    golden = goldenBuyCalldata(plan);
  } catch {
    problems.push("plan out of range");
  }
  if (golden !== null && tx.data.toLowerCase() !== golden.toLowerCase()) {
    problems.push("calldata differs from the independently written layout");
  }
  const d = decodeBuyCalldata(tx.data);
  if (d === null) {
    problems.push("calldata is not in the expected layout");
    return problems;
  }
  if (d.selector !== EXECUTE_SELECTOR)
    problems.push("selector is not execute(bytes,bytes[],uint256)");
  if (d.commands !== V4_SWAP_COMMAND) problems.push("command is not exactly V4_SWAP");
  if (d.actions !== BUY_ACTIONS) problems.push("actions are not swap, settle-all, take-all");
  if (
    d.poolKey.currency0.toLowerCase() !== k.currency0.toLowerCase() ||
    d.poolKey.currency1.toLowerCase() !== k.currency1.toLowerCase() ||
    d.poolKey.fee !== k.fee ||
    d.poolKey.tickSpacing !== k.tickSpacing ||
    d.poolKey.hooks.toLowerCase() !== k.hooks.toLowerCase()
  ) {
    problems.push("pool key differs from the verified pool");
  }
  if (!d.zeroForOne) problems.push("swap does not buy the token");
  if (d.swapAmountIn !== plan.amountIn) problems.push("swap input differs");
  if (d.swapAmountOutMinimum !== plan.minAmountOut) problems.push("swap minimum output differs");
  if (d.minHopPriceX36 !== ZERO) problems.push("a per-hop price floor is set");
  if (d.hookDataLength !== ZERO) problems.push("hook data is not empty");
  if (d.settleCurrency.toLowerCase() !== ZERO_ADDRESS) problems.push("settle currency is not ETH");
  if (d.settleMaxAmount !== plan.amountIn) problems.push("settle maximum differs from the input");
  if (d.takeCurrency.toLowerCase() !== plan.token.toLowerCase()) {
    problems.push("take currency is not the token");
  }
  if (d.takeMinAmount !== plan.minAmountOut) problems.push("take minimum differs from the swap's");
  if (d.deadline !== plan.deadline) problems.push("deadline differs");
  return problems;
}

/**
 * Everything that must be true of a SELL transaction before it is simulated. The same pool and
 * router rules as a buy, with the direction reversed:
 *
 *  - the target is the pinned router, and the transaction carries NO ETH (value 0)
 *  - the pool is (ETH, token) with the Clanker v5 fee and spacing, the pinned hook, and a
 *    recomputed id equal to the quoted one
 *  - the calldata is byte-identical to the independently written golden sell layout
 *  - decoding it again gives exactly the plan: one V4_SWAP, actions swap, settle-all, take-all; the
 *    swap SELLS the token (zeroForOne false); SETTLE_ALL pays the token, at most `amountIn`;
 *    TAKE_ALL takes ETH, at least the same minimum as the swap; no hook data, no per-hop floor;
 *    the planned deadline
 */
export function verifySellTransaction(tx: BuiltTransaction, plan: SellPlan): string[] {
  const problems: string[] = [];
  const k = plan.poolKey;
  const pinnedRouter = REGISTRY.universalRouter.address.toLowerCase();
  if (plan.side !== "sell") problems.push("plan is not a sell");
  if (plan.router.toLowerCase() !== pinnedRouter) {
    problems.push("plan router is not the pinned registry router");
  }
  if (tx.to.toLowerCase() !== pinnedRouter) {
    problems.push("target is not the pinned registry router");
  }
  if (tx.value !== ZERO) problems.push("a sell carries ETH value");
  if (k.currency0.toLowerCase() !== ZERO_ADDRESS) problems.push("pool output is not native ETH");
  if (k.currency1.toLowerCase() !== plan.token.toLowerCase()) {
    problems.push("pool input is not the token");
  }
  if (k.hooks.toLowerCase() !== REGISTRY.hook.address.toLowerCase()) {
    problems.push("pool hook is not the pinned registry hook");
  }
  if (computePoolId(k).toLowerCase() !== plan.poolId.toLowerCase()) {
    problems.push("pool id differs from the quoted pool id");
  }
  if (k.fee !== V5_POOL_FEE || k.tickSpacing !== V5_TICK_SPACING) {
    problems.push("pool fee or tick spacing is not the Clanker v5 pair type");
  }
  if (plan.minAmountOut > plan.amountIn * BigInt(10 ** 18) * BigInt(10 ** 18)) {
    problems.push("minimum output is implausible");
  }
  let golden: Hex | null = null;
  try {
    golden = goldenSellCalldata(plan);
  } catch {
    problems.push("plan out of range");
  }
  if (golden !== null && tx.data.toLowerCase() !== golden.toLowerCase()) {
    problems.push("calldata differs from the independently written layout");
  }
  const d = decodeSellCalldata(tx.data);
  if (d === null) {
    problems.push("calldata is not in the expected layout");
    return problems;
  }
  if (d.selector !== EXECUTE_SELECTOR) {
    problems.push("selector is not execute(bytes,bytes[],uint256)");
  }
  if (d.commands !== V4_SWAP_COMMAND) problems.push("command is not exactly V4_SWAP");
  if (d.actions !== SELL_ACTIONS) problems.push("actions are not swap, settle-all, take-all");
  if (
    d.poolKey.currency0.toLowerCase() !== k.currency0.toLowerCase() ||
    d.poolKey.currency1.toLowerCase() !== k.currency1.toLowerCase() ||
    d.poolKey.fee !== k.fee ||
    d.poolKey.tickSpacing !== k.tickSpacing ||
    d.poolKey.hooks.toLowerCase() !== k.hooks.toLowerCase()
  ) {
    problems.push("pool key differs from the verified pool");
  }
  if (d.zeroForOne) problems.push("swap does not sell the token");
  if (d.swapAmountIn !== plan.amountIn) problems.push("swap input differs");
  if (d.swapAmountOutMinimum !== plan.minAmountOut) problems.push("swap minimum output differs");
  if (d.minHopPriceX36 !== ZERO) problems.push("a per-hop price floor is set");
  if (d.hookDataLength !== ZERO) problems.push("hook data is not empty");
  if (d.settleCurrency.toLowerCase() !== plan.token.toLowerCase()) {
    problems.push("settle currency is not the token");
  }
  if (d.settleMaxAmount !== plan.amountIn) problems.push("settle maximum differs from the input");
  if (d.takeCurrency.toLowerCase() !== ZERO_ADDRESS) problems.push("take currency is not ETH");
  if (d.takeMinAmount !== plan.minAmountOut) problems.push("take minimum differs from the swap's");
  if (d.deadline !== plan.deadline) problems.push("deadline differs");
  return problems;
}
