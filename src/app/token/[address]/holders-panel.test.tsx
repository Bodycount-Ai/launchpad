import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadHolders = vi.fn();
vi.mock("@/server/pages/holders", () => ({
  loadHolders: (...args: unknown[]) => loadHolders(...args),
}));
vi.mock("@/server/pages/clock", () => ({
  currentTimeMs: () => Date.parse("2026-12-15T12:00:00Z"),
}));

import { HoldersPanel } from "./holders-panel";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const access = {} as never;
const run = async () => render(await HoldersPanel({ access, address: ADDR }));
const snapshot = {
  status: "enabled",
  count: 165,
  top10Percent: 38.06,
  holders: [{ address: "0x" + "12".repeat(20), amount: 5, percent: 4.2, label: "Pool" }],
};

beforeEach(() => vi.clearAllMocks());

describe("HoldersPanel", () => {
  it("passes the proof and address to the loader and renders the data", async () => {
    loadHolders.mockResolvedValue({
      ok: true,
      data: snapshot,
      stale: false,
      fetchedAt: Date.parse("2026-12-15T11:59:30Z"),
    });
    await run();
    expect(loadHolders).toHaveBeenCalledWith(access, ADDR);
    expect(screen.getByText("165")).toBeInTheDocument();
    expect(screen.getByText("Pool")).toBeInTheDocument();
  });
  it("renders the disabled state without a table", async () => {
    loadHolders.mockResolvedValue({
      ok: true,
      data: { status: "disabled", count: null, top10Percent: null, holders: [] },
      stale: false,
      fetchedAt: Date.parse("2026-12-15T11:59:30Z"),
    });
    await run();
    expect(screen.getByText(/keeps no holder list/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("carries the stale cause through", async () => {
    loadHolders.mockResolvedValue({
      ok: true,
      data: snapshot,
      stale: true,
      staleCause: "local_budget",
      fetchedAt: Date.parse("2026-12-15T11:55:00Z"),
    });
    await run();
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
  });
  it.each([
    ["not_found", /no holder information/],
    ["rate_limited", /Requests are being limited/],
    ["upstream_unavailable", /did not answer/],
    ["invalid_upstream", /could not read/],
    ["invalid_request", /could not be loaded/],
  ])("shows a specific message for %s, never upstream text", async (code, re) => {
    loadHolders.mockResolvedValue({
      ok: false,
      error: { code, retryAfterSeconds: 12, message: "SECRET https://internal" },
    });
    const { container } = await run();
    expect(screen.getByText(re)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/SECRET|internal/);
    if (code !== "not_found")
      expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
        "href",
        `/token/${ADDR}?tab=holders`,
      );
  });
});
