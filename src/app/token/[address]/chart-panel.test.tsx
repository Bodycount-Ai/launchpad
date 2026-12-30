import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const loadCandles = vi.fn();
vi.mock("@/server/pages/candles", () => ({
  loadCandles: (...args: unknown[]) => loadCandles(...args),
}));
vi.mock("@/server/pages/clock", () => ({
  currentTimeMs: () => Date.parse("2026-12-15T12:00:00Z"),
}));

import { ChartPanel } from "./chart-panel";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const POOL = "0x" + "cd".repeat(20);
const access = {} as never;
const run = async (pool: string | null = POOL, resolution: "60" | "1D" = "60") =>
  render(await ChartPanel({ access, address: ADDR, pool, resolution }));
const ok = {
  ok: true,
  data: {
    candles: [{ time: 1797321600, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 }],
    noMore: false,
  },
  stale: false,
  fetchedAt: Date.parse("2026-12-15T11:59:30Z"),
};

beforeEach(() => vi.clearAllMocks());

describe("ChartPanel", () => {
  it("passes the proof, address, pool and timeframe to the loader and renders the chart", async () => {
    loadCandles.mockResolvedValue(ok);
    await run(POOL, "1D");
    expect(loadCandles).toHaveBeenCalledWith(access, ADDR, POOL, "1D");
    expect(screen.getByRole("img", { name: /Candlestick chart/ })).toBeInTheDocument();
  });
  it("without a pool it says there is no chart and never calls the loader", async () => {
    await run(null);
    expect(screen.getByText(/gave no pool/)).toBeInTheDocument();
    expect(loadCandles).not.toHaveBeenCalled();
  });
  it("a 404 keeps the timeframe links so another timeframe can be tried", async () => {
    loadCandles.mockResolvedValue({ ok: false, error: { code: "not_found" } });
    await run();
    expect(screen.getByText(/no candle data for this token at this timeframe/)).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Chart timeframe" })).toBeInTheDocument();
  });
  it.each([
    ["rate_limited", /Requests are being limited/],
    ["upstream_unavailable", /did not answer/],
    ["invalid_upstream", /could not read/],
    ["invalid_request", /could not be loaded/],
  ])(
    "shows a specific message for %s, never upstream text, with a retry on the same timeframe",
    async (code, re) => {
      loadCandles.mockResolvedValue({
        ok: false,
        error: { code, retryAfterSeconds: 12, message: "SECRET https://internal" },
      });
      const { container } = await run(POOL, "1D");
      expect(container.textContent).toMatch(re);
      expect(container.textContent).not.toMatch(/SECRET|internal/);
      expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
        "href",
        `/token/${ADDR}?tab=chart&tf=1D`,
      );
    },
  );
});
