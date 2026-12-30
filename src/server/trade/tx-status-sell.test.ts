import { beforeAll, describe, expect, it } from "vitest";
import { PIN_DEPTH } from "./chain-rpc";
import { PERMIT2_APPROVAL_SECONDS } from "./config";
import { REGISTRY } from "./registry";
import type { AccountChange, TxObservation } from "./tx-answer";
import {
  APPROVAL_TOPIC,
  PERMIT2_APPROVAL_TOPIC,
  PERMIT2_APPROVE_SELECTOR,
  TOKEN_APPROVE_SELECTOR,
  TRANSFER_TOPIC,
  isPermit2Revoke,
  isPreparedSell,
  isTokenRevoke,
  permit2ApprovalTerms,
  tokenApprovalAmount,
  txStateFor,
  withEthReceived,
} from "./tx-status";
import {
  outstandingFrom,
  parseSellFlowStatus,
  revocationsNeeded,
  sentTermsDifferences,
  type CheckedSell,
  type PreparedTerms,
  type SellFlowKind,
} from "@/lib/trade/sell-send-view";
import type { TradeTxObserved } from "@/lib/trade/types";
import { BLOCK_TS, SENDER, TOKENS_25K, okSellEngine } from "./__testing__/swap-world";
import { TOKEN } from "./__testing__/chain";

/** Phase 4.5b PR C: following a sell and its two approvals, read-only. */
const HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
const BLOCK_HASH = `0x${"12".repeat(32)}` as `0x${string}`;
const ROUTER = REGISTRY.universalRouter.address.toLowerCase() as `0x${string}`;
const PERMIT2 = REGISTRY.permit2.address.toLowerCase() as `0x${string}`;
const ACCOUNT = SENDER.toLowerCase() as `0x${string}`;
const OTHER = "0x00000000000000000000000000000000000abc12" as `0x${string}`;
const AMOUNT = BigInt(TOKENS_25K);
const EXPIRY = BigInt(BLOCK_TS + PERMIT2_APPROVAL_SECONDS);
const w = (n: bigint) => n.toString(16).padStart(64, "0");
const aw = (a: string) => `${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
const hex = (v: string) => v as `0x${string}`;
const topic = (a: string) => hex(`0x${aw(a)}`);

let SELL_DATA: `0x${string}`;
beforeAll(async () => {
  const r = await okSellEngine().runSend();
  if (r.status !== "sell_previewed" || !r.transaction) throw new Error("no sell");
  SELL_DATA = r.transaction.data;
});

type Tx = NonNullable<TxObservation["tx"]>;
type Receipt = NonNullable<TxObservation["receipt"]>;
const tx = (over: Partial<Tx> = {}): Tx => ({
  hash: HASH,
  from: ACCOUNT,
  to: ROUTER,
  value: "0",
  input: SELL_DATA,
  blockHash: BLOCK_HASH,
  blockNumber: "100",
  ...over,
});
const tokenApprovalTx = (amount = AMOUNT, spender: string = PERMIT2): Tx =>
  tx({ to: TOKEN, input: hex(`${TOKEN_APPROVE_SELECTOR}${aw(spender)}${w(amount)}`) });
const permit2Tx = (amount = AMOUNT, expiry = EXPIRY, spender: string = ROUTER): Tx =>
  tx({
    to: PERMIT2,
    input:
      `${PERMIT2_APPROVE_SELECTOR}${aw(TOKEN)}${aw(spender)}${w(amount)}${w(expiry)}` as `0x${string}`,
  });
const receipt = (logs: Receipt["logs"], over: Partial<Receipt> = {}): Receipt => ({
  transactionHash: HASH,
  blockHash: BLOCK_HASH,
  blockNumber: "100",
  succeeded: true,
  logs,
  l2Fee: "1000",
  l1Fee: null,
  ...over,
});
const sellLog = (amount = AMOUNT, from: string = ACCOUNT) => ({
  address: TOKEN,
  topics: [hex(TRANSFER_TOPIC), topic(from), topic(`0x${"00".repeat(19)}01`)],
  data: hex(`0x${w(amount)}`),
});
const tokenApprovalLog = (amount = AMOUNT) => ({
  address: TOKEN,
  topics: [hex(APPROVAL_TOPIC), topic(ACCOUNT), topic(PERMIT2)],
  data: hex(`0x${w(amount)}`),
});
const permit2Log = (amount = AMOUNT, expiry = EXPIRY) => ({
  address: PERMIT2,
  topics: [hex(PERMIT2_APPROVAL_TOPIC), topic(ACCOUNT), topic(TOKEN), topic(ROUTER)],
  data: hex(`0x${w(amount)}${w(expiry)}`),
});
const obs = (
  t: Tx | null,
  r: Receipt | null,
  head = BigInt(100 + PIN_DEPTH - 1),
): TxObservation => ({
  tx: t,
  receipt: r,
  canonical: r !== null,
  head,
});

describe("what counts as the transaction that was prepared", () => {
  it("a sell of this token for ETH through the router, from the account, with value 0", () => {
    expect(isPreparedSell(tx(), ACCOUNT, TOKEN)).toBe(true);
    expect(isPreparedSell(tx({ from: OTHER }), ACCOUNT, TOKEN)).toBe(false);
    expect(isPreparedSell(tx({ to: TOKEN }), ACCOUNT, TOKEN)).toBe(false);
    expect(isPreparedSell(tx({ value: "1" }), ACCOUNT, TOKEN)).toBe(false);
    expect(isPreparedSell(tx(), ACCOUNT, OTHER)).toBe(false);
  });

  it("an exact token approval of Permit2 only", () => {
    expect(tokenApprovalAmount(tokenApprovalTx(), ACCOUNT, TOKEN)).toBe(AMOUNT);
    expect(tokenApprovalAmount(tokenApprovalTx(AMOUNT, ROUTER), ACCOUNT, TOKEN)).toBeNull();
    expect(tokenApprovalAmount(tokenApprovalTx(BigInt(0)), ACCOUNT, TOKEN)).toBeNull();
    expect(tokenApprovalAmount(tokenApprovalTx(), OTHER, TOKEN)).toBeNull();
  });

  it("an exact Permit2 approval of the pinned router only", () => {
    expect(permit2ApprovalTerms(permit2Tx(), ACCOUNT, TOKEN)).toEqual({
      amount: AMOUNT,
      expiration: EXPIRY,
    });
    expect(permit2ApprovalTerms(permit2Tx(AMOUNT, EXPIRY, OTHER), ACCOUNT, TOKEN)).toBeNull();
    expect(permit2ApprovalTerms(permit2Tx(AMOUNT, BigInt(0)), ACCOUNT, TOKEN)).toBeNull();
    expect(permit2ApprovalTerms(permit2Tx(BigInt(1) << BigInt(160)), ACCOUNT, TOKEN)).toBeNull();
  });
});

describe("txStateFor: a sell", () => {
  const state = (o: TxObservation) => txStateFor("sell", o, HASH, ACCOUNT, TOKEN);

  it("not found, pending, mismatch, failed", () => {
    expect(state(obs(null, null)).state).toBe("not_found");
    expect(state(obs(tx({ blockHash: null }), null)).state).toBe("pending");
    expect(state(obs(tx({ from: OTHER }), null)).state).toBe("mismatch");
    expect(state(obs(tx(), receipt([], { succeeded: false }))).state).toBe("failed");
  });

  it("is confirmed only at the pin depth and with tokens leaving the account", () => {
    const deep = state(obs(tx(), receipt([sellLog()])));
    expect(deep).toMatchObject({
      kind: "sell",
      state: "confirmed",
      tokensSent: TOKENS_25K,
      received: "0",
      ethReceived: { status: "unavailable", reason: "not_confirmed" },
    });
    expect(state(obs(tx(), receipt([sellLog()]), BigInt(100))).state).toBe("included");
    expect(state(obs(tx(), receipt([sellLog(AMOUNT, OTHER)]))).state).toBe("included");
    expect(state(obs(tx(), receipt([]))).state).toBe("included");
  });

  it("is not canonical when the receipt's block was replaced", () => {
    expect(state({ ...obs(tx(), receipt([sellLog()])), canonical: false }).state).toBe(
      "not_canonical",
    );
  });
});

describe("txStateFor: the approvals", () => {
  it("a token approval is confirmed by its exact Approval event", () => {
    const s = (logs: Receipt["logs"]) =>
      txStateFor("token_approval", obs(tokenApprovalTx(), receipt(logs)), HASH, ACCOUNT, TOKEN);
    expect(s([tokenApprovalLog()])).toMatchObject({ kind: "token_approval", state: "confirmed" });
    expect(s([tokenApprovalLog()])).not.toHaveProperty("ethReceived");
    expect(s([tokenApprovalLog(AMOUNT - BigInt(1))]).state).toBe("included");
    expect(s([]).state).toBe("included");
  });

  it("a Permit2 approval is confirmed by its exact Permit2 Approval event", () => {
    const s = (logs: Receipt["logs"]) =>
      txStateFor("permit2_approval", obs(permit2Tx(), receipt(logs)), HASH, ACCOUNT, TOKEN);
    expect(s([permit2Log()]).state).toBe("confirmed");
    expect(s([permit2Log(AMOUNT, EXPIRY + BigInt(1))]).state).toBe("included");
  });

  it("a transaction of another kind is a mismatch", () => {
    expect(txStateFor("token_approval", obs(tx(), null), HASH, ACCOUNT, TOKEN).state).toBe(
      "mismatch",
    );
    expect(
      txStateFor("permit2_approval", obs(tokenApprovalTx(), null), HASH, ACCOUNT, TOKEN).state,
    ).toBe("mismatch");
    expect(txStateFor("sell", obs(permit2Tx(), null), HASH, ACCOUNT, TOKEN).state).toBe("mismatch");
  });
});

describe("withEthReceived", () => {
  const confirmed = (r = receipt([sellLog()])) => {
    const o = obs(tx(), r);
    return { o, s: txStateFor("sell", o, HASH, ACCOUNT, TOKEN) };
  };
  const change = (over: Partial<AccountChange> = {}): AccountChange => ({
    weiBefore: BigInt(5_000),
    weiAfter: BigInt(9_000),
    sentBefore: BigInt(7),
    sentAfter: BigInt(8),
    ...over,
  });

  it("is the balance change plus the fee paid, when only this transaction was sent", () => {
    const { o, s } = confirmed();
    expect(withEthReceived(s, o, change()).ethReceived).toEqual({
      status: "measured",
      wei: "5000",
      balanceChange: "4000",
      feePaid: "1000",
      l1FeeKnown: false,
    });
    const l1 = confirmed(receipt([sellLog()], { l1Fee: "250" }));
    expect(withEthReceived(l1.s, l1.o, change()).ethReceived).toMatchObject({
      wei: "5250",
      feePaid: "1250",
      l1FeeKnown: true,
    });
  });

  it("is unavailable when the account sent other transactions in the same block", () => {
    const { o, s } = confirmed();
    expect(withEthReceived(s, o, change({ sentAfter: BigInt(9) })).ethReceived).toEqual({
      status: "unavailable",
      reason: "other_transactions_in_block",
    });
  });

  it("is unavailable when the figures do not add up or the fee is unknown", () => {
    const { o, s } = confirmed();
    expect(withEthReceived(s, o, change({ weiAfter: BigInt(0) })).ethReceived).toMatchObject({
      status: "unavailable",
      reason: "inconsistent",
    });
    const noFee = confirmed(receipt([sellLog()], { l2Fee: null }));
    expect(withEthReceived(noFee.s, noFee.o, change()).ethReceived).toMatchObject({
      reason: "inconsistent",
    });
  });
});

// ---- PR #33 review follow-up: M-1 (sent terms compared with prepared) and M-2 (revocations) ----

/** The server's answer, through JSON as the route sends it, then the browser's own checks. */
function throughTheBrowser(kind: SellFlowKind, o: TxObservation): TradeTxObserved {
  let state = txStateFor(kind, o, HASH, ACCOUNT, TOKEN);
  // As index.ts does: a confirmed sell also gets its measured ETH.
  if (kind === "sell" && state.state === "confirmed") {
    const change = {
      weiBefore: BigInt(0),
      weiAfter: BigInt(5000),
      sentBefore: BigInt(0),
      sentAfter: BigInt(1),
    };
    state = withEthReceived(state, o, change);
  }
  const answer = JSON.parse(JSON.stringify(state));
  const parsed = parseSellFlowStatus(answer, { hash: HASH, account: ACCOUNT, token: TOKEN, kind });
  if (!parsed) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return parsed;
}
const setWord = (data: string, i: number, value: bigint) =>
  hex(`${data.slice(0, 10 + i * 64)}${w(value)}${data.slice(10 + (i + 1) * 64)}`);
const word = (data: string, i: number) => BigInt(`0x${data.slice(10 + i * 64, 10 + i * 64 + 64)}`);
const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);
const UINT160_MAX = (BigInt(1) << BigInt(160)) - BigInt(1);
const UINT48_MAX = (BigInt(1) << BigInt(48)) - BigInt(1);

describe("M-1: what was sent is reported and compared with what was prepared", () => {
  const exactToken: PreparedTerms = { kind: "token_approval", amount: AMOUNT };
  const exactPermit2: PreparedTerms = {
    kind: "permit2_approval",
    amount: AMOUNT,
    expiration: Number(EXPIRY),
  };

  it("an exact token approval reads as exactly the prepared one", () => {
    const s = throughTheBrowser(
      "token_approval",
      obs(tokenApprovalTx(), receipt([tokenApprovalLog()])),
    );
    expect(s.state).toBe("confirmed");
    expect(s.approved).toEqual({ amount: TOKENS_25K });
    expect(sentTermsDifferences(exactToken, s)).toEqual([]);
  });

  it("a wallet-edited token approval (E-A: unlimited) is confirmed on the chain but reported as different", () => {
    const t = tokenApprovalTx(UINT256_MAX);
    const s = throughTheBrowser("token_approval", obs(t, receipt([tokenApprovalLog(UINT256_MAX)])));
    expect(s.state).toBe("confirmed");
    expect(sentTermsDifferences(exactToken, s)).toEqual([
      { field: "amount", prepared: TOKENS_25K, sent: UINT256_MAX.toString() },
    ]);
    // Smaller than prepared is also different (the next prepare then asks again).
    const smaller = throughTheBrowser(
      "token_approval",
      obs(tokenApprovalTx(AMOUNT - BigInt(1)), null),
    );
    expect(smaller.state).toBe("pending");
    expect(sentTermsDifferences(exactToken, smaller)).toHaveLength(1);
  });

  it("an exact Permit2 approval reads as exactly the prepared one", () => {
    const s = throughTheBrowser("permit2_approval", obs(permit2Tx(), receipt([permit2Log()])));
    expect(s.approved).toEqual({ amount: TOKENS_25K, expiration: Number(EXPIRY) });
    expect(sentTermsDifferences(exactPermit2, s)).toEqual([]);
  });

  it("a wallet-edited Permit2 approval (E-B: maximum amount, furthest expiry) is reported as different", () => {
    const amount = UINT160_MAX;
    const s = throughTheBrowser(
      "permit2_approval",
      obs(permit2Tx(amount, UINT48_MAX), receipt([permit2Log(amount, UINT48_MAX)])),
    );
    expect(s.state).toBe("confirmed");
    expect(sentTermsDifferences(exactPermit2, s)).toEqual([
      { field: "amount", prepared: TOKENS_25K, sent: amount.toString() },
      { field: "expiration", prepared: Number(EXPIRY), sent: Number(UINT48_MAX) },
    ]);
    // Only the expiry edited.
    const later = throughTheBrowser(
      "permit2_approval",
      obs(permit2Tx(AMOUNT, EXPIRY + BigInt(60)), null),
    );
    expect(sentTermsDifferences(exactPermit2, later)).toEqual([
      { field: "expiration", prepared: Number(EXPIRY), sent: Number(EXPIRY) + 60 },
    ]);
  });

  it("the exact prepared sell reads as exactly the prepared one; its calldata comes back", () => {
    const s = throughTheBrowser("sell", obs(tx(), receipt([sellLog()])));
    expect(s.input).toBe(SELL_DATA);
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, s)).toEqual([]);
  });

  it("a sell with an edited minimum and deadline (E-C) is reported as different", () => {
    const min = word(SELL_DATA, 25);
    const deadline = word(SELL_DATA, 2);
    let edited = setWord(SELL_DATA, 25, BigInt(1));
    edited = setWord(edited, 34, BigInt(1));
    edited = setWord(edited, 2, deadline + BigInt(3600));
    const s = throughTheBrowser("sell", obs(tx({ input: edited }), receipt([sellLog()])));
    expect(s.state).toBe("confirmed");
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, s)).toEqual([
      { field: "min_received", prepared: min.toString(), sent: "1" },
      { field: "deadline", prepared: Number(deadline), sent: Number(deadline) + 3600 },
    ]);
  });

  it("a sell with an edited amount, or any other edited word, is reported as different", () => {
    let more = setWord(SELL_DATA, 24, AMOUNT * BigInt(2));
    more = setWord(more, 31, AMOUNT * BigInt(2));
    const s = throughTheBrowser("sell", obs(tx({ input: more }), null));
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, s)).toEqual([
      { field: "amount_in", prepared: TOKENS_25K, sent: (AMOUNT * BigInt(2)).toString() },
    ]);
    // Another pool's hook (word 22): still a sell of this token for ETH, but not the prepared one.
    const hook = setWord(SELL_DATA, 22, BigInt(OTHER));
    const h = throughTheBrowser("sell", obs(tx({ input: hook }), null));
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, h)).toEqual([
      { field: "other_data" },
    ]);
    // An edited hook beside an edited minimum: both reported, the named edit hides nothing.
    const both = setWord(
      setWord(setWord(SELL_DATA, 22, BigInt(OTHER)), 25, BigInt(1)),
      34,
      BigInt(1),
    );
    const b = throughTheBrowser("sell", obs(tx({ input: both }), null));
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, b)).toEqual([
      { field: "min_received", prepared: word(SELL_DATA, 25).toString(), sent: "1" },
      { field: "other_data" },
    ]);
  });

  it("nothing is compared until the transaction is recognised as that kind", () => {
    const missing = throughTheBrowser("token_approval", obs(null, null));
    expect(missing.approved).toBeUndefined();
    expect(sentTermsDifferences(exactToken, missing)).toBeNull();
    const other = throughTheBrowser("sell", obs(permit2Tx(), null));
    expect(other.state).toBe("mismatch");
    expect(other.input).toBeUndefined();
    expect(sentTermsDifferences({ kind: "sell", data: SELL_DATA }, other)).toBeNull();
  });

  it("the browser refuses answers whose reported terms are missing or out of place", () => {
    const answer = (kind: SellFlowKind, o: TxObservation) =>
      JSON.parse(JSON.stringify(txStateFor(kind, o, HASH, ACCOUNT, TOKEN))) as Record<
        string,
        unknown
      >;
    const ask = (kind: SellFlowKind) => ({ hash: HASH, account: ACCOUNT, token: TOKEN, kind });
    const a = answer("token_approval", obs(tokenApprovalTx(), receipt([tokenApprovalLog()])));
    expect(parseSellFlowStatus({ ...a, approved: undefined }, ask("token_approval"))).toBeNull();
    expect(
      parseSellFlowStatus({ ...a, approved: { amount: "0" } }, ask("token_approval")),
    ).toBeNull();
    expect(
      parseSellFlowStatus(
        { ...a, approved: { amount: "1", expiration: 5 } },
        ask("token_approval"),
      ),
    ).toBeNull();
    expect(parseSellFlowStatus({ ...a, input: SELL_DATA }, ask("token_approval"))).toBeNull();
    const p = answer("permit2_approval", obs(permit2Tx(), null));
    expect(
      parseSellFlowStatus({ ...p, approved: { amount: TOKENS_25K } }, ask("permit2_approval")),
    ).toBeNull();
    const sell = answer("sell", obs(tx(), null));
    expect(parseSellFlowStatus({ ...sell, input: undefined }, ask("sell"))).toBeNull();
    expect(parseSellFlowStatus({ ...sell, input: SELL_DATA.slice(0, -2) }, ask("sell"))).toBeNull();
    expect(parseSellFlowStatus({ ...sell, approved: { amount: "1" } }, ask("sell"))).toBeNull();
    const gone = answer("sell", obs(null, null));
    expect(parseSellFlowStatus({ ...gone, input: SELL_DATA }, ask("sell"))).toBeNull();
  });
});

describe("M-2: the two revocations, exactly zero", () => {
  const tokenRevokeTx = () => tokenApprovalTx(BigInt(0));
  const permit2RevokeTx = (expiry = BigInt(0)) => permit2Tx(BigInt(0), expiry);

  it("recognises only an approve of Permit2 for zero, and of the router for zero with expiry zero", () => {
    expect(isTokenRevoke(tokenRevokeTx(), ACCOUNT, TOKEN)).toBe(true);
    expect(isTokenRevoke(tokenApprovalTx(), ACCOUNT, TOKEN)).toBe(false);
    expect(isTokenRevoke(tokenApprovalTx(BigInt(0), ROUTER), ACCOUNT, TOKEN)).toBe(false);
    expect(isTokenRevoke(tokenRevokeTx(), OTHER, TOKEN)).toBe(false);
    expect(isPermit2Revoke(permit2RevokeTx(), ACCOUNT, TOKEN)).toBe(true);
    expect(isPermit2Revoke(permit2RevokeTx(EXPIRY), ACCOUNT, TOKEN)).toBe(false);
    expect(isPermit2Revoke(permit2Tx(), ACCOUNT, TOKEN)).toBe(false);
    expect(isPermit2Revoke(permit2Tx(BigInt(0), BigInt(0), OTHER), ACCOUNT, TOKEN)).toBe(false);
    // The approval kinds still refuse zero.
    expect(tokenApprovalAmount(tokenRevokeTx(), ACCOUNT, TOKEN)).toBeNull();
    expect(permit2ApprovalTerms(permit2RevokeTx(), ACCOUNT, TOKEN)).toBeNull();
  });

  it("a token revocation is confirmed by its Approval event for zero", () => {
    const s = throughTheBrowser(
      "token_revoke",
      obs(tokenRevokeTx(), receipt([tokenApprovalLog(BigInt(0))])),
    );
    expect(s).toMatchObject({
      kind: "token_revoke",
      state: "confirmed",
      approved: { amount: "0" },
    });
    expect(sentTermsDifferences({ kind: "token_revoke" }, s)).toEqual([]);
    const noEvent = throughTheBrowser("token_revoke", obs(tokenRevokeTx(), receipt([])));
    expect(noEvent.state).toBe("included");
    // An approval for an amount is not a revocation.
    expect(throughTheBrowser("token_revoke", obs(tokenApprovalTx(), null)).state).toBe("mismatch");
  });

  it("a Permit2 revocation is confirmed by its Permit2 Approval event for (0, 0)", () => {
    const s = throughTheBrowser(
      "permit2_revoke",
      obs(permit2RevokeTx(), receipt([permit2Log(BigInt(0), BigInt(0))])),
    );
    expect(s).toMatchObject({ state: "confirmed", approved: { amount: "0", expiration: 0 } });
    expect(throughTheBrowser("permit2_revoke", obs(permit2RevokeTx(EXPIRY), null)).state).toBe(
      "mismatch",
    );
  });
});

describe("M-2: what is still approved, from the last prepared sell's readiness", () => {
  const sellWith = (token: string, amount: string, expiration: number): CheckedSell =>
    ({
      blockTimestamp: BLOCK_TS,
      readiness: {
        tokenAllowanceToPermit2: token,
        permit2Allowance: { amount, expiration, nonce: 0 },
      },
    }) as unknown as CheckedSell;

  it("lists the token approval whenever above zero, and Permit2's while it has not lapsed", () => {
    const live = outstandingFrom(sellWith(TOKENS_25K, TOKENS_25K, BLOCK_TS + 1800));
    expect(revocationsNeeded(live)).toEqual(["token_revoke", "permit2_revoke"]);
    expect(
      revocationsNeeded(outstandingFrom(sellWith(TOKENS_25K, TOKENS_25K, BLOCK_TS - 1))),
    ).toEqual(["token_revoke"]);
    expect(revocationsNeeded(outstandingFrom(sellWith(TOKENS_25K, TOKENS_25K, BLOCK_TS)))).toEqual([
      "token_revoke",
      "permit2_revoke",
    ]);
    expect(revocationsNeeded(outstandingFrom(sellWith("0", "0", BLOCK_TS + 1800)))).toEqual([]);
    expect(revocationsNeeded(outstandingFrom(sellWith("0", "5", BLOCK_TS + 1800)))).toEqual([
      "permit2_revoke",
    ]);
  });
});
