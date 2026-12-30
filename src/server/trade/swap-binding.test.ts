import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TradePoolKey, TradeQuote } from "@/lib/trade/types";
import type { BuiltTransaction, BuyPlan } from "./swap-encode";

/**
 * Engine-level checks that are redundant on the happy path, and so can only be tested by corrupting
 * the steps around them. The quote step and the transaction builder are wrapped so each test can
 * corrupt what they return; the rest of the engine and the fake chain are the real ones.
 *   - L1: the pool hook and the quoted pool id are verified at runtime
 *   - M2: the minimum output is recomputed from the quote's output and compared with the quote's
 *         own figure; the control transaction is verified as strictly as the real one
 * If one of those checks is deleted, the matching test here must fail (see the mutation notes in
 * docs/TRADE-SIMULATION.md).
 */
type Answer = { result: TradeQuote; poolKey?: TradePoolKey };
let tamper: (a: Answer) => Answer = (a) => a;
let tamperBuild: (tx: BuiltTransaction, plan: BuyPlan) => BuiltTransaction = (tx) => tx;
/** How many times the engine got as far as building calldata (a refusal before the plan builds none). */
let builds = 0;

vi.mock("./quote", async () => {
  const actual = await vi.importActual<typeof import("./quote")>("./quote");
  return {
    ...actual,
    createQuoteEngine: (deps: Parameters<typeof actual.createQuoteEngine>[0]) => {
      const real = actual.createQuoteEngine(deps);
      return {
        ...real,
        quoteOnSnapshot: async (...a: Parameters<typeof real.quoteOnSnapshot>) =>
          tamper(await real.quoteOnSnapshot(...a)),
      };
    },
  };
});

vi.mock("./swap-encode", async () => {
  const actual = await vi.importActual<typeof import("./swap-encode")>("./swap-encode");
  return {
    ...actual,
    // The engine builds through `buildTransaction`, which dispatches by side (PR B); these are buys.
    buildTransaction: (plan: BuyPlan) => {
      builds += 1;
      return tamperBuild(actual.buildTransaction(plan), plan);
    },
  };
});

import { BLOCK_TS, CONTROL_MIN, ETH_001, B, caseFor, okEngine } from "./__testing__/swap-world";

beforeEach(() => {
  tamper = (a) => a;
  tamperBuild = (tx) => tx;
  builds = 0;
});

const withKey = (change: Partial<TradePoolKey>) => (a: Answer) => ({
  ...a,
  poolKey: { ...a.poolKey!, ...change },
});

describe("the engine verifies the pool hook and the quoted pool id at runtime", () => {
  it("control: the untampered quote is simulated", async () => {
    const { run } = okEngine();
    expect((await run()).status).toBe("simulated");
  });

  it.each([
    ["another hook", withKey({ hooks: "0x000000000000000000000000000000000000dead" })],
    ["no hook", withKey({ hooks: "0x0000000000000000000000000000000000000000" })],
    ["another tick spacing", withKey({ tickSpacing: 60 })],
    ["another fee", withKey({ fee: 3000 })],
    [
      "another token as currency1",
      withKey({ currency1: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }),
    ],
    [
      "a different quoted pool id",
      (a: Answer) => ({
        ...a,
        result: { ...a.result, poolId: `0x${"ab".repeat(32)}` } as TradeQuote,
      }),
    ],
  ])("refuses to build for %s, and simulates nothing", async (_n, change) => {
    tamper = change;
    const { h, run } = okEngine();
    expect(await run()).toMatchObject({
      status: "unverifiable",
      reason: "calldata_verification_failed",
    });
    expect(h.simulations).toHaveLength(0);
  });
});

const withQuote =
  (change: (q: Record<string, unknown>) => Record<string, unknown>) => (a: Answer) => ({
    ...a,
    result: change(a.result as unknown as Record<string, unknown>) as unknown as TradeQuote,
  });

describe("M2: the minimum output is recomputed and compared with the quote's", () => {
  const out = B(caseFor(ETH_001).quote);
  const honest = ((out * B(9900)) / B(10000)).toString();

  it("control: the honest figure is accepted", async () => {
    tamper = withQuote((q) => ({ ...q }));
    expect((await okEngine().run()).status).toBe("simulated");
    expect(honest).toBe(caseFor(ETH_001).minReceived);
  });

  it.each([
    ["one wei too high", () => (B(honest) + B(1)).toString()],
    ["one wei too low", () => (B(honest) - B(1)).toString()],
    ["no slippage applied (the full output)", () => out.toString()],
    ["above the expected output", () => (out + B(1)).toString()],
    ["zero", () => "0"],
    ["slippage applied twice", () => ((B(honest) * B(9900)) / B(10000)).toString()],
  ])("rejects a quote whose minReceived is %s, before any simulation", async (_n, figure) => {
    tamper = withQuote((q) => ({ ...q, minReceived: figure() }));
    const { h, run } = okEngine();
    expect(await run()).toMatchObject({
      status: "unverifiable",
      reason: "calldata_verification_failed",
    });
    expect(h.simulations).toHaveLength(0);
  });

  it.each([
    ["another amount", { amountIn: (B(ETH_001) + B(1)).toString() }],
    ["another slippage", { slippageBps: 50 }],
  ])("rejects a quote answering %s than was requested", async (_n, change) => {
    tamper = withQuote((q) => ({ ...q, ...change }));
    const { h, run } = okEngine();
    expect(await run()).toMatchObject({ reason: "calldata_verification_failed" });
    expect(h.simulations).toHaveLength(0);
  });
});

describe("M2: the control transaction is verified as strictly as the real one", () => {
  const isControl = (plan: BuyPlan) => plan.minAmountOut === CONTROL_MIN;
  const swapTail = (data: string) => `${data.slice(0, -2)}${data.endsWith("00") ? "01" : "00"}`;

  it.each([
    [
      "another target",
      (tx: BuiltTransaction) => ({
        ...tx,
        to: "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const,
      }),
    ],
    ["another value", (tx: BuiltTransaction) => ({ ...tx, value: tx.value + B(1) })],
    [
      "one changed byte of calldata",
      (tx: BuiltTransaction) => ({ ...tx, data: swapTail(tx.data) as `0x${string}` }),
    ],
  ])("rejects a control with %s, and simulates nothing", async (_n, change) => {
    tamperBuild = (tx, plan) => (isControl(plan) ? change(tx) : tx);
    const { h, run } = okEngine();
    expect(await run()).toMatchObject({
      status: "unverifiable",
      reason: "calldata_verification_failed",
    });
    expect(h.simulations).toHaveLength(0);
  });

  it("rejects a tampered real transaction the same way (control: the checks run on both)", async () => {
    tamperBuild = (tx, plan) =>
      isControl(plan) ? tx : { ...tx, data: swapTail(tx.data) as `0x${string}` };
    const { h, run } = okEngine();
    expect(await run()).toMatchObject({ reason: "calldata_verification_failed" });
    expect(h.simulations).toHaveLength(0);
  });
});

/**
 * L-B: the engine's own bounds, each pinned. These checks are redundant on the happy path (the
 * quote step, the plan range check and the stale-chain check refuse the same inputs later or
 * earlier), so a test that only looks at the final answer cannot tell whether they still exist.
 * What tells them apart is that the engine refuses BEFORE any calldata is built (`builds === 0`),
 * and the quote's own fields are the only thing corrupted. Deleting any one clause below must make
 * exactly its test here fail (checked by mutation on a scratch copy, see docs/TRADE-SIMULATION.md).
 */
describe("L-B: each bound the engine re-checks is pinned on its own", () => {
  const refusedBeforeBuilding = async (
    reason: string,
    run: () => Promise<unknown>,
    sims: () => number,
  ) => {
    expect(await run()).toMatchObject({ status: "unverifiable", reason });
    expect(builds).toBe(0);
    expect(sims()).toBe(0);
  };

  it("control: the honest run builds and simulates", async () => {
    const { h, run } = okEngine();
    expect((await run()).status).toBe("simulated");
    expect(builds).toBe(2); // the real transaction and the control
    expect(h.simulations).toHaveLength(2);
  });

  it("a minimum that rounds to zero is refused before building (min <= 0)", async () => {
    // an expected output of 1 wei at 1% slippage gives floor(1 * 9900 / 10000) = 0, and the quote
    // agrees with that figure, so only the positivity bound can refuse it
    tamper = withQuote((q) => ({ ...q, expectedOut: "1", minReceived: "0" }));
    const { h, run } = okEngine();
    await refusedBeforeBuilding("calldata_verification_failed", run, () => h.simulations.length);
  });

  it("a negative slippage (the only way a minimum could exceed the output) is rejected before anything is built or simulated", async () => {
    const { h, run } = okEngine();
    await expect(run({ slippageBps: -100 })).rejects.toThrow(RangeError);
    expect(builds).toBe(0);
    expect(h.simulations).toHaveLength(0);
  });

  it("an amount above the policy maximum is refused at the top, with no chain read, nothing built or simulated", async () => {
    const { h, run } = okEngine();
    const big = (B(10) ** B(18) * B(2)).toString(); // 2 ETH, above the 1 ETH policy cap
    expect(await run({ amountIn: big })).toMatchObject({
      status: "refused",
      reasons: ["amount_above_limit"],
    });
    expect(builds).toBe(0);
    expect(h.simulations).toHaveLength(0);
  });

  it("a deadline already behind the pinned block is refused before building (deadline < block time)", async () => {
    // quotedAt is moved back so quotedAt + 120 < block timestamp, while expiresAt (what the
    // staleness check reads) is left alone: only the deadline bound can refuse it
    tamper = withQuote((q) => ({ ...q, quotedAt: BLOCK_TS - 1000 }));
    const { h, run } = okEngine();
    await refusedBeforeBuilding("quote_expired", run, () => h.simulations.length);
  });
});
