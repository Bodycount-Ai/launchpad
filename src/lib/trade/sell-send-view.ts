import { preparedNetworkOk } from "./buy-view";
import { isObj, isWei, validFees, validPolicy } from "./quote-view";
import {
  BUY_CALLDATA_HEX_LENGTH,
  PERMIT2_APPROVAL_SECONDS,
  PINNED_PERMIT2_ADDRESS,
  PINNED_ROUTER_ADDRESS,
  ROUTER_EXECUTE_SELECTOR,
  SELL_WORDS,
} from "./router";
import { validReadiness, type SellRequestIdentity } from "./sell-view";
import type {
  TradeEthReceived,
  TradeQuoteFees,
  TradeSellMissing,
  TradeSellReadiness,
  TradeSellWarning,
  TradeTxObserved,
  TradeTxState,
} from "./types";

/**
 * Strict checks, in the browser, of what the server says about a sell the person's wallet may send
 * (Phase 4.5b PR C; local fork, or Base mainnet when the server enables it). Like buy-view.ts: the server has verified everything; these
 * checks make sure the answer is about THIS request before anything is shown or a wallet is asked,
 * and re-derive what the person reads from the calldata's own words. Any mismatch: do not send.
 */

/** D2: a sell is sent with at most 3% slippage (1% by default). */
export const SELL_SEND_SLIPPAGE_MAX_BPS = 300;
export const SELL_SEND_SLIPPAGE_DEFAULT_BPS = 100;
/** D2: a prepared sell is good for 15 seconds; its deadline is 60 s after the simulated block. */
export const SELL_MAX_VALID_SECONDS = 15;
export const SELL_DEADLINE_SECONDS = 60;

export interface SellSendIdentity extends SellRequestIdentity {
  /** The chain the page was rendered for: the local fork's id, or 8453 for Base mainnet trading. */
  chainId: number;
}

/** An exact approval that passed every browser check. */
export type CheckedApproval =
  | { kind: "token_to_permit2"; amount: bigint }
  | { kind: "permit2_to_router"; amount: bigint; expiration: number };

/** A prepared sell that passed every browser-side check. */
export interface CheckedSell {
  token: `0x${string}`;
  sender: `0x${string}`;
  chainId: number;
  amountIn: bigint;
  expectedOut: bigint;
  minReceived: bigint;
  slippageBps: number;
  quotedAt: number;
  expiresAt: number;
  deadline: number;
  blockTimestamp: number;
  fees: TradeQuoteFees;
  totalShortfallBps: number;
  warnings: readonly TradeSellWarning[];
  readiness: TradeSellReadiness;
  /** The exact approvals still missing, in the order they must be sent. */
  approvals: readonly CheckedApproval[];
  /** Present only when the sender is ready and the full simulation succeeded. */
  transaction: { to: `0x${string}`; data: `0x${string}` } | null;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ADDR = /^0x[0-9a-f]{40}$/;
const ZERO_WORD = "0".repeat(64);
const word = (data: string, i: number): string | null => {
  const w = data.slice(10 + i * 64, 10 + (i + 1) * 64);
  return w.length === 64 ? w : null;
};
const addressWord = (a: string) => `${"0".repeat(24)}${a.slice(2)}`;
const uintWord = (n: bigint) => n.toString(16).padStart(64, "0");

/** floor(out * (10000 - bps) / 10000), as the server computes the minimum. */
export function sellMinReceivedFor(expectedOut: bigint, slippageBps: number): bigint {
  return (expectedOut * BigInt(10_000 - slippageBps)) / BigInt(10_000);
}

/**
 * The exact approvals that must accompany this readiness: a token approval when the token's
 * allowance to Permit2 is short, a Permit2 approval when Permit2's allowance (amount or expiry) is
 * short, and none at all while the balance is short.
 */
function expectedApprovalKinds(missing: readonly TradeSellMissing[]): string[] {
  if (missing.includes("token_balance")) return [];
  const kinds: string[] = [];
  if (missing.includes("token_approval_to_permit2")) kinds.push("token_to_permit2");
  if (missing.includes("permit2_allowance") || missing.includes("permit2_allowance_expiry")) {
    kinds.push("permit2_to_router");
  }
  return kinds;
}

function checkApprovals(
  value: unknown,
  expected: SellSendIdentity,
  amountIn: bigint,
  blockTimestamp: number,
  missing: readonly TradeSellMissing[],
): CheckedApproval[] | null {
  if (!Array.isArray(value)) return null;
  const kinds = expectedApprovalKinds(missing);
  if (value.length !== kinds.length) return null;
  const out: CheckedApproval[] = [];
  for (const [i, a] of value.entries()) {
    if (!isObj(a) || a.kind !== kinds[i] || a.token !== expected.token) return null;
    if (!isWei(a.amount) || BigInt(a.amount) !== amountIn) return null;
    if (a.kind === "token_to_permit2") {
      if (a.spender !== PINNED_PERMIT2_ADDRESS || "expiration" in a) return null;
      out.push({ kind: "token_to_permit2", amount: amountIn });
    } else {
      if (a.spender !== PINNED_ROUTER_ADDRESS) return null;
      if (!isInt(a.expiration) || a.expiration !== blockTimestamp + PERMIT2_APPROVAL_SECONDS) {
        return null;
      }
      out.push({ kind: "permit2_to_router", amount: amountIn, expiration: a.expiration });
    }
  }
  return out;
}

/**
 * Validate the prepare-sell route's `data`. Returns null for anything that is not a prepared sell
 * for exactly this request, with readiness, approvals and calldata that all say the same thing.
 */
export function parsePreparedSell(value: unknown, expected: SellSendIdentity): CheckedSell | null {
  if (!isObj(value) || value.status !== "sell_prepared") return null;
  if (!preparedNetworkOk(value, expected.chainId)) return null;
  if (value.token !== expected.token || !ADDR.test(expected.token)) return null;
  if (value.sender !== expected.sender || !ADDR.test(expected.sender)) return null;
  if (value.pair !== "ETH" || value.side !== "sell" || value.mode !== "exact_input") return null;
  if (!isWei(value.amountIn) || value.amountIn !== expected.amountIn) return null;
  if (value.slippageBps !== expected.slippageBps) return null;
  if (expected.slippageBps < 1 || expected.slippageBps > SELL_SEND_SLIPPAGE_MAX_BPS) return null;
  if (!isWei(value.expectedOut) || !isWei(value.minReceived)) return null;
  if (!isInt(value.quotedAt) || !isInt(value.expiresAt) || !isInt(value.deadline)) return null;
  const valid = value.expiresAt - value.quotedAt;
  if (valid <= 0 || valid > SELL_MAX_VALID_SECONDS || value.validForSeconds !== valid) return null;
  if (!isObj(value.block) || !isInt(value.block.timestamp)) return null;
  const blockTimestamp = value.block.timestamp;
  if (value.deadline !== blockTimestamp + SELL_DEADLINE_SECONDS) return null;
  if (!validFees(value.fees) || !validPolicy(value.policy) || !isNum(value.totalShortfallBps)) {
    return null;
  }
  if (value.priceImpactBps !== null) return null;
  if (!Array.isArray(value.warnings)) return null;
  if (!value.warnings.every((w) => w === "shortfall_above_warning")) return null;
  if (!validReadiness(value.readiness)) return null;
  const readiness = value.readiness as unknown as TradeSellReadiness;
  const sim = value.simulation;
  if (!isObj(sim) || sim.control !== "reproduced_quote" || sim.simulatedOut !== value.expectedOut) {
    return null;
  }
  if (sim.full !== (readiness.ready ? "succeeded" : "skipped_not_ready")) return null;

  const amountIn = BigInt(value.amountIn);
  const expectedOut = BigInt(value.expectedOut);
  const minReceived = BigInt(value.minReceived);
  if (amountIn <= BigInt(0) || minReceived <= BigInt(0)) return null;
  if (minReceived !== sellMinReceivedFor(expectedOut, expected.slippageBps)) return null;

  const approvals = checkApprovals(
    value.approvals,
    expected,
    amountIn,
    blockTimestamp,
    readiness.missing,
  );
  if (!approvals) return null;

  let transaction: CheckedSell["transaction"] = null;
  if (readiness.ready) {
    const tx = value.transaction;
    if (!isObj(tx) || typeof tx.to !== "string" || typeof tx.data !== "string") return null;
    if (tx.to !== PINNED_ROUTER_ADDRESS || tx.value !== "0") return null;
    const data = tx.data;
    if (!/^0x[0-9a-f]+$/.test(data) || data.length !== BUY_CALLDATA_HEX_LENGTH) return null;
    if (!data.startsWith(ROUTER_EXECUTE_SELECTOR)) return null;
    // The calldata's own words: THIS token in, native ETH out, these amounts, this deadline.
    const checks: [number, string][] = [
      [2, uintWord(BigInt(value.deadline))],
      [SELL_WORDS.key0, ZERO_WORD], // currency0: native ETH
      [SELL_WORDS.key1, addressWord(expected.token)], // currency1: the token
      [SELL_WORDS.zeroForOne, ZERO_WORD], // token -> ETH
      [SELL_WORDS.amountIn, uintWord(amountIn)],
      [25, uintWord(minReceived)],
      [SELL_WORDS.settleCurrency, addressWord(expected.token)], // pay the token (via Permit2)
      [SELL_WORDS.settleMax, uintWord(amountIn)],
      [SELL_WORDS.takeCurrency, ZERO_WORD], // take native ETH
      [34, uintWord(minReceived)],
    ];
    for (const [i, w] of checks) if (word(data, i) !== w) return null;
    transaction = { to: PINNED_ROUTER_ADDRESS, data: data as `0x${string}` };
  } else if (value.transaction !== null) {
    return null;
  }

  return {
    token: expected.token as `0x${string}`,
    sender: expected.sender as `0x${string}`,
    chainId: expected.chainId,
    amountIn,
    expectedOut,
    minReceived,
    slippageBps: expected.slippageBps,
    quotedAt: value.quotedAt,
    expiresAt: value.expiresAt,
    deadline: value.deadline,
    blockTimestamp,
    fees: value.fees as TradeQuoteFees,
    totalShortfallBps: value.totalShortfallBps,
    warnings: value.warnings as TradeSellWarning[],
    readiness,
    approvals,
    transaction,
  };
}

const STATES: readonly TradeTxState[] = [
  "not_found",
  "pending",
  "not_canonical",
  "mismatch",
  "failed",
  "included",
  "confirmed",
];

export type SellFlowKind =
  "sell" | "token_approval" | "permit2_approval" | "token_revoke" | "permit2_revoke";

const isRecognised = (state: unknown) => state !== "not_found" && state !== "mismatch";

const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);
/** A decimal uint256: an edited approval can be as large as "unlimited", so wider than `isWei`. */
const isUint256 = (v: unknown): v is string =>
  typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v) && BigInt(v) <= UINT256_MAX;

/** What the status answer's `approved` must look like for an approval or a revocation. */
function validApproved(v: unknown, kind: Exclude<SellFlowKind, "sell">): boolean {
  if (!isObj(v) || !isUint256(v.amount)) return false;
  const withExpiry = kind === "permit2_approval" || kind === "permit2_revoke";
  if (withExpiry ? !isInt(v.expiration) || v.expiration < 0 : "expiration" in v) return false;
  if (kind === "token_revoke") return v.amount === "0";
  if (kind === "permit2_revoke") return v.amount === "0" && v.expiration === 0;
  if (v.amount === "0") return false;
  return kind === "token_approval" || (v.expiration as number) > 0;
}

function validEthReceived(v: unknown, state: unknown): v is TradeEthReceived {
  if (!isObj(v)) return false;
  if (v.status === "measured") {
    return (
      state === "confirmed" &&
      isWei(v.wei) &&
      typeof v.balanceChange === "string" &&
      /^-?(0|[1-9]\d{0,77})$/.test(v.balanceChange) &&
      isWei(v.feePaid) &&
      typeof v.l1FeeKnown === "boolean" &&
      BigInt(v.wei) === BigInt(v.balanceChange) + BigInt(v.feePaid)
    );
  }
  return (
    v.status === "unavailable" &&
    (v.reason === "not_confirmed" ||
      v.reason === "other_transactions_in_block" ||
      v.reason === "inconsistent" ||
      v.reason === "unreadable") &&
    (v.reason === "not_confirmed") === (state !== "confirmed")
  );
}

/** Validate the tx route's `data` for one transaction of the sell flow. */
export function parseSellFlowStatus(
  value: unknown,
  expected: { hash: string; account: string; token: string; kind: SellFlowKind },
): TradeTxObserved | null {
  if (!isObj(value) || value.status !== "observed" || value.kind !== expected.kind) return null;
  if (value.hash !== expected.hash || value.account !== expected.account) return null;
  if (value.token !== expected.token) return null;
  if (!STATES.includes(value.state as TradeTxState)) return null;
  if (value.blockNumber !== null && !isInt(value.blockNumber)) return null;
  if (!isInt(value.confirmations) || !isInt(value.requiredConfirmations)) return null;
  if (value.received !== "0") return null;
  const recognised = isRecognised(value.state);
  if (expected.kind === "sell") {
    if (!isWei(value.tokensSent)) return null;
    if (value.state === "confirmed" && BigInt(value.tokensSent) === BigInt(0)) return null;
    if (!validEthReceived(value.ethReceived, value.state)) return null;
    if ("approved" in value) return null;
    // A recognised sell carries its calldata as sent, so the page can compare it with its own.
    if (recognised) {
      const input = value.input;
      if (typeof input !== "string" || !/^0x[0-9a-f]+$/.test(input)) return null;
      if (input.length !== BUY_CALLDATA_HEX_LENGTH || !input.startsWith(ROUTER_EXECUTE_SELECTOR)) {
        return null;
      }
    } else if ("input" in value) {
      return null;
    }
  } else {
    if ("tokensSent" in value || "ethReceived" in value || "input" in value) return null;
    // A recognised approval or revocation says what it set.
    if (recognised ? !validApproved(value.approved, expected.kind) : "approved" in value) {
      return null;
    }
  }
  return value as unknown as TradeTxObserved;
}

/**
 * What the page prepared for one step, to compare with what the wallet actually sent (PR #33
 * review, M-1). A wallet such as MetaMask lets the person edit an approval's spend cap before
 * confirming, and some let them edit a transaction's data; the status answer reports what the
 * transaction itself set, and this is what it must equal.
 */
export type PreparedTerms =
  | { kind: "token_approval"; amount: bigint }
  | { kind: "permit2_approval"; amount: bigint; expiration: number }
  | { kind: "sell"; data: `0x${string}` }
  | { kind: "token_revoke" }
  | { kind: "permit2_revoke" };

/** One way a sent transaction differs from the prepared one. Values are decimal strings. */
export type TermsDifference =
  | { field: "amount" | "amount_in" | "min_received"; prepared: string; sent: string }
  | { field: "expiration" | "deadline"; prepared: number; sent: number }
  | { field: "other_data" };

/**
 * Compare what was sent with what was prepared. `null` while the answer does not say yet (the
 * transaction is not found, or is not this kind at all: that is `mismatch`). Otherwise the list
 * of differences, empty when the transaction is exactly the prepared one.
 */
export function sentTermsDifferences(
  prepared: PreparedTerms,
  status: TradeTxObserved,
): TermsDifference[] | null {
  if (!isRecognised(status.state) || status.kind !== prepared.kind) return null;
  if (prepared.kind === "token_revoke" || prepared.kind === "permit2_revoke") {
    // The status route recognises a revocation only when it sets exactly zero.
    return status.approved ? [] : null;
  }
  if (prepared.kind === "sell") {
    const input = status.input;
    if (typeof input !== "string") return null;
    if (input === prepared.data) return [];
    const out: TermsDifference[] = [];
    const num = (data: string, i: number) => BigInt(`0x${word(data, i) ?? "0"}`);
    const amounts: [TermsDifference["field"], number][] = [
      ["amount_in", SELL_WORDS.amountIn],
      ["min_received", 25],
      ["min_received", 34],
    ];
    for (const [f, i] of amounts) {
      const a = num(prepared.data, i);
      const b = num(input, i);
      if (a !== b && !out.some((d) => d.field === f)) {
        out.push({ field: f, prepared: a.toString(), sent: b.toString() } as TermsDifference);
      }
    }
    const da = num(prepared.data, 2);
    const db = num(input, 2);
    if (da !== db) {
      out.push({
        field: "deadline",
        prepared: Number(da),
        sent: db > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(db),
      });
    }
    // Any other word that changed (the settle cap mirrors the amount in, which the status route
    // already requires): reported too, so an edit beside a named one is never hidden by it.
    const named = new Set<number>([SELL_WORDS.amountIn, SELL_WORDS.settleMax, 25, 34, 2]);
    const total = (prepared.data.length - 10) / 64;
    const otherChanged =
      input.length !== prepared.data.length ||
      input.slice(0, 10) !== prepared.data.slice(0, 10) ||
      Array.from({ length: total }, (_, i) => i).some(
        (i) => !named.has(i) && word(prepared.data, i) !== word(input, i),
      ) ||
      (word(prepared.data, SELL_WORDS.settleMax) !== word(input, SELL_WORDS.settleMax) &&
        num(input, SELL_WORDS.settleMax) !== num(input, SELL_WORDS.amountIn));
    if (otherChanged || out.length === 0) out.push({ field: "other_data" });
    return out;
  }
  const approved = status.approved;
  if (!approved) return null;
  const out: TermsDifference[] = [];
  if (BigInt(approved.amount) !== prepared.amount) {
    out.push({ field: "amount", prepared: prepared.amount.toString(), sent: approved.amount });
  }
  if (prepared.kind === "permit2_approval" && approved.expiration !== prepared.expiration) {
    out.push({
      field: "expiration",
      prepared: prepared.expiration,
      sent: approved.expiration ?? 0,
    });
  }
  return out;
}

/**
 * What the last prepared sell's readiness (a fresh read at its pinned block) says is still
 * approved for this token and account: the token's allowance to Permit2, and Permit2's allowance
 * to the pinned router with its expiry.
 */
export interface OutstandingApprovals {
  tokenToPermit2: bigint;
  permit2ToRouter: { amount: bigint; expiration: number };
  /** The timestamp of the block it was read at. */
  asOf: number;
}

export function outstandingFrom(sell: CheckedSell): OutstandingApprovals {
  return {
    tokenToPermit2: BigInt(sell.readiness.tokenAllowanceToPermit2),
    permit2ToRouter: {
      amount: BigInt(sell.readiness.permit2Allowance.amount),
      expiration: sell.readiness.permit2Allowance.expiration,
    },
    asOf: sell.blockTimestamp,
  };
}

/**
 * Which revocations would remove something: the token approval whenever it is above zero (it never
 * expires), the Permit2 approval while its amount is above zero and it has not lapsed (Permit2
 * still allows a transfer at exactly the expiry second).
 */
export function revocationsNeeded(o: OutstandingApprovals): ("token_revoke" | "permit2_revoke")[] {
  const out: ("token_revoke" | "permit2_revoke")[] = [];
  if (o.tokenToPermit2 > BigInt(0)) out.push("token_revoke");
  if (o.permit2ToRouter.amount > BigInt(0) && o.permit2ToRouter.expiration >= o.asOf) {
    out.push("permit2_revoke");
  }
  return out;
}

/** Plain text for each state of a sell. Fixed strings only. */
export const SELL_TX_STATE_TEXT: Record<TradeTxState, string> = {
  not_found:
    "The network does not know this transaction yet. It may still be on its way, or it may have been dropped.",
  pending: "Sent. Waiting for it to be included in a block.",
  not_canonical:
    "The block it was in is no longer part of the chain. Waiting to see where it ends up.",
  mismatch:
    "A transaction with this hash exists, but it is not the sell that was prepared. Check your wallet.",
  failed:
    "The transaction was included but failed. No tokens were sold; gas was spent. Any approvals you gave are still in place: the token approval to Permit2 until it is used or revoked, the Permit2 approval to the router until it is used, revoked or lapses. You can revoke both below.",
  included: "Included in a block. Waiting for more blocks and for the token transfer.",
  confirmed: "Confirmed: the tokens left your account and the sell went through.",
};

/** Plain text for each state of an approval. Fixed strings only. */
export const APPROVAL_TX_STATE_TEXT: Record<TradeTxState, string> = {
  not_found:
    "The network does not know this approval yet. It may still be on its way, or it may have been dropped.",
  pending: "Approval sent. Waiting for it to be included in a block.",
  not_canonical:
    "The block it was in is no longer part of the chain. Waiting to see where it ends up.",
  mismatch:
    "A transaction with this hash exists, but it is not the approval that was prepared. Check your wallet.",
  failed: "The approval was included but failed. Nothing was approved; gas was spent.",
  included: "Included in a block. Waiting for more blocks and for the approval event.",
  confirmed: "Confirmed: the exact approval is in place.",
};

/** Plain text for each state of a revocation. Fixed strings only. */
export const REVOKE_TX_STATE_TEXT: Record<TradeTxState, string> = {
  not_found:
    "The network does not know this revocation yet. It may still be on its way, or it may have been dropped.",
  pending: "Revocation sent. Waiting for it to be included in a block.",
  not_canonical:
    "The block it was in is no longer part of the chain. Waiting to see where it ends up.",
  mismatch:
    "A transaction with this hash exists, but it is not the revocation that was prepared (it does not set the approval to zero). Check your wallet.",
  failed: "The revocation was included but failed. The approval is unchanged; gas was spent.",
  included: "Included in a block. Waiting for more blocks and for the approval event.",
  confirmed: "Confirmed: the approval is now zero.",
};
