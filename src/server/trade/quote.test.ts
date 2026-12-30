import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/quotes-70850878.json";
import { DEFAULT_QUOTE_POLICY } from "./config";
import type { QuotePolicy } from "./config";
import {
  MAX_BLOCK_AGE_SECONDS,
  MAX_BLOCK_AHEAD_SECONDS,
  QUOTE_TTL_SECONDS,
  classifyQuoterRevert,
  createQuoteEngine,
} from "./quote";
import { inRangeEstimate } from "./quote-math";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import type { RegistryContract } from "./registry";
import { FAKE_REGISTRY, TOKEN, correctId, harness, lc, world } from "./__testing__/chain";
import type { Addr, HarnessOptions, World } from "./__testing__/chain";
import { keccak256 } from "viem";

const B = (v: string | number) => BigInt(v);
const TEN_16 = B(10) ** B(16);
const BLOCK_TS = 1_797_360_551;
const NOW_MS = (BLOCK_TS + 3) * 1000;
const POOL_ID = correctId(ZERO_ADDRESS);

const clank = fixture.tokens.find((t) => t.symbol === "CLANK")!;
const ETH_001 = "10000000000000000";
const outFor = (symbolState: { quotes: { amountIn: string; out: string }[] }, amountIn: string) =>
  B(symbolState.quotes.find((q) => q.amountIn === amountIn)!.out);

/** A world whose pool, fees and Quoter answer are the recorded CLANK ones. */
const clankWorld = (over: Partial<World> = {}, amountIn = ETH_001): World =>
  world({
    sqrtPrice: B(clank.sqrtPriceX96),
    liquidity: B(clank.liquidity),
    buyTax: clank.buyTaxRate,
    quoterOut: outFor(clank, amountIn),
    ...over,
  });

/** Rates that satisfy the hook's identities for a given tax, surcharge and burn (all in bps). */
function feeWorld(
  p: { taxBps: number; surchargeBps?: number; burnBps?: number },
  over: Partial<World> = {},
): World {
  const unit = B(10) ** B(20); // 1 bp on the 1e24 scale
  const tax = (B(p.taxBps * 100) * unit) / B(100);
  const surcharge = (B((p.surchargeBps ?? 0) * 100) * unit) / B(100);
  const burn = (B((p.burnBps ?? 0) * 100) * unit) / B(100);
  const base = tax - burn;
  const protocol = base / B(2);
  const rates = {
    quoteRate: base + surcharge,
    burnRate: burn,
    protocolRate: protocol,
    creatorRate: base - protocol,
    dividendRate: B(0),
    integratorRate: B(0),
  };
  // Policy tests need a Quoter answer that matches these rates. The independent estimate is wei-exact
  // against recorded real data (quote-math.test.ts), so it stands in for the Quoter HERE ONLY, to
  // exercise policy and plumbing; the real-data replays above and below use recorded outputs.
  const quoterOut = inRangeEstimate({
    amountIn: B(ETH_001),
    sqrtPriceX96: B(clank.sqrtPriceX96),
    liquidity: B(clank.liquidity),
    quoteRate: rates.quoteRate,
    burnRate: rates.burnRate,
  });
  return clankWorld({ buyTax: Number(tax / TEN_16), surcharge, rates, quoterOut, ...over });
}

function engine(
  w: World,
  opts: HarnessOptions & {
    policy?: Partial<QuotePolicy>;
    now?: number;
    entries?: RegistryContract[];
    minEndpoints?: number;
  } = {},
) {
  const h = harness(w, { blockTimestamp: BLOCK_TS, ...opts });
  const e = createQuoteEngine({
    reader: h.reader,
    policy: { ...DEFAULT_QUOTE_POLICY, ...opts.policy },
    now: () => opts.now ?? NOW_MS,
    registryEntries: opts.entries ?? FAKE_REGISTRY,
    minEndpoints: opts.minEndpoints,
  });
  const quote = (amountIn: string | bigint = ETH_001, slippageBps = 100, token: Addr = TOKEN) =>
    e.quote({ token, amountIn: B(String(amountIn)), slippageBps });
  return { h, quote };
}

/** A Quoter revert as the chain returns it: UnexpectedRevertBytes(bytes) around an inner error. */
const sel = (sig: string) => keccak256(new TextEncoder().encode(sig)).slice(2, 10);
function wrapped(
  inner: string,
  opts: { offset?: bigint; lengthOverride?: bigint; pad?: string } = {},
): Hex {
  const bytes = inner.replace(/^0x/, "");
  const len = bytes.length / 2;
  const padded = bytes.padEnd(Math.ceil(len / 32) * 64, "0");
  const word = (n: bigint) => n.toString(16).padStart(64, "0");
  return `0x${sel("UnexpectedRevertBytes(bytes)")}${word(opts.offset ?? B(32))}${word(opts.lengthOverride ?? B(len))}${padded}${opts.pad ?? ""}`;
}
const notEnoughLiquidity = (poolId: string) =>
  `${sel("NotEnoughLiquidity(bytes32)")}${poolId.slice(2)}`;

describe("createQuoteEngine: the first buy of a token no one has traded yet", () => {
  // The price sits exactly on tick 0's own price (2^96) with nothing active; the range below holds L.
  const L = B(clank.liquidity);
  const edgeWorld = (over: Partial<World> = {}) => {
    const estimate = inRangeEstimate({
      amountIn: B(ETH_001),
      sqrtPriceX96: B(2) ** B(96),
      liquidity: L,
      quoteRate: world().rates.quoteRate,
      burnRate: B(0),
    });
    return world({
      sqrtPrice: B(2) ** B(96),
      tick: 0,
      liquidity: B(0),
      tickLiquidity: [L, -L],
      quoterOut: estimate,
      ...over,
    });
  };

  it("quotes against the range below the price when the Quoter reproduces that estimate", async () => {
    const q = await engine(edgeWorld()).quote();
    expect(q.status).toBe("quoted");
  });

  it("is unverifiable when the Quoter's answer does not match the estimate from that range", async () => {
    const off = edgeWorld();
    const q = await engine({ ...off, quoterOut: (off.quoterOut * B(99)) / B(100) }).quote();
    expect(q).toMatchObject({ status: "unverifiable", reason: "price_impact_unverified" });
  });
});

describe("createQuoteEngine: a quote on recorded real CLANK data", () => {
  it("quotes 0.01 ETH, with every figure derived from one block", async () => {
    const { h, quote } = engine(clankWorld());
    const q = await quote();
    expect(q).toMatchObject({
      status: "quoted",
      token: TOKEN,
      chainId: 8453,
      pair: "ETH",
      side: "buy",
      mode: "exact_input",
      poolId: POOL_ID,
      amountIn: ETH_001,
      expectedOut: "36536059086723492524978",
      slippageBps: 100,
      fees: { combinedBps: 100, quoteBps: 100, burnBps: 0, surchargeBps: 0 },
      warnings: [],
      block: { number: 70808004 },
    });
    if (q.status !== "quoted") throw new Error("not quoted");
    // 1% slippage off the quote, floored.
    expect(q.minReceived).toBe(((B(q.expectedOut) * B(9900)) / B(10000)).toString());
    // spot output is the price before any fee or movement: strictly more than the quote.
    expect(B(q.spotOut) > B(q.expectedOut)).toBe(true);
    // Real impact for this size was 353 ppm (3.53 bp) and the total shortfall 10349 ppm.
    expect(q.priceImpactBps).toBeGreaterThanOrEqual(3.53);
    expect(q.priceImpactBps).toBeLessThan(3.56);
    expect(q.totalShortfallBps).toBeGreaterThanOrEqual(103.49);
    expect(q.totalShortfallBps).toBeLessThan(103.52);
    expect(q.checks).toEqual(
      expect.arrayContaining([
        "registry_code_fresh",
        "fee_rates_consistent",
        "impact_reproduced_independently",
        "no_dividend_tracker",
      ]),
    );
    // One snapshot; the Quoter was asked about exactly the recomputed pool, for the exact input.
    expect(h.snapshots).toBe(1);
    expect(h.quoteCalls).toHaveLength(1);
    const args = (h.quoteCalls[0]!.args as readonly [Record<string, unknown>])[0] as {
      poolKey: Record<string, string | number>;
      zeroForOne: boolean;
      exactAmount: bigint;
      hookData: string;
    };
    expect(args.zeroForOne).toBe(true);
    expect(args.exactAmount).toBe(B(ETH_001));
    expect(args.hookData).toBe("0x");
    expect({
      ...args.poolKey,
      currency1: String(args.poolKey.currency1).toLowerCase(),
      hooks: String(args.poolKey.hooks).toLowerCase(),
    }).toEqual({
      currency0: ZERO_ADDRESS,
      currency1: TOKEN,
      fee: 0,
      tickSpacing: 200,
      hooks: lc(REGISTRY.hook.address),
    });
  });

  it("is a preview only: the result carries no calldata, router, approval or signature fields", async () => {
    const q = await engine(clankWorld()).quote();
    expect(Object.keys(q).sort()).toEqual(
      [
        "amountIn",
        "block",
        "chainId",
        "checks",
        "expectedOut",
        "expiresAt",
        "fees",
        "minReceived",
        "mode",
        "pair",
        "policy",
        "poolId",
        "priceImpactBps",
        "quotedAt",
        "side",
        "slippageBps",
        "spotOut",
        "status",
        "token",
        "totalShortfallBps",
        "validForSeconds",
        "warnings",
      ].sort(),
    );
    expect(JSON.stringify(q)).not.toMatch(
      /calldata|router|permit|approve|signature|spender|deadline/i,
    );
  });

  it("stamps the quote from the server clock and gives it a short expiry", async () => {
    const q = await engine(clankWorld()).quote();
    if (q.status !== "quoted") throw new Error("not quoted");
    expect(q.quotedAt).toBe(BLOCK_TS + 3);
    expect(q.expiresAt).toBe(BLOCK_TS + 3 + QUOTE_TTL_SECONDS);
    expect(q.validForSeconds).toBe(QUOTE_TTL_SECONDS);
    expect(QUOTE_TTL_SECONDS).toBeLessThanOrEqual(30);
  });

  it.each([
    [10, 99900],
    [100, 99000],
    [1000, 90000],
  ])("slippage %i bps gives minReceived = floor(out * (10000 - s) / 10000)", async (s) => {
    const q = await engine(clankWorld()).quote(ETH_001, s);
    if (q.status !== "quoted") throw new Error("not quoted");
    expect(q.slippageBps).toBe(s);
    expect(B(q.minReceived)).toBe((B(q.expectedOut) * B(10_000 - s)) / B(10_000));
  });

  it("refuses to run on out-of-range requests instead of trusting the caller", async () => {
    const { h, quote } = engine(clankWorld());
    await expect(quote("999999999999")).rejects.toThrow(RangeError); // below 0.000001 ETH
    await expect(quote(ETH_001, 9)).rejects.toThrow(RangeError);
    await expect(quote(ETH_001, 1001)).rejects.toThrow(RangeError);
    await expect(quote(ETH_001, 100.5)).rejects.toThrow(RangeError);
    expect(h.snapshots).toBe(0);
  });
});

describe("createQuoteEngine: replaying every recorded token and size (block 70,850,878)", () => {
  // Real price impact in ppm for each size, from the Phase 4.2 spike (floor), per token.
  const impactPpm: Record<string, number[]> = {
    CLANK: [3, 35, 353, 3520, 34125],
    COOKR: [17, 176, 1765, 17376, 150264],
    PCAST: [30, 306, 3053, 29722, 234499],
    REVVY: [9, 98, 981, 9726, 89439],
    REACH: [28, 286, 2861, 27898, 222992],
    KELD: [30, 303, 3030, 29498, 233099],
  };
  for (const t of fixture.tokens) {
    it(`${t.symbol}: impact matches the recorded value, and the 15% cap decides refusal`, async () => {
      for (const [i, c] of t.quotes.entries()) {
        const w = world({
          sqrtPrice: B(t.sqrtPriceX96),
          liquidity: B(t.liquidity),
          buyTax: t.buyTaxRate,
          quoterOut: B(c.out),
          rates: {
            quoteRate: B(t.rates.quoteRate),
            burnRate: B(t.rates.burnRate),
            protocolRate: B(t.rates.protocolRate),
            creatorRate: B(t.rates.creatorRate),
            dividendRate: B(t.rates.dividendRate),
            integratorRate: B(t.rates.integratorRate),
          },
          surcharge: B(t.rates.surchargeRate),
        });
        const q = await engine(w).quote(c.amountIn);
        const ppm = impactPpm[t.symbol]![i]!;
        if (ppm > 150_000) {
          expect(q, `${t.symbol} ${c.amountIn}`).toMatchObject({
            status: "refused",
            reasons: ["price_impact_too_high"],
          });
          if (q.status === "refused") expect(q.priceImpactBps).toBeGreaterThan(1500);
          if (q.status === "refused") expect(q).not.toHaveProperty("expectedOut");
        } else {
          expect(q.status, `${t.symbol} ${c.amountIn}`).toBe("quoted");
          if (q.status === "quoted") {
            // ceil of a value whose floor is `ppm`: between ppm and ppm+1 hundredths of a bp.
            expect(q.priceImpactBps * 100).toBeGreaterThanOrEqual(ppm);
            expect(q.priceImpactBps * 100).toBeLessThanOrEqual(ppm + 1.5);
            expect(q.warnings.includes("price_impact_above_warning")).toBe(ppm > 30_000);
          }
        }
      }
    });
  }
});

describe("createQuoteEngine: tax policy is applied to quote-side + burn, and the surcharge alone", () => {
  it("accepts exactly the 500 bps cap and refuses the smallest step above it", async () => {
    expect(await engine(feeWorld({ taxBps: 500 })).quote()).toMatchObject({
      status: "quoted",
      fees: { combinedBps: 500 },
    });
    // buyTaxRate is on a 1e8 scale: one unit is 0.0001 bps above the cap.
    const over = feeWorld({ taxBps: 500 }, { buyTax: 5_000_001 });
    const w = {
      ...over,
      rates: {
        ...over.rates,
        quoteRate: over.rates.quoteRate + TEN_16,
        creatorRate: over.rates.creatorRate + TEN_16,
      },
    };
    expect(await engine(w).quote()).toMatchObject({ status: "refused", reasons: ["tax_too_high"] });
  });

  it("counts the burn rate: 300 bps quote-side + 201 bps burn is 501 bps and is refused", async () => {
    const w = feeWorld({ taxBps: 501, burnBps: 201 });
    expect(w.rates.quoteRate).toBe(B(300) * B(10) ** B(20)); // quote-side alone is under the cap
    const q = await engine(w).quote();
    expect(q).toMatchObject({
      status: "refused",
      reasons: ["tax_too_high"],
      fees: { combinedBps: 501, quoteBps: 300, burnBps: 201 },
    });
  });

  it("accepts a burn-heavy configuration whose combined rate is exactly the cap (recorded simulation)", async () => {
    const sim = fixture.burnSimulation.cases[0]!;
    const c = sim.quotes[1]!;
    const w = world({
      sqrtPrice: B(sim.sqrtPriceX96),
      liquidity: B(sim.liquidity),
      buyTax: sim.buyTaxRate,
      quoterOut: B(c.out),
      rates: {
        quoteRate: B(sim.rates.quoteRate),
        burnRate: B(sim.rates.burnRate),
        protocolRate: B(sim.rates.protocolRate),
        creatorRate: B(sim.rates.creatorRate),
        dividendRate: B(0),
        integratorRate: B(0),
      },
    });
    const q = await engine(w).quote(c.amountIn);
    expect(q).toMatchObject({
      status: "quoted",
      fees: { combinedBps: 500, quoteBps: 230, burnBps: 270, surchargeBps: 0 },
    });
    // Impact at 0.01 ETH is ~0.03%: a phantom q*b = 6.2 bp would show here if the tax were multiplicative.
    if (q.status === "quoted") expect(q.priceImpactBps).toBeLessThan(4);
  });

  it("the same burn-heavy configuration one unit over the cap is refused", async () => {
    const w = feeWorld({ taxBps: 501, burnBps: 270 });
    expect(await engine(w).quote()).toMatchObject({ status: "refused", reasons: ["tax_too_high"] });
  });

  it("refuses ANY surcharge on its own, even when the combined tax is far under the cap", async () => {
    const q = await engine(feeWorld({ taxBps: 100, surchargeBps: 100 })).quote();
    expect(q).toMatchObject({
      status: "refused",
      reasons: ["surcharge_active"],
      fees: { combinedBps: 200, surchargeBps: 100 },
    });
  });

  it("refuses the smallest representable surcharge", async () => {
    const w = feeWorld({ taxBps: 100 });
    const tiny = {
      ...w,
      surcharge: TEN_16,
      rates: { ...w.rates, quoteRate: w.rates.quoteRate + TEN_16 },
      buyTax: w.buyTax,
    };
    const q = await engine(tiny).quote();
    expect(q).toMatchObject({ status: "refused", reasons: ["surcharge_active"] });
  });

  it("reports both reasons when a launch surcharge also pushes the combined tax over the cap", async () => {
    const q = await engine(feeWorld({ taxBps: 300, surchargeBps: 6_000 })).quote();
    expect(q).toMatchObject({ status: "refused", reasons: ["surcharge_active", "tax_too_high"] });
  });

  it("a larger surcharge limit still checks the combined cap independently", async () => {
    const w = feeWorld({ taxBps: 300, surchargeBps: 300 });
    const q = await engine(w, { policy: { maxSurchargeBps: 300 } }).quote();
    expect(q).toMatchObject({ status: "refused", reasons: ["tax_too_high"] });
    const ok = await engine(feeWorld({ taxBps: 100, surchargeBps: 300 }), {
      policy: { maxSurchargeBps: 300 },
    }).quote();
    expect(ok.status).toBe("quoted");
  });

  it("does not call the Quoter for a refused tax or surcharge", async () => {
    const { h, quote } = engine(feeWorld({ taxBps: 800 }));
    expect((await quote()).status).toBe("refused");
    expect(h.quoteCalls).toHaveLength(0);
  });

  it("echoes the policy that was applied", async () => {
    const q = await engine(clankWorld()).quote();
    if (q.status !== "quoted") throw new Error("not quoted");
    expect(q.policy).toEqual({
      maxTaxBps: 500,
      maxSurchargeBps: 0,
      maxPriceImpactBps: 1500,
      warnPriceImpactBps: 300,
      maxAmountInWei: "1000000000000000000",
    });
  });
});

describe("createQuoteEngine: amount limit", () => {
  it("refuses an amount above the policy maximum before any chain read", async () => {
    const { h, quote } = engine(clankWorld());
    const q = await quote("1000000000000000001");
    expect(q).toMatchObject({ status: "refused", reasons: ["amount_above_limit"] });
    expect(q).not.toHaveProperty("block");
    expect(h.snapshots).toBe(0);
  });

  it("accepts exactly the maximum", async () => {
    const q = await engine(clankWorld({}, "1000000000000000000")).quote("1000000000000000000");
    expect(q.status).toBe("quoted");
  });
});

describe("createQuoteEngine: the hook's numbers must agree with each other, or there is no quote", () => {
  const mutate = (f: (w: World) => World) => engine(f(clankWorld())).quote();
  const cases: [string, (w: World) => World][] = [
    [
      "quote-side rate is not the sum of its parts",
      (w) => ({ ...w, rates: { ...w.rates, protocolRate: w.rates.protocolRate + B(1) } }),
    ],
    ["combined rate differs from the stored buy tax", (w) => ({ ...w, buyTax: w.buyTax + 1 })],
    [
      "surcharge is not a whole unit of the config scale",
      (w) => ({
        ...w,
        surcharge: B(1),
        rates: {
          ...w.rates,
          quoteRate: w.rates.quoteRate + B(1),
          creatorRate: w.rates.creatorRate + B(1),
        },
      }),
    ],
    [
      "a dividend rate appears on a token with no dividend tracker",
      (w) => ({
        ...w,
        rates: { ...w.rates, dividendRate: B(1), quoteRate: w.rates.quoteRate + B(1) },
      }),
    ],
    ["the pool has an LP fee", (w) => ({ ...w, lpFee: 3000 })],
    ["the pool has a protocol fee", (w) => ({ ...w, protocolFee: 1 })],
    [
      "the combined rate is 100%",
      (w) => ({
        ...w,
        buyTax: 100_000_000,
        rates: {
          ...w.rates,
          quoteRate: B(10) ** B(24),
          protocolRate: B(10) ** B(24),
          creatorRate: B(0),
        },
      }),
    ],
  ];
  it.each(cases)("%s", async (_name, f) => {
    expect(await mutate(f)).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
});

describe("createQuoteEngine: the Quoter's answer", () => {
  it("a NotEnoughLiquidity revert for OUR pool is a definitive refusal", async () => {
    const w = clankWorld({ quoterRevert: wrapped(notEnoughLiquidity(POOL_ID)) });
    expect(await engine(w).quote()).toMatchObject({
      status: "refused",
      reasons: ["insufficient_liquidity"],
    });
  });

  it.each([
    [
      "NotEnoughLiquidity for a different pool",
      wrapped(notEnoughLiquidity("0x" + "11".repeat(32))),
    ],
    ["PoolNotInitialized", wrapped("486aa307")],
    ["the inner error not wrapped by the Quoter", `0x${notEnoughLiquidity(POOL_ID)}` as Hex],
    ["a wrapper with the wrong offset", wrapped(notEnoughLiquidity(POOL_ID), { offset: B(64) })],
    [
      "a wrapper whose length is not the payload length",
      wrapped(notEnoughLiquidity(POOL_ID), { lengthOverride: B(35) }),
    ],
    [
      "a wrapper with a huge length",
      wrapped(notEnoughLiquidity(POOL_ID), { lengthOverride: B(10) ** B(30) }),
    ],
    ["a wrapper with trailing junk", wrapped(notEnoughLiquidity(POOL_ID), { pad: "ff" })],
    [
      "a wrapper with non-zero padding",
      `${wrapped(notEnoughLiquidity(POOL_ID)).slice(0, -2)}01` as Hex,
    ],
    ["a custom error from the hook", wrapped(sel("PartialFillUnsupported()"))],
    ["empty revert data", "0x" as Hex],
    ["garbage", "0xdeadbeef" as Hex],
  ])("%s is NOT a liquidity answer: it is unverifiable", async (_name, revertData) => {
    expect(await engine(clankWorld({ quoterRevert: revertData })).quote()).toMatchObject({
      status: "unverifiable",
      reason: "quote_failed",
    });
  });

  it("classifyQuoterRevert is strict about the ABI layout", () => {
    expect(classifyQuoterRevert(wrapped(notEnoughLiquidity(POOL_ID)), POOL_ID)).toBe(
      "not_enough_liquidity",
    );
    expect(
      classifyQuoterRevert(
        wrapped(notEnoughLiquidity(POOL_ID.toUpperCase().replace("0X", "0x") as Hex)),
        POOL_ID,
      ),
    ).toBe("not_enough_liquidity");
    expect(classifyQuoterRevert("0x" as Hex, POOL_ID)).toBe("other");
  });

  it.each([
    ["disagreeing endpoints", "disagreement", "rpc_disagreement"],
    ["an unreachable endpoint", "unavailable", "rpc_unavailable"],
    ["a malformed reply", "malformed", "rpc_unavailable"],
    ["the wrong chain", "chain_mismatch", "chain_mismatch"],
  ] as const)("%s fails closed", async (_n, kind, reason) => {
    expect(await engine(clankWorld({ quoterError: kind })).quote()).toMatchObject({
      status: "unverifiable",
      reason,
    });
  });

  it("a zero output is not a quote", async () => {
    expect(await engine(clankWorld({ quoterOut: B(0) })).quote()).toMatchObject({
      status: "unverifiable",
      reason: "quote_failed",
    });
  });

  it("an output above what spot and tax allow contradicts the fee model: unverifiable", async () => {
    const real = outFor(clank, ETH_001);
    for (const out of [real * B(2), (real * B(101)) / B(100)]) {
      expect(await engine(clankWorld({ quoterOut: out })).quote()).toMatchObject({
        status: "unverifiable",
      });
    }
  });

  it("a Quoter bound to a different PoolManager is a registry mismatch", async () => {
    const w = clankWorld({ quoterPoolManager: "0x1111111111111111111111111111111111111111" });
    expect(await engine(w).quote()).toMatchObject({
      status: "unverifiable",
      reason: "registry_mismatch",
    });
  });
});

describe("createQuoteEngine: the tax / price-impact split is only given when an independent calculation reproduces the quote", () => {
  const real = outFor(clank, ETH_001);

  it("a quote the independent calculation cannot reproduce (e.g. liquidity changes inside the trade) is unverifiable and has NO impact figure", async () => {
    for (const out of [
      (real * B(999)) / B(1000),
      (real * B(97)) / B(100),
      real - B(1_000_000_000_000),
    ]) {
      const q = await engine(clankWorld({ quoterOut: out })).quote();
      expect(q).toEqual({
        status: "unverifiable",
        token: TOKEN,
        reason: "price_impact_unverified",
      });
      expect(q).not.toHaveProperty("priceImpactBps");
    }
  });

  it("a recorded 1 ETH trade in a deep pool (to the wei) is accepted, so the check is not vacuous", async () => {
    const q = await engine(clankWorld({}, "1000000000000000000")).quote("1000000000000000000");
    expect(q.status).toBe("quoted");
  });

  it("rounding noise of a few wei is tolerated; a real difference is not", async () => {
    expect((await engine(clankWorld({ quoterOut: real - B(5) })).quote()).status).toBe("quoted");
    // one part per billion is thousands of times more than rounding: not reproduced
    expect(
      (await engine(clankWorld({ quoterOut: real - real / B(1_000_000_000) })).quote()).status,
    ).toBe("unverifiable");
  });
});

describe("createQuoteEngine: price-impact policy", () => {
  it("warns above 3% and refuses above 15% (recorded: CLANK 1 ETH ~3.41%, COOKR 1 ETH ~15.03%)", async () => {
    const clank1 = await engine(clankWorld({}, "1000000000000000000")).quote("1000000000000000000");
    expect(clank1).toMatchObject({ status: "quoted", warnings: ["price_impact_above_warning"] });
    const t = fixture.tokens.find((x) => x.symbol === "COOKR")!;
    const w = world({
      sqrtPrice: B(t.sqrtPriceX96),
      liquidity: B(t.liquidity),
      buyTax: t.buyTaxRate,
      quoterOut: outFor(t, "1000000000000000000"),
      rates: {
        quoteRate: B(t.rates.quoteRate),
        burnRate: B(0),
        protocolRate: B(t.rates.protocolRate),
        creatorRate: B(t.rates.creatorRate),
        dividendRate: B(0),
        integratorRate: B(t.rates.integratorRate),
      },
    });
    expect(await engine(w).quote("1000000000000000000")).toMatchObject({
      status: "refused",
      reasons: ["price_impact_too_high"],
    });
  });

  it("the cap is a setting: loosening it lets the same quote through, tightening refuses a small one", async () => {
    const t = fixture.tokens.find((x) => x.symbol === "COOKR")!;
    const mk = () =>
      world({
        sqrtPrice: B(t.sqrtPriceX96),
        liquidity: B(t.liquidity),
        buyTax: t.buyTaxRate,
        quoterOut: outFor(t, "1000000000000000000"),
        rates: {
          quoteRate: B(t.rates.quoteRate),
          burnRate: B(0),
          protocolRate: B(t.rates.protocolRate),
          creatorRate: B(t.rates.creatorRate),
          dividendRate: B(0),
          integratorRate: B(t.rates.integratorRate),
        },
      });
    expect(
      (await engine(mk(), { policy: { maxPriceImpactBps: 2000 } }).quote("1000000000000000000"))
        .status,
    ).toBe("quoted");
    expect(
      (
        await engine(clankWorld(), {
          policy: { maxPriceImpactBps: 3, warnPriceImpactBps: 1 },
        }).quote()
      ).status,
    ).toBe("refused");
  });
});

describe("createQuoteEngine: re-verification at quote time", () => {
  it("re-checks the code of every contract it reads on EVERY quote (no cache)", async () => {
    const { h, quote } = engine(clankWorld());
    await quote();
    const afterFirst = h.codeReads;
    expect(afterFirst).toBe(FAKE_REGISTRY.filter((c) => c.use === "read").length);
    await quote();
    await quote();
    expect(h.codeReads).toBe(afterFirst * 3);
  });

  it("checks only the contracts a quote reads, not the `later` ones", async () => {
    const entries: RegistryContract[] = [
      ...FAKE_REGISTRY,
      { ...FAKE_REGISTRY[0]!, address: "0x2222222222222222222222222222222222222222", use: "later" },
    ];
    const { h, quote } = engine(clankWorld(), { entries });
    await quote();
    expect(h.codeReads).toBe(1);
  });

  it("includes the Quoter in the pinned code check", () => {
    expect(REGISTRY.quoter.use).toBe("read");
  });

  it("a contract whose code changed means no quote", async () => {
    expect(await engine(clankWorld(), { code: "0x6080604053" as Hex }).quote()).toMatchObject({
      status: "unverifiable",
      reason: "registry_mismatch",
    });
  });

  it.each([
    ["not a launch token of the factory", { isLaunch: false }, "not_registry_launch_token"],
    [
      "not paired with ETH",
      { quote: lc("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913") },
      "not_eth_pair",
    ],
    [
      "with a dividend tracker",
      { tokenDividend: lc("0x1111111111111111111111111111111111111111") },
      "dividend_tracker",
    ],
    ["with no liquidity", { liquidity: B(0) }, "no_liquidity"],
  ] as const)(
    "a token that is %s is unsupported and the Quoter is never called",
    async (_n, over, reason) => {
      const { h, quote } = engine(clankWorld(over as Partial<World>));
      expect(await quote()).toMatchObject({ status: "unsupported", reason });
      expect(h.quoteCalls).toHaveLength(0);
    },
  );

  it("re-verifies support on the same snapshot as the quote (one snapshot, two batches, one Quoter call)", async () => {
    const { h, quote } = engine(clankWorld());
    await quote();
    expect(h.snapshots).toBe(1);
    // two registry batches + the Quoter's poolManager() read
    expect(h.calls).toHaveLength(3);
    expect(h.quoteCalls).toHaveLength(1);
  });

  it("an unreachable snapshot is unverifiable, not an error", async () => {
    expect(await engine(clankWorld(), { snapshotError: "unavailable" }).quote()).toMatchObject({
      status: "unverifiable",
      reason: "rpc_unavailable",
    });
    expect(await engine(clankWorld(), { snapshotError: "disagreement" }).quote()).toMatchObject({
      status: "unverifiable",
      reason: "rpc_disagreement",
    });
  });

  it("fewer than two endpoints cannot make a quote", async () => {
    expect(await engine(clankWorld(), { endpointCount: 1 }).quote()).toMatchObject({
      status: "unverifiable",
      reason: "insufficient_endpoints",
    });
  });

  it("normal mode still needs two endpoints; fork mode (minEndpoints 1) quotes on its one", async () => {
    expect(await engine(clankWorld(), { endpointCount: 1, minEndpoints: 2 }).quote()).toMatchObject(
      { status: "unverifiable", reason: "insufficient_endpoints" },
    );
    const fork = await engine(clankWorld(), { endpointCount: 1, minEndpoints: 1 }).quote();
    expect(fork.status).toBe((await engine(clankWorld(), { endpointCount: 2 }).quote()).status);
    expect(fork).not.toMatchObject({ reason: "insufficient_endpoints" });
  });
});

describe("createQuoteEngine: a stale or future block is not a quote", () => {
  const at = (secondsAfterBlock: number) => (BLOCK_TS + secondsAfterBlock) * 1000;
  it("accepts a block up to the maximum age and refuses one second more", async () => {
    expect((await engine(clankWorld(), { now: at(MAX_BLOCK_AGE_SECONDS) }).quote()).status).toBe(
      "quoted",
    );
    expect(
      await engine(clankWorld(), { now: at(MAX_BLOCK_AGE_SECONDS + 1) }).quote(),
    ).toMatchObject({
      status: "unverifiable",
      reason: "stale_chain",
    });
  });
  it("tolerates a little clock skew but not a block from the future", async () => {
    expect((await engine(clankWorld(), { now: at(-MAX_BLOCK_AHEAD_SECONDS) }).quote()).status).toBe(
      "quoted",
    );
    expect(
      await engine(clankWorld(), { now: at(-MAX_BLOCK_AHEAD_SECONDS - 1) }).quote(),
    ).toMatchObject({
      status: "unverifiable",
      reason: "stale_chain",
    });
  });
  it("does not read the chain further once the block is stale", async () => {
    const { h, quote } = engine(clankWorld(), { now: at(500) });
    await quote();
    expect(h.calls).toHaveLength(0);
    expect(h.codeReads).toBe(0);
  });
});

describe("createQuoteEngine: the pinned block is re-checked after the last read", () => {
  it("a quote is returned only after the canonical check, which comes after the Quoter", async () => {
    const { h, quote } = engine(clankWorld());
    expect((await quote()).status).toBe("quoted");
    expect(h.confirms).toBe(1);
    expect(h.order.at(-1)).toBe("confirm");
    expect(h.order.indexOf("tryCall")).toBeLessThan(h.order.indexOf("confirm"));
  });

  it("a reorg found by the check is block_reorged: no figure is returned", async () => {
    const q = await engine(clankWorld(), { confirmError: "reorged" }).quote();
    expect(q).toEqual({ status: "unverifiable", token: TOKEN, reason: "block_reorged" });
  });

  it("a failed re-read is rpc_unavailable", async () => {
    const q = await engine(clankWorld(), { confirmError: "unavailable" }).quote();
    expect(q).toEqual({ status: "unverifiable", token: TOKEN, reason: "rpc_unavailable" });
  });

  it("a refusal about the pinned block is checked too", async () => {
    const w = clankWorld({ quoterRevert: wrapped(notEnoughLiquidity(POOL_ID)) });
    const ok = engine(w);
    expect(await ok.quote()).toMatchObject({ status: "refused" });
    expect(ok.h.order.at(-1)).toBe("confirm");
    expect(await engine(w, { confirmError: "reorged" }).quote()).toMatchObject({
      status: "unverifiable",
      reason: "block_reorged",
    });
  });

  it("an amount refused before any chain read needs no check", async () => {
    const { h, quote } = engine(clankWorld(), { confirmError: "reorged" });
    expect(await quote("1000000000000000001")).toMatchObject({ status: "refused" });
    expect(h.confirms).toBe(0);
  });

  it("an unverifiable quote needs no check", async () => {
    const { h, quote } = engine(clankWorld({ quoterError: "unavailable" }));
    expect(await quote()).toMatchObject({ status: "unverifiable", reason: "rpc_unavailable" });
    expect(h.confirms).toBe(0);
  });
});
