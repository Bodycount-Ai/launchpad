import { describe, expect, it } from "vitest";
import type { World } from "./__testing__/chain";
import { TOKEN, lc } from "./__testing__/chain";
import { B, BLOCK_TS, ROUTER, TOKENS_25K, okSellEngine } from "./__testing__/swap-world";
import { PERMIT2_APPROVAL_SECONDS } from "./config";
import { REGISTRY } from "./registry";
import { SELL_DEADLINE_SECONDS } from "./swap";

/**
 * Phase 4.5b PR C: `purpose: "send"` on a sell returns the exact transaction (only after the full
 * simulation from the sender succeeded) and the exact approvals still missing. Nothing is sent here.
 */
const DEADLINE = BLOCK_TS + SELL_DEADLINE_SECONDS;
const amount = B(TOKENS_25K);
const PERMIT2 = lc(REGISTRY.permit2.address);

async function prepared(over: Partial<World> = {}) {
  const { h, runSend } = okSellEngine(TOKENS_25K, over);
  const r = await runSend();
  if (r.status !== "sell_previewed") throw new Error(JSON.stringify(r));
  return { h, r };
}

describe("sell send: a ready sender", () => {
  it("returns the exact simulated transaction to the pinned router, value 0, and no approvals", async () => {
    const { h, r } = await prepared();
    expect(r.readiness.ready).toBe(true);
    expect(r.approvals).toEqual([]);
    expect(r.transaction).toEqual({ to: lc(ROUTER), value: "0", data: h.simulations[1].data });
    expect(r.transaction?.to).toBe(lc(REGISTRY.universalRouter.address));
    expect(r.deadline).toBe(DEADLINE);
  });

  it("a preview (no purpose) still returns no transaction and no approvals", async () => {
    const { run } = okSellEngine();
    const r = await run();
    expect(r).not.toHaveProperty("transaction");
    expect(r).not.toHaveProperty("approvals");
  });
});

describe("sell send: a sender that is not ready gets no transaction", () => {
  it("no token approval: both exact approvals, in order, for exactly the amount", async () => {
    const { h, r } = await prepared({ tokenAllowance: B(0), permit2Amount: B(0) });
    expect(r.transaction).toBeNull();
    expect(h.simulations).toHaveLength(1); // the control only
    expect(r.approvals).toEqual([
      { kind: "token_to_permit2", token: TOKEN, spender: PERMIT2, amount: TOKENS_25K },
      {
        kind: "permit2_to_router",
        token: TOKEN,
        spender: lc(ROUTER),
        amount: TOKENS_25K,
        expiration: BLOCK_TS + PERMIT2_APPROVAL_SECONDS,
      },
    ]);
  });

  it("only the Permit2 approval when the token approval is in place", async () => {
    const { r } = await prepared({ permit2Amount: amount - B(1) });
    expect(r.approvals.map((a) => a.kind)).toEqual(["permit2_to_router"]);
  });

  it("an expiring Permit2 allowance asks for a fresh Permit2 approval", async () => {
    const { r } = await prepared({ permit2Expiration: DEADLINE - 1 });
    expect(r.readiness.missing).toEqual(["permit2_allowance_expiry"]);
    expect(r.approvals.map((a) => a.kind)).toEqual(["permit2_to_router"]);
    expect(r.transaction).toBeNull();
  });

  it("too few tokens: no approvals are offered at all (approving would not help)", async () => {
    const { r } = await prepared({ balance: amount - B(1), tokenAllowance: B(0) });
    expect(r.readiness.missing).toContain("token_balance");
    expect(r.approvals).toEqual([]);
    expect(r.transaction).toBeNull();
  });
});

describe("sell send: failures stay fail-closed", () => {
  it("a failing simulation is unverifiable, with no transaction", async () => {
    const { runSend } = okSellEngine(
      TOKENS_25K,
      {},
      { simulate: () => ({ ok: false, revertData: "0x" }) },
    );
    const r = await runSend();
    expect(r.status).toBe("unverifiable");
    expect(r).not.toHaveProperty("transaction");
  });
});
