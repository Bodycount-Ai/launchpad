import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const loadTrades = vi.fn();
vi.mock("@/server/pages/trades", () => ({
  loadTrades: (...args: unknown[]) => loadTrades(...args),
}));
vi.mock("@/server/pages/clock", () => ({
  currentTimeMs: () => Date.parse("2026-12-15T12:00:00Z"),
}));

import { TradesPanel } from "./trades-panel";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const access = {} as never;
const run = async (cursor?: string) => render(await TradesPanel({ access, address: ADDR, cursor }));
const page = {
  available: true,
  trades: [
    {
      id: "a:1",
      txHash: "0x" + "ab".repeat(32),
      timestamp: 1797330000,
      maker: "0x" + "12".repeat(20),
      side: "buy",
      amount: 10,
      priceUsd: 0.5,
      valueUsd: 5,
    },
  ],
  nextCursor: "next+1=",
};
const okResult = {
  ok: true,
  data: page,
  stale: false,
  fetchedAt: Date.parse("2026-12-15T11:59:30Z"),
};

beforeEach(() => vi.clearAllMocks());

describe("TradesPanel", () => {
  it("passes the proof, address and cursor to the loader and renders the page", async () => {
    loadTrades.mockResolvedValue(okResult);
    await run("cur=");
    expect(loadTrades).toHaveBeenCalledWith(access, ADDR, "cur=");
    expect(screen.getByText("Buy")).toBeInTheDocument();
  });
  it("carries the stale cause through", async () => {
    loadTrades.mockResolvedValue({ ...okResult, stale: true, staleCause: "upstream" });
    await run();
    expect(screen.getByText(/during a source outage/)).toBeInTheDocument();
  });
  it("an unusable older-page cursor is a calm message with a link to the newest trades", async () => {
    loadTrades.mockResolvedValue({ ok: false, error: { code: "invalid_request" } });
    await run("stale");
    expect(screen.getByText(/no longer available/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /newest trades/ })).toHaveAttribute(
      "href",
      `/token/${ADDR}?tab=trades`,
    );
  });
  it.each([
    ["not_found", /no trade information/],
    ["rate_limited", /Requests are being limited/],
    ["upstream_unavailable", /did not answer/],
    ["invalid_upstream", /could not read/],
    ["invalid_request", /could not be loaded/],
  ])("shows a specific message for %s, never upstream text", async (code, re) => {
    loadTrades.mockResolvedValue({
      ok: false,
      error: { code, retryAfterSeconds: 12, message: "SECRET https://internal" },
    });
    const { container } = await run();
    expect(container.textContent).toMatch(re);
    expect(container.textContent).not.toMatch(/SECRET|internal/);
  });
  it("the retry link returns to the same page, cursor included", async () => {
    loadTrades.mockResolvedValue({ ok: false, error: { code: "upstream_unavailable" } });
    await run("a+b=");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
      "href",
      `/token/${ADDR}?tab=trades&cursor=a%2Bb%3D`,
    );
  });
});
