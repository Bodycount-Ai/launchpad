import { describe, expect, it } from "vitest";
import ohlcvTe from "@/server/providers/clanker/__fixtures__/ohlcv-te-60.json";
import ohlcvBlue from "@/server/providers/clanker/__fixtures__/ohlcv-blue-60.json";
import { mapCandles } from "@/server/providers/clanker/map";
import type { Candle } from "@/server/providers/types";
import { CANDLE_STEP_SECONDS, CHART, buildChart } from "./chart";

const c = (time: number, o: number, h: number, l: number, cl: number, volume = 1): Candle => ({
  time,
  open: o,
  high: h,
  low: l,
  close: cl,
  volume,
});
const T = 1_800_000_000 - (1_800_000_000 % 3600);
const mapped = (raw: unknown) => {
  const r = mapCandles(raw);
  if (!r.ok) throw new Error("fixture failed to map");
  return r.data.candles;
};

describe("buildChart", () => {
  it("returns null for no candles, non-finite numbers, negative volume or unordered times", () => {
    expect(buildChart([], "60")).toBeNull();
    expect(buildChart([c(T, 1, 2, 0.5, NaN)], "60")).toBeNull();
    expect(buildChart([c(T, 1, 2, 0.5, 1, -1)], "60")).toBeNull();
    expect(buildChart([c(T, 1, 2, 0.5, 1), c(T, 1, 2, 0.5, 1)], "60")).toBeNull();
    expect(buildChart([c(T + 3600, 1, 2, 0.5, 1), c(T, 1, 2, 0.5, 1)], "60")).toBeNull();
  });
  it("marks up, down and flat candles by close versus open", () => {
    const g = buildChart(
      [c(T, 1, 2, 1, 2), c(T + 3600, 2, 2, 1, 1), c(T + 7200, 1.5, 2, 1, 1.5)],
      "60",
    );
    expect(g?.candles.map((x) => x.direction)).toEqual(["up", "down", "flat"]);
  });
  it("keeps every coordinate inside the drawing area, and higher prices higher up", () => {
    const g = buildChart(mapped(ohlcvTe), "60")!;
    expect(g).not.toBeNull();
    for (const d of g.candles) {
      expect(d.wickTop).toBeGreaterThanOrEqual(0);
      expect(d.wickBottom).toBeLessThanOrEqual(CHART.priceHeight);
      expect(d.wickTop).toBeLessThanOrEqual(d.bodyTop + 1e-9);
      expect(d.x).toBeGreaterThan(0);
      expect(d.x).toBeLessThan(CHART.width);
      expect(d.volumeTop).toBeGreaterThanOrEqual(CHART.priceHeight);
      expect(d.volumeTop + d.volumeHeight).toBeLessThanOrEqual(
        CHART.priceHeight + CHART.gap + CHART.volumeHeight + 1e-9,
      );
    }
  });
  it("positions candles by time, so a missing period stays an empty gap", () => {
    const g = buildChart([c(T, 1, 2, 1, 2), c(T + 3 * 3600, 1, 2, 1, 2)], "60")!;
    const [a, b] = g.candles;
    expect(b.x - a.x).toBeCloseTo((3 * CHART.width) / 4); // 4 slots, 3 apart
  });
  it("scales volume to the largest bar and draws no bar for zero volume", () => {
    const g = buildChart(
      [c(T, 1, 2, 1, 2, 10), c(T + 3600, 1, 2, 1, 2, 5), c(T + 7200, 1, 2, 1, 2, 0)],
      "60",
    )!;
    expect(g.candles[0].volumeHeight).toBeCloseTo(CHART.volumeHeight);
    expect(g.candles[1].volumeHeight).toBeCloseTo(CHART.volumeHeight / 2);
    expect(g.candles[2].volumeHeight).toBe(0);
  });
  it("all-zero volume (the recorded BLUE series) gives no volume bars and no NaN", () => {
    const g = buildChart(mapped(ohlcvBlue), "60")!;
    expect(g.maxVolume).toBe(0);
    expect(g.candles.every((d) => d.volumeHeight === 0)).toBe(true);
    expect(JSON.stringify(g)).not.toMatch(/null|NaN/);
  });
  it("a single flat candle (high = low) still gets a finite, visible band", () => {
    const g = buildChart(mapped(ohlcvBlue), "60")!;
    expect(g.high).toBeGreaterThan(g.low);
    for (const d of g.candles) {
      expect(Number.isFinite(d.bodyTop)).toBe(true);
      expect(d.bodyHeight).toBeGreaterThanOrEqual(1);
    }
  });
  it("an all-zero price series does not divide by zero", () => {
    const g = buildChart([c(T, 0, 0, 0, 0, 0)], "60")!;
    expect(g.high).toBeGreaterThan(g.low);
    expect(Number.isFinite(g.candles[0].bodyTop)).toBe(true);
  });
  it("draws a body even when open/close sit outside the stated high/low, without altering data", () => {
    const input = [c(T, 1, 2, 1.5, 3)];
    const g = buildChart(input, "60")!;
    expect(g.high).toBe(3);
    expect(g.low).toBe(1);
    expect(input[0].high).toBe(2);
  });
  it("caps the body width for a single candle and keeps a minimum for dense ones", () => {
    expect(buildChart([c(T, 1, 2, 1, 2)], "60")!.candles[0].bodyWidth).toBeLessThanOrEqual(30);
    const many = Array.from({ length: 100 }, (_, i) => c(T + i * 3600, 1, 2, 1, 1 + (i % 2)));
    expect(buildChart(many, "60")!.candles[0].bodyWidth).toBeGreaterThanOrEqual(1.5);
  });
  it("squeezes out very long quiet stretches instead of drawing hairlines, and says so", () => {
    const g = buildChart([c(T, 1, 2, 1, 2), c(T + 5000 * 60, 1, 2, 1, 2)], "1")!;
    expect(g.compressed).toBe(true);
    expect(g.candles[1].x).toBeCloseTo(CHART.width * 0.75);
    expect(buildChart([c(T, 1, 2, 1, 2), c(T + 60, 1, 2, 1, 2)], "1")!.compressed).toBe(false);
  });
  it("the step table covers every timeframe", () => {
    expect(Object.values(CANDLE_STEP_SECONDS)).toEqual([60, 300, 900, 3600, 14400, 86400]);
  });
});
