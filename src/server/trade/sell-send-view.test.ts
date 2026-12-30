import { describe, expect, it } from "vitest";
import {
  parsePreparedSell,
  parseSellFlowStatus,
  sellMinReceivedFor,
} from "@/lib/trade/sell-send-view";
import type { World } from "./__testing__/chain";
import { TOKEN } from "./__testing__/chain";
import { B, SENDER, TOKENS_25K, okSellEngine } from "./__testing__/swap-world";

/**
 * Phase 4.5b PR C: the browser's checks (src/lib/trade/sell-send-view.ts) accept exactly what the
 * server prepares for this request, and refuse any change to it. Lives with the server's test
 * harness so the input is the engine's real output, not a hand-written copy.
 */
const FORK = 31337;
const asked = (over: Partial<{ slippageBps: number; amountIn: string; chainId: number }> = {}) => ({
  token: TOKEN,
  amountIn: TOKENS_25K,
  slippageBps: 100,
  sender: SENDER.toLowerCase(),
  chainId: FORK,
  ...over,
});

async function prepared(world: Partial<World> = {}, slippageBps = 100) {
  const r = await okSellEngine(TOKENS_25K, world).runSend({ slippageBps });
  if (r.status !== "sell_previewed") throw new Error(JSON.stringify(r));
  // What index.ts adds in fork mode, through JSON as the route sends it.
  return JSON.parse(
    JSON.stringify({ ...r, status: "sell_prepared", chainId: FORK, network: "fork" }),
  ) as Record<string, unknown> & { transaction: { data: string } | null; approvals: unknown[] };
}

describe("parsePreparedSell accepts the server's own answer", () => {
  it("a ready sender: the sell transaction, no approvals", async () => {
    const p = await prepared();
    const c = parsePreparedSell(p, asked());
    expect(c).not.toBeNull();
    expect(c!.approvals).toEqual([]);
    expect(c!.transaction?.data).toBe(p.transaction!.data);
    expect(c!.minReceived).toBe(sellMinReceivedFor(c!.expectedOut, 100));
  });

  it("3% slippage is accepted and re-checked against the calldata", async () => {
    expect(parsePreparedSell(await prepared({}, 300), asked({ slippageBps: 300 }))).not.toBeNull();
  });

  it("no approvals yet: both exact approvals, no transaction", async () => {
    const p = await prepared({ tokenAllowance: B(0), permit2Amount: B(0) });
    const c = parsePreparedSell(p, asked())!;
    expect(c.transaction).toBeNull();
    expect(c.approvals.map((a) => a.kind)).toEqual(["token_to_permit2", "permit2_to_router"]);
    expect(c.approvals.every((a) => a.amount === BigInt(TOKENS_25K))).toBe(true);
  });

  it("an unlimited token approval and a maximum Permit2 approval (fork run 49850118543) still give a usable answer", async () => {
    const one = BigInt(1);
    const unlimited = (one << BigInt(256)) - one;
    const p = await prepared({ tokenAllowance: unlimited, permit2Amount: B(0) });
    const c = parsePreparedSell(p, asked())!;
    expect(c).not.toBeNull();
    expect(c.readiness.tokenAllowanceToPermit2).toBe(unlimited.toString());
    expect(c.approvals.map((a) => a.kind)).toEqual(["permit2_to_router"]);
    const max160 = (one << BigInt(160)) - one;
    const ready = parsePreparedSell(
      await prepared({ tokenAllowance: unlimited, permit2Amount: max160 }),
      asked(),
    )!;
    expect(ready).not.toBeNull();
    expect(ready.transaction).not.toBeNull();
    // Wider than the field allows is still refused.
    const p2 = await prepared();
    (p2.readiness as { tokenAllowanceToPermit2: string }).tokenAllowanceToPermit2 = (
      one << BigInt(256)
    ).toString();
    expect(parsePreparedSell(p2, asked())).toBeNull();
    const p3 = await prepared();
    (p3.readiness as { permit2Allowance: { amount: string } }).permit2Allowance.amount = (
      one << BigInt(160)
    ).toString();
    expect(parsePreparedSell(p3, asked())).toBeNull();
  });
});

describe("parsePreparedSell refuses anything else", () => {
  const flip = (data: string, word: number) => {
    const i = 10 + word * 64 + 63;
    return data.slice(0, i) + (data[i] === "0" ? "1" : "0") + data.slice(i + 1);
  };

  it.each<
    [string, (p: Record<string, unknown> & { transaction: { data: string } | null }) => void]
  >([
    ["Base's chain id", (p) => (p.chainId = 8453)],
    ["another fork's chain id", (p) => (p.chainId = 1)],
    ["no fork label", (p) => (p.network = "base")],
    ["a preview, not a prepared sell", (p) => (p.status = "sell_previewed")],
    ["another sender", (p) => (p.sender = `0x${"11".repeat(20)}`)],
    ["another amount", (p) => (p.amountIn = "1")],
    ["a looser minimum", (p) => (p.minReceived = "1")],
    ["a later deadline", (p) => (p.deadline = (p.deadline as number) + 1)],
    ["a longer validity", (p) => (p.expiresAt = (p.expiresAt as number) + 1)],
    ["another target", (p) => ((p.transaction as Record<string, unknown>).to = TOKEN)],
    ["a value", (p) => ((p.transaction as Record<string, unknown>).value = "1")],
    ["a calldata deadline", (p) => (p.transaction!.data = flip(p.transaction!.data, 2))],
    ["a calldata minimum", (p) => (p.transaction!.data = flip(p.transaction!.data, 25))],
    ["a calldata amount", (p) => (p.transaction!.data = flip(p.transaction!.data, 24))],
    ["a buy direction", (p) => (p.transaction!.data = flip(p.transaction!.data, 23))],
    ["a missing transaction for a ready sender", (p) => (p.transaction = null)],
    ["an approval that is not needed", (p) => (p.approvals = [{ kind: "token_to_permit2" }])],
  ])("%s", async (_l, change) => {
    const p = await prepared();
    change(p as never);
    expect(parsePreparedSell(p, asked())).toBeNull();
  });

  it("a transaction offered to a sender who is not ready", async () => {
    const ready = await prepared();
    const p = await prepared({ permit2Amount: B(0) });
    p.transaction = ready.transaction;
    expect(parsePreparedSell(p, asked())).toBeNull();
  });

  it.each<[string, (a: Record<string, unknown>[]) => void]>([
    [
      "an unlimited token approval",
      (a) => (a[0].amount = (BigInt(2) ** BigInt(256) - BigInt(1)).toString()),
    ],
    ["another spender", (a) => (a[0].spender = `0x${"11".repeat(20)}`)],
    ["a longer Permit2 expiry", (a) => (a[1].expiration = (a[1].expiration as number) + 1)],
    ["the approvals out of order", (a) => a.reverse()],
    ["one approval left out", (a) => a.pop()],
  ])("approvals with %s", async (_l, change) => {
    const p = await prepared({ tokenAllowance: B(0), permit2Amount: B(0) });
    change(p.approvals as Record<string, unknown>[]);
    expect(parsePreparedSell(p, asked())).toBeNull();
  });

  it("slippage above 3% is refused even if the server agreed", async () => {
    const p = await prepared();
    expect(parsePreparedSell({ ...p, slippageBps: 301 }, asked({ slippageBps: 301 }))).toBeNull();
  });
});

describe("parseSellFlowStatus", () => {
  const HASH = `0x${"ab".repeat(32)}`;
  const base = {
    status: "observed",
    hash: HASH,
    token: TOKEN,
    account: SENDER.toLowerCase(),
    blockNumber: 100,
    confirmations: 5,
    requiredConfirmations: 5,
    received: "0",
  };
  const expected = (kind: "sell" | "token_approval" | "permit2_approval") => ({
    hash: HASH,
    account: SENDER.toLowerCase(),
    token: TOKEN,
    kind,
  });
  const measured = {
    status: "measured",
    wei: "5000",
    balanceChange: "4000",
    feePaid: "1000",
    l1FeeKnown: false,
  };

  // A recognised sell carries its calldata as sent (PR #33 follow-up, M-1).
  const INPUT = `0x3593564c${"0".repeat(64 * 35)}`;

  it("accepts a confirmed sell with a measured ETH figure that adds up", () => {
    const v = {
      ...base,
      kind: "sell",
      state: "confirmed",
      tokensSent: "7",
      ethReceived: measured,
      input: INPUT,
    };
    expect(parseSellFlowStatus(v, expected("sell"))).not.toBeNull();
    expect(
      parseSellFlowStatus({ ...v, ethReceived: { ...measured, wei: "5001" } }, expected("sell")),
    ).toBeNull();
    expect(parseSellFlowStatus({ ...v, tokensSent: "0" }, expected("sell"))).toBeNull();
  });

  it("a measured figure before confirmation, or a kind mix-up, is refused", () => {
    const pending = {
      ...base,
      kind: "sell",
      state: "pending",
      tokensSent: "0",
      ethReceived: measured,
      input: INPUT,
    };
    expect(parseSellFlowStatus(pending, expected("sell"))).toBeNull();
    const ok = { ...pending, ethReceived: { status: "unavailable", reason: "not_confirmed" } };
    expect(parseSellFlowStatus(ok, expected("sell"))).not.toBeNull();
    expect(parseSellFlowStatus(ok, expected("token_approval"))).toBeNull();
  });

  it("an approval carries no sell figures", () => {
    const a = { ...base, kind: "token_approval", state: "confirmed", approved: { amount: "7" } };
    expect(parseSellFlowStatus(a, expected("token_approval"))).not.toBeNull();
    expect(parseSellFlowStatus({ ...a, tokensSent: "1" }, expected("token_approval"))).toBeNull();
    expect(parseSellFlowStatus({ ...a, received: "1" }, expected("token_approval"))).toBeNull();
  });
});

describe("parsePreparedSell on Base mainnet (owner decision 2026-12-16)", () => {
  const base = async (world: Partial<World> = {}) => ({
    ...(await prepared(world)),
    chainId: 8453,
    network: "base",
  });

  it("accepts a sell labelled Base mainnet only when the page expects Base", async () => {
    expect(parsePreparedSell(await base(), asked({ chainId: 8453 }))).not.toBeNull();
    expect(parsePreparedSell(await base(), asked())).toBeNull();
    expect(
      parsePreparedSell({ ...(await prepared()), chainId: 8453 }, asked({ chainId: 8453 })),
    ).toBeNull();
    expect(
      parsePreparedSell({ ...(await prepared()), network: "base" }, asked({ chainId: FORK })),
    ).toBeNull();
  });

  it("still asks for exact approvals and refuses a looser minimum on Base", async () => {
    const c = parsePreparedSell(
      await base({ tokenAllowance: B(0), permit2Amount: B(0) }),
      asked({ chainId: 8453 }),
    );
    expect(c).not.toBeNull();
    expect(c!.approvals.length).toBe(2);
    expect(
      parsePreparedSell({ ...(await base()), minReceived: "1" }, asked({ chainId: 8453 })),
    ).toBeNull();
  });
});
