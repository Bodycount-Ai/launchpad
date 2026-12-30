import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ohlcvTe from "@/server/providers/clanker/__fixtures__/ohlcv-te-60.json";
import ohlcvBlue from "@/server/providers/clanker/__fixtures__/ohlcv-blue-60.json";
import { mapCandles } from "@/server/providers/clanker/map";
import type { CandleSeries } from "@/server/providers/types";
import { ChartView } from "./chart-view";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const A = "0xabcdef0123456789abcdef0123456789abcdef01";
const series = (raw: unknown): CandleSeries => {
  const r = mapCandles(raw);
  if (!r.ok) throw new Error("fixture failed to map");
  return r.data;
};
const view = (s: CandleSeries, extra: object = {}) =>
  render(
    <ChartView
      series={s}
      address={A}
      resolution="60"
      fetchedAt={NOW - 30_000}
      stale={false}
      nowMs={NOW}
      {...extra}
    />,
  );

describe("ChartView", () => {
  it("draws one candle group per recorded candle, with volume, and an accessible name", () => {
    const s = series(ohlcvTe);
    const { container } = view(s);
    const svg = screen.getByRole("img", { name: /Candlestick chart of 30 candles with volume/ });
    expect(svg).toBeInTheDocument();
    expect(container.querySelectorAll("[data-candle]")).toHaveLength(s.candles.length);
    expect(container.querySelectorAll("svg rect").length).toBeGreaterThan(s.candles.length);
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.querySelector("script, foreignObject")).toBeNull();
  });
  it("shows summary figures, the volume-unit caveat and the fetch time", () => {
    view(series(ohlcvTe));
    expect(screen.getByText("Latest close")).toBeInTheDocument();
    expect(screen.getByText(/does not document the unit/)).toBeInTheDocument();
    expect(screen.getByText(/Chart data fetched/)).toBeInTheDocument();
    expect(screen.getByText(/may still be forming/)).toBeInTheDocument();
  });
  it("timeframe links: six options, the current one marked, default has no parameter", () => {
    view(series(ohlcvTe), { resolution: "240" });
    const nav = screen.getByRole("navigation", { name: "Chart timeframe" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["1m", "5m", "15m", "1h", "4h", "1D"]);
    expect(links[4]).toHaveAttribute("aria-current", "true");
    expect(links[3]).toHaveAttribute("href", `/token/${A}?tab=chart`);
    expect(links[5]).toHaveAttribute("href", `/token/${A}?tab=chart&tf=1D`);
  });
  it("timeframe links follow a page's own link builder when one is passed (the CSWAP page)", () => {
    view(series(ohlcvTe), { hrefFor: (tf: string) => `/token?tf=${tf}` });
    const nav = screen.getByRole("navigation", { name: "Chart timeframe" });
    const links = within(nav).getAllByRole("link");
    expect(links[5]).toHaveAttribute("href", "/token?tf=1D");
  });
  it("an empty series is a clear message, not a blank chart or a zero price", () => {
    const { container } = view({ candles: [], noMore: false });
    expect(screen.getByText(/no candles for this token at this timeframe/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.textContent).not.toMatch(/\$0/);
  });
  it("undrawable data says so instead of drawing something wrong", () => {
    view({
      candles: [
        { time: 2, open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      ],
      noMore: false,
    });
    expect(screen.getByText(/could not be drawn safely/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("the recorded single zero-volume candle renders without errors", () => {
    const { container } = view(series(ohlcvBlue));
    expect(container.querySelectorAll("[data-candle]")).toHaveLength(1);
    expect(container.innerHTML).not.toMatch(/NaN|undefined/);
  });
  it("mentions that the source reports no earlier data when it does", () => {
    view({ ...series(ohlcvTe), noMore: true });
    expect(screen.getByText(/no earlier data/)).toBeInTheDocument();
  });
  it("shows the stale cause", () => {
    view(series(ohlcvTe), { stale: true, staleCause: "local_budget" });
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
  });
});
