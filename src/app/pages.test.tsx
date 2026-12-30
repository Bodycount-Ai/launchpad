import { render, screen, within } from "@testing-library/react";
import { TAX_NOTE } from "@/lib/site";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const guardPage = vi.fn();
vi.mock("@/server/security/page-guard", () => ({ guardPage: () => guardPage() }));

const loadDiscover = vi.fn();
vi.mock("@/server/pages/discover", async (importActual) => ({
  ...(await importActual<typeof import("@/server/pages/discover")>()),
  loadDiscover: (...args: unknown[]) => {
    calls.push("loadDiscover");
    return loadDiscover(...args);
  },
}));
const loadHolders = vi.fn();
vi.mock("@/server/pages/holders", () => ({
  loadHolders: (...args: unknown[]) => {
    calls.push("loadHolders");
    return loadHolders(...args);
  },
}));
const loadTokenDetail = vi.fn();
vi.mock("@/server/pages/token-detail", () => ({
  loadTokenDetail: (...args: unknown[]) => {
    calls.push("loadTokenDetail");
    return loadTokenDetail(...args);
  },
}));
const loadNewToken = vi.fn();
vi.mock("@/server/pages/new-token", () => ({
  loadNewToken: (...args: unknown[]) => loadNewToken(...args),
}));
const loadKnownTokens = vi.fn();
vi.mock("@/server/pages/account", async (importActual) => ({
  ...(await importActual<typeof import("@/server/pages/account")>()),
  loadKnownTokens: (...args: unknown[]) => {
    calls.push("loadKnownTokens");
    return loadKnownTokens(...args);
  },
}));
vi.mock("@/server/pages/clock", () => ({
  currentTimeMs: () => Date.parse("2026-12-15T12:00:00Z"),
}));
const notFound = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});
vi.mock("next/navigation", () => ({ notFound: () => notFound() }));

vi.mock("./token/[address]/traders-panel", () => ({
  TradersPanel: (props: { address: string; period: string; sort: string }) => (
    <div
      data-testid="traders-panel"
      data-address={props.address}
      data-period={props.period}
      data-sort={props.sort}
    />
  ),
}));
vi.mock("./token/[address]/chart-panel", () => ({
  ChartPanel: (props: { address: string; pool: string | null; resolution: string }) => (
    <div
      data-testid="chart-panel"
      data-address={props.address}
      data-pool={props.pool ?? ""}
      data-resolution={props.resolution}
    />
  ),
}));
vi.mock("./token/[address]/trades-panel", () => ({
  TradesPanel: (props: { address: string; cursor?: string }) => (
    <div data-testid="trades-panel" data-address={props.address} data-cursor={props.cursor ?? ""} />
  ),
}));
vi.mock("./token/[address]/holders-panel", () => ({
  HoldersPanel: (props: { address: string }) => (
    <div data-testid="holders-panel" data-address={props.address} />
  ),
}));

import DiscoverPage from "./page";
import AccountPage from "./account/page";
import { AccountPanel } from "./account/account-panel";
import TokenPage from "./token/[address]/page";
import { DiscoverResults } from "./discover-results";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const sp = (o: Record<string, string | string[]> = {}) =>
  ({ searchParams: Promise.resolve(o) }) as never;
const tp = (address: string, query: Record<string, string | string[]> = {}) =>
  ({ params: Promise.resolve({ address }), searchParams: Promise.resolve(query) }) as never;
const allowed = { allowed: true, access: {} };

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  guardPage.mockResolvedValue(allowed);
  loadNewToken.mockResolvedValue({ kind: "not_found" });
});

describe("discover page", () => {
  it("shows a rate-limit message and never reaches the data loader when limited", async () => {
    guardPage.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    render(await DiscoverPage(sp()));
    expect(screen.getByRole("alert")).toHaveTextContent(/too many requests.*12 seconds/i);
    expect(loadDiscover).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute("href", "/");
  });
  it("applies the guard exactly once per page request, before anything else", async () => {
    render(await DiscoverPage(sp({ sortBy: "deployed-at" })));
    expect(guardPage).toHaveBeenCalledTimes(1);
  });
  it("rejects an invalid query with a generic message and does not load data", async () => {
    render(await DiscoverPage(sp({ view: "new" })));
    expect(screen.getByRole("alert")).toHaveTextContent("That search is not valid");
    expect(loadDiscover).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Reset" })).toHaveAttribute("href", "/");
  });
  it("renders the heading, view links and search form for a valid query", async () => {
    render(await DiscoverPage(sp({ q: "bunker", type: "tax", sortBy: "volume-h24" })));
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Volume/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByLabelText(/Search/)).toHaveValue("bunker");
    expect(screen.getByRole("link", { name: "Tax tokens (v5)" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  it("the feed itself has no wallet or trade controls", async () => {
    const { container } = render(await DiscoverPage(sp()));
    expect(container.textContent).not.toMatch(/connect wallet|swap|buy now|sell now/i);
    expect(container.querySelector("[style]")).toBeNull();
    // Before the Lineup's data arrives, no token or third-party pictures are on the page.
    const imgs = [...container.querySelectorAll("img")];
    for (const img of imgs) {
      expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;utf8,/);
      expect(img).toHaveAttribute("alt", "");
    }
  });
});

describe("discover results states", () => {
  const q = {
    sortBy: "deployed-at",
    sort: "desc",
    type: "tax",
    q: "zzzz",
    offset: 0,
  } as const;
  const run = async (query = q) => render(await DiscoverResults({ access: {} as never, query }));

  it.each([
    ["rate_limited", 30, /busy/],
    ["upstream_unavailable", 8, /temporarily unavailable/],
    ["invalid_upstream", undefined, /could not read/],
  ] as const)(
    "shows a specific message for %s, with a retry link to the same view",
    async (code, s, re) => {
      loadDiscover.mockResolvedValue({ ok: false, error: { code, retryAfterSeconds: s } });
      await run();
      expect(screen.getByRole("alert")).toHaveTextContent(re);
      expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
        "href",
        "/?sortBy=deployed-at&type=tax&q=zzzz",
      );
    },
  );
  it("never shows upstream text", async () => {
    loadDiscover.mockResolvedValue({
      ok: false,
      error: { code: "upstream_unavailable", message: "SECRET https://internal" },
    });
    const { container } = await run();
    expect(container.textContent).not.toMatch(/SECRET|internal/);
  });
  it("shows an empty-search state with reset and clear-filter links", async () => {
    loadDiscover.mockResolvedValue({
      ok: true,
      stale: false,
      fetchedAt: Date.parse("2026-12-15T12:00:00Z"),
      data: { rows: [], hasNext: false, capped: false, total: null, skipped: 0 },
    });
    await run();
    expect(screen.getByText(/No tokens match .zzzz./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reset search" })).toHaveAttribute(
      "href",
      "/?sortBy=deployed-at",
    );
    expect(screen.getByRole("link", { name: "Show all launch types" })).toHaveAttribute(
      "href",
      "/?sortBy=deployed-at&q=zzzz",
    );
  });
});

describe("discover results: stale banner and sort controls", () => {
  const base = { sortBy: "market-cap", sort: "desc", type: "all", offset: 0 } as const;
  const data = (rows: unknown[] = []) => ({
    rows,
    hasNext: false,
    capped: false,
    total: null,
    skipped: 0,
  });
  const run = async (query: object, extra: object) => {
    loadDiscover.mockResolvedValue({
      ok: true,
      fetchedAt: Date.parse("2026-12-15T11:50:00Z"),
      stale: true,
      data: data(),
      ...extra,
    });
    return render(await DiscoverResults({ access: {} as never, query: query as never }));
  };
  it("blames the source only when the source failed", async () => {
    await run(base, { staleCause: "upstream" });
    expect(screen.getByText(/data source is not responding/)).toBeInTheDocument();
    expect(screen.getByText(/served from cache during a source outage/)).toBeInTheDocument();
  });
  it("says it is our own limit when the local budget caused it", async () => {
    await run(base, { staleCause: "local_budget" });
    expect(screen.getByText(/Bodycount is limiting how often/)).toBeInTheDocument();
    expect(screen.queryByText(/not responding|source outage/)).toBeNull();
  });
});

describe("token page", () => {
  // The full tax and warning sections; the buy/sell box near the top repeats the two figures.
  const taxSection = () => screen.getByRole("region", { name: "Tax" });
  const warnSection = () => screen.getByRole("region", { name: "Warning tags" });
  it("shows a rate-limit message and never loads data when limited", async () => {
    guardPage.mockResolvedValue({ allowed: false, retryAfterSeconds: 7 });
    render(await TokenPage(tp(ADDR)));
    expect(screen.getByRole("alert")).toHaveTextContent(/too many requests/i);
    expect(loadTokenDetail).not.toHaveBeenCalled();
  });
  it("guards once, before loading", async () => {
    loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
    await expect(TokenPage(tp(ADDR))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(guardPage).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["loadTokenDetail"]);
  });
  it.each(["not_found", "invalid_request"])("renders not-found for %s", async (code) => {
    loadTokenDetail.mockResolvedValue({ ok: false, code });
    await expect(TokenPage(tp("anything"))).rejects.toThrow("NEXT_NOT_FOUND");
  });
  describe("a token Clanker does not list yet", () => {
    const onChain = {
      kind: "on_chain",
      address: ADDR,
      name: "Three AM Frog",
      symbol: "TAMF",
      tax: { buyPercent: 1, sellPercent: 2 },
      surchargeActive: true,
      block: { number: 40_000_123, hash: `0x${"1".repeat(64)}`, timestamp: 1_800_000_000 },
    };
    it("is shown from Base when the chain verifies it as a Clanker v5 token", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      loadNewToken.mockResolvedValue(onChain);
      render(await TokenPage(tp(ADDR)));
      expect(loadNewToken).toHaveBeenCalledWith(expect.anything(), ADDR);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Three AM Frog TAMF");
      expect(screen.getByText("Just launched")).toBeInTheDocument();
      expect(screen.getByText(/Clanker hasn.t listed this token yet/)).toHaveTextContent(
        "block 40,000,123",
      );
      const tax = screen.getByRole("region", { name: "Tax" });
      expect(tax).toHaveTextContent("Buy 1% · Sell 2%");
      expect(tax).toHaveTextContent(TAX_NOTE);
      expect(tax).toHaveTextContent(/launch fee protection is still on/);
      expect(screen.getByRole("region", { name: "Warning tags" })).toHaveTextContent(
        "Warnings unavailable",
      );
      // No market figure is made up while Clanker has none.
      expect(screen.queryByText("Market cap")).not.toBeInTheDocument();
    });
    it("asks to try again when Base could not be checked", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      loadNewToken.mockResolvedValue({ kind: "unverifiable" });
      render(await TokenPage(tp(ADDR)));
      expect(screen.getByRole("alert")).toHaveTextContent(/temporarily unavailable/i);
    });
    it("stays not found when the chain shows no Clanker v5 token", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      await expect(TokenPage(tp(ADDR))).rejects.toThrow("NEXT_NOT_FOUND");
    });
  });
  it("shows a generic error for an upstream failure", async () => {
    loadTokenDetail.mockResolvedValue({ ok: false, code: "upstream_unavailable" });
    render(await TokenPage(tp(ADDR)));
    expect(screen.getByRole("alert")).toHaveTextContent("Token data is temporarily unavailable");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
      "href",
      `/token/${ADDR}`,
    );
  });

  const base = {
    address: ADDR,
    name: "Test Token",
    symbol: "TT",
    chainId: 8453,
    launchType: "clanker_tax",
    pair: "ETH",
    deployedAt: "2026-12-15T09:00:10.000Z",
    tax: { buyPercent: 3, sellPercent: 4 },
    warnings: ["UNUSUAL_POSITIONS"],
    market: null,
  };
  const market = {
    marketCapUsd: 7_930_064,
    priceUsd: 0.0000793,
    volume24hUsd: 1948,
    liquidityUsd: 377_257,
    priceChange1hPercent: 0.28,
    priceChange24hPercent: -6.65,
    buys24h: 74,
    sells24h: 719,
    holders: null,
    updatedAt: "2026-12-15T11:55:00.000Z",
  };

  it("rejects an invalid tab or unknown parameter before loading anything", async () => {
    const bad: Record<string, string | string[]>[] = [
      { tab: "orders" },
      { foo: "1" },
      { tab: ["overview", "overview"] },
    ];
    for (const q of bad) {
      loadTokenDetail.mockClear();
      const { unmount } = render(await TokenPage(tp(ADDR, q)));
      expect(screen.getByRole("alert")).toHaveTextContent("That page address is not valid");
      expect(loadTokenDetail).not.toHaveBeenCalled();
      unmount();
    }
    expect(guardPage).toHaveBeenCalled();
  });
  it("shows the market analysis panel after the token is confirmed, and the tab links", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market,
      marketLookupFailed: false,
      stale: false,
    });
    render(await TokenPage(tp(ADDR, { tab: "overview" })));
    expect(screen.getByRole("heading", { name: "Market analysis" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Holders" })).toHaveAttribute(
      "href",
      `/token/${ADDR}?tab=holders`,
    );
    expect(calls).toEqual(["loadTokenDetail"]);
  });
  it("has no buy or sell panel: Smash and Ghost it open Uniswap in a new tab, and tax and warnings stay", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market,
      marketLookupFailed: false,
      stale: false,
    });
    render(await TokenPage(tp(ADDR)));
    expect(screen.queryByRole("region", { name: /Buy or sell/ })).toBeNull();
    expect(document.getElementById("trade")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Smash" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Buy quote" })).toBeNull();
    expect(screen.queryByText(/Confirm in wallet/)).toBeNull();
    const smash = screen.getByRole("link", { name: /^Smash →/ });
    const ghost = screen.getByRole("link", { name: /^Ghost it/ });
    expect(smash).toHaveAttribute(
      "href",
      `https://app.uniswap.org/swap?chain=base&inputCurrency=ETH&outputCurrency=${ADDR.toLowerCase()}`,
    );
    expect(ghost).toHaveAttribute(
      "href",
      `https://app.uniswap.org/swap?chain=base&inputCurrency=${ADDR.toLowerCase()}&outputCurrency=ETH`,
    );
    for (const a of [smash, ghost]) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
    const column = screen.getByRole("complementary", { name: "Tax and warnings" });
    expect(column).toContainElement(taxSection());
    expect(column).toContainElement(warnSection());
    expect(column).toHaveTextContent(TAX_NOTE);
  });
  describe("holders tab", () => {
    const detailOk = {
      ok: true,
      token: base,
      market,
      marketLookupFailed: false,
      stale: false,
    };
    it("renders the holders panel only after the token is confirmed, never on the overview tab", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR, { tab: "holders" })));
      expect(screen.getByTestId("holders-panel")).toHaveAttribute("data-address", base.address);
      expect(calls).toEqual(["loadTokenDetail"]);
      // Tax and warning tags stay visible on every tab; the market analysis belongs to Overview.
      expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
      expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Market analysis" })).toBeNull();
      expect(screen.getByRole("link", { name: "Holders" })).toHaveAttribute("aria-current", "page");
    });
    it("an unknown token never reaches the holders loader", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      await expect(TokenPage(tp(ADDR, { tab: "holders" }))).rejects.toThrow("NEXT_NOT_FOUND");
      expect(screen.queryByTestId("holders-panel")).toBeNull();
    });
    it("the overview tab renders no trades panel and the holders tab neither", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR)));
      expect(screen.queryByTestId("trades-panel")).toBeNull();
      render(await TokenPage(tp(ADDR, { tab: "holders" })));
      expect(screen.queryByTestId("trades-panel")).toBeNull();
    });
    it("the overview tab renders no holders panel", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR)));
      expect(screen.queryByTestId("holders-panel")).toBeNull();
    });
  });

  describe("trades tab", () => {
    const detailOk = { ok: true, token: base, market, marketLookupFailed: false, stale: false };
    it("renders the trades panel only after the token is confirmed, with tax and warnings still shown", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR, { tab: "trades" })));
      expect(screen.getByTestId("trades-panel")).toHaveAttribute("data-address", base.address);
      expect(screen.getByTestId("trades-panel")).toHaveAttribute("data-cursor", "");
      expect(calls).toEqual(["loadTokenDetail"]);
      expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
      expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Market analysis" })).toBeNull();
      expect(screen.getByRole("link", { name: "Trades" })).toHaveAttribute("aria-current", "page");
    });
    it("passes a valid cursor to the panel", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR, { tab: "trades", cursor: "abc+/=" })));
      expect(screen.getByTestId("trades-panel")).toHaveAttribute("data-cursor", "abc+/=");
    });
    it.each([
      [{ tab: "trades", cursor: "bad cursor!" }],
      [{ tab: "holders", cursor: "abc" }],
      [{ cursor: "abc" }],
    ])("rejects %j before any lookup", async (sp) => {
      render(await TokenPage(tp(ADDR, sp)));
      expect(screen.getByText("That page address is not valid")).toBeInTheDocument();
      expect(calls).toEqual([]);
      expect(screen.queryByTestId("trades-panel")).toBeNull();
    });
    it("an unknown token never reaches the trades panel", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      await expect(TokenPage(tp(ADDR, { tab: "trades" }))).rejects.toThrow("NEXT_NOT_FOUND");
      expect(screen.queryByTestId("trades-panel")).toBeNull();
    });
  });

  describe("tax and warning facts", () => {
    const detail = (token: object) => ({
      ok: true,
      token: { ...base, ...token },
      market,
      marketLookupFailed: false,
      stale: false,
    });
    it("explains a documented warning tag next to the tag, on every tab", async () => {
      for (const sp of [undefined, { tab: "holders" }, { tab: "trades" }, { tab: "chart" }]) {
        loadTokenDetail.mockResolvedValue(detail({ warnings: ["UNUSUAL_POSITIONS"] }));
        const { unmount } = render(await TokenPage(tp(ADDR, sp)));
        expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
        expect(
          screen.getByText("The pool setup doesn't match a standard configuration."),
        ).toBeInTheDocument();
        expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
        unmount();
      }
    });
    it("an unknown tag is shown as reported, with no invented description", async () => {
      loadTokenDetail.mockResolvedValue(detail({ warnings: ["NEW_TAG_FROM_SOURCE"] }));
      render(await TokenPage(tp(ADDR)));
      expect(within(warnSection()).getByText("NEW_TAG_FROM_SOURCE")).toBeInTheDocument();
      expect(
        screen.getByText(/No description: this tag is not in the Clanker/),
      ).toBeInTheDocument();
    });
    it("missing warnings read as unavailable, empty ones as none returned", async () => {
      loadTokenDetail.mockResolvedValue(detail({ warnings: null }));
      const first = render(await TokenPage(tp(ADDR)));
      expect(within(warnSection()).getByText("Warnings unavailable")).toBeInTheDocument();
      first.unmount();
      loadTokenDetail.mockResolvedValue(detail({ warnings: [] }));
      render(await TokenPage(tp(ADDR)));
      expect(within(warnSection()).getByText("No warning tags returned")).toBeInTheDocument();
    });
    it("missing tax is 'not reported' with a reason that depends on the launch type", async () => {
      loadTokenDetail.mockResolvedValue(detail({ tax: null, launchType: "clanker_tax" }));
      const first = render(await TokenPage(tp(ADDR)));
      expect(within(taxSection()).getByText("Tax not reported")).toBeInTheDocument();
      expect(screen.getByText(/no usable tax figures for this v5 token/)).toBeInTheDocument();
      first.unmount();
      loadTokenDetail.mockResolvedValue(detail({ tax: null, launchType: "clanker_v4" }));
      render(await TokenPage(tp(ADDR)));
      expect(screen.getByText(/v5 \(clanker_tax\) tokens only/)).toBeInTheDocument();
    });
    it("adds no score, verdict or recommendation wording", async () => {
      loadTokenDetail.mockResolvedValue(detail({ warnings: ["UNUSUAL_TICK"] }));
      const { container } = render(await TokenPage(tp(ADDR)));
      expect(container.textContent).not.toMatch(
        /risk score|high risk|low risk|\bavoid\b|recommend|safe to (buy|trade)/i,
      );
    });
  });

  describe("top traders tab", () => {
    const detailOk = { ok: true, token: base, market, marketLookupFailed: false, stale: false };
    it("renders the panel only after the token is confirmed, with defaults, and keeps tax and warnings", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR, { tab: "traders" })));
      const panel = screen.getByTestId("traders-panel");
      expect(panel).toHaveAttribute("data-address", base.address);
      expect(panel).toHaveAttribute("data-period", "day");
      expect(panel).toHaveAttribute("data-sort", "volume");
      expect(calls).toEqual(["loadTokenDetail"]);
      expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
      expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Top traders" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });
    it("passes the chosen period and ranking", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      render(await TokenPage(tp(ADDR, { tab: "traders", period: "month", sort: "loss" })));
      const panel = screen.getByTestId("traders-panel");
      expect(panel).toHaveAttribute("data-period", "month");
      expect(panel).toHaveAttribute("data-sort", "loss");
    });
    it.each([
      [{ tab: "traders", period: "year" }],
      [{ tab: "traders", sort: "best" }],
      [{ tab: "traders", period: "day", cursor: "abc" }],
      [{ tab: "overview", period: "day" }],
      [{ tab: "chart", sort: "volume" }],
      [{ period: "day" }],
    ])("rejects %j before any lookup", async (sp) => {
      render(await TokenPage(tp(ADDR, sp)));
      expect(screen.getByText("That page address is not valid")).toBeInTheDocument();
      expect(calls).toEqual([]);
      expect(screen.queryByTestId("traders-panel")).toBeNull();
    });
    it("an unknown token never reaches the panel", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      await expect(TokenPage(tp(ADDR, { tab: "traders" }))).rejects.toThrow("NEXT_NOT_FOUND");
      expect(screen.queryByTestId("traders-panel")).toBeNull();
    });
    it("other tabs render no traders panel", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      for (const sp of [undefined, { tab: "holders" }, { tab: "trades" }, { tab: "chart" }]) {
        const { unmount } = render(await TokenPage(tp(ADDR, sp)));
        expect(screen.queryByTestId("traders-panel")).toBeNull();
        unmount();
      }
    });
  });

  describe("chart tab", () => {
    const detailOk = { ok: true, token: base, market, marketLookupFailed: false, stale: false };
    it("renders the chart panel only after the token is confirmed, with the token's pool and the default timeframe", async () => {
      loadTokenDetail.mockResolvedValue({
        ...detailOk,
        token: { ...base, poolAddress: "0x" + "cd".repeat(20) },
      });
      render(await TokenPage(tp(ADDR, { tab: "chart" })));
      const panel = screen.getByTestId("chart-panel");
      expect(panel).toHaveAttribute("data-address", base.address);
      expect(panel).toHaveAttribute("data-pool", "0x" + "cd".repeat(20));
      expect(panel).toHaveAttribute("data-resolution", "60");
      expect(calls).toEqual(["loadTokenDetail"]);
      expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
      expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
      // The chart opens with the overview, so the tab links mark Overview and offer no Chart tab.
      expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("link", { name: "Chart" })).toBeNull();
    });
    it("passes the chosen timeframe, and no pool when the token has none", async () => {
      loadTokenDetail.mockResolvedValue({ ...detailOk, token: { ...base, poolAddress: null } });
      render(await TokenPage(tp(ADDR, { tab: "chart", tf: "1D" })));
      const panel = screen.getByTestId("chart-panel");
      expect(panel).toHaveAttribute("data-resolution", "1D");
      expect(panel).toHaveAttribute("data-pool", "");
    });
    it.each([
      [{ tab: "chart", tf: "7" }],
      [{ tab: "chart", tf: "1d" }],
      [{ tab: "overview", tf: "60" }],
      [{ tab: "chart", tf: "60", cursor: "abc" }],
    ])("rejects %j before any lookup", async (sp) => {
      render(await TokenPage(tp(ADDR, sp)));
      expect(screen.getByText("That page address is not valid")).toBeInTheDocument();
      expect(calls).toEqual([]);
      expect(screen.queryByTestId("chart-panel")).toBeNull();
    });
    it("an unknown token never reaches the chart panel", async () => {
      loadTokenDetail.mockResolvedValue({ ok: false, code: "not_found" });
      await expect(TokenPage(tp(ADDR, { tab: "chart" }))).rejects.toThrow("NEXT_NOT_FOUND");
      expect(screen.queryByTestId("chart-panel")).toBeNull();
    });
    it("the overview shows the chart at the default timeframe; the other tabs make no candle request", async () => {
      loadTokenDetail.mockResolvedValue(detailOk);
      const overview = render(await TokenPage(tp(ADDR)));
      expect(screen.getByTestId("chart-panel")).toHaveAttribute("data-resolution", "60");
      overview.unmount();
      for (const sp of [{ tab: "holders" }, { tab: "trades" }, { tab: "traders" }]) {
        const { unmount } = render(await TokenPage(tp(ADDR, sp)));
        expect(screen.queryByTestId("chart-panel")).toBeNull();
        unmount();
      }
    });
  });

  it("does not render the analysis panel when there is no market data", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market: null,
      marketLookupFailed: false,
      stale: false,
    });
    render(await TokenPage(tp(ADDR)));
    expect(screen.queryByRole("heading", { name: "Market analysis" })).toBeNull();
  });
  it("shows tax first with its explanation, warnings, market numbers and freshness", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market,
      marketLookupFailed: false,
      stale: false,
    });
    const { container } = render(await TokenPage(tp(ADDR)));
    expect(within(taxSection()).getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
    expect(within(taxSection()).getByText(/including Clanker's own fee/)).toBeInTheDocument();
    expect(
      within(taxSection()).getByText(/does not include the launch-time anti-snipe fee/),
    ).toBeInTheDocument();
    expect(within(warnSection()).getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
    expect(screen.getByText("$7.93M")).toBeInTheDocument();
    expect(screen.getByText("Updated 5 min ago")).toBeInTheDocument();
    // holders were not reported: unavailable, not 0
    const holders = screen.getByText("Holders", { selector: "dt" }).closest("div")!;
    expect(holders).toHaveTextContent("Unavailable");
    // the tax is never labelled a total: the only "total cost" wording is the note saying it is not
    expect(container.textContent).not.toMatch(/(?<!not the )total cost|all-in|trading cost/i);
  });
  it("says so when there is no market data, instead of showing zeros", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market: null,
      marketLookupFailed: false,
      stale: false,
    });
    render(await TokenPage(tp(ADDR)));
    expect(screen.getByText(/No recent market data is available/)).toBeInTheDocument();
    expect(screen.queryByText("$0.00")).toBeNull();
  });
  it("flags a failed live market lookup", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: base,
      market: null,
      marketLookupFailed: true,
      stale: false,
    });
    render(await TokenPage(tp(ADDR)));
    expect(screen.getByText(/live market lookup failed/i)).toBeInTheDocument();
  });
  it("shows 'Tax not reported' for tokens without v5 tax data", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: { ...base, tax: null, launchType: "clanker_v4" },
      market: null,
      marketLookupFailed: false,
      stale: false,
    });
    render(await TokenPage(tp(ADDR)));
    expect(within(taxSection()).getByText("Tax not reported")).toBeInTheDocument();
  });
  it("renders hostile token text inertly", async () => {
    loadTokenDetail.mockResolvedValue({
      ok: true,
      token: { ...base, name: "<img src=x onerror=alert(1)>", warnings: ["<script>x</script>"] },
      market: null,
      marketLookupFailed: false,
      stale: false,
    });
    const { container } = render(await TokenPage(tp(ADDR)));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });
});

describe("account page", () => {
  const known = (n = 2) => ({
    ok: true,
    stale: false,
    fetchedAt: Date.parse("2026-12-15T11:59:00Z"),
    data: {
      tokens: Array.from({ length: n }, (_, i) => ({
        address: "0x" + (i + 16).toString(16).repeat(20).slice(0, 40),
        name: `Token ${i}`,
        symbol: `T${i}`,
        tax: { buyPercent: 3, sellPercent: 4 },
        warnings: ["WARN"],
      })),
    },
  });
  const run = async (o: Record<string, string | string[] | undefined> = {}) => {
    const page = await AccountPage({ searchParams: Promise.resolve(o) } as never);
    render(page);
  };
  // The panel is an async server component: like the other data panels, tests call it directly.
  const panel = async () => render(await AccountPanel({ access: {} as never }));

  it("guards exactly once before loading anything, and loads only the bounded token list", async () => {
    loadKnownTokens.mockResolvedValue(known());
    await run();
    expect(guardPage).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["loadKnownTokens"]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Your balances" }),
    ).toBeInTheDocument();
  });
  it("discloses that it is not the full portfolio, that nothing is sent to the server, and that there are no USD values", async () => {
    loadKnownTokens.mockResolvedValue(known());
    await run();
    expect(screen.getByText("This is not your full portfolio.")).toBeInTheDocument();
    expect(document.body.textContent).toMatch(
      /only your ETH and the 20 tokens Bodycount lists with the highest 24h volume/,
    );
    expect(document.body.textContent).toMatch(/does not mean you do not hold it/);
    expect(document.body.textContent).toMatch(/No USD values are shown/);
    expect(document.body.textContent).toMatch(/nothing about your wallet is sent to our\s+servers/);
  });
  it("the panel hands the client island the tokens, and renders the tax note on the server", async () => {
    loadKnownTokens.mockResolvedValue(known());
    await panel();
    expect(screen.getByText(/Connect a wallet with the button in the header/)).toBeInTheDocument();
    expect(document.body.textContent).toContain(TAX_NOTE);
  });
  it("is rate limited before anything loads", async () => {
    guardPage.mockResolvedValue({ allowed: false, retryAfterSeconds: 9 });
    await run();
    expect(screen.getByRole("alert")).toHaveTextContent(/too many requests.*9 seconds/i);
    expect(loadKnownTokens).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute("href", "/account");
  });
  it.each([{ q: "x" }, { address: "0xabc" }, { tab: "x" }, { a: ["1", "2"] }])(
    "refuses any query parameter (%j) without loading data",
    async (query) => {
      await run(query);
      expect(screen.getByRole("alert")).toHaveTextContent("That page address is not valid");
      expect(loadKnownTokens).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["rate_limited", /busy/],
    ["upstream_unavailable", /temporarily unavailable/],
  ] as const)("a failed token list (%s) shows a retry link back to /account", async (code, re) => {
    loadKnownTokens.mockResolvedValue({ ok: false, error: { code } });
    await panel();
    expect(screen.getByRole("alert")).toHaveTextContent(re);
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/account");
  });
  it("a stale token list says so", async () => {
    loadKnownTokens.mockResolvedValue({ ...known(), stale: true, staleCause: "upstream" });
    await panel();
    expect(screen.getByText(/the last one we received/)).toBeInTheDocument();
  });
  it("an empty list says only ETH can be shown", async () => {
    loadKnownTokens.mockResolvedValue(known(0));
    await panel();
    expect(screen.getByText(/returned no tokens to check/)).toBeInTheDocument();
  });
  it("has no inline styles, images or trade controls", async () => {
    loadKnownTokens.mockResolvedValue(known());
    await run();
    await panel();
    expect(document.querySelector("[style]")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).not.toMatch(/swap now|buy now|sell now|approve|sign /i);
  });
});
