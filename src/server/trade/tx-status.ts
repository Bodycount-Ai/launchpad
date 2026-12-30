import "server-only";

import type {
  TradeEthReceived,
  TradeTxKind,
  TradeTxObserved,
  TradeTxState,
} from "@/lib/trade/types";
import { PIN_DEPTH } from "./chain-rpc";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import { decodeBuyCalldata, EXECUTE_SELECTOR } from "./swap-encode";
import type { AccountChange, TxObservation } from "./tx-answer";

/**
 * Turns what the chain says about one transaction hash into a state for the person's buy
 * (Phase 4.5b PR A, owner decision D7). Pure, read-only, and strict: a transaction only counts as
 * the person's buy if it was sent BY the account, TO the pinned Universal Router, and its calldata
 * decodes, in this app's one layout, to an ETH buy of THIS token with the attached value. Anything
 * else with that hash is a `mismatch`, never "your buy".
 *
 * `confirmed` needs a successful receipt in a block that is still canonical, at least `PIN_DEPTH`
 * blocks deep (the same depth trade reads are pinned at; NOT finality), and an ERC-20 Transfer of
 * the token to the account in that receipt. A receipt alone is `included`.
 */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO = BigInt(0);
const WORD = /^0x[0-9a-f]{64}$/;

const pad = (address: string) => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;

/** Whether this is exactly a buy of `token` from `account` through the pinned router. */
export function isPreparedBuy(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): boolean {
  if (tx.from !== account.toLowerCase()) return false;
  if (tx.to !== REGISTRY.universalRouter.address.toLowerCase()) return false;
  if (!tx.input.startsWith(EXECUTE_SELECTOR)) return false;
  const d = decodeBuyCalldata(tx.input);
  if (!d) return false;
  const t = token.toLowerCase();
  return (
    d.poolKey.currency0 === ZERO_ADDRESS &&
    d.poolKey.currency1 === t &&
    d.zeroForOne &&
    d.takeCurrency === t &&
    d.swapAmountIn === BigInt(tx.value) &&
    d.swapAmountIn > ZERO
  );
}

/** Token base units the receipt shows transferred to `account` (exact 3-topic Transfer logs). */
export function receivedBy(
  receipt: NonNullable<TxObservation["receipt"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): bigint {
  const t = token.toLowerCase();
  const to = pad(account);
  let sum = ZERO;
  for (const l of receipt.logs) {
    if (l.address !== t || l.topics.length !== 3) continue;
    if (l.topics[0] !== TRANSFER_TOPIC || l.topics[2] !== to) continue;
    if (!WORD.test(l.data)) continue;
    sum += BigInt(l.data);
  }
  return sum;
}

export function txState(
  obs: TxObservation,
  hash: `0x${string}`,
  account: `0x${string}`,
  token: `0x${string}`,
): TradeTxObserved {
  const base = {
    status: "observed" as const,
    hash,
    token,
    account,
    requiredConfirmations: PIN_DEPTH,
  };
  const out = (
    state: TradeTxState,
    blockNumber: number | null = null,
    confirmations = 0,
    received = ZERO,
  ): TradeTxObserved => ({
    ...base,
    state,
    blockNumber,
    confirmations,
    received: received.toString(),
  });

  if (obs.tx === null) return out("not_found");
  if (!isPreparedBuy(obs.tx, account, token)) return out("mismatch");
  if (obs.tx.blockHash === null || obs.receipt === null) return out("pending");
  if (!obs.canonical) return out("not_canonical");

  const blockNumber = BigInt(obs.receipt.blockNumber);
  const depth = obs.head >= blockNumber ? obs.head - blockNumber + BigInt(1) : ZERO;
  const shownBlock = Number(blockNumber);
  const confirmations = Number(depth);
  if (!obs.receipt.succeeded) return out("failed", shownBlock, confirmations);

  const received = receivedBy(obs.receipt, account, token);
  if (depth >= BigInt(PIN_DEPTH) && received > ZERO) {
    return out("confirmed", shownBlock, confirmations, received);
  }
  return out("included", shownBlock, confirmations, received);
}

// ---- Phase 4.5b PR C: a sell and its two exact approvals ------------------------------------------

/** The ERC-20 approve selector, for (address spender, uint256 amount). */
export const TOKEN_APPROVE_SELECTOR = "0x095ea7b3";
/** Permit2's approve selector, for (token, spender, uint160 amount, uint48 expiration): on-chain, no signature. */
export const PERMIT2_APPROVE_SELECTOR = "0x87517c45";
/** ERC-20 `Approval(address indexed owner, address indexed spender, uint256 value)`. */
export const APPROVAL_TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
/**
 * Permit2 `Approval(address indexed owner, address indexed token, address indexed spender,
 * uint160 amount, uint48 expiration)`.
 */
export const PERMIT2_APPROVAL_TOPIC =
  "0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b";
const UINT160_MAX = (BigInt(1) << BigInt(160)) - BigInt(1);
const UINT48_MAX = (BigInt(1) << BigInt(48)) - BigInt(1);

const permit2Address = () => REGISTRY.permit2.address.toLowerCase();
const router = () => REGISTRY.universalRouter.address.toLowerCase();
const words = (input: string, selector: string, count: number): string[] | null => {
  if (input.length !== 10 + count * 64 || !input.startsWith(selector)) return null;
  const body = input.slice(10);
  if (!/^[0-9a-f]*$/.test(body)) return null;
  return Array.from({ length: count }, (_, i) => body.slice(i * 64, i * 64 + 64));
};
const isAddressWord = (w: string, address: string) => `0x${w}` === pad(address);

/** Whether this is exactly a sell of `token` from `account` for ETH through the pinned router. */
export function isPreparedSell(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): boolean {
  if (tx.from !== account.toLowerCase() || tx.to !== router() || tx.value !== "0") return false;
  if (!tx.input.startsWith(EXECUTE_SELECTOR)) return false;
  const d = decodeBuyCalldata(tx.input);
  if (!d) return false;
  const t = token.toLowerCase();
  return (
    d.poolKey.currency0 === ZERO_ADDRESS &&
    d.poolKey.currency1 === t &&
    !d.zeroForOne &&
    d.settleCurrency === t &&
    d.settleMaxAmount === d.swapAmountIn &&
    d.takeCurrency === ZERO_ADDRESS &&
    d.swapAmountIn > ZERO
  );
}

/** The amount, whatever it is, if this is exactly the token's approve of Permit2 sent by `account`. */
function tokenApproveOfPermit2(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): bigint | null {
  if (tx.from !== account.toLowerCase() || tx.to !== token.toLowerCase()) return null;
  if (tx.value !== "0") return null;
  const w = words(tx.input, TOKEN_APPROVE_SELECTOR, 2);
  if (!w || !isAddressWord(w[0], permit2Address())) return null;
  return BigInt(`0x${w[1]}`);
}

/** The amount, if this is exactly the token's approve of Permit2 for amount > 0, sent by `account`. */
export function tokenApprovalAmount(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): bigint | null {
  const amount = tokenApproveOfPermit2(tx, account, token);
  return amount !== null && amount > ZERO ? amount : null;
}

/** Whether this is exactly the token's approve of Permit2 for zero (a revocation), sent by `account`. */
export function isTokenRevoke(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): boolean {
  return tokenApproveOfPermit2(tx, account, token) === ZERO;
}

/** The raw terms, if this is exactly Permit2's approve of the pinned router for `token` by `account`. */
function permit2ApproveOfRouter(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): { amount: bigint; expiration: bigint } | null {
  if (tx.from !== account.toLowerCase() || tx.to !== permit2Address() || tx.value !== "0")
    return null;
  const w = words(tx.input, PERMIT2_APPROVE_SELECTOR, 4);
  if (!w || !isAddressWord(w[0], token) || !isAddressWord(w[1], router())) return null;
  const amount = BigInt(`0x${w[2]}`);
  const expiration = BigInt(`0x${w[3]}`);
  if (amount > UINT160_MAX || expiration > UINT48_MAX) return null;
  return { amount, expiration };
}

/**
 * The amount and expiration, if this is exactly Permit2's approve of the pinned router for `token`,
 * sent by `account`, with a non-zero amount and expiration.
 */
export function permit2ApprovalTerms(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): { amount: bigint; expiration: bigint } | null {
  const terms = permit2ApproveOfRouter(tx, account, token);
  if (!terms || terms.amount === ZERO || terms.expiration === ZERO) return null;
  return terms;
}

/**
 * Whether this is exactly Permit2's approve of the pinned router for `token` with amount 0 and
 * expiration 0 (a revocation: Permit2 stores the block's own timestamp as the expiry, so the
 * allowance is zero and already lapsed), sent by `account`.
 */
export function isPermit2Revoke(
  tx: NonNullable<TxObservation["tx"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): boolean {
  const terms = permit2ApproveOfRouter(tx, account, token);
  return terms !== null && terms.amount === ZERO && terms.expiration === ZERO;
}

/** Token base units the receipt shows leaving `account` (exact 3-topic Transfer logs). */
export function sentBy(
  receipt: NonNullable<TxObservation["receipt"]>,
  account: `0x${string}`,
  token: `0x${string}`,
): bigint {
  const t = token.toLowerCase();
  const from = pad(account);
  let sum = ZERO;
  for (const l of receipt.logs) {
    if (l.address !== t || l.topics.length !== 3) continue;
    if (l.topics[0] !== TRANSFER_TOPIC || l.topics[1] !== from) continue;
    if (!WORD.test(l.data)) continue;
    sum += BigInt(l.data);
  }
  return sum;
}

/** Whether the receipt holds the exact ERC-20 Approval this approval transaction should emit. */
function hasTokenApproval(
  receipt: NonNullable<TxObservation["receipt"]>,
  account: `0x${string}`,
  token: `0x${string}`,
  amount: bigint,
): boolean {
  return receipt.logs.some(
    (l) =>
      l.address === token.toLowerCase() &&
      l.topics.length === 3 &&
      l.topics[0] === APPROVAL_TOPIC &&
      l.topics[1] === pad(account) &&
      l.topics[2] === pad(permit2Address()) &&
      WORD.test(l.data) &&
      BigInt(l.data) === amount,
  );
}

/** Whether the receipt holds the exact Permit2 Approval this approval transaction should emit. */
function hasPermit2Approval(
  receipt: NonNullable<TxObservation["receipt"]>,
  account: `0x${string}`,
  token: `0x${string}`,
  terms: { amount: bigint; expiration: bigint },
): boolean {
  return receipt.logs.some((l) => {
    if (l.address !== permit2Address() || l.topics.length !== 4) return false;
    if (l.topics[0] !== PERMIT2_APPROVAL_TOPIC || l.topics[1] !== pad(account)) return false;
    if (l.topics[2] !== pad(token) || l.topics[3] !== pad(router())) return false;
    if (!/^0x[0-9a-f]{128}$/.test(l.data)) return false;
    return (
      BigInt(`0x${l.data.slice(2, 66)}`) === terms.amount &&
      BigInt(`0x${l.data.slice(66)}`) === terms.expiration
    );
  });
}

/**
 * The state of one transaction of a given kind. A buy keeps Phase 4.5b PR A's exact answer (no
 * `kind` field). The other kinds follow the same D7 rules, each with its own "is it ours" check and
 * its own proof for `confirmed`: a sell needs a Transfer of the token FROM the account; an approval
 * or a revocation needs the exact Approval event for the exact amount. Once a transaction is
 * recognised, the answer also says what it set (`approved`) or, for a sell, its exact calldata
 * (`input`): the page compares those with what it prepared, because a wallet can let the person
 * edit an approval's amount, or a transaction's data, before sending it (PR #33 review, M-1).
 */
export function txStateFor(
  kind: TradeTxKind,
  obs: TxObservation,
  hash: `0x${string}`,
  account: `0x${string}`,
  token: `0x${string}`,
): TradeTxObserved {
  if (kind === "buy") return txState(obs, hash, account, token);
  const base = {
    status: "observed" as const,
    hash,
    token,
    account,
    kind,
    requiredConfirmations: PIN_DEPTH,
    received: "0",
  };
  let terms: { amount: bigint; expiration: bigint | null } | null = null;
  const out = (
    state: TradeTxState,
    blockNumber: number | null = null,
    confirmations = 0,
    tokensSent?: bigint,
  ): TradeTxObserved => {
    const recognised = state !== "not_found" && state !== "mismatch";
    return {
      ...base,
      state,
      blockNumber,
      confirmations,
      ...(kind === "sell"
        ? {
            tokensSent: (tokensSent ?? ZERO).toString(),
            ethReceived: { status: "unavailable", reason: "not_confirmed" } as TradeEthReceived,
            ...(recognised && obs.tx ? { input: obs.tx.input } : {}),
          }
        : {}),
      ...(kind !== "sell" && recognised && terms
        ? {
            approved: {
              amount: terms.amount.toString(),
              ...(terms.expiration === null ? {} : { expiration: Number(terms.expiration) }),
            },
          }
        : {}),
    };
  };

  if (obs.tx === null) return out("not_found");
  if (kind === "token_approval") {
    const amount = tokenApprovalAmount(obs.tx, account, token);
    terms = amount === null ? null : { amount, expiration: null };
  } else if (kind === "token_revoke") {
    terms = isTokenRevoke(obs.tx, account, token) ? { amount: ZERO, expiration: null } : null;
  } else if (kind === "permit2_approval") {
    terms = permit2ApprovalTerms(obs.tx, account, token);
  } else if (kind === "permit2_revoke") {
    terms = isPermit2Revoke(obs.tx, account, token) ? { amount: ZERO, expiration: ZERO } : null;
  }
  const ours = kind === "sell" ? isPreparedSell(obs.tx, account, token) : terms !== null;
  if (!ours) return out("mismatch");
  if (obs.tx.blockHash === null || obs.receipt === null) return out("pending");
  if (!obs.canonical) return out("not_canonical");

  const receipt = obs.receipt;
  const blockNumber = BigInt(receipt.blockNumber);
  const depth = obs.head >= blockNumber ? obs.head - blockNumber + BigInt(1) : ZERO;
  const shownBlock = Number(blockNumber);
  const confirmations = Number(depth);
  if (!receipt.succeeded) return out("failed", shownBlock, confirmations);

  const deep = depth >= BigInt(PIN_DEPTH);
  if (kind === "sell") {
    const sent = sentBy(receipt, account, token);
    return out(deep && sent > ZERO ? "confirmed" : "included", shownBlock, confirmations, sent);
  }
  const proven =
    terms !== null &&
    (terms.expiration === null
      ? hasTokenApproval(receipt, account, token, terms.amount)
      : hasPermit2Approval(receipt, account, token, {
          amount: terms.amount,
          expiration: terms.expiration,
        }));
  return out(deep && proven ? "confirmed" : "included", shownBlock, confirmations);
}

/**
 * Adds the measured ETH a confirmed sell paid the account (see `TradeEthReceived`). The balance
 * change is only attributed to this sell when the account's transaction count moved by exactly one
 * in that block, so no other transaction of its own is mixed in.
 */
export function withEthReceived(
  state: TradeTxObserved,
  obs: TxObservation,
  change: AccountChange,
): TradeTxObserved {
  const receipt = obs.receipt;
  const unavailable = (reason: "other_transactions_in_block" | "inconsistent") => ({
    ...state,
    ethReceived: { status: "unavailable" as const, reason },
  });
  if (!receipt || receipt.l2Fee === null) return unavailable("inconsistent");
  if (change.sentAfter - change.sentBefore !== BigInt(1)) {
    return unavailable("other_transactions_in_block");
  }
  const l1Known = receipt.l1Fee !== null;
  const fee = BigInt(receipt.l2Fee) + (l1Known ? BigInt(receipt.l1Fee as string) : ZERO);
  const balanceChange = change.weiAfter - change.weiBefore;
  const wei = balanceChange + fee;
  if (wei < ZERO) return unavailable("inconsistent");
  return {
    ...state,
    ethReceived: {
      status: "measured",
      wei: wei.toString(),
      balanceChange: balanceChange.toString(),
      feePaid: fee.toString(),
      l1FeeKnown: l1Known,
    },
  };
}
