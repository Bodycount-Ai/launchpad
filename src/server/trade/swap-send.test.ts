import { describe, expect, it } from "vitest";
import { SEND_DEADLINE_SECONDS, SEND_SLIPPAGE_MAX_BPS } from "./config";
import { DEADLINE_SECONDS } from "./swap";
import { decodeBuyCalldata } from "./swap-encode";
import { BLOCK_TS, ETH_001, NOW_MS, okEngine } from "./__testing__/swap-world";

/** Phase 4.5b PR A, owner decision D2: the tighter rules for a simulation that is to be sent. */
describe("createSwapEngine: purpose send (D2)", () => {
  it("the limits are the approved ones", () => {
    expect(SEND_SLIPPAGE_MAX_BPS).toBe(300);
    expect(SEND_DEADLINE_SECONDS).toBe(60);
  });

  it("the deadline is 60 s after the simulated block's timestamp, in the calldata too", async () => {
    const { h, run } = okEngine();
    const r = await run({ purpose: "send" });
    if (r.status !== "simulated") throw new Error(`not simulated: ${JSON.stringify(r)}`);
    expect(r.deadline).toBe(BLOCK_TS + 60);
    expect(r.block.timestamp).toBe(BLOCK_TS);
    expect(decodeBuyCalldata(r.transaction.data)!.deadline).toBe(BigInt(BLOCK_TS + 60));
    // still a fresh simulation, with the control run
    expect(h.snapshots).toBe(1);
    expect(h.simulations).toHaveLength(2);
    expect(r.validForSeconds).toBeLessThanOrEqual(15);
  });

  it("a preview keeps the Phase 4.3 deadline", async () => {
    const r = await okEngine().run();
    if (r.status !== "simulated") throw new Error("not simulated");
    expect(r.deadline).toBe(r.quotedAt + DEADLINE_SECONDS);
  });

  it.each([10, 100, 300])("allows slippage %i bps for a send", async (bps) => {
    const r = await okEngine().run({ purpose: "send", slippageBps: bps });
    expect(r.status).toBe("simulated");
  });

  it.each([301, 500, 1000])("refuses slippage %i bps for a send before any read", async (bps) => {
    const { h, run } = okEngine();
    await expect(run({ purpose: "send", slippageBps: bps })).rejects.toThrow(RangeError);
    expect(h.snapshots).toBe(0);
    expect(h.simulations).toHaveLength(0);
  });

  it("refuses a send whose deadline has already passed on the clock", async () => {
    // the block is still within the 60 s staleness window, but block + 60 s is behind the clock
    const { run } = okEngine(ETH_001, { now: (BLOCK_TS + 61) * 1000 });
    const r = await run({ purpose: "send" });
    expect(r).toMatchObject({ status: "unverifiable" });
  });

  it("the default test clock is inside the window", () => {
    expect(NOW_MS / 1000).toBeLessThan(BLOCK_TS + 60);
  });

  it("normal mode still needs two endpoints; fork mode (minEndpoints 1) simulates on its one", async () => {
    expect(await okEngine(ETH_001, { endpointCount: 1 }).run({ purpose: "send" })).toMatchObject({
      status: "unverifiable",
      reason: "insufficient_endpoints",
    });
    const fork = await okEngine(ETH_001, { endpointCount: 1, minEndpoints: 1 }).run({
      purpose: "send",
    });
    expect(fork.status).toBe("simulated");
  });
});
