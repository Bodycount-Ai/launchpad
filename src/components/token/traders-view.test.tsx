import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import tradersDay from "@/server/providers/clanker/__fixtures__/traders-te-day-volume.json";
import tradersMonth from "@/server/providers/clanker/__fixtures__/traders-te-month-volume.json";
import tradersWeekLoss from "@/server/providers/clanker/__fixtures__/traders-te-week-loss.json";
import tradersBlue from "@/server/providers/clanker/__fixtures__/traders-blue-day-volume.json";
import { mapTraders } from "@/server/providers/clanker/map";
import type { TraderPeriod, TradersSnapshot, TraderSort } from "@/server/providers/types";
import { TradersView } from "./traders-view";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const A = "0xabcdef0123456789abcdef0123456789abcdef01";
const snap = (raw: unknown): TradersSnapshot => {
  const r = mapTraders(raw);
  if (!r.ok) throw new Error("fixture failed to map");
  return r.data;
};
const row = (o = {}) => ({
  address: "0x" + "12".repeat(20),
  boughtUsd: 100,
  soldUsd: 50,
  volumeUsd: 150,
  realizedProfitUsd: -5.5,
  realizedProfitPercent: -10,
  buys: 3,
  sells: 2,
  isBot: false,
  label: null,
  ...o,
});
const view = (
  s: TradersSnapshot,
  extra: {
    period?: TraderPeriod;
    sort?: TraderSort;
    stale?: boolean;
    staleCause?: "local_budget";
  } = {},
) =>
  render(
    <TradersView
      snapshot={s}
      address={A}
      period={extra.period ?? "day"}
      sort={extra.sort ?? "volume"}
      fetchedAt={NOW - 30_000}
      stale={extra.stale ?? false}
      staleCause={extra.staleCause}
      nowMs={NOW}
    />,
  );

describe("TradersView", () => {
  it("renders one row per recorded wallet, in the source's order, with BaseScan address links", () => {
    const s = snap(tradersDay);
    view(s);
    expect(screen.getAllByRole("row")).toHaveLength(s.traders.length + 1);
    const links = screen.getAllByTitle(/on BaseScan/);
    expect(links).toHaveLength(s.traders.length);
    expect(links[0]).toHaveAttribute(
      "href",
      `https://basescan.org/address/${s.traders[0].address}`,
    );
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(links[0]).toHaveAttribute("target", "_blank");
  });
  it("shows only the source's figures: volume, bought, sold, counts, realized profit and percent", () => {
    view(snap({ available: true, period: "day", sort: "volume", traders: [row()] }));
    const r = screen.getAllByRole("row")[1];
    expect(within(r).getAllByText("$150.00").length).toBeGreaterThan(0);
    expect(within(r).getByText("$100.00")).toBeInTheDocument();
    expect(within(r).getByText("$50.00")).toBeInTheDocument();
    expect(within(r).getByText("3 / 2")).toBeInTheDocument();
    expect(within(r).getByText("-$5.50")).toBeInTheDocument();
    expect(within(r).getByText("-10.00%")).toBeInTheDocument();
  });
  it("says the percentage basis is inferred, not documented, and does not state it as fact", () => {
    view(snap({ available: true, period: "day", sort: "volume", traders: [row()] }));
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/not documented by the source/);
    expect(text).toMatch(/inferred from sample figures, not confirmed/);
    expect(text).not.toMatch(/percentage is measured against/);
  });
  it("a missing realized figure is unavailable, a wallet with no sells says so instead of implying break-even", () => {
    view(
      snap({
        available: true,
        period: "day",
        sort: "volume",
        traders: [
          row({ realizedProfitUsd: null, realizedProfitPercent: null }),
          row({
            address: "0x" + "34".repeat(20),
            sells: 0,
            realizedProfitUsd: 0,
            realizedProfitPercent: 0,
          }),
        ],
      }),
    );
    const [, missing, noSells] = screen.getAllByRole("row");
    expect(within(missing).getAllByText("Unavailable").length).toBe(2);
    expect(within(noSells).getByText("no sells")).toBeInTheDocument();
    expect(within(noSells).getByText("$0.00", { selector: "td" })).toBeInTheDocument();
  });
  it("shows the source's label and bot tag as text, marked as the source's", () => {
    view(
      snap({
        available: true,
        period: "day",
        sort: "volume",
        traders: [row({ label: "Creator", isBot: true })],
      }),
    );
    expect(screen.getByText("Creator")).toBeInTheDocument();
    expect(screen.getByText("Bot (per source)")).toBeInTheDocument();
  });
  it("recorded week/loss data (with a bot flag) renders without errors and keeps the source order", () => {
    const s = snap(tradersWeekLoss);
    const { container } = view(s, { period: "week", sort: "loss" });
    expect(screen.getAllByRole("row")).toHaveLength(s.traders.length + 1);
    expect(screen.getAllByText("Bot (per source)").length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(/NaN|undefined|null/);
  });
  it("recorded month data (50 wallets) renders all rows", () => {
    view(snap(tradersMonth), { period: "month" });
    expect(screen.getAllByRole("row")).toHaveLength(51);
  });
  it("period and ranking links: current ones marked, defaults without parameters, the other choice kept", () => {
    view(snap(tradersDay), { period: "week", sort: "profit" });
    const period = within(screen.getByRole("navigation", { name: "Trader period" })).getAllByRole(
      "link",
    );
    expect(period.map((l) => l.textContent)).toEqual([
      "Last 24 hours",
      "Last 7 days",
      "Last 30 days",
    ]);
    expect(period[1]).toHaveAttribute("aria-current", "true");
    expect(period[0]).toHaveAttribute("href", `/token/${A}?tab=traders&sort=profit`);
    expect(period[2]).toHaveAttribute("href", `/token/${A}?tab=traders&period=month&sort=profit`);
    const sort = within(screen.getByRole("navigation", { name: "Trader ranking" })).getAllByRole(
      "link",
    );
    expect(sort.map((l) => l.textContent)).toEqual([
      "Most volume",
      "Biggest realized profit",
      "Biggest realized loss",
    ]);
    expect(sort[1]).toHaveAttribute("aria-current", "true");
    expect(sort[0]).toHaveAttribute("href", `/token/${A}?tab=traders&period=week`);
  });
  it("an empty list explains itself per ranking and keeps the links", () => {
    for (const [sort, re] of [
      ["volume", /lists no wallets for this period/],
      ["profit", /no wallets with a realized profit/],
      ["loss", /no wallets with a realized loss/],
    ] as const) {
      const { unmount } = view(snap(tradersBlue), { sort });
      expect(screen.getByText(re)).toBeInTheDocument();
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.getByRole("navigation", { name: "Trader ranking" })).toBeInTheDocument();
      unmount();
    }
  });
  it("a token the source does not index is a distinct state, not 'nobody traded'", () => {
    view(snap({ available: false, period: "day", sort: "volume", traders: [] }));
    expect(screen.getByText(/does not provide trader data for this token/)).toBeInTheDocument();
    expect(screen.getByText(/does not mean nobody has traded it/)).toBeInTheDocument();
  });
  it("states what the figures are and are not, and gives no advice or judgement", () => {
    const { container } = view(snap(tradersDay));
    expect(screen.getByText(/it says they come from Codex/)).toBeInTheDocument();
    expect(screen.getByText(/does not re-rank, add up or estimate/)).toBeInTheDocument();
    expect(screen.getByText(/covers only what a wallet sold/)).toBeInTheDocument();
    expect(
      screen.getByText(/not a measure of skill, advice or a reason to follow any wallet/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(
      /\bwhale\b|smart money|best trader|copy trade|\bscore\b(?! )/i,
    );
  });
  it("shows the fetch time and the source's cache window per period, and the stale cause", () => {
    view(snap(tradersDay), { period: "day", stale: true, staleCause: "local_budget" });
    expect(screen.getByText(/Trader data fetched/)).toBeInTheDocument();
    expect(screen.getByText(/up to 5 minutes/)).toBeInTheDocument();
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
  });
  it("renders hostile labels as inert text, with no inline styles", () => {
    const { container } = view(
      snap({
        available: true,
        period: "day",
        sort: "volume",
        traders: [row({ label: "<img src=x onerror=alert(1)>" })],
      }),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
  it("huge and tiny numbers cannot break the layout text", () => {
    view(
      snap({
        available: true,
        period: "day",
        sort: "volume",
        traders: [row({ volumeUsd: 1e20, boughtUsd: 1e-20, soldUsd: 0, realizedProfitUsd: -1e20 })],
      }),
    );
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});
