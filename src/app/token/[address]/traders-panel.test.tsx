import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const loadTopTraders = vi.fn();
vi.mock("@/server/pages/traders", () => ({
  loadTopTraders: (...args: unknown[]) => loadTopTraders(...args),
}));
vi.mock("@/server/pages/clock", () => ({
  currentTimeMs: () => Date.parse("2026-12-15T12:00:00Z"),
}));

import { TradersPanel } from "./traders-panel";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const access = {} as never;
const run = async (
  period: "day" | "week" | "month" = "day",
  sort: "volume" | "profit" | "loss" = "volume",
) => render(await TradersPanel({ access, address: ADDR, period, sort }));
const ok = {
  ok: true,
  data: {
    available: true,
    period: "week",
    sort: "profit",
    traders: [
      {
        address: "0x" + "12".repeat(20),
        boughtUsd: 1,
        soldUsd: 2,
        volumeUsd: 3,
        realizedProfitUsd: 1,
        realizedProfitPercent: 5,
        buys: 1,
        sells: 1,
        isBot: false,
        label: null,
      },
    ],
  },
  stale: false,
  fetchedAt: Date.parse("2026-12-15T11:59:30Z"),
};

beforeEach(() => vi.clearAllMocks());

describe("TradersPanel", () => {
  it("passes the proof, address, period and ranking to the loader and renders the table", async () => {
    loadTopTraders.mockResolvedValue(ok);
    await run("week", "profit");
    expect(loadTopTraders).toHaveBeenCalledWith(access, ADDR, "week", "profit");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("+$1.00")).toBeInTheDocument();
  });
  it("a 404 keeps the period and ranking links", async () => {
    loadTopTraders.mockResolvedValue({ ok: false, error: { code: "not_found" } });
    await run();
    expect(screen.getByText(/no trader information for this token/)).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Trader period" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Trader ranking" })).toBeInTheDocument();
  });
  it.each([
    ["rate_limited", /Requests are being limited/],
    ["upstream_unavailable", /did not answer/],
    ["invalid_upstream", /could not read/],
    ["invalid_request", /could not be loaded/],
  ])(
    "shows a specific message for %s, never upstream text, with a retry on the same view",
    async (code, re) => {
      loadTopTraders.mockResolvedValue({
        ok: false,
        error: { code, retryAfterSeconds: 12, message: "SECRET https://internal" },
      });
      const { container } = await run("month", "loss");
      expect(container.textContent).toMatch(re);
      expect(container.textContent).not.toMatch(/SECRET|internal/);
      expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
        "href",
        `/token/${ADDR}?tab=traders&period=month&sort=loss`,
      );
      expect(screen.getByRole("navigation", { name: "Trader period" })).toBeInTheDocument();
    },
  );
  it("carries the stale cause through", async () => {
    loadTopTraders.mockResolvedValue({ ...ok, stale: true, staleCause: "upstream" });
    await run();
    expect(screen.getByText(/during a source outage/)).toBeInTheDocument();
  });
});
