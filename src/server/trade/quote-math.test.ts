import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/quotes-70850878.json";
import {
  MAX_TICK,
  MIN_TICK,
  sqrtPriceAtTick,
  RATE_SCALE,
  ceilDiv,
  centiBpsUp,
  decompose,
  inRangeEstimate,
  matchesQuoter,
  minReceived,
  rateExceedsBps,
  rateToBps,
  sellSpotOut,
  spotOut,
} from "./quote-math";

const B = (v: string | number) => BigInt(v);

interface RecordedState {
  rates: Record<string, string>;
  sqrtPriceX96: string;
  liquidity: string;
  quotes: { amountIn: string; out: string }[];
}

const replay = (s: RecordedState) =>
  s.quotes.map((q) => ({
    amountIn: B(q.amountIn),
    out: B(q.out),
    sqrtPriceX96: B(s.sqrtPriceX96),
    liquidity: B(s.liquidity),
    quoteRate: B(s.rates.quoteRate),
    burnRate: B(s.rates.burnRate),
  }));

describe("the independent estimate reproduces REAL Quoter output (recorded, block 70,850,878)", () => {
  for (const t of fixture.tokens) {
    it(`${t.symbol}: every recorded size, to the wei`, () => {
      for (const c of replay(t)) {
        const est = inRangeEstimate(c);
        expect(matchesQuoter(est, c.out)).toBe(true);
        // Not merely "close": the maths follows Uniswap's rounding, so it is exact here.
        expect(est).toBe(c.out);
      }
    });
  }

  it("COOKR through its own launch window: a surcharge of up to 91% included, to the wei", () => {
    for (const point of fixture.launchWindow.points) {
      for (const c of replay(point)) expect(inRangeEstimate(c)).toBe(c.out);
    }
    // The recorded surcharge really decays across the window (a vacuous fixture would not).
    const surcharges = fixture.launchWindow.points.map((p) => B(p.rates.surchargeRate));
    expect(surcharges[0]).toBeGreaterThan(surcharges[1]);
    expect(surcharges[3]).toBeGreaterThan(B(0));
    expect(surcharges[4]).toBe(B(0));
  });

  it("with a burn share (simulated through a state override): additive, to the wei", () => {
    expect(fixture.burnSimulation.note).toMatch(/SIMULATION/);
    for (const sim of fixture.burnSimulation.cases) {
      expect(B(sim.rates.burnRate)).toBeGreaterThan(B(0));
      for (const c of replay(sim)) expect(inRangeEstimate(c)).toBe(c.out);
    }
  });
});

describe("tax and price impact: the combined tax is q + b (additive), never 1 - (1-q)(1-b)", () => {
  // The two formulas differ by q*b. On a near-zero trade the true impact is ~0, so the wrong
  // formula shows a phantom impact of about q*b; this is the regression the review asked for.
  const sim = fixture.burnSimulation.cases[0]!;
  const q = B(sim.rates.quoteRate);
  const b = B(sim.rates.burnRate);
  const tiny = sim.quotes[0]!;

  it("the real quote at a tiny size has ~0 price impact under q + b", () => {
    const split = decompose({
      amountIn: B(tiny.amountIn),
      out: B(tiny.out),
      sqrtPriceX96: B(sim.sqrtPriceX96),
      combinedRate: q + b,
    });
    expect(split).not.toBeNull();
    // 0.0003% on a 1e14-wei trade in a pool with 5e22 liquidity: single-digit hundredths of a bp.
    expect(Number(split!.priceImpactCenti)).toBeLessThan(10);
  });

  it("the multiplicative formula would invent a phantom impact of about q*b", () => {
    // Tax factor of the wrong model: (1-q)(1-b) instead of (1-q-b).
    const wrongCombined = q + b - (q * b) / RATE_SCALE;
    const split = decompose({
      amountIn: B(tiny.amountIn),
      out: B(tiny.out),
      sqrtPriceX96: B(sim.sqrtPriceX96),
      combinedRate: wrongCombined,
    });
    // q*b = 0.023 * 0.027 = 0.0621% = 6.21 bp = 621 hundredths. The wrong model reports ~that.
    expect(split).not.toBeNull();
    expect(Number(split!.priceImpactCenti)).toBeGreaterThan(600);
  });

  it("the additive impact grows smoothly with size; it is never negative", () => {
    const impacts = sim.quotes.map(
      (c) =>
        decompose({
          amountIn: B(c.amountIn),
          out: B(c.out),
          sqrtPriceX96: B(sim.sqrtPriceX96),
          combinedRate: q + b,
        })!.priceImpactCenti,
    );
    for (let i = 1; i < impacts.length; i++) expect(impacts[i]!).toBeGreaterThan(impacts[i - 1]!);
    for (const v of impacts) expect(v >= B(0)).toBe(true);
  });

  it("total shortfall equals tax plus impact, within one hundredth of a bp of rounding", () => {
    const c = sim.quotes[2]!;
    const split = decompose({
      amountIn: B(c.amountIn),
      out: B(c.out),
      sqrtPriceX96: B(sim.sqrtPriceX96),
      combinedRate: q + b,
    })!;
    const T = Number(centiBpsUp(q + b, RATE_SCALE)); // hundredths of bps
    const I = Number(split.priceImpactCenti);
    // (1-T)(1-I) = 1 - S  =>  S = T + I - T*I   (in fractions)
    const expected = T + I - (T * I) / 1_000_000;
    expect(Math.abs(Number(split.totalShortfallCenti) - expected)).toBeLessThan(3);
  });
});

describe("decompose refuses numbers that contradict the fee model", () => {
  const t = fixture.tokens[0]!;
  const A = B(t.quotes[1]!.amountIn);
  const sqrtP = B(t.sqrtPriceX96);
  const combined = B(t.rates.quoteRate) + B(t.rates.burnRate);
  const spot = spotOut(A, sqrtP);

  it("an output above what spot and tax allow is rejected, never shown as negative impact", () => {
    expect(
      decompose({ amountIn: A, out: spot, sqrtPriceX96: sqrtP, combinedRate: combined }),
    ).toBeNull();
    expect(
      decompose({ amountIn: A, out: spot * B(2), sqrtPriceX96: sqrtP, combinedRate: combined }),
    ).toBeNull();
  });

  it.each([
    ["a combined rate of 100% or more", RATE_SCALE],
    ["a negative combined rate", B(-1)],
  ])("%s is rejected", (_n, rate) => {
    expect(
      decompose({ amountIn: A, out: B(1), sqrtPriceX96: sqrtP, combinedRate: rate }),
    ).toBeNull();
  });

  it("a zero price or zero amount cannot be divided by", () => {
    expect(
      decompose({ amountIn: A, out: B(1), sqrtPriceX96: B(0), combinedRate: combined }),
    ).toBeNull();
    expect(
      decompose({ amountIn: B(0), out: B(0), sqrtPriceX96: sqrtP, combinedRate: combined }),
    ).toBeNull();
  });

  it("an output that is exactly spot-after-tax is zero impact, within rounding slack", () => {
    const net = (spot * (RATE_SCALE - combined)) / RATE_SCALE;
    const r = decompose({ amountIn: A, out: net, sqrtPriceX96: sqrtP, combinedRate: combined });
    expect(r?.priceImpactCenti).toBe(B(0));
  });
});

describe("matchesQuoter", () => {
  it("accepts rounding noise and rejects a real difference", () => {
    const q = B("1000000000000000000000000");
    expect(matchesQuoter(q, q)).toBe(true);
    expect(matchesQuoter(q + B(8), q)).toBe(true);
    expect(matchesQuoter(q - B(8), q)).toBe(true);
    // one part per billion is already far more than rounding
    expect(matchesQuoter(q + q / B(1_000_000_000), q)).toBe(false);
    // a different-liquidity range moves the output by percent, not parts per trillion
    expect(matchesQuoter((q * B(99)) / B(100), q)).toBe(false);
    expect(matchesQuoter(B(0), q)).toBe(false);
  });
});

describe("rates, limits and rounding", () => {
  it("rateToBps is exact for round rates and rounds UP otherwise (never understates a fee)", () => {
    expect(rateToBps(B("10000000000000000000000"))).toBe(100);
    expect(rateToBps(B("23000000000000000000000"))).toBe(230);
    expect(rateToBps(B("1"))).toBe(0.01);
    expect(rateToBps(B("0"))).toBe(0);
    expect(rateToBps(B("10000000000000000000001"))).toBe(100.01);
  });

  it("rateExceedsBps is exact at the boundary", () => {
    const cap = B("50000000000000000000000"); // exactly 500 bps
    expect(rateExceedsBps(cap, 500)).toBe(false);
    expect(rateExceedsBps(cap + B(1), 500)).toBe(true);
    expect(rateExceedsBps(cap - B(1), 500)).toBe(false);
    expect(rateExceedsBps(B(0), 0)).toBe(false);
    expect(rateExceedsBps(B(1), 0)).toBe(true);
  });

  it("minReceived floors, scales with slippage and never exceeds the quote", () => {
    expect(minReceived(B(10_000), 100)).toBe(B(9_900));
    expect(minReceived(B(10_000), 1_000)).toBe(B(9_000));
    expect(minReceived(B(10_000), 10)).toBe(B(9_990));
    expect(minReceived(B(999), 100)).toBe(B(989)); // floor(989.01)
    expect(minReceived(B(0), 100)).toBe(B(0));
    const out = B("3530172100106010098642562");
    for (const s of [10, 100, 500, 1_000]) {
      const m = minReceived(out, s);
      expect(m <= out).toBe(true);
      expect(m * B(10_000) <= out * B(10_000 - s)).toBe(true);
      expect((m + B(1)) * B(10_000) > out * B(10_000 - s)).toBe(true);
    }
  });

  it("ceilDiv and centiBpsUp round up and treat non-positive parts as zero", () => {
    expect(ceilDiv(B(7), B(2))).toBe(B(4));
    expect(ceilDiv(B(8), B(2))).toBe(B(4));
    expect(centiBpsUp(B(0), B(10))).toBe(B(0));
    expect(centiBpsUp(B(-5), B(10))).toBe(B(0));
    expect(centiBpsUp(B(1), B(1_000_000))).toBe(B(1));
  });

  it("spotOut is amountIn at the price sqrtP^2 / 2^192", () => {
    const Q96 = B(2) ** B(96);
    expect(spotOut(B(1000), Q96)).toBe(B(1000)); // price 1
    expect(spotOut(B(1000), Q96 * B(2))).toBe(B(4000)); // sqrt 2 => price 4
  });

  it("handles 1 ETH in a pool far larger than any real one without overflow or precision loss", () => {
    const Q96 = B(2) ** B(96);
    const est = inRangeEstimate({
      amountIn: B(10) ** B(18),
      sqrtPriceX96: Q96 * B(1_000_000),
      liquidity: B(10) ** B(30),
      quoteRate: B(10) ** B(22),
      burnRate: B(0),
    });
    expect(est > B(0)).toBe(true);
    // 1e12 token per ETH at price 1e12, 1% off the input, negligible impact
    expect(est).toBeLessThan((B(10) ** B(18) * B(10) ** B(12) * B(99)) / B(100) + B(1));
  });
});

describe("sellSpotOut: the spot ETH value of a token amount", () => {
  const Q96 = BigInt(2) ** BigInt(96);
  it("is the inverse of the buy direction at price 1 and price 4", () => {
    expect(sellSpotOut(BigInt(1_000), Q96)).toBe(BigInt(1_000));
    // sqrtP = 2: 4 tokens per ETH, so 1,000 tokens are worth 250 wei
    expect(sellSpotOut(BigInt(1_000), Q96 * BigInt(2))).toBe(BigInt(250));
    expect(spotOut(BigInt(250), Q96 * BigInt(2))).toBe(BigInt(1_000));
  });
  it("rounds down and is zero for a zero price", () => {
    expect(sellSpotOut(BigInt(3), Q96 * BigInt(2))).toBe(BigInt(0));
    expect(sellSpotOut(BigInt(1_000), BigInt(0))).toBe(BigInt(0));
  });
});

describe("sqrtPriceAtTick (Uniswap TickMath)", () => {
  it("matches TickMath's known values", () => {
    expect(sqrtPriceAtTick(0)).toBe(BigInt("79228162514264337593543950336"));
    expect(sqrtPriceAtTick(MIN_TICK)).toBe(BigInt("4295128739"));
    expect(sqrtPriceAtTick(MAX_TICK)).toBe(
      BigInt("1461446703485210103287273052203988822378723970342"),
    );
    expect(sqrtPriceAtTick(1)).toBe(BigInt("79232123823359799118286999568"));
    expect(sqrtPriceAtTick(-1)).toBe(BigInt("79224201403219477170569942574"));
  });

  it("agrees with sqrt(1.0001^t) for every bit of the tick, both signs", () => {
    for (let bit = 0; bit < 20; bit++) {
      for (const tick of [1 << bit, -(1 << bit)]) {
        if (tick > MAX_TICK || tick < MIN_TICK) continue;
        const exact = Number(sqrtPriceAtTick(tick)) / 2 ** 96;
        const approx = Math.exp((tick * Math.log(1.0001)) / 2);
        expect(Math.abs(exact / approx - 1)).toBeLessThan(1e-9);
      }
    }
  });

  it("refuses ticks outside the range", () => {
    expect(() => sqrtPriceAtTick(MAX_TICK + 1)).toThrow();
    expect(() => sqrtPriceAtTick(MIN_TICK - 1)).toThrow();
    expect(() => sqrtPriceAtTick(0.5)).toThrow();
  });
});
