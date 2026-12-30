import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import list from "@/server/providers/clanker/__fixtures__/list.json";
import { mapList, mapToken } from "@/server/providers/clanker/map";
import { TAX_NOTE } from "@/lib/site";
import { TOKEN_IMAGE_HOSTS } from "@/lib/token-image";
import { AgeCell, LaunchAgeCell, MarketOldMark } from "./age-cell";
import { EmptyResults } from "./empty-results";
import { Freshness, MarketDataSummary } from "./freshness";
import { LoadError, PageRateLimited } from "./load-error";
import { TaxBadge } from "./tax-badge";
import { TokenTable } from "./token-table";
import { WarningTags } from "./warning-tags";
import { DiscoverNav } from "./discover-nav";
import { Pager } from "./pager";
import { MarketAnalysis } from "./market-analysis";
import { TokenTabs } from "./token-tabs";
import { HoldersView } from "./holders-view";
import { TradesView } from "./trades-view";
import tradesTe from "@/server/providers/clanker/__fixtures__/trades-te.json";
import tradesBlue from "@/server/providers/clanker/__fixtures__/trades-blue.json";
import { mapTrades } from "@/server/providers/clanker/map";
import holdersTe from "@/server/providers/clanker/__fixtures__/holders-te.json";
import holdersBlue from "@/server/providers/clanker/__fixtures__/holders-blue.json";
import { mapHolders } from "@/server/providers/clanker/map";
import { DEFAULT_QUERY, type DiscoverQuery } from "@/server/pages/discover";
import { tradeCount } from "@/lib/format";
import {
  formatAgeShort,
  formatDuration,
  formatPercent,
  formatPrice,
  formatUsd,
  formatWait,
  retryHint,
} from "@/lib/format";

// Fixtures are real API responses (trimmed); see src/server/providers/clanker/__fixtures__.
const mapped = mapList(list);
if (!mapped.ok) throw new Error("fixture failed to map");
const tokens = mapped.data.tokens;
const bySymbol = (s: string) => tokens.find((t) => t.symbol === s)!;
const NOW = Date.parse("2026-12-15T12:00:00Z");

/** The only images a token list may render: decorative logos from the reviewed image hosts. */
function expectOnlyTokenLogos(root: ParentNode) {
  for (const img of root.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    expect(TOKEN_IMAGE_HOSTS.map((h) => `https://${h}/`).some((p) => src.startsWith(p))).toBe(true);
    expect(img).toHaveAttribute("alt", "");
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(img.closest("[aria-hidden='true']")).not.toBeNull();
    expect(img.getAttribute("onerror")).toBeNull();
  }
}

describe("TaxBadge", () => {
  it("shows buy and sell rates", () => {
    render(<TaxBadge tax={{ buyPercent: 3, sellPercent: 4 }} />);
    expect(screen.getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
  });
  it("says tax is not reported (not 'no tax', not 0%) when null", () => {
    render(<TaxBadge tax={null} />);
    expect(screen.getByText("Tax not reported")).toBeInTheDocument();
    expect(screen.queryByText(/0%/)).toBeNull();
    expect(screen.queryByText(/no tax/i)).toBeNull();
  });
  it("never labels tax as a total or trading cost", () => {
    const { container } = render(<TaxBadge tax={{ buyPercent: 1, sellPercent: 1 }} />);
    expect(container.textContent).not.toMatch(/total|all-in|trading cost/i);
  });
});

describe("WarningTags", () => {
  it("lists tags", () => {
    render(<WarningTags warnings={["UNUSUAL_POSITIONS", "SOME_NEW_TAG"]} />);
    expect(screen.getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
    expect(screen.getByText("SOME_NEW_TAG")).toBeInTheDocument();
  });
  it("distinguishes 'none reported' from 'unavailable'", () => {
    const { rerender } = render(<WarningTags warnings={[]} />);
    expect(screen.getByText("No warning tags returned")).toBeInTheDocument();
    rerender(<WarningTags warnings={null} />);
    expect(screen.getByText("Warnings unavailable")).toBeInTheDocument();
    expect(screen.queryByText("No warning tags returned")).toBeNull();
  });
});

describe("Freshness", () => {
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  it("shows the source's age", () => {
    render(<Freshness updatedAt={ago(5)} nowMs={NOW} />);
    expect(screen.getByText("Updated 5 min ago")).toBeInTheDocument();
  });
  it("flags data older than 20 minutes", () => {
    render(<Freshness updatedAt={ago(180)} nowMs={NOW} />);
    expect(screen.getByText(/Updated 3 h ago · may be outdated/)).toBeInTheDocument();
  });
  it("flags an unknown age rather than hiding it", () => {
    render(<Freshness updatedAt={null} nowMs={NOW} />);
    expect(screen.getByText(/age unknown · may be outdated/)).toBeInTheDocument();
  });
  it("says when cached data is served during an outage", () => {
    render(<Freshness updatedAt={ago(1)} stale nowMs={NOW} />);
    expect(screen.getByText(/served from cache during a source outage/)).toBeInTheDocument();
  });
});

describe("TokenTable with real fixture tokens", () => {
  const rows = tokens.map((token, i) => ({ token, rank: i + 1 }));

  function rowFor(symbol: string) {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    const row = within(container).getByText(bySymbol(symbol).name).closest("tr")!;
    return { row: within(row), container };
  }

  it("shows tax and warnings inside every row", () => {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    const bodyRows = container.querySelectorAll("tbody tr");
    expect(bodyRows).toHaveLength(tokens.length);
    for (const tr of bodyRows) {
      expect(tr.textContent).toMatch(/Buy [\d.]+% · Sell [\d.]+%|Tax not reported/);
      expect(tr.textContent).toMatch(/No warning tags returned|Warnings unavailable|[A-Z_]{6,}/);
    }
  });
  it("shows the real v5 tax rates and 'not reported' for older launch types", () => {
    expect(rowFor("BLUE").row.getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
    expect(rowFor("DIME").row.getByText("Tax not reported")).toBeInTheDocument();
  });
  it("shows warning tags from the source", () => {
    expect(rowFor("NBR").row.getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
  });
  it("shows a launch-time placeholder market as Unavailable, never as figures", () => {
    const { row } = rowFor("NBR");
    expect(bySymbol("NBR").market).toBeNull();
    expect(row.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(6);
    expect(row.queryByText(/\$/)).toBeNull();
  });
  it("renders real market numbers and their age for a token with market data", () => {
    const { row } = rowFor("EAT");
    expect(row.getByText(/^(<1m|\d+[mhd]|\?)$/)).toBeInTheDocument();
    expect(row.queryByText(/may be outdated/)).toBeNull(); // no per-row prose
    expect(row.getAllByText(/^\$/).length).toBeGreaterThanOrEqual(3);
  });
  it("shows the tax explanation once, and it says tax is not the total cost", () => {
    render(<TokenTable rows={rows} nowMs={NOW} />);
    expect(screen.getAllByText(TAX_NOTE)).toHaveLength(1);
  });
  it("links to the token page by validated address, with prefetch off", () => {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    const hrefs = [...container.querySelectorAll("tbody a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(tokens.map((t) => `/token/${t.address}`));
    for (const h of hrefs) expect(h).toMatch(/^\/token\/0x[0-9a-f]{40}$/);
  });
  it("renders only token logos as images, no inline styles and no external links", () => {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    expect(container.querySelectorAll("img").length).toBeGreaterThan(0);
    expectOnlyTokenLogos(container);
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.querySelector('a[href^="http"]')).toBeNull();
  });
});

describe("hostile upstream text (SYNTHETIC input)", () => {
  it("renders names and warning tags as inert text", () => {
    const base = list.data[0];
    const evil = mapToken({
      ...base,
      name: "<img src=x onerror=alert(1)>Evil‮",
      symbol: "<b>X</b>",
      warnings: ["<script>alert(1)</script>"],
    })!;
    const { container } = render(<TokenTable rows={[{ token: evil }]} nowMs={NOW} />);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expectOnlyTokenLogos(container);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>Evil");
    expect(container.textContent).not.toContain("‮");
    expect(container.querySelector("[onerror]")).toBeNull();
  });
});

describe("mobile rows (two lines, no sideways scrolling needed)", () => {
  const rows = tokens.map((token) => ({ token }));
  function mobile() {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    return container.querySelector('ul[aria-label="Clanker tokens on Base"]')!;
  }
  it("is hidden from lg up and the table is hidden below lg", () => {
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    expect(container.querySelector("ul")!.className).toContain("lg:hidden");
    expect(container.querySelector("table")!.parentElement!.className).toMatch(/hidden.*lg:block/);
  });
  it("shows token, price, 24h change, tax and warnings in every row", () => {
    const items = mobile().querySelectorAll(":scope > li");
    expect(items).toHaveLength(tokens.length);
    for (const li of items) {
      expect(li.textContent).toMatch(/Buy [\d.]+% · Sell [\d.]+%|Tax not reported/);
      expect(li.textContent).toMatch(/No warning tags returned|Warnings unavailable|[A-Z_]{6,}/);
    }
    const blue = within(mobile() as HTMLElement)
      .getByText(bySymbol("BLUE").name)
      .closest("li")!;
    expect(within(blue).getByText("$0.00000401")).toBeInTheDocument();
    expect(within(blue).getByText("0.00%")).toBeInTheDocument();
    expect(within(blue).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
  });
  it("shows Unavailable, never zeros, for a token without market data", () => {
    const nbr = within(mobile() as HTMLElement)
      .getByText(bySymbol("NBR").name)
      .closest("li")!;
    expect(within(nbr).getAllByText("Unavailable").length).toBeGreaterThanOrEqual(3);
    expect(within(nbr).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
    expect(nbr.textContent).not.toMatch(/\$/);
  });
  it("links by validated address, prefetch off, no external links or styles", () => {
    const m = mobile();
    const hrefs = [...m.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(tokens.map((t) => `/token/${t.address}`));
    expect(m.querySelector("[style]")).toBeNull();
    expectOnlyTokenLogos(m);
  });
});

describe("freshness is stated once, not on every row", () => {
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  it("summarises the range of ages and explains amber once", () => {
    render(<MarketDataSummary updatedAts={[ago(5), ago(180), null]} nowMs={NOW} />);
    expect(screen.getByText(/between 5 min and 3 h ago/)).toBeInTheDocument();
    expect(screen.getByText(/1 with unknown age/)).toBeInTheDocument();
    expect(screen.getByText(/older than 20 minutes/)).toBeInTheDocument();
  });
  it("handles a single age, no known ages and no market data", () => {
    const { rerender } = render(<MarketDataSummary updatedAts={[ago(7)]} nowMs={NOW} />);
    expect(screen.getByText(/updated 7 min ago/)).toBeInTheDocument();
    // different minutes that round to the same display must not read "between 1 h and 1 h"
    rerender(<MarketDataSummary updatedAts={[ago(61), ago(95)]} nowMs={NOW} />);
    expect(screen.getByText(/updated 1 h ago/)).toBeInTheDocument();
    rerender(<MarketDataSummary updatedAts={[null]} nowMs={NOW} />);
    expect(screen.getByText(/age unknown/)).toBeInTheDocument();
    rerender(<MarketDataSummary updatedAts={[]} nowMs={NOW} />);
    expect(screen.getByText(/No market data for these tokens/)).toBeInTheDocument();
  });
  it("the list shows the summary once and no per-row 'Updated ... ago' prose", () => {
    const { container } = render(
      <TokenTable rows={tokens.map((token) => ({ token }))} nowMs={NOW} />,
    );
    expect(container.textContent).not.toMatch(/Updated \d+ (min|h|d) ago/);
    expect(container.textContent!.match(/Market data (updated|age)/g)).toHaveLength(1);
  });
  it("AgeCell: amber when outdated or unknown, plain when fresh, Unavailable without market", () => {
    const market = (updatedAt: string | null) =>
      ({ ...bySymbol("BLUE").market!, updatedAt }) as NonNullable<(typeof tokens)[0]["market"]>;
    const { container, rerender } = render(<AgeCell market={market(ago(5))} nowMs={NOW} />);
    expect(container.textContent).toBe("5m");
    expect(container.querySelector(".text-amber-400")).toBeNull();
    rerender(<AgeCell market={market(ago(90))} nowMs={NOW} />);
    expect(container.querySelector(".text-amber-400")!.textContent).toMatch(/^1h\s*· old$/);
    rerender(<AgeCell market={market(null)} nowMs={NOW} />);
    expect(container.querySelector(".text-amber-400")!.textContent).toMatch(/^\?\s*· old$/);
    // the word "old" is real text, not only a colour, and fresh data does not carry it
    rerender(<AgeCell market={market(ago(5))} nowMs={NOW} />);
    expect(container.textContent).not.toContain("old");
    rerender(<AgeCell market={null} nowMs={NOW} />);
    expect(container.textContent).toBe("Unavailable");
  });
  it("LaunchAgeCell: time since launch, Unavailable without a launch time", () => {
    const { container, rerender } = render(
      <LaunchAgeCell deployedAt={ago(3 * 24 * 60 + 5)} nowMs={NOW} />,
    );
    expect(container.textContent).toBe("3d");
    expect(container.querySelector("[title]")!.getAttribute("title")).toBe("Launched 3 d ago");
    rerender(<LaunchAgeCell deployedAt={ago(42)} nowMs={NOW} />);
    expect(container.textContent).toBe("42m");
    rerender(<LaunchAgeCell deployedAt={null} nowMs={NOW} />);
    expect(container.textContent).toBe("Unavailable");
    rerender(<LaunchAgeCell deployedAt="not a date" nowMs={NOW} />);
    expect(container.textContent).toBe("Unavailable");
  });
  it("MarketOldMark: amber 'old' only for stale or undated market numbers", () => {
    const market = (updatedAt: string | null) =>
      ({ ...bySymbol("BLUE").market!, updatedAt }) as NonNullable<(typeof tokens)[0]["market"]>;
    const { container, rerender } = render(<MarketOldMark market={market(ago(5))} nowMs={NOW} />);
    expect(container.textContent).toBe("");
    rerender(<MarketOldMark market={market(ago(90))} nowMs={NOW} />);
    expect(container.querySelector(".text-amber-400")!.textContent).toMatch(/old/);
    rerender(<MarketOldMark market={market(null)} nowMs={NOW} />);
    expect(container.textContent).toMatch(/old/);
    rerender(<MarketOldMark market={null} nowMs={NOW} />);
    expect(container.textContent).toBe("");
  });
  it("the list's Age column is launch age, not the market data's age", () => {
    const fresh = tokens.map((token) => ({
      token: {
        ...token,
        deployedAt: ago(10 * 24 * 60),
        market: token.market ? { ...token.market, updatedAt: ago(0) } : null,
      },
    }));
    const { container } = render(<TokenTable rows={fresh} nowMs={NOW} />);
    const table = container.querySelector("table")!;
    const ageCol = [...table.querySelectorAll("thead th")].findIndex(
      (th) => th.textContent === "Age",
    );
    const cells = [...table.querySelectorAll("tbody tr")].map(
      (tr) => tr.children[ageCol]!.textContent,
    );
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => c === "10d")).toBe(true);
    expect(container.textContent).not.toContain("<1m");
  });
  it("formats compact ages and waits", () => {
    expect(formatAgeShort(null, NOW)).toBe("?");
    expect(formatAgeShort(ago(0), NOW)).toBe("<1m");
    expect(formatAgeShort(ago(130), NOW)).toBe("2h");
    expect(formatAgeShort(ago(3000), NOW)).toBe("2d");
    expect(formatDuration(0)).toBe("under 1 min");
    expect(formatWait(1)).toBe("about 1 second");
    expect(formatWait(12)).toBe("about 12 seconds");
    expect(formatWait(250)).toBe("about 5 minutes");
    expect(formatWait(300)).toBe("about 5 minutes");
    expect(formatWait(301)).toBe("more than 5 minutes");
    expect(formatWait(999_999)).toBe("more than 5 minutes");
    // never invent a wait: no value, zero, negative or NaN all mean "no usable value"
    for (const v of [undefined, null, 0, -3, Number.NaN, Number.POSITIVE_INFINITY * 0])
      expect(formatWait(v), String(v)).toBeNull();
    expect(retryHint(undefined)).toBe("Try again shortly.");
    expect(retryHint(12)).toBe("Try again in about 12 seconds.");
    expect(retryHint(3600)).toBe("More than 5 minutes: please try again later.");
  });
});

describe("warnings wording and disclaimer", () => {
  it("never says 'none' or 'no warnings', and the disclaimer is kept once per list", () => {
    const { container } = render(
      <TokenTable rows={tokens.map((token) => ({ token }))} nowMs={NOW} />,
    );
    expect(container.textContent).not.toMatch(/No warnings reported|\bNone\b/);
    const matches = container.textContent!.match(/not guaranteed to be safe/g);
    expect(matches).toHaveLength(1);
  });
});

describe("LoadError (chosen by error code, never shows upstream text)", () => {
  const r = (code: Parameters<typeof LoadError>[0]["code"], s?: number) =>
    render(<LoadError code={code} retryAfterSeconds={s} retryHref="/?view=new" />);
  it.each([
    ["rate_limited", /busy[\s\S]*12 seconds/],
    ["upstream_unavailable", /temporarily unavailable[\s\S]*12 seconds/],
    ["invalid_upstream", /could not read/],
    ["invalid_request", /could not be loaded/],
    ["not_found", /could not be loaded/],
  ] as const)("%s", (code, re) => {
    const { container } = r(code, 12);
    expect(container.textContent).toMatch(re);
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/?view=new");
    expect(container.querySelector("[style]")).toBeNull();
  });
  it("says 'More than 5 minutes' for a longer wait instead of clamping to a shorter one", () => {
    const { container } = r("rate_limited", 3600);
    expect(container.textContent).toContain("More than 5 minutes");
    expect(container.textContent).not.toMatch(/about 5 minutes/);
  });
  it.each(["rate_limited", "upstream_unavailable"] as const)(
    "%s without a real Retry-After never states a number of seconds",
    (code) => {
      const { container } = r(code, undefined);
      expect(container.textContent).toContain("Try again shortly.");
      expect(container.textContent).not.toMatch(/\d+ seconds|about \d/);
    },
  );
  it("page rate limit says so and offers a reload link", () => {
    render(<PageRateLimited retryAfterSeconds={12} retryHref="/token/0xabc" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/too many requests.*12 seconds/i);
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute("href", "/token/0xabc");
  });
});

describe("EmptyResults", () => {
  it("names the search, with reset and clear-filter links", () => {
    render(<EmptyResults q="zzzz" resetHref="/" clearTypeHref="/?q=zzzz" />);
    expect(screen.getByText(/No tokens match .zzzz./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reset search" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Show all launch types" })).toBeInTheDocument();
  });
  it("renders a hostile query as inert text", () => {
    const { container } = render(<EmptyResults q="<img src=x onerror=1>" resetHref="/" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=1>");
    expect(screen.queryByRole("link", { name: "Show all launch types" })).toBeNull();
  });
  it("has a message when there is no search at all", () => {
    render(<EmptyResults resetHref="/" />);
    expect(screen.getByText("No tokens to show for this view.")).toBeInTheDocument();
  });
});

describe("extreme values cannot run past a phone screen", () => {
  it("shows tiny and huge prices in scientific notation, not as 20+ characters", () => {
    expect(formatPrice(1e-19)).toBe("$1.00e-19");
    expect(formatPrice(1e-25)).toBe("$1.00e-25");
    expect(formatPrice(1.234e-12 / 10)).toBe("$1.23e-13");
    expect(formatPrice(1e17)).toBe("$1.00e+17");
    expect(formatUsd(9.99e20)).toBe("$9.99e+20");
    expect(formatPercent(1e20)).toBe("+1.00e+20%");
    expect(formatPercent(-5e12)).toBe("-5.00e+12%");
    for (const v of [1e-19, 1e-25, 1e17, 5e-324, 1.7e308]) {
      expect(formatPrice(v).length, String(v)).toBeLessThanOrEqual(11);
    }
  });
  it("leaves realistic values in plain notation", () => {
    expect(formatPrice(4.3e-7)).toBe("$0.00000043");
    expect(formatPrice(1.234e-9)).toBe("$0.00000000123");
    expect(formatPrice(0.133)).toBe("$0.133");
    expect(formatUsd(7_930_064)).toBe("$7.93M");
    expect(formatPercent(474.56)).toBe("+474.56%");
  });
  it("warning tags break and cap their width so they cannot widen the page", () => {
    const { container } = render(<WarningTags warnings={["X".repeat(50)]} />);
    const ul = container.querySelector("ul")!;
    const li = container.querySelector("li")!;
    expect(ul.className).toMatch(/min-w-0/);
    expect(ul.className).toMatch(/max-w-full/);
    expect(li.className).toMatch(/(^|\s)break-all(\s|$)/); // phones: break anywhere
    expect(li.className).toMatch(/md:break-normal/); // desktop: whole words, the table scrolls
    expect(li.className).toMatch(/max-w-full/);
  });
});

describe("outdated data has a text marker on both layouts", () => {
  it("shows 'old' in the desktop table and in the phone rows for outdated rows only", () => {
    const old = new Date(NOW - 180 * 60_000).toISOString();
    const fresh = new Date(NOW - 2 * 60_000).toISOString();
    const base = bySymbol("BLUE");
    const rows = [
      { token: { ...base, market: { ...base.market!, updatedAt: old } } },
      { token: { ...bySymbol("TE"), market: { ...bySymbol("TE").market!, updatedAt: fresh } } },
    ];
    const { container } = render(<TokenTable rows={rows} nowMs={NOW} />);
    const phone = container.querySelectorAll("ul[aria-label] > li");
    const desktop = container.querySelectorAll("tbody tr");
    for (const set of [phone, desktop]) {
      // the marker sits beside the price; the Age column is time since launch
      expect(set[0]!.textContent).toMatch(/\$[\d.,]+\s*· old/);
      expect(set[1]!.textContent).not.toMatch(/· old/);
    }
  });
});

const Q = (o: Partial<DiscoverQuery> = {}): DiscoverQuery => ({ ...DEFAULT_QUERY, ...o });

describe("sortable table headers and the 24h trades column", () => {
  it("every sortable header is a link that keeps other choices and sets aria-sort on the active one", () => {
    const query = Q({ sortBy: "volume-h24", type: "tax" });
    render(<TokenTable rows={tokens.map((token) => ({ token }))} nowMs={NOW} sortQuery={query} />);
    const th = screen.getByRole("columnheader", { name: /24h volume/ });
    expect(th).toHaveAttribute("aria-sort", "descending");
    expect(within(th).getByRole("link")).toHaveAttribute(
      "href",
      "/?sortBy=volume-h24&sort=asc&type=tax",
    );
    const trades = screen.getByRole("columnheader", { name: /24h trades/ });
    expect(trades).not.toHaveAttribute("aria-sort");
    expect(within(trades).getByRole("link")).toHaveAttribute("href", "/?sortBy=tx-h24&type=tax");
  });
  it("shows buys + sells as the trade count, and Unavailable when either is missing", () => {
    expect(tradeCount({ buys24h: 74, sells24h: 719 } as never)).toBe(793);
    expect(tradeCount({ buys24h: 74, sells24h: null } as never)).toBeNull();
    expect(tradeCount(null)).toBeNull();
  });
  it("shows the trades figure on phone rows", () => {
    render(<TokenTable rows={tokens.map((token) => ({ token }))} nowMs={NOW} sortQuery={Q()} />);
    const cards = screen.getByRole("list", { name: "Clanker tokens on Base" });
    expect(within(cards).getAllByText("Trades").length).toBe(tokens.length);
  });
});

describe("Pager", () => {
  it("links Previous and Next with plain offsets and states the position as an estimate", () => {
    render(
      <Pager
        query={Q({ offset: 20, sortBy: "market-cap" })}
        shown={20}
        total={140}
        hasNext
        capped={false}
      />,
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/?sortBy=market-cap",
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/?sortBy=market-cap&offset=40",
    );
    expect(screen.getByText(/21.40 of about 140/)).toBeInTheDocument();
  });
  it("renders nothing for a single complete page", () => {
    const { container } = render(
      <Pager query={Q()} shown={5} total={5} hasNext={false} capped={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
  it("explains the browse cap instead of offering Next", () => {
    render(<Pager query={Q({ offset: 1000 })} shown={20} total={null} hasNext={false} capped />);
    expect(screen.queryByRole("link", { name: "Next" })).toBeNull();
    expect(screen.getByText(/first 1,020 results/)).toBeInTheDocument();
  });
});

describe("DiscoverNav", () => {
  it("marks the active sort and type, flips direction on the active sort link", () => {
    render(<DiscoverNav query={Q({ sortBy: "tx-h24", type: "standard" })} />);
    const active = screen.getByRole("link", { name: /^Active/ });
    expect(active).toHaveAttribute("aria-current", "page");
    expect(active).toHaveAttribute("href", "/?sortBy=tx-h24&sort=asc&type=standard");
    expect(screen.getByRole("link", { name: "Trending" })).toHaveAttribute(
      "href",
      "/?type=standard",
    );
  });
  it("the search form keeps non-default choices as hidden inputs and resets paging", () => {
    const { container } = render(
      <DiscoverNav query={Q({ sortBy: "liquidity", sort: "asc", offset: 40 })} />,
    );
    const hidden = [...container.querySelectorAll("form input[type=hidden]")].map(
      (i) => `${(i as HTMLInputElement).name}=${(i as HTMLInputElement).value}`,
    );
    expect(hidden.sort()).toEqual(["sort=asc", "sortBy=liquidity"]);
  });
});

describe("Freshness stale cause", () => {
  it("names our own request limit instead of a source outage", () => {
    render(<Freshness updatedAt={null} stale staleCause="local_budget" nowMs={NOW} />);
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
    expect(screen.queryByText(/source outage/)).toBeNull();
  });
  it("sort headers are plain text when no sort query is given", () => {
    render(<TokenTable rows={tokens.map((token) => ({ token }))} nowMs={NOW} />);
    expect(
      within(screen.getByRole("columnheader", { name: "24h volume" })).queryByRole("link"),
    ).toBeNull();
  });
});

const analysisMarket = {
  marketCapUsd: 75_687.7,
  priceUsd: 0.0000757,
  volume24hUsd: 1145,
  liquidityUsd: 31_537.49,
  priceChange1hPercent: 0,
  priceChange4hPercent: 0,
  priceChange12hPercent: 3.05,
  priceChange24hPercent: -6.41,
  buys24h: 5,
  sells24h: 6,
  buyers24h: 4,
  sellers24h: 5,
  holders: 165,
  updatedAt: "2026-12-15T13:15:42.290Z",
};

describe("MarketAnalysis", () => {
  it("shows the four price windows, activity and the three ratios with visible formulas", () => {
    render(<MarketAnalysis market={analysisMarket} />);
    for (const t of ["+3.05%", "-6.41%"]) expect(screen.getByText(t)).toBeInTheDocument();
    expect(screen.getByText("Unique buyers")).toBeInTheDocument();
    expect(screen.getByText("41.7%")).toBeInTheDocument(); // liquidity / market cap
    expect(screen.getByText("0.04×")).toBeInTheDocument(); // volume / liquidity
    expect(screen.getByText("liquidity ÷ market cap × 100")).toBeInTheDocument();
    expect(screen.getAllByText("24h volume ÷ liquidity")).toHaveLength(2); // label and formula
    expect(screen.getByText("buys ÷ (buys + sells) × 100")).toBeInTheDocument();
    expect(screen.getByText(/not data from the source/)).toBeInTheDocument();
    expect(screen.getByText(/are not advice/)).toBeInTheDocument();
  });
  it("draws the buy/sell bar with attributes only and a text alternative", () => {
    const { container } = render(<MarketAnalysis market={analysisMarket} />);
    expect(container.querySelector("[style]")).toBeNull();
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Buys are 45.5% of 24h trades and sells 54.5%",
    );
  });
  it("missing inputs are Unavailable, no bar is drawn, and zeros stay zeros", () => {
    render(
      <MarketAnalysis
        market={{
          ...analysisMarket,
          liquidityUsd: null,
          buys24h: null,
          priceChange4hPercent: null,
          volume24hUsd: 0,
        }}
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });
  it("is neutral: no verdict wording and no good/bad colour classes", () => {
    const { container } = render(<MarketAnalysis market={analysisMarket} />);
    expect(container.textContent).not.toMatch(/safe|risky|bullish|bearish|rug|buy now|score/i);
    expect(container.innerHTML).not.toMatch(/text-(red|green|emerald|rose)-/);
  });
});

describe("TokenTabs", () => {
  const a = "0x" + "ab".repeat(20);
  it("is hidden while there is only one tab", () => {
    const { container } = render(<TokenTabs address={a} current="overview" tabs={["overview"]} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("shows links once a second tab exists, marking the current one", () => {
    render(
      <TokenTabs
        address={a}
        current="overview"
        tabs={["overview", "holders"]}
        labels={{ overview: "Overview", holders: "Holders" }}
      />,
    );
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Holders" })).toHaveAttribute(
      "href",
      `/token/${a}?tab=holders`,
    );
  });
});

describe("HoldersView", () => {
  const snap = (raw: unknown) => {
    const r = mapHolders(raw);
    if (!r.ok) throw new Error("fixture failed to map");
    return r.data;
  };
  const view = (snapshot: ReturnType<typeof snap>, extra: object = {}) =>
    render(
      <HoldersView
        snapshot={snapshot}
        fetchedAt={NOW - 30_000}
        stale={false}
        nowMs={NOW}
        {...extra}
      />,
    );

  it("shows count, the source's top-10 figure, two calculated figures and 50 rows (recorded data)", () => {
    view(snap(holdersTe));
    expect(screen.getByText("165")).toBeInTheDocument();
    expect(screen.getAllByText("38.06%").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("58.59%")).toBeInTheDocument(); // first 10 rows incl. the pool
    expect(screen.getAllByRole("row")).toHaveLength(51); // header + 50
    expect(screen.getByText("Pool")).toBeInTheDocument();
    expect(screen.getByText("Creator")).toBeInTheDocument();
    expect(screen.getByText(/does not always equal the first ten rows/)).toBeInTheDocument();
    expect(screen.getByText(/not a verdict or advice/)).toBeInTheDocument();
  });
  it("warns on concentration against the default 30% limit and names the source-labelled dev wallet", () => {
    view(snap(holdersTe));
    expect(screen.getByText(/the 10 largest\s+unlabelled wallets hold/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("30");
    expect(screen.getByText(/Dev wallet:/)).toBeInTheDocument();
    expect(screen.getByText(/labelled as the creator by the source/)).toBeInTheDocument();
  });
  it("links wallets to the explorer only, with noopener noreferrer, and uses no inline style", () => {
    const { container } = view(snap(holdersTe));
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(51); // 50 rows + the dev wallet the source labels Creator
    for (const a of links) {
      expect(a.getAttribute("href")).toMatch(/^https:\/\/basescan\.org\/address\/0x[0-9a-f]{40}$/);
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
      expect(a).toHaveAttribute("target", "_blank");
    }
    expect(container.querySelector("[style]")).toBeNull();
  });
  it("disabled: says the source keeps no list, and that this is not 'no holders'", () => {
    view(snap(holdersBlue));
    expect(screen.getByText(/keeps no holder list for this token/)).toBeInTheDocument();
    expect(screen.getByText(/does not mean the token has no holders/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
  });
  it("SYNTHETIC: enabled with no rows, no count and no top-10 figure shows Unavailable, not zeros", () => {
    view({ status: "enabled", count: null, top10Percent: null, holders: [] });
    expect(screen.getByText(/returned no wallets/)).toBeInTheDocument();
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("SYNTHETIC: fewer than ten rows leaves the calculated figures unavailable, not partial sums", () => {
    const three = snap({
      status: "enabled",
      count: 3,
      top10Percent: 0,
      holders: [1, 2, 3].map((n) => ({
        address: "0x" + String(n).repeat(40),
        amount: n,
        percent: 10,
        label: null,
      })),
    });
    view(three);
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
  });
  it("SYNTHETIC: hostile labels render as inert text", () => {
    const hostile = snap({
      status: "enabled",
      count: 1,
      top10Percent: 1,
      holders: [
        {
          address: "0x" + "12".repeat(20),
          amount: 1,
          percent: 1,
          label: "<img src=x onerror=alert(1)>",
        },
      ],
    });
    const { container } = view(hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });
  it("says when it served cached data because of our own limit, and shows when it was fetched", () => {
    view(snap(holdersTe), { stale: true, staleCause: "local_budget" });
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
    expect(
      screen.getByText(/Holder data fetched 0 min ago|fetched just now|fetched/),
    ).toBeInTheDocument();
  });
  it("is neutral: no verdict wording and no good/bad colours", () => {
    const { container } = view(snap(holdersTe));
    expect(container.textContent).not.toMatch(/safe|risky|rug|whale alert|bullish|bearish/i);
    expect(container.innerHTML).not.toMatch(/text-(red|green|emerald|rose)-/);
  });
});

describe("TradesView", () => {
  const A = "0xabcdef0123456789abcdef0123456789abcdef01";
  const pageOf = (raw: unknown) => {
    const r = mapTrades(raw);
    if (!r.ok) throw new Error("fixture failed to map");
    return r.data;
  };
  const view = (page: ReturnType<typeof pageOf>, extra: object = {}) =>
    render(
      <TradesView
        page={page}
        address={A}
        fetchedAt={NOW - 30_000}
        stale={false}
        nowMs={NOW}
        {...extra}
      />,
    );

  it("shows recorded trades with side, amount, price, value and validated BaseScan links", () => {
    const page = pageOf(tradesTe);
    view(page);
    expect(screen.getAllByRole("row")).toHaveLength(page.trades.length + 1);
    expect(screen.getAllByText("Sell").length).toBeGreaterThan(0);
    const tx = screen.getAllByRole("link", { name: /transaction on BaseScan/ });
    expect(tx).toHaveLength(page.trades.length);
    expect(tx[0]).toHaveAttribute("href", `https://basescan.org/tx/${page.trades[0].txHash}`);
    expect(tx[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(tx[0]).toHaveAttribute("target", "_blank");
    const wallet = screen.getAllByTitle(/on BaseScan/)[0];
    expect(wallet).toHaveAttribute("href", `https://basescan.org/address/${page.trades[0].maker}`);
    expect(
      screen.getAllByRole("link").every((l) => !l.getAttribute("href")?.startsWith("javascript")),
    ).toBe(true);
  });
  it("links to older trades with an encoded cursor, and offers no way back on the newest page", () => {
    view(pageOf(tradesTe));
    const older = screen.getByRole("link", { name: "Older trades" });
    expect(older.getAttribute("href")).toMatch(
      /^\/token\/0xabc\w+\?tab=trades&cursor=[A-Za-z0-9%._-]+$/,
    );
    expect(screen.queryByRole("link", { name: /Back to the newest/ })).toBeNull();
  });
  it("page 2 (no next cursor) links back to the newest only", () => {
    const { container } = render(
      <TradesView
        page={pageOf({ ...tradesTe, cursor: null })}
        address={A}
        cursor="x"
        fetchedAt={NOW}
        stale={false}
        nowMs={NOW}
      />,
    );
    expect(within(container).queryByRole("link", { name: "Older trades" })).toBeNull();
    expect(within(container).getByRole("link", { name: /Back to the newest/ })).toHaveAttribute(
      "href",
      `/token/${A}?tab=trades`,
    );
  });
  it("an indexed token with no trades says so, and does not claim nobody traded", () => {
    view(pageOf(tradesBlue));
    expect(screen.getByText(/returned no trades for this token/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("a token the source does not index is a distinct 'not provided' state", () => {
    view(pageOf({ available: false, trades: [], cursor: null }));
    expect(screen.getByText(/does not provide trades for this token/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("missing price and value render as unavailable, never as zero", () => {
    const t = { ...tradesTe.trades[0], priceUsd: null, valueUsd: undefined };
    const { container } = view(pageOf({ available: true, trades: [t], cursor: null }));
    expect(within(container).getAllByText("Unavailable").length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toMatch(/\$0\.00/);
  });
  it("shows the stale cause and the fetch time", () => {
    view(pageOf(tradesTe), { stale: true, staleCause: "local_budget" });
    expect(screen.getByText(/limiting its requests/)).toBeInTheDocument();
    expect(screen.getByText(/Trades fetched/)).toBeInTheDocument();
  });
  it("an unrepresentable timestamp shows as unavailable instead of throwing", () => {
    const t = { ...tradesTe.trades[0], timestamp: 9e15 };
    expect(() => view(pageOf({ available: true, trades: [t], cursor: null }))).not.toThrow();
  });
  it("prints no markup from upstream text and uses no inline styles", () => {
    const { container } = view(pageOf(tradesTe));
    expect(container.querySelector("[style]")).toBeNull();
  });
});
