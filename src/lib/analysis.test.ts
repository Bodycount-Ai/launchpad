import { describe, expect, it } from "vitest";
import { marketRatios, safeRatio } from "./analysis";
import { UNAVAILABLE, formatMultiple, formatShare } from "./format";

const base = {
  marketCapUsd: 75_687.7,
  volume24hUsd: 1145,
  liquidityUsd: 31_537.49,
  buys24h: 5,
  sells24h: 6,
};

describe("safeRatio", () => {
  it.each([
    [1, 2, 0.5],
    [0, 5, 0],
  ])("%d / %d = %d", (n, d, r) => expect(safeRatio(n, d)).toBe(r));
  it.each([
    [1, 0],
    [1, -2],
    [-1, 2],
    [null, 2],
    [2, null],
    [undefined, 1],
    [NaN, 1],
    [1, NaN],
    [Infinity, 1],
    [1, Infinity],
    ["1", 2],
    [1e308, 1e-308], // overflows to Infinity
  ])("%j / %j is null, never 0 or Infinity", (n, d) => expect(safeRatio(n, d)).toBeNull());
});

describe("marketRatios", () => {
  it("calculates the three ratios from reported figures", () => {
    const r = marketRatios(base);
    expect(r.liquidityToMarketCapPercent).toBeCloseTo(41.667, 2);
    expect(r.volumeToLiquidity).toBeCloseTo(0.0363, 3);
    expect(r.buySharePercent).toBeCloseTo(45.4545, 3);
  });
  it("a market with no trades has no buy share (not 0% and not 50%)", () => {
    expect(marketRatios({ ...base, buys24h: 0, sells24h: 0 }).buySharePercent).toBeNull();
  });
  it("a real zero volume is a real 0x multiple, not unavailable", () => {
    expect(marketRatios({ ...base, volume24hUsd: 0 }).volumeToLiquidity).toBe(0);
  });
  it("a missing input makes only the ratios that need it unavailable", () => {
    const r = marketRatios({ ...base, liquidityUsd: null });
    expect(r.liquidityToMarketCapPercent).toBeNull();
    expect(r.volumeToLiquidity).toBeNull();
    expect(r.buySharePercent).not.toBeNull();
    const t = marketRatios({ ...base, sells24h: null });
    expect(t.buySharePercent).toBeNull(); // a missing half is not zero
  });
  it("zero market cap or zero liquidity gives unavailable, not Infinity", () => {
    expect(marketRatios({ ...base, marketCapUsd: 0 }).liquidityToMarketCapPercent).toBeNull();
    expect(marketRatios({ ...base, liquidityUsd: 0 }).volumeToLiquidity).toBeNull();
  });
  it("null market gives all unavailable", () => {
    expect(marketRatios(null)).toEqual({
      liquidityToMarketCapPercent: null,
      volumeToLiquidity: null,
      buySharePercent: null,
    });
  });
});

describe("ratio formatting", () => {
  it("formats shares and multiples, and never prints NaN or Infinity", () => {
    expect(formatShare(41.667)).toBe("41.7%");
    expect(formatShare(0)).toBe("0.0%");
    expect(formatMultiple(0.0363)).toBe("0.04×");
    expect(formatMultiple(14.974)).toBe("14.97×");
    expect(formatMultiple(12_345.678)).toBe("12,345.68×");
    expect(formatMultiple(2e12)).toBe("2.00e+12×");
    for (const f of [formatShare, formatMultiple])
      for (const v of [null, undefined, NaN, Infinity, -1]) expect(f(v as never)).toBe(UNAVAILABLE);
  });
});
