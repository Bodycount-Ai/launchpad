import "server-only";

import { decodeFunctionResult, encodeFunctionData, keccak256 } from "viem";
import type { Hex } from "viem";
import type {
  TradeBlock,
  TradePoolKey,
  TradeQuoted,
  TradeSellApproval,
  TradeSellMissing,
  TradeSellPreview,
  TradeSellPreviewed,
  TradeSellQuoted,
  TradeSellReadiness,
  TradeSwapSimulation,
  TradeUnverifiableReason,
} from "@/lib/trade/types";
import { decodeBatch, encodeBatch, erc20ReadAbi, permit2ReadAbi } from "./abi";
import type { BatchResult } from "./abi";
import type { QuotePolicy } from "./config";
import {
  MIN_AMOUNT_IN_WEI,
  PERMIT2_APPROVAL_SECONDS,
  SEND_DEADLINE_SECONDS,
  SEND_SLIPPAGE_MAX_BPS,
} from "./config";
import { minReceived as minReceivedFor } from "./quote-math";
import { QUOTE_TTL_SECONDS, createQuoteEngine } from "./quote";
import { ChainReadError } from "./reader";
import type { CallOutcome, ChainReader, ChainSnapshot } from "./reader";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import type { RegistryContract } from "./registry";
import { reasonFor } from "./resolve";
import { buildTransaction, decodeBuyCalldata, sealSimulation } from "./swap-encode";
import type { DecodedBuy, SwapPlan } from "./swap-encode";

/**
 * Builds the calldata for an exact-input ETH buy through the pinned Universal Router, verifies it
 * independently, and SIMULATES it (`eth_call`) at the same pinned block as the quote it came from.
 * It never signs, never sends, never approves and never touches Permit2.
 *
 * Everything that becomes part of the transaction comes from the chain or from this repository:
 *   - the target is `REGISTRY.universalRouter` (code re-checked on this very block)
 *   - the pool is the key the resolver recomputed from the chain for this token
 *   - the amount, minimum and deadline are derived here from the validated request and the quote
 * No address from the Clanker API, a URL, a wallet or a pool id of any kind is used.
 *
 * Steps, on ONE snapshot (so quote, simulation and code checks all describe the same block):
 *   1. quote (every Phase 4.2 check, policy and fail-closed rule applies unchanged)
 *   2. plan: minimum output recomputed from the quote and compared; deadline bounded
 *   3. build with viem, require byte equality with the independent word-by-word layout, decode
 *      the bytes again and compare every field with the plan (swap-encode.ts)
 *   4. SIMULATE the exact transaction from the sender: it must succeed and return nothing
 *   5. SIMULATE a control (same bytes, an unreachable minimum): it must revert with
 *      V4TooLittleReceived(min, actual), and `actual` must equal the quote to the wei. This proves
 *      the simulation really executed the swap (a node that answers "ok" to everything fails here)
 *      and measures the output independently of the Quoter
 *   6. after the last read, the pinned block must still be the canonical block at its height on
 *      every endpoint (`confirmCanonical`), or nothing is returned but `unverifiable`
 *   7. the quote must still be inside its validity window (checked last, so it covers step 6)
 *
 * `purpose: "send"` (Phase 4.5b PR A, owner decision D2) is the same pipeline with the tighter rules
 * for a transaction a wallet will send: slippage at most 3%, and a deadline 60 seconds after the
 * simulated block's timestamp (it must still be in the future by this server's clock). This module
 * still signs and sends nothing; the result is only handed to the browser in fork mode (fork.ts).
 */

export const DEADLINE_SECONDS = 120;
/**
 * A SELL's deadline: the pinned block's timestamp plus 60 s (owner decision D2). The preview is
 * refused as `quote_expired` if fewer than `QUOTE_TTL_SECONDS` of it remain by this server's clock.
 */
export const SELL_DEADLINE_SECONDS = 60;
/** The control's minimum: far above any real output, below uint128. */
const CONTROL_MIN = BigInt(2) ** BigInt(127);
const V4_TOO_LITTLE_RECEIVED = "0x8b063d73";
const ADDRESS = /^0x[0-9a-f]{40}$/;

export interface SwapRequest {
  /** Absent or "buy": an exact-input ETH buy (Phase 4.3). */
  side?: "buy";
  token: `0x${string}`;
  amountIn: bigint;
  slippageBps: number;
  /** The address that would send the transaction. An unauthenticated claim: only simulated as. */
  sender: `0x${string}`;
  /** "send" applies the D2 rules for a transaction a wallet will send. Default "preview". */
  purpose?: "preview" | "send";
}

/** An exact-input SELL preview (Phase 4.5b PR B). `amountIn` is in token units, not wei. */
export interface SellRequest {
  side: "sell";
  token: `0x${string}`;
  amountIn: bigint;
  slippageBps: number;
  /** An unauthenticated claim: only simulated as, and only its public position is read. */
  sender: `0x${string}`;
  /**
   * "send" (Phase 4.5b PR C, fork mode only) also returns the verified transaction when the full
   * simulation ran, and the exact approvals still missing. Same D2 rules as a preview.
   */
  purpose?: "preview" | "send";
}

/**
 * What a sell for a wallet to send adds to a preview: the transaction (only when the full
 * simulation from the sender succeeded) and the exact approvals still missing.
 */
export interface SellSendParts {
  transaction: { to: `0x${string}`; value: "0"; data: `0x${string}` } | null;
  approvals: readonly TradeSellApproval[];
}

/**
 * The exact approvals a sender still needs, each for exactly `amountIn`, to the pinned Permit2 and
 * the pinned router. None while the balance is short: approving tokens one cannot sell helps no one.
 */
function sellApprovals(
  token: `0x${string}`,
  amountIn: bigint,
  readiness: TradeSellReadiness,
  blockTimestamp: number,
): TradeSellApproval[] {
  if (readiness.missing.includes("token_balance")) return [];
  const out: TradeSellApproval[] = [];
  if (readiness.missing.includes("token_approval_to_permit2")) {
    out.push({
      kind: "token_to_permit2",
      token,
      spender: REGISTRY.permit2.address.toLowerCase() as `0x${string}`,
      amount: amountIn.toString(),
    });
  }
  if (
    readiness.missing.includes("permit2_allowance") ||
    readiness.missing.includes("permit2_allowance_expiry")
  ) {
    out.push({
      kind: "permit2_to_router",
      token,
      spender: REGISTRY.universalRouter.address.toLowerCase() as `0x${string}`,
      amount: amountIn.toString(),
      expiration: blockTimestamp + PERMIT2_APPROVAL_SECONDS,
    });
  }
  return out;
}

/**
 * What the control simulation (same bytes, an unreachable minimum) must show: a revert of exactly
 * V4TooLittleReceived(CONTROL_MIN, actual) with `actual` equal to the quote, to the wei.
 */
function controlProblem(probe: CallOutcome, expectedOut: bigint): TradeUnverifiableReason | null {
  if (probe.ok) return "simulation_mismatch";
  const revert = parseTooLittleReceived(probe.revertData);
  if (!revert) return "simulation_failed";
  if (revert.min !== CONTROL_MIN || revert.actual !== expectedOut) return "simulation_mismatch";
  return null;
}

/** Every non-quoted answer of either quote step; it is passed on unchanged. */
type Refusal =
  | Exclude<TradeSwapSimulation, { status: "simulated" }>
  | Exclude<TradeSellPreview, { status: "sell_previewed" }>;

type Readiness =
  { ok: true; readiness: TradeSellReadiness } | { ok: false; reason: TradeUnverifiableReason };

/**
 * The sender's public position for a sell, at the pinned block: its token balance, the token's
 * allowance to Permit2, and Permit2's allowance to the pinned router for this token. Permit2's code
 * is checked on this same block first (it is a `later` registry entry, so the per-quote code check
 * does not cover it). Every read is a `view` call in one Multicall3 batch; nothing is approved.
 */
async function readSellReadiness(
  snap: ChainSnapshot,
  checked: readonly RegistryContract[],
  token: `0x${string}`,
  sender: `0x${string}`,
  amountIn: bigint,
  deadline: bigint,
): Promise<Readiness> {
  const spender = REGISTRY.permit2.address.toLowerCase();
  const entry = checked.find((e) => e.address.toLowerCase() === spender);
  if (!entry) return { ok: false, reason: "registry_mismatch" };
  const code = await snap.code(entry.address);
  if ((code.length - 2) / 2 !== entry.codeBytes || keccak256(code) !== entry.codeHash) {
    return { ok: false, reason: "registry_mismatch" };
  }
  const router = REGISTRY.universalRouter.address;
  const raw = await snap.call(
    REGISTRY.multicall3.address,
    encodeBatch([
      {
        target: token,
        callData: encodeFunctionData({
          abi: erc20ReadAbi,
          functionName: "balanceOf",
          args: [sender],
        }),
      },
      {
        target: token,
        callData: encodeFunctionData({
          abi: erc20ReadAbi,
          functionName: "allowance",
          args: [sender, entry.address],
        }),
      },
      {
        target: entry.address,
        callData: encodeFunctionData({
          abi: permit2ReadAbi,
          functionName: "allowance",
          args: [sender, token, router],
        }),
      },
    ]),
  );
  let balance: bigint;
  let allowance: bigint;
  let p2: readonly [bigint, number, number];
  try {
    const results: BatchResult[] = decodeBatch(raw);
    if (results.length !== 3 || results.some((r) => !r.success)) {
      return { ok: false, reason: "inconsistent_onchain_data" };
    }
    balance = decodeFunctionResult({
      abi: erc20ReadAbi,
      functionName: "balanceOf",
      data: results[0].returnData,
    });
    allowance = decodeFunctionResult({
      abi: erc20ReadAbi,
      functionName: "allowance",
      data: results[1].returnData,
    });
    p2 = decodeFunctionResult({
      abi: permit2ReadAbi,
      functionName: "allowance",
      data: results[2].returnData,
    });
  } catch {
    return { ok: false, reason: "inconsistent_onchain_data" };
  }
  const [amount, expiration, nonce] = p2;
  const missing: TradeSellMissing[] = [];
  if (balance < amountIn) missing.push("token_balance");
  if (allowance < amountIn) missing.push("token_approval_to_permit2");
  // A new Permit2 approval sets a new expiry, so the expiry only matters when the amount suffices.
  if (amount < amountIn) {
    missing.push("permit2_allowance");
  } else if (BigInt(expiration) < deadline) {
    missing.push("permit2_allowance_expiry");
  }
  return {
    ok: true,
    readiness: {
      balance: balance.toString(),
      tokenAllowanceToPermit2: allowance.toString(),
      permit2Allowance: { amount: amount.toString(), expiration, nonce },
      missing,
      ready: missing.length === 0,
    },
  };
}

/** The public sell preview, from parts that were each checked by the engine. */
function sellPreviewResult(p: {
  quote: TradeSellQuoted;
  sender: `0x${string}`;
  deadline: bigint;
  min: bigint;
  decoded: DecodedBuy;
  readiness: TradeSellReadiness;
  fullRan: boolean;
  endpoints: number;
}): TradeSellPreviewed {
  const { quote, decoded, readiness } = p;
  return {
    status: "sell_previewed",
    token: quote.token,
    chainId: 8453,
    pair: "ETH",
    side: "sell",
    mode: "exact_input",
    poolId: quote.poolId,
    block: quote.block,
    sender: p.sender,
    quotedAt: quote.quotedAt,
    expiresAt: quote.expiresAt,
    validForSeconds: quote.validForSeconds,
    deadline: Number(p.deadline),
    amountIn: quote.amountIn,
    expectedOut: quote.expectedOut,
    slippageBps: quote.slippageBps,
    minReceived: p.min.toString(),
    spotOut: quote.spotOut,
    fees: quote.fees,
    totalShortfallBps: quote.totalShortfallBps,
    priceImpactBps: null,
    warnings: quote.warnings,
    policy: quote.policy,
    decoded: {
      command: "V4_SWAP",
      actions: ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"],
      amountIn: decoded.swapAmountIn.toString(),
      minAmountOut: decoded.swapAmountOutMinimum.toString(),
      deadline: Number(decoded.deadline),
      recipient: "transaction sender",
      payer: "transaction sender via Permit2",
    },
    readiness,
    simulation: {
      control: "reproduced_quote",
      full: p.fullRan ? "succeeded" : "skipped_not_ready",
      simulatedOut: quote.expectedOut,
      endpoints: p.endpoints,
    },
    checks: [
      ...quote.checks,
      "router_code_fresh",
      "calldata_matches_independent_layout",
      "calldata_decodes_to_plan",
      "control_simulation_reproduces_quote",
      "permit2_code_fresh",
      "sender_position_read",
      ...(p.fullRan ? ["simulation_succeeded_on_every_endpoint"] : []),
      "deadline_leaves_quote_validity",
      "quote_still_valid",
    ],
  };
}

/** `V4TooLittleReceived(uint256 minAmountOutReceived, uint256 amountReceived)`, exactly. */
export function parseTooLittleReceived(revertData: string): { min: bigint; actual: bigint } | null {
  if (revertData.length !== 10 + 128 || !revertData.startsWith(V4_TOO_LITTLE_RECEIVED)) return null;
  const body = revertData.slice(10);
  if (!/^[0-9a-f]{128}$/.test(body)) return null;
  return { min: BigInt(`0x${body.slice(0, 64)}`), actual: BigInt(`0x${body.slice(64)}`) };
}

/** Addresses a sender may never be: any pinned contract, or the token being bought. */
function senderIsForbidden(
  sender: string,
  token: string,
  entries: readonly RegistryContract[],
): boolean {
  const s = sender.toLowerCase();
  if (s === ZERO_ADDRESS || s === token.toLowerCase()) return true;
  return entries.some((e) => e.address.toLowerCase() === s);
}

/** Whether an address may be the simulated sender for this token (pure; the route answers 400). */
export function senderIsAllowed(sender: string, token: string): boolean {
  return (
    ADDRESS.test(sender) &&
    !senderIsForbidden(sender, token, Object.values(REGISTRY) as RegistryContract[])
  );
}

/** A sell for a wallet to send: a preview with the send parts, or the same refusals. */
export type SellSendResult =
  Exclude<TradeSellPreview, { status: "sell_previewed" }> | (TradeSellPreviewed & SellSendParts);

export interface SwapEngineDeps {
  reader: ChainReader;
  policy: QuotePolicy;
  now?: () => number;
  /** Agreeing endpoints the token check needs: two unless set; only fork mode sets 1 (resolve.ts). */
  minEndpoints?: number;
  /** Tests only. Production always uses the pinned registry. */
  registryEntries?: readonly RegistryContract[];
}

export function createSwapEngine({
  reader,
  policy,
  now = Date.now,
  minEndpoints,
  registryEntries,
}: SwapEngineDeps) {
  const quoteEngine = createQuoteEngine({ reader, policy, now, minEndpoints, registryEntries });
  // Who may never be the sender: every pinned contract, whatever the (test-only) resolver registry.
  const pinned = Object.values(REGISTRY) as RegistryContract[];
  const checked = registryEntries ?? pinned;
  const unverifiable = (
    token: `0x${string}`,
    reason: TradeUnverifiableReason,
  ): TradeSwapSimulation => ({ status: "unverifiable", token, reason });

  function simulate(request: SwapRequest): Promise<TradeSwapSimulation>;
  function simulate(request: SellRequest & { purpose: "send" }): Promise<SellSendResult>;
  function simulate(request: SellRequest): Promise<TradeSellPreview>;
  async function simulate(
    request: SwapRequest | SellRequest,
  ): Promise<TradeSwapSimulation | TradeSellPreview | SellSendResult> {
    const token = request.token.toLowerCase() as `0x${string}`;
    const sender = request.sender;
    // The route validates these. The engine refuses to run on anything else rather than trust it.
    if (
      !ADDRESS.test(sender) ||
      senderIsForbidden(sender, token, pinned) ||
      request.amountIn < MIN_AMOUNT_IN_WEI ||
      (request.side !== "sell" &&
        request.purpose === "send" &&
        !(request.slippageBps <= SEND_SLIPPAGE_MAX_BPS))
    ) {
      throw new RangeError("invalid simulation request");
    }
    const isSell = request.side === "sell";
    if (!isSell && request.amountIn > policy.maxAmountInWei) {
      const refused = await quoteEngine.quote({
        token,
        amountIn: request.amountIn,
        slippageBps: request.slippageBps,
      });
      return refused as TradeSwapSimulation; // `refused: amount_above_limit`, no chain reads
    }

    let snap: ChainSnapshot;
    try {
      snap = await reader.snapshot();
    } catch (error) {
      return unverifiable(token, reasonFor(error));
    }

    const asked = { token, amountIn: request.amountIn, slippageBps: request.slippageBps };
    const quoted: { result: TradeQuoted | TradeSellQuoted | Refusal; poolKey?: TradePoolKey } =
      isSell
        ? await quoteEngine.quoteSellOnSnapshot(snap, asked)
        : await quoteEngine.quoteOnSnapshot(snap, asked);
    const result = quoted.result;
    if (result.status !== "quoted") {
      // A refusal or an unsupported verdict is still a statement about the pinned block.
      if (result.status === "unverifiable") return result;
      try {
        await snap.confirmCanonical();
      } catch (error) {
        return unverifiable(token, reasonFor(error));
      }
      return result;
    }
    if (!quoted.poolKey) return unverifiable(token, "inconsistent_onchain_data");
    return simulateQuoted(snap, result, quoted.poolKey, request);
  }

  async function simulateQuoted(
    snap: ChainSnapshot,
    quote: TradeQuoted | TradeSellQuoted,
    poolKey: TradePoolKey,
    request: SwapRequest | SellRequest,
  ): Promise<TradeSwapSimulation | TradeSellPreview | SellSendResult> {
    const token = quote.token;
    const { sender } = request;
    const block: TradeBlock = quote.block;
    const stale = () => now() >= quote.expiresAt * 1000;
    // The quote and the request must be about the same direction.
    const isSell = quote.side === "sell";
    if (isSell !== (request.side === "sell")) {
      return unverifiable(token, "inconsistent_onchain_data");
    }

    // The router's code must have been re-verified on this very block: it is only trusted as a
    // transaction target if it is one of the entries the quote re-checked on every request.
    const routerEntry = checked.find(
      (e) => e.address.toLowerCase() === REGISTRY.universalRouter.address.toLowerCase(),
    );
    if (!routerEntry || routerEntry.use !== "read") return unverifiable(token, "registry_mismatch");

    // The hook, the router and every pinned contract are not valid senders either.
    if (
      senderIsForbidden(sender, token, pinned) ||
      sender.toLowerCase() === poolKey.hooks.toLowerCase()
    ) {
      throw new RangeError("invalid simulation request");
    }

    // 2: the plan. The minimum is recomputed from the quote's output and compared with the quote's
    // own figure, and the bounds a person set or the policy implies are checked again here.
    const expectedOut = BigInt(quote.expectedOut);
    const min = minReceivedFor(expectedOut, request.slippageBps);
    // Not re-checked here, because they cannot happen once this point is reached, and a check that
    // no test can reach is a check nobody knows still works: `min > expectedOut` needs a negative
    // slippage, which the quote step rejects as an invalid request before this runs; and an amount
    // above the policy maximum is refused at the top of `simulate`, before any chain read.
    if (
      min !== BigInt(quote.minReceived) ||
      min <= BigInt(0) ||
      BigInt(quote.amountIn) !== request.amountIn ||
      quote.slippageBps !== request.slippageBps
    ) {
      return unverifiable(token, "calldata_verification_failed");
    }
    // A buy preview's deadline counts from the quote (Phase 4.3). A buy for a wallet to send (PR A)
    // and a sell (PR B) count from the pinned block (D2): 60 seconds after its timestamp.
    const forSend = request.side !== "sell" && request.purpose === "send";
    const deadline = isSell
      ? BigInt(block.timestamp + SELL_DEADLINE_SECONDS)
      : forSend
        ? BigInt(block.timestamp + SEND_DEADLINE_SECONDS)
        : BigInt(quote.quotedAt + DEADLINE_SECONDS);
    if (deadline < BigInt(block.timestamp) || stale()) return unverifiable(token, "quote_expired");
    // A send's deadline must not already have passed; a sell preview must leave at least a quote's
    // validity by this server's clock.
    if (forSend && deadline <= BigInt(Math.floor(now() / 1000))) {
      return unverifiable(token, "quote_expired");
    }
    if (isSell && deadline - BigInt(Math.floor(now() / 1000)) < BigInt(QUOTE_TTL_SECONDS)) {
      return unverifiable(token, "quote_expired");
    }

    const fields = {
      router: REGISTRY.universalRouter.address,
      poolKey,
      poolId: quote.poolId,
      token,
      amountIn: request.amountIn,
      minAmountOut: min,
      deadline,
    };
    const plan: SwapPlan = isSell ? { side: "sell", ...fields } : fields;
    const controlPlan: SwapPlan = { ...plan, minAmountOut: CONTROL_MIN };

    // 3: build, then verify with a second, independent implementation.
    let built;
    let control;
    try {
      built = buildTransaction(plan);
      control = buildTransaction(controlPlan);
    } catch {
      return unverifiable(token, "calldata_verification_failed");
    }
    // Verification and sealing are one step: only a transaction the independent verifier accepted
    // can be simulated (the chain reader refuses anything else).
    const finalSim = sealSimulation(sender, built, plan);
    const controlSim = sealSimulation(sender, control, controlPlan);
    if (!finalSim || !controlSim) {
      return unverifiable(token, "calldata_verification_failed");
    }
    const decoded = decodeBuyCalldata(built.data);
    if (!decoded) return unverifiable(token, "calldata_verification_failed");

    let readiness: TradeSellReadiness | null = null;
    let fullRan = false;
    try {
      if (isSell) {
        // A sell's control runs first: the router checks the output before it collects the tokens,
        // so the control needs no balance or approval, and it measures the output on its own.
        const probe = await snap.simulateTransaction(controlSim);
        const problem = controlProblem(probe, expectedOut);
        if (problem) return unverifiable(token, problem);
        // The sender's position; the exact transaction runs only if it could succeed for real.
        const position = await readSellReadiness(
          snap,
          checked,
          token,
          sender,
          request.amountIn,
          deadline,
        );
        if (!position.ok) return unverifiable(token, position.reason);
        readiness = position.readiness;
        if (readiness.ready) {
          const final = await snap.simulateTransaction(finalSim);
          if (!final.ok || final.data !== "0x") return unverifiable(token, "simulation_failed");
          fullRan = true;
        }
      } else {
        // 4: the exact transaction, from the sender, must run to completion.
        const final = await snap.simulateTransaction(finalSim);
        if (!final.ok || final.data !== "0x") return unverifiable(token, "simulation_failed");

        // 5: the control must fail in exactly the way that reveals what the swap really produced.
        const probe = await snap.simulateTransaction(controlSim);
        const problem = controlProblem(probe, expectedOut);
        if (problem) return unverifiable(token, problem);
      }
    } catch (error) {
      if (error instanceof ChainReadError) return unverifiable(token, reasonFor(error));
      return unverifiable(token, "inconsistent_onchain_data");
    }

    // 6: after the last read, the pinned block must still be canonical on every endpoint.
    try {
      await snap.confirmCanonical();
    } catch (error) {
      if (error instanceof ChainReadError) return unverifiable(token, reasonFor(error));
      return unverifiable(token, "inconsistent_onchain_data");
    }

    // 7: all of the above had to happen inside the quote's validity window.
    if (stale()) return unverifiable(token, "quote_expired");

    if (quote.side === "sell") {
      if (!readiness) return unverifiable(token, "inconsistent_onchain_data");
      const preview = sellPreviewResult({
        quote,
        sender,
        deadline,
        min,
        decoded,
        readiness,
        fullRan,
        endpoints: snap.endpointCount,
      });
      if (request.side !== "sell" || request.purpose !== "send") return preview;
      // A sell never carries ETH; the router collects the tokens through Permit2.
      if (built.value !== BigInt(0)) return unverifiable(token, "calldata_verification_failed");
      return {
        ...preview,
        transaction: fullRan
          ? { to: built.to.toLowerCase() as `0x${string}`, value: "0", data: built.data as Hex }
          : null,
        approvals: sellApprovals(token, request.amountIn, readiness, block.timestamp),
      };
    }

    return {
      status: "simulated",
      token,
      chainId: 8453,
      pair: "ETH",
      side: "buy",
      mode: "exact_input",
      poolId: quote.poolId,
      block,
      sender,
      quotedAt: quote.quotedAt,
      expiresAt: quote.expiresAt,
      validForSeconds: quote.validForSeconds,
      deadline: Number(deadline),
      amountIn: quote.amountIn,
      expectedOut: quote.expectedOut,
      slippageBps: quote.slippageBps,
      minReceived: min.toString(),
      spotOut: quote.spotOut,
      fees: quote.fees,
      totalShortfallBps: quote.totalShortfallBps,
      priceImpactBps: quote.priceImpactBps,
      warnings: quote.warnings,
      policy: quote.policy,
      transaction: { to: built.to, value: built.value.toString(), data: built.data as Hex },
      decoded: {
        command: "V4_SWAP",
        actions: ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"],
        amountIn: decoded.swapAmountIn.toString(),
        minAmountOut: decoded.swapAmountOutMinimum.toString(),
        deadline: Number(decoded.deadline),
        recipient: "transaction sender",
      },
      simulation: {
        succeeded: true,
        simulatedOut: expectedOut.toString(),
        endpoints: snap.endpointCount,
      },
      checks: [
        ...quote.checks,
        "router_code_fresh",
        "calldata_matches_independent_layout",
        "calldata_decodes_to_plan",
        "simulation_succeeded_on_every_endpoint",
        "control_simulation_reproduces_quote",
        "quote_still_valid",
      ],
    };
  }

  return { simulate };
}
