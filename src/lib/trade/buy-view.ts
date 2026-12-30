import { BASE_CHAIN_ID } from "@/lib/site";
import type {
  TradeQuoteFees,
  TradeQuoteWarning,
  TradeTxObserved,
  TradeTxState,
} from "@/lib/trade/types";
import { BUY_CALLDATA_HEX_LENGTH, PINNED_ROUTER_ADDRESS, ROUTER_EXECUTE_SELECTOR } from "./router";

/**
 * Strict checks, in the browser, of what the server says about a buy (Phase 4.5b PR A). The server
 * has already verified everything; these checks make sure the answer is about THIS request before
 * anything is shown or a wallet is asked, and they re-derive the numbers the person reads from the
 * calldata itself rather than trusting the labels next to it. Any mismatch means "do not send".
 */

/** D2: the most slippage a buy may be sent with, and the default. */
export const BUY_SLIPPAGE_MAX_BPS = 300;
export const BUY_SLIPPAGE_DEFAULT_BPS = 100;
/** D2: a prepared buy is good for 15 seconds, and its deadline is 60 s after the simulated block. */
export const BUY_MAX_VALID_SECONDS = 15;
export const BUY_DEADLINE_SECONDS = 60;

export interface BuyRequestIdentity {
  /** Lower-case token address. */
  token: string;
  /** Decimal wei string, exactly as sent. */
  amountIn: string;
  slippageBps: number;
  /** Lower-case connected account. */
  sender: string;
  /**
   * The chain the page was rendered for: the local fork's id, or Base's 8453 when the server has
   * mainnet trading enabled.
   */
  chainId: number;
}

/**
 * Whether a prepared answer names exactly the network the page was rendered for: Base mainnet
 * (`network` "base") if and only if the chain id is 8453, otherwise the local fork (`network`
 * "fork") with exactly the page's fork chain id. A fork answer can never carry 8453, and a Base
 * answer never another id.
 */
export function preparedNetworkOk(
  value: Record<string, unknown>,
  expectedChainId: number,
): boolean {
  if (!isInt(expectedChainId) || expectedChainId <= 0) return false;
  if (value.chainId !== expectedChainId) return false;
  return expectedChainId === BASE_CHAIN_ID ? value.network === "base" : value.network === "fork";
}

/** A prepared buy that passed every browser-side check. */
export interface CheckedBuy {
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
  priceImpactBps: number;
  totalShortfallBps: number;
  warnings: readonly TradeQuoteWarning[];
  transaction: { to: `0x${string}`; value: bigint; data: `0x${string}` };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isWei = (v: unknown): v is string => typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v);
const ADDR = /^0x[0-9a-f]{40}$/;
const ZERO_WORD = "0".repeat(64);

function validFees(v: unknown): v is TradeQuoteFees {
  return (
    isObj(v) &&
    isNum(v.combinedBps) &&
    isNum(v.quoteBps) &&
    isNum(v.burnBps) &&
    isNum(v.surchargeBps)
  );
}

/** Word `i` of the calldata (after the selector), or null. */
const word = (data: string, i: number): string | null => {
  const w = data.slice(10 + i * 64, 10 + (i + 1) * 64);
  return w.length === 64 ? w : null;
};
const addressWord = (a: string) => `${"0".repeat(24)}${a.slice(2)}`;
const uintWord = (n: bigint) => n.toString(16).padStart(64, "0");

/** floor(out * (10000 - bps) / 10000), as the server computes the minimum. */
export function minReceivedFor(expectedOut: bigint, slippageBps: number): bigint {
  return (expectedOut * BigInt(10_000 - slippageBps)) / BigInt(10_000);
}

/**
 * Validate the prepare-buy route's `data`. Returns null for anything that is not a prepared buy for
 * exactly this request, with calldata whose own words say the same thing as its labels.
 */
export function parsePreparedBuy(value: unknown, expected: BuyRequestIdentity): CheckedBuy | null {
  if (!isObj(value) || value.status !== "prepared") return null;
  if (!preparedNetworkOk(value, expected.chainId)) return null;
  if (value.token !== expected.token || !ADDR.test(expected.token)) return null;
  if (value.sender !== expected.sender || !ADDR.test(expected.sender)) return null;
  if (value.pair !== "ETH" || value.side !== "buy" || value.mode !== "exact_input") return null;
  if (!isWei(value.amountIn) || value.amountIn !== expected.amountIn) return null;
  if (value.slippageBps !== expected.slippageBps) return null;
  if (expected.slippageBps < 1 || expected.slippageBps > BUY_SLIPPAGE_MAX_BPS) return null;
  if (!isWei(value.expectedOut) || !isWei(value.minReceived)) return null;
  if (!isInt(value.quotedAt) || !isInt(value.expiresAt) || !isInt(value.deadline)) return null;
  const valid = value.expiresAt - value.quotedAt;
  if (valid <= 0 || valid > BUY_MAX_VALID_SECONDS || value.validForSeconds !== valid) return null;
  if (!isObj(value.block) || !isInt(value.block.timestamp)) return null;
  const blockTimestamp = value.block.timestamp;
  if (value.deadline !== blockTimestamp + BUY_DEADLINE_SECONDS) return null;
  if (!validFees(value.fees) || !isNum(value.priceImpactBps) || !isNum(value.totalShortfallBps)) {
    return null;
  }
  if (!Array.isArray(value.warnings)) return null;
  if (!value.warnings.every((w) => w === "price_impact_above_warning")) return null;

  const amountIn = BigInt(value.amountIn);
  const expectedOut = BigInt(value.expectedOut);
  const minReceived = BigInt(value.minReceived);
  if (amountIn <= BigInt(0) || minReceived <= BigInt(0)) return null;
  if (minReceived !== minReceivedFor(expectedOut, expected.slippageBps)) return null;

  const tx = value.transaction;
  if (!isObj(tx) || typeof tx.to !== "string" || typeof tx.data !== "string") return null;
  if (tx.to.toLowerCase() !== PINNED_ROUTER_ADDRESS) return null;
  if (!isWei(tx.value) || BigInt(tx.value) !== amountIn) return null;
  const data = tx.data;
  if (!/^0x[0-9a-f]+$/.test(data) || data.length !== BUY_CALLDATA_HEX_LENGTH) return null;
  if (!data.startsWith(ROUTER_EXECUTE_SELECTOR)) return null;

  // The calldata's own words: ETH in, THIS token out, these amounts, this deadline.
  const checks: [number, string][] = [
    [2, uintWord(BigInt(value.deadline))],
    [18, ZERO_WORD], // currency0: native ETH
    [19, addressWord(expected.token)], // currency1: the token
    [23, uintWord(BigInt(1))], // zeroForOne
    [24, uintWord(amountIn)],
    [25, uintWord(minReceived)],
    [30, ZERO_WORD], // settle in ETH
    [31, uintWord(amountIn)],
    [33, addressWord(expected.token)], // take the token
    [34, uintWord(minReceived)],
  ];
  for (const [i, w] of checks) if (word(data, i) !== w) return null;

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
    fees: value.fees,
    priceImpactBps: value.priceImpactBps,
    totalShortfallBps: value.totalShortfallBps,
    warnings: value.warnings as TradeQuoteWarning[],
    transaction: { to: PINNED_ROUTER_ADDRESS, value: amountIn, data: data as `0x${string}` },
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

/** Validate the tx route's `data` for exactly this hash, account and token. */
export function parseTxStatus(
  value: unknown,
  expected: { hash: string; account: string; token: string },
): TradeTxObserved | null {
  if (!isObj(value) || value.status !== "observed") return null;
  if (value.hash !== expected.hash || value.account !== expected.account) return null;
  if (value.token !== expected.token) return null;
  if (!STATES.includes(value.state as TradeTxState)) return null;
  if (value.blockNumber !== null && !isInt(value.blockNumber)) return null;
  if (!isInt(value.confirmations) || !isInt(value.requiredConfirmations)) return null;
  if (!isWei(value.received)) return null;
  if (value.state === "confirmed" && BigInt(value.received) === BigInt(0)) return null;
  return value as unknown as TradeTxObserved;
}

/** Plain text for each state. Fixed strings only. */
export const TX_STATE_TEXT: Record<TradeTxState, string> = {
  not_found:
    "The network does not know this transaction yet. It may still be on its way, or it may have been dropped.",
  pending: "Sent. Waiting for it to be included in a block.",
  not_canonical:
    "The block it was in is no longer part of the chain. Waiting to see where it ends up.",
  mismatch:
    "A transaction with this hash exists, but it is not the buy that was prepared. Check your wallet.",
  failed: "The transaction was included but failed. No tokens were bought; gas was spent.",
  included: "Included in a block. Waiting for more blocks and for the token transfer.",
  confirmed: "Confirmed: the tokens reached your account.",
};
