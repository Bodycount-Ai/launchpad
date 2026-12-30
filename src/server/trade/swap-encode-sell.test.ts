import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/swaps-70869286.json";
import { buildPoolKey, computePoolId } from "./pool";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import {
  BUY_CALLDATA_BYTES,
  SELL_ACTIONS,
  buildBuyTransaction,
  buildSellTransaction,
  buildTransaction,
  decodeSellCalldata,
  goldenSellCalldata,
  isVerifiedSimulation,
  sealSimulation,
  verifyBuyTransaction,
  verifySellTransaction,
} from "./swap-encode";
import type { BuyPlan, SellPlan } from "./swap-encode";

/**
 * The SELL encoders (Phase 4.5b PR B): token in, ETH out, through the pinned router, verified by
 * an independent word-by-word layout. These build calldata for a SIMULATION only; nothing signs or
 * sends it, and no raw sell transaction leaves the server.
 */

const TOKEN = fixture.token.toLowerCase() as `0x${string}`;
const HOOK = REGISTRY.hook.address.toLowerCase() as `0x${string}`;
const ROUTER = REGISTRY.universalRouter.address;
const SENDER = "0x00000000000000000000000000000000deadbeef" as const;
const POOL = buildPoolKey({ tokenA: ZERO_ADDRESS, tokenB: TOKEN, hooks: HOOK });

const sell = (over: Partial<SellPlan> = {}): SellPlan => ({
  side: "sell",
  router: ROUTER,
  poolKey: POOL,
  poolId: computePoolId(POOL),
  token: TOKEN,
  amountIn: BigInt("25000000000000000000000"),
  minAmountOut: BigInt("9298194941518058"),
  deadline: BigInt(1_797_364_292),
  ...over,
});
const asBuy = (p: SellPlan): BuyPlan => {
  const { side, ...rest } = p;
  expect(side).toBe("sell");
  return rest;
};

describe("the sell encoders", () => {
  it("agree byte for byte on a grid of plans, and the verifier accepts each", () => {
    const amounts = [
      BigInt(10) ** BigInt(15),
      BigInt("25000000000000000000000"),
      (BigInt(1) << BigInt(128)) - BigInt(1),
    ];
    const mins = [BigInt(1), BigInt("9298194941518058"), (BigInt(1) << BigInt(128)) - BigInt(1)];
    const deadlines = [BigInt(1), BigInt(1_797_364_292), BigInt(1) << BigInt(64)];
    for (const amountIn of amounts)
      for (const minAmountOut of mins)
        for (const deadline of deadlines) {
          const p = sell({ amountIn, minAmountOut, deadline });
          const built = buildSellTransaction(p);
          expect(built.data).toBe(goldenSellCalldata(p));
          expect(built.data.length).toBe(2 + BUY_CALLDATA_BYTES * 2);
          expect(built.value).toBe(BigInt(0));
          expect(verifySellTransaction(built, p)).toEqual([]);
        }
  });

  it("decode to a sell: token settled, ETH taken, no value, the planned amounts and deadline", () => {
    const p = sell();
    const built = buildTransaction(p);
    expect(built).toEqual(buildSellTransaction(p));
    expect(built.to).toBe(ROUTER);
    const d = decodeSellCalldata(built.data)!;
    expect(d).toMatchObject({
      actions: SELL_ACTIONS,
      zeroForOne: false,
      swapAmountIn: p.amountIn,
      swapAmountOutMinimum: p.minAmountOut,
      minHopPriceX36: BigInt(0),
      hookDataLength: BigInt(0),
      settleCurrency: TOKEN,
      settleMaxAmount: p.amountIn,
      takeCurrency: ZERO_ADDRESS,
      takeMinAmount: p.minAmountOut,
      deadline: p.deadline,
    });
    expect(d.poolKey).toEqual(POOL);
  });

  it("differ from the buy for the same figures (direction, currencies and value)", () => {
    const p = sell();
    expect(buildSellTransaction(p).data).not.toBe(buildBuyTransaction(asBuy(p)).data);
    expect(buildTransaction(asBuy(p)).value).toBe(p.amountIn);
  });
});

describe("verifySellTransaction: adversarial transactions are rejected", () => {
  const good = buildSellTransaction(sell());

  it("every single-byte change anywhere in the calldata is caught", () => {
    const hex = good.data.slice(2);
    for (let i = 0; i < hex.length; i += 2) {
      const byte = Number.parseInt(hex.slice(i, i + 2), 16);
      const flipped = ((byte ^ 0x01) & 0xff).toString(16).padStart(2, "0");
      const data = `0x${hex.slice(0, i)}${flipped}${hex.slice(i + 2)}` as `0x${string}`;
      expect(verifySellTransaction({ ...good, data }, sell()).length).toBeGreaterThan(0);
    }
  });

  it("ETH value, another target, or a plan that names another router", () => {
    expect(verifySellTransaction({ ...good, value: BigInt(1) }, sell())).toContain(
      "a sell carries ETH value",
    );
    expect(verifySellTransaction({ ...good, to: TOKEN }, sell()).length).toBeGreaterThan(0);
    const foreign = sell({ router: "0x4200000000000000000000000000000000000006" });
    expect(verifySellTransaction(buildSellTransaction(foreign), foreign).length).toBeGreaterThan(0);
  });

  it("a buy's calldata for the same plan is not a sell", () => {
    const buy = buildBuyTransaction(asBuy(sell()));
    const problems = verifySellTransaction({ ...buy, value: BigInt(0) }, sell());
    expect(problems).toContain("swap does not sell the token");
    expect(problems).toContain("settle currency is not the token");
    expect(problems).toContain("take currency is not ETH");
  });

  it("a sell's calldata is not a buy", () => {
    const p = sell();
    const tx = { ...buildSellTransaction(p), value: p.amountIn };
    expect(verifyBuyTransaction(tx, asBuy(p))).toContain("swap does not buy the token");
  });

  it("another hook, another pool id or a reversed pair", () => {
    const foreignHook = { ...POOL, hooks: "0x4200000000000000000000000000000000000006" as const };
    const hooked = sell({ poolKey: foreignHook, poolId: computePoolId(foreignHook) });
    const hookProblem = "pool hook is not the pinned registry hook";
    expect(verifySellTransaction(good, hooked)).toContain(hookProblem);
    expect(verifySellTransaction(good, sell({ poolId: `0x${"ab".repeat(32)}` }))).toContain(
      "pool id differs from the quoted pool id",
    );
    const reversed = { ...POOL, currency0: TOKEN, currency1: ZERO_ADDRESS };
    expect(verifySellTransaction(good, sell({ poolKey: reversed })).length).toBeGreaterThan(0);
  });
});

describe("sealSimulation for sells", () => {
  it("seals a verified sell from an ordinary sender", () => {
    const p = sell();
    const sim = sealSimulation(SENDER, buildSellTransaction(p), p);
    expect(isVerifiedSimulation(sim)).toBe(true);
    expect(sim).toMatchObject({ from: SENDER, to: ROUTER, value: BigInt(0) });
  });

  it("refuses a sell transaction presented with a buy plan, and a buy presented as a sell", () => {
    const p = sell();
    expect(sealSimulation(SENDER, buildSellTransaction(p), asBuy(p))).toBeNull();
    expect(sealSimulation(SENDER, buildBuyTransaction(asBuy(p)), p)).toBeNull();
  });

  it.each([["buy"], [""], [null], [undefined], [1]])("refuses a plan whose side is %j", (side) => {
    const p = { ...sell(), side } as unknown as SellPlan;
    expect(sealSimulation(SENDER, buildSellTransaction(sell()), p)).toBeNull();
  });

  it.each([
    ["the zero address", ZERO_ADDRESS],
    ["the router", ROUTER],
    ["the hook", HOOK],
    ["the token", TOKEN],
  ])("refuses %s as the seller", (_n, from) => {
    const p = sell();
    expect(sealSimulation(from as `0x${string}`, buildSellTransaction(p), p)).toBeNull();
  });
});
