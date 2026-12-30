import { keccak256 } from "viem";
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { TradeSellPreview, TradeSellPreviewed } from "@/lib/trade/types";
import { minReceived } from "./quote-math";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import { SELL_DEADLINE_SECONDS } from "./swap";
import { decodeSellCalldata } from "./swap-encode";
import { FAKE_REGISTRY, TOKEN, correctId, lc } from "./__testing__/chain";
import type { HarnessOptions, World } from "./__testing__/chain";
import type { CallOutcome } from "./reader";
import {
  B,
  BLOCK_TS,
  CONTROL_MIN,
  ENTRIES,
  PERMIT2_ENTRY,
  ROUTER,
  ROUTER_ENTRY,
  SENDER,
  TOKENS_25K,
  okEngine,
  okSellEngine,
  sellEngine,
  sellOut,
  sellRouterModel,
  sellSpot,
  sellWorld,
  tooLittle,
} from "./__testing__/swap-world";

/**
 * The read-only SELL preview (Phase 4.5b PR B) on the recorded CLANK pool state. The recording has
 * no sell cases, so the Quoter's answer is synthetic (spot less the 2% sell tax and 0.1% impact);
 * every other answer is the fake chain's. Nothing here is signed, sent or approved.
 */

const out = sellOut();
const min = minReceived(out, 100);
const DEADLINE = BLOCK_TS + SELL_DEADLINE_SECONDS;
const sel = (sig: string) => keccak256(new TextEncoder().encode(sig)).slice(2, 10);

function previewed(r: TradeSellPreview): TradeSellPreviewed {
  if (r.status !== "sell_previewed") throw new Error(`not previewed: ${JSON.stringify(r)}`);
  return r;
}

describe("sell preview: a ready sender", () => {
  it("quotes, verifies the calldata, reproduces the quote in the control and runs the sell", async () => {
    const { h, run } = okSellEngine();
    const r = previewed(await run());
    expect(r).toMatchObject({
      status: "sell_previewed",
      token: TOKEN,
      chainId: 8453,
      pair: "ETH",
      side: "sell",
      mode: "exact_input",
      sender: SENDER,
      amountIn: TOKENS_25K,
      expectedOut: out.toString(),
      minReceived: min.toString(),
      spotOut: sellSpot().toString(),
      slippageBps: 100,
      deadline: DEADLINE,
      validForSeconds: 15,
      priceImpactBps: null,
      warnings: [],
      simulation: {
        control: "reproduced_quote",
        full: "succeeded",
        simulatedOut: out.toString(),
        endpoints: 2,
      },
      readiness: { missing: [], ready: true, balance: TOKENS_25K },
    });
    expect(r.totalShortfallBps).toBeGreaterThanOrEqual(210);
    expect(r.totalShortfallBps).toBeLessThanOrEqual(211);
    expect(r.decoded).toEqual({
      command: "V4_SWAP",
      actions: ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"],
      amountIn: TOKENS_25K,
      minAmountOut: min.toString(),
      deadline: DEADLINE,
      recipient: "transaction sender",
      payer: "transaction sender via Permit2",
    });
    // the sell tax is what is shown, never the buy tax
    expect(r.fees).toEqual({ combinedBps: 200, quoteBps: 200, burnBps: 0, surchargeBps: 0 });
    // no raw transaction leaves the server for a sell
    expect(r).not.toHaveProperty("transaction");
    expect(r.checks).toEqual(
      expect.arrayContaining([
        "sell_fee_rates_consistent",
        "sell_tax_within_policy",
        "output_within_spot_value",
        "shortfall_within_policy",
        "router_code_fresh",
        "calldata_matches_independent_layout",
        "control_simulation_reproduces_quote",
        "permit2_code_fresh",
        "sender_position_read",
        "simulation_succeeded_on_every_endpoint",
        "deadline_leaves_quote_validity",
        "quote_still_valid",
      ]),
    );
    // one snapshot; the control first, then the exact transaction; no ETH in either
    expect(h.snapshots).toBe(1);
    expect(h.simulations).toHaveLength(2);
    for (const s of h.simulations) {
      expect(s).toMatchObject({ from: SENDER, to: ROUTER, value: B(0) });
    }
    const control = decodeSellCalldata(h.simulations[0].data)!;
    const final = decodeSellCalldata(h.simulations[1].data)!;
    expect(control.swapAmountOutMinimum).toBe(CONTROL_MIN);
    expect(final).toMatchObject({
      zeroForOne: false,
      swapAmountIn: B(TOKENS_25K),
      swapAmountOutMinimum: min,
      settleCurrency: TOKEN,
      settleMaxAmount: B(TOKENS_25K),
      takeCurrency: ZERO_ADDRESS,
      takeMinAmount: min,
      deadline: B(DEADLINE),
    });
    // the Quoter was asked for a sell of exactly this amount
    expect(h.quoteCalls).toHaveLength(1);
    expect((h.quoteCalls[0].args as unknown as [Record<string, unknown>])[0]).toMatchObject({
      zeroForOne: false,
      exactAmount: B(TOKENS_25K),
    });
  });

  it("reads the hook's SELL rates (isBuy false), not the buy rates", async () => {
    const { h, run } = okSellEngine();
    previewed(await run());
    const batches = h.calls.filter((c) => lc(c.to) === lc(REGISTRY.multicall3.address));
    const asked = batches.map((c) => c.data).join("");
    const poolId = correctId(ZERO_ADDRESS).slice(2);
    // effectiveFeeRates(poolId, false): the selector, the pool id and a zero word
    const rates = sel("effectiveFeeRates(bytes32,bool)");
    expect(asked).toContain(`${rates}${poolId}${"0".repeat(64)}`);
    expect(asked).toContain(`${rates}${poolId}${"0".repeat(63)}1`);
  });

  it("a BUY does not read the sell rates (its path is unchanged)", async () => {
    const { h, run } = okEngine();
    expect((await run()).status).toBe("simulated");
    const asked = h.calls.map((c) => c.data).join("");
    const rates = sel("effectiveFeeRates(bytes32,bool)");
    const poolId = correctId(ZERO_ADDRESS).slice(2);
    expect(asked).not.toContain(`${rates}${poolId}${"0".repeat(64)}`);
    expect(asked).toContain(`${rates}${poolId}${"0".repeat(63)}1`);
  });

  it("accepts up to the 3% maximum slippage and recomputes the minimum", async () => {
    const { run } = okSellEngine();
    const r = previewed(await run({ slippageBps: 300 }));
    expect(r.minReceived).toBe(minReceived(out, 300).toString());
  });

  it("accepts an allowance that expires exactly at the deadline", async () => {
    const { run } = okSellEngine(TOKENS_25K, { permit2Expiration: DEADLINE });
    expect(previewed(await run()).readiness.ready).toBe(true);
  });
});

describe("sell preview: a sender that is not ready", () => {
  const amount = B(TOKENS_25K);
  it.each<[string, Partial<World>, string[]]>([
    ["too few tokens", { balance: amount - B(1) }, ["token_balance"]],
    ["no approval to Permit2", { tokenAllowance: B(0) }, ["token_approval_to_permit2"]],
    ["too little Permit2 allowance", { permit2Amount: amount - B(1) }, ["permit2_allowance"]],
    [
      "an expiring Permit2 allowance",
      { permit2Expiration: DEADLINE - 1 },
      ["permit2_allowance_expiry"],
    ],
    [
      "nothing at all",
      { balance: B(0), tokenAllowance: B(0), permit2Amount: B(0), permit2Expiration: 0 },
      ["token_balance", "token_approval_to_permit2", "permit2_allowance"],
    ],
  ])("%s: says what is missing and runs only the control", async (_n, over, missing) => {
    const { h, run } = okSellEngine(TOKENS_25K, over);
    const r = previewed(await run());
    expect(r.readiness).toMatchObject({ missing, ready: false });
    expect(r.simulation).toMatchObject({ control: "reproduced_quote", full: "skipped_not_ready" });
    expect(r.checks).not.toContain("simulation_succeeded_on_every_endpoint");
    expect(h.simulations).toHaveLength(1);
    expect(decodeSellCalldata(h.simulations[0].data)!.swapAmountOutMinimum).toBe(CONTROL_MIN);
  });

  it("reports the raw allowance figures it read", async () => {
    const { run } = okSellEngine(TOKENS_25K, {
      permit2Amount: B(7),
      permit2Expiration: 1234,
      permit2Nonce: 3,
      tokenAllowance: B(9),
      balance: B(11),
    });
    expect(previewed(await run()).readiness).toEqual({
      balance: "11",
      tokenAllowanceToPermit2: "9",
      permit2Allowance: { amount: "7", expiration: 1234, nonce: 3 },
      missing: ["token_balance", "token_approval_to_permit2", "permit2_allowance"],
      ready: false,
    });
  });
});

describe("sell preview: Permit2 and the sender's reads fail closed", () => {
  it("is unverifiable when Permit2 is missing from the checked registry", async () => {
    const { run } = okSellEngine(TOKENS_25K, {}, { entries: ENTRIES });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
  });

  it("is unverifiable when Permit2's code does not match its pinned hash", async () => {
    const { h, run } = okSellEngine(
      TOKENS_25K,
      {},
      {
        codeFor: (a) => (a === lc(REGISTRY.permit2.address) ? "0x6080" : undefined),
      },
    );
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
    // the exact transaction never ran
    expect(h.simulations).toHaveLength(1);
  });

  it("is unverifiable when Permit2's pinned length differs", async () => {
    const { run } = okSellEngine(
      TOKENS_25K,
      {},
      { entries: [...ENTRIES, { ...PERMIT2_ENTRY, codeBytes: 6 }] },
    );
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
  });

  it.each(["balanceOf", "allowance"])("is unverifiable when the %s read fails", async (name) => {
    const { h, run } = okSellEngine(TOKENS_25K, { failCalls: new Set([name]) });
    expect(await run()).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
    expect(h.simulations).toHaveLength(1);
  });
});

describe("sell preview: simulation failures fail closed", () => {
  const failWith = async (
    simulate: HarnessOptions["simulate"],
    reason: string,
    over: Partial<World> = {},
  ) => {
    const { run } = sellEngine(sellWorld(TOKENS_25K, over), { simulate });
    expect(await run()).toMatchObject({ status: "unverifiable", reason });
  };
  const isControl = (data: Hex) => decodeSellCalldata(data)?.swapAmountOutMinimum === CONTROL_MIN;
  /** The control behaves as the router does; the exact transaction answers `outcome`. */
  const finalAnswers = (outcome: CallOutcome) =>
    sellRouterModel(out, (tx) => (isControl(tx.data) ? null : outcome));
  const otherOutput: CallOutcome = { ok: false, revertData: tooLittle(CONTROL_MIN, out - B(1)) };
  const otherSelector: CallOutcome = { ok: false, revertData: `0x12345678${"0".repeat(128)}` };

  it("a node that answers ok to the control", () =>
    failWith(() => ({ ok: true, data: "0x" }), "simulation_mismatch"));
  it("a control that reports another output", () =>
    failWith(() => otherOutput, "simulation_mismatch"));
  it("a control that reverts with another selector", () =>
    failWith(() => otherSelector, "simulation_failed"));
  it("the exact sell reverts for a ready sender", () =>
    failWith(finalAnswers({ ok: false, revertData: "0x" }), "simulation_failed"));
  it("the exact sell returns data", () =>
    failWith(finalAnswers({ ok: true, data: "0x01" }), "simulation_failed"));
});

describe("sell preview: refusals before any simulation", () => {
  const refusedWith = async (over: Partial<World>, reasons: string[]) => {
    const { h, run } = okSellEngine(TOKENS_25K, over);
    const r = await run();
    expect(r).toMatchObject({ status: "refused", side: "sell", reasons });
    expect(h.simulations).toHaveLength(0);
    return r;
  };
  const T = (n: number) => BigInt(n) * BigInt(10) ** BigInt(22);
  const rates = (protocol: number, creator: number, quote = protocol + creator) => ({
    quoteRate: T(quote),
    burnRate: B(0),
    protocolRate: T(protocol),
    creatorRate: T(creator),
    dividendRate: B(0),
    integratorRate: B(0),
  });

  it("a sell tax above the limit (the buy tax is irrelevant)", () =>
    refusedWith({ sellTax: 6_000_000, sellRates: rates(1, 5) }, ["tax_too_high"]));

  it("an active sell surcharge", () =>
    refusedWith({ sellRates: rates(1, 1, 3), sellSurcharge: T(1) }, ["surcharge_active"]));

  it("an ETH output above the limit", async () => {
    const big = "3000000000000000000000000"; // 3,000,000 CLANK, about 1.15 ETH at spot
    const { h, run } = okSellEngine(big, { quoterOut: sellOut(big) });
    expect(await run({ amountIn: big })).toMatchObject({
      status: "refused",
      side: "sell",
      reasons: ["amount_above_limit"],
    });
    expect(h.simulations).toHaveLength(0);
  });

  it("a shortfall against spot above tax plus impact limits", async () => {
    const lower = (sellSpot() * B(7000)) / B(10_000);
    const r = await refusedWith({ quoterOut: lower }, ["shortfall_too_high"]);
    expect(r.status === "refused" && r.totalShortfallBps).toBeGreaterThanOrEqual(3000);
    expect(r.status === "refused" && r.totalShortfallBps).toBeLessThanOrEqual(3001);
  });

  it("a token no one has traded yet (price on the edge of its first range)", () =>
    refusedWith(
      {
        sqrtPrice: B(2) ** B(96),
        tick: 0,
        liquidity: B(0),
        tickLiquidity: [B(5_000), -B(5_000)],
      },
      ["insufficient_liquidity"],
    ));

  it("a Quoter NotEnoughLiquidity revert for this pool", () => {
    const word = (n: bigint) => n.toString(16).padStart(64, "0");
    const inner = `${sel("NotEnoughLiquidity(bytes32)")}${correctId(ZERO_ADDRESS).slice(2)}`;
    const revert =
      `0x${sel("UnexpectedRevertBytes(bytes)")}${word(B(32))}${word(B(inner.length / 2))}` +
      inner.padEnd(Math.ceil(inner.length / 64) * 64, "0");
    return refusedWith({ quoterRevert: revert as Hex }, ["insufficient_liquidity"]);
  });
});

describe("sell preview: figures that do not add up are unverifiable", () => {
  const unverifiableWith = async (over: Partial<World>, reason: string) => {
    const { h, run } = okSellEngine(TOKENS_25K, over);
    expect(await run()).toMatchObject({ status: "unverifiable", reason });
    expect(h.simulations).toHaveLength(0);
  };

  it("sell rates that disagree with the stored sell tax", () =>
    unverifiableWith({ sellTax: 3_000_000 }, "inconsistent_onchain_data"));
  it("an output above the spot value of the input", () =>
    unverifiableWith({ quoterOut: sellSpot() + B(10) ** B(9) }, "inconsistent_onchain_data"));
  it("a zero output", () => unverifiableWith({ quoterOut: B(0) }, "quote_failed"));
  it("a Quoter bound to another pool manager", () =>
    unverifiableWith(
      { quoterPoolManager: "0x2222222222222222222222222222222222222222" },
      "registry_mismatch",
    ));
  it("an unrecognised Quoter revert", () =>
    unverifiableWith({ quoterRevert: "0x" }, "quote_failed"));
});

describe("sell preview: warnings, deadline and validity", () => {
  it("warns when the shortfall is well above the tax", async () => {
    const lower = (sellSpot() * B(9400)) / B(10_000);
    const { run } = sellEngine(sellWorld(TOKENS_25K, { quoterOut: lower }), {
      simulate: sellRouterModel(lower),
    });
    expect(previewed(await run()).warnings).toEqual(["shortfall_above_warning"]);
  });

  it("refuses when fewer than 15 s of the 60 s deadline would remain", async () => {
    const { h, run } = okSellEngine(TOKENS_25K, {}, { now: (DEADLINE - 14) * 1000 });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "quote_expired" });
    expect(h.simulations).toHaveLength(0);
  });

  it("still previews with exactly 15 s left", async () => {
    const { run } = okSellEngine(TOKENS_25K, {}, { now: (DEADLINE - 15) * 1000 });
    expect(previewed(await run()).deadline).toBe(DEADLINE);
  });

  it("expires when the clock passes expiresAt during the simulation", async () => {
    let t = (BLOCK_TS + 3) * 1000;
    const { run } = sellEngine(sellWorld(), {
      now: () => t,
      simulate: (tx) => {
        t += 16_000;
        return sellRouterModel(out)(tx);
      },
    });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "quote_expired" });
  });
});

describe("sell preview: request rules", () => {
  it.each([
    ["slippage above 3%", { slippageBps: 301 }],
    ["slippage below the minimum", { slippageBps: 9 }],
    ["an amount below the minimum", { amountIn: "1" }],
    ["Permit2 as the sender", { sender: lc(REGISTRY.permit2.address) }],
    ["the router as the sender", { sender: lc(ROUTER) }],
    ["the token as the sender", { sender: TOKEN }],
  ])("throws on %s, before any simulation", async (_n, over) => {
    const { h, run } = okSellEngine();
    await expect(run(over)).rejects.toThrow(RangeError);
    expect(h.simulations).toHaveLength(0);
  });

  it("is unverifiable when the router is not in the checked registry", async () => {
    const { h, run } = okSellEngine(TOKENS_25K, {}, { entries: [...FAKE_REGISTRY, PERMIT2_ENTRY] });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
    expect(h.simulations).toHaveLength(0);
    expect(ROUTER_ENTRY.use).toBe("read");
  });
});

describe("sell preview: the pinned block is re-checked after the last read", () => {
  it("a ready seller: the check comes once, after the readiness reads and both simulations", async () => {
    const { h, run } = okSellEngine();
    expect((await run()).status).toBe("sell_previewed");
    expect(h.confirms).toBe(1);
    expect(h.order.at(-1)).toBe("confirm");
    expect(h.order.lastIndexOf("simulate")).toBeLessThan(h.order.indexOf("confirm"));
    expect(h.order.lastIndexOf("call")).toBeLessThan(h.order.indexOf("confirm"));
  });

  it("a seller who is not ready: the check still comes last, after the readiness reads", async () => {
    const { h, run } = okSellEngine(TOKENS_25K, { balance: B(0) });
    expect(previewed(await run()).readiness.ready).toBe(false);
    expect(h.order.at(-1)).toBe("confirm");
    expect(h.order.filter((o) => o === "confirm")).toHaveLength(1);
  });

  it.each<[NonNullable<HarnessOptions["confirmError"]>, string]>([
    ["reorged", "block_reorged"],
    ["unavailable", "rpc_unavailable"],
  ])("a check that fails as %s is %s: no figure is returned", async (kind, reason) => {
    const { run } = okSellEngine(TOKENS_25K, {}, { confirmError: kind });
    expect(await run()).toEqual({ status: "unverifiable", token: TOKEN, reason });
  });

  it("a sell refusal is a statement about the pinned block, so it is checked too", async () => {
    const lower = (sellSpot() * B(7000)) / B(10_000);
    const ok = okSellEngine(TOKENS_25K, { quoterOut: lower });
    expect(await ok.run()).toMatchObject({ status: "refused", side: "sell" });
    expect(ok.h.order.at(-1)).toBe("confirm");
    const reorged = okSellEngine(TOKENS_25K, { quoterOut: lower }, { confirmError: "reorged" });
    expect(await reorged.run()).toMatchObject({ status: "unverifiable", reason: "block_reorged" });
    expect(reorged.h.simulations).toHaveLength(0);
  });

  it("a failed control simulation returns nothing about the chain, so it needs no check", async () => {
    const fail: CallOutcome = { ok: false, revertData: "0x" };
    const opts = { simulate: () => fail, confirmError: "reorged" as const };
    const { h, run } = okSellEngine(TOKENS_25K, {}, opts);
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "simulation_failed" });
    expect(h.confirms).toBe(0);
  });
});
