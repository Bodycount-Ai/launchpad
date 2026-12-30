import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageAccess } from "@/server/security/page-guard";

const provider = {
  listTokens: vi.fn(),
  getTrending: vi.fn(),
  getMarket: vi.fn(),
  getHolders: vi.fn(),
  getTrades: vi.fn(),
  getCandles: vi.fn(),
  getTopTraders: vi.fn(),
  getCreatorTokens: vi.fn(),
};
vi.mock("@/server/providers", () => ({ getTokenProvider: () => provider }));

import {
  discoverHref,
  loadDiscover,
  pageHref,
  parseDiscoverQuery,
  sortHref,
  sortIgnored,
} from "./discover";
import { loadHolders } from "./holders";
import { loadTrades } from "./trades";
import { loadCandles } from "./candles";
import { loadTopTraders } from "./traders";
import { KNOWN_TOKEN_COUNT, loadKnownTokens } from "./account";
import { loadTokenDetail } from "./token-detail";

const access = {} as PageAccess; // tests may fabricate it; production code cannot (no export)
const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const ADDR2 = "0xabcdef0123456789abcdef0123456789abcdef02";
const token = (address: string, extra: object = {}) => ({
  address,
  name: "N",
  symbol: "S",
  chainId: 8453,
  launchType: "clanker_tax",
  pair: null,
  deployedAt: null,
  tax: null,
  warnings: [],
  market: null,
  ...extra,
});
const ok = <T>(data: T, stale = false) => ({ ok: true as const, data, stale, fetchedAt: 1 });
const fail = (code: string) => ({ ok: false as const, error: { code } });

beforeEach(() => vi.clearAllMocks());

const D = { sortBy: "trending", sort: "desc", type: "all", offset: 0 } as const;

describe("parseDiscoverQuery", () => {
  it("defaults to trending, highest first, all types, first page", () => {
    expect(parseDiscoverQuery({})).toEqual({ ok: true, value: D });
  });
  it("accepts every parameter", () => {
    expect(
      parseDiscoverQuery({
        sortBy: "market-cap",
        sort: "asc",
        type: "tax",
        q: "bunker",
        offset: "40",
      }),
    ).toEqual({
      ok: true,
      value: { sortBy: "market-cap", sort: "asc", type: "tax", q: "bunker", offset: 40 },
    });
  });
  it.each([
    "trending",
    "deployed-at",
    "market-cap",
    "volume-h24",
    "price-percent-h24",
    "liquidity",
    "tx-h24",
  ])("accepts the documented sort %s", (sortBy) => {
    expect(parseDiscoverQuery({ sortBy })).toMatchObject({ ok: true, value: { sortBy } });
  });
  it("treats untouched form fields (empty strings) as absent", () => {
    expect(
      parseDiscoverQuery({ sortBy: "deployed-at", q: "", type: "", offset: "", sort: "" }),
    ).toEqual({ ok: true, value: { ...D, sortBy: "deployed-at" } });
  });
  it.each([
    { sortBy: "bad" },
    { sortBy: "price-percent-h1" }, // documented by the source, deliberately not offered
    { sort: "up" },
    { type: "v4" },
    { q: "a" },
    { q: "evil‮query" },
    { q: "x".repeat(101) },
    { unknown: "1" },
    { sortBy: ["trending", "deployed-at"] },
    { q: ["ab", "cd"] },
    { __proto__x: "1" },
  ])("rejects %j", (sp) => {
    expect(parseDiscoverQuery(sp as never)).toEqual({ ok: false });
  });
  it.each([{ view: "new" }, { view: "trending" }, { cursor: "eyJvIjoyfQ==" }, { cursor: "" }])(
    "rejects the legacy parameter %j (dropped on purpose)",
    (sp) => {
      expect(parseDiscoverQuery(sp)).toEqual({ ok: false });
    },
  );
  it("trending is only ever highest first (one meaning, one cache key)", () => {
    expect(parseDiscoverQuery({ sort: "asc" })).toEqual({ ok: false });
    expect(parseDiscoverQuery({ sortBy: "trending", sort: "asc" })).toEqual({ ok: false });
    expect(parseDiscoverQuery({ sortBy: "trending", sort: "desc" }).ok).toBe(true);
  });
  it.each(["0", "20", "40", "980", "1000"])("accepts offset %s", (offset) => {
    expect(parseDiscoverQuery({ offset })).toMatchObject({
      ok: true,
      value: { offset: Number(offset) },
    });
  });
  it.each([
    "1",
    "19",
    "21",
    "1020",
    "100000",
    "-20",
    "20.0",
    "020",
    "0x14",
    "1e1",
    " 20",
    "abc",
    "20 ",
    "٢٠",
  ])("rejects offset %j (not a canonical multiple of the page size within the cap)", (offset) => {
    expect(parseDiscoverQuery({ offset })).toEqual({ ok: false });
  });
});

describe("discoverHref / sortHref / pageHref", () => {
  it("omits defaults and encodes values", () => {
    expect(discoverHref({})).toBe("/");
    expect(discoverHref(D)).toBe("/");
    expect(discoverHref({ sortBy: "deployed-at", q: "a&b=c", offset: 20 })).toBe(
      "/?sortBy=deployed-at&q=a%26b%3Dc&offset=20",
    );
    expect(discoverHref({ sortBy: "market-cap", sort: "asc", type: "tax" })).toBe(
      "/?sortBy=market-cap&sort=asc&type=tax",
    );
  });
  it("never writes a direction for trending", () => {
    expect(discoverHref({ sortBy: "trending", sort: "asc" })).toBe("/");
  });
  it("round-trips through the parser", () => {
    const q = { sortBy: "liquidity", sort: "asc", type: "standard", q: "x y", offset: 60 } as const;
    const url = new URL(discoverHref(q), "http://x");
    expect(parseDiscoverQuery(Object.fromEntries(url.searchParams))).toEqual({
      ok: true,
      value: q,
    });
  });
  it("sorting a different column starts highest first, on page one, keeping search and type", () => {
    const cur = { sortBy: "market-cap", sort: "asc", type: "tax", q: "ab", offset: 40 } as const;
    expect(sortHref(cur, "volume-h24")).toBe("/?sortBy=volume-h24&type=tax&q=ab");
  });
  it("clicking the active sort flips direction, and back", () => {
    const desc = { ...D, sortBy: "market-cap" } as const;
    expect(sortHref(desc, "market-cap")).toBe("/?sortBy=market-cap&sort=asc");
    expect(sortHref({ ...desc, sort: "asc" }, "market-cap")).toBe("/?sortBy=market-cap");
  });
  it("trending cannot flip", () => {
    expect(sortHref(D, "trending")).toBe("/");
    expect(sortHref({ ...D, sortBy: "market-cap", sort: "asc" }, "trending")).toBe("/");
  });
  it("page links keep sort, direction, type and search", () => {
    const cur = { sortBy: "tx-h24", sort: "asc", type: "tax", q: "ab", offset: 20 } as const;
    expect(pageHref(cur, 40)).toBe("/?sortBy=tx-h24&sort=asc&type=tax&q=ab&offset=40");
    expect(pageHref(cur, 0)).toBe("/?sortBy=tx-h24&sort=asc&type=tax&q=ab");
  });
});

describe("loadDiscover", () => {
  const page = (extra: object = {}) =>
    ok({ tokens: [token(ADDR), token(ADDR2)], nextCursor: "n", total: 150, skipped: 0, ...extra });
  const call = (q: object) => loadDiscover(access, { ...D, ...q } as never);

  it("always uses the list endpoint (never the separate trending endpoint)", async () => {
    provider.listTokens.mockResolvedValue(page());
    await call({});
    expect(provider.getTrending).not.toHaveBeenCalled();
    expect(provider.listTokens).toHaveBeenCalledWith({
      limit: 20,
      sortBy: "trending",
      sort: undefined,
      offset: undefined,
      type: "all",
      q: undefined,
    });
  });
  it.each([
    [{ sortBy: "deployed-at" }, { sortBy: "deployed-at" }],
    [
      { sortBy: "market-cap", sort: "asc" },
      { sortBy: "market-cap", sort: "asc" },
    ],
    [{ sortBy: "price-percent-h24" }, { sortBy: "price-percent-h24" }],
    [
      { sortBy: "liquidity", type: "standard", offset: 60 },
      { type: "standard", offset: 60 },
    ],
    [
      { sortBy: "tx-h24", q: "ab" },
      { sortBy: "tx-h24", q: "ab" },
    ],
  ])("%j is passed to the provider", async (query, expected) => {
    provider.listTokens.mockResolvedValue(page());
    await call(query);
    expect(provider.listTokens).toHaveBeenCalledWith(expect.objectContaining(expected));
  });
  it("only sends a direction when it is asc (desc is the source's default)", async () => {
    provider.listTokens.mockResolvedValue(page());
    await call({ sortBy: "volume-h24", sort: "desc" });
    expect(provider.listTokens.mock.calls[0]![0].sort).toBeUndefined();
  });
  it("numbers rows only in the plain trending list, continuing across pages", async () => {
    provider.listTokens.mockResolvedValue(page());
    const first = await call({});
    expect(first.ok && first.data.rows.map((r) => r.rank)).toEqual([1, 2]);
    const third = await call({ offset: 40 });
    expect(third.ok && third.data.rows.map((r) => r.rank)).toEqual([41, 42]);
    for (const q of [{ q: "ab" }, { type: "tax" }, { sortBy: "market-cap" }]) {
      const r = await call(q);
      expect(r.ok && r.data.rows.map((x) => x.rank), JSON.stringify(q)).toEqual([
        undefined,
        undefined,
      ]);
    }
  });
  it("reports whether there is a next page, the estimated total and the cap", async () => {
    provider.listTokens.mockResolvedValue(page());
    const r = await call({});
    expect(r.ok && r.data).toMatchObject({ hasNext: true, capped: false, total: 150 });
    provider.listTokens.mockResolvedValue(page({ nextCursor: null }));
    const last = await call({});
    expect(last.ok && last.data).toMatchObject({ hasNext: false, capped: false });
  });
  it("stops paging at the offset cap and says so", async () => {
    provider.listTokens.mockResolvedValue(page());
    const atCap = await call({ offset: 1000 });
    expect(atCap.ok && atCap.data).toMatchObject({ hasNext: false, capped: true });
    const before = await call({ offset: 980 });
    expect(before.ok && before.data).toMatchObject({ hasNext: true, capped: false });
  });
  it("passes provider failures through untouched", async () => {
    provider.listTokens.mockResolvedValue(fail("upstream_unavailable"));
    expect(await call({})).toEqual(fail("upstream_unavailable"));
  });
  it("preserves the real wait of a rate limit", async () => {
    provider.listTokens.mockResolvedValue({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: 17 },
    });
    expect(await call({})).toEqual({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: 17 },
    });
  });
});

describe("loadTokenDetail", () => {
  const market = {
    marketCapUsd: 5,
    priceUsd: 1,
    volume24hUsd: 1,
    liquidityUsd: 1,
    priceChange1hPercent: 0,
    priceChange24hPercent: 0,
    buys24h: 1,
    sells24h: 1,
    holders: 9,
    updatedAt: "2026-12-15T10:00:00.000Z",
  };

  it("rejects an invalid address without calling the provider", async () => {
    expect(await loadTokenDetail(access, "not-an-address")).toEqual({
      ok: false,
      code: "invalid_request",
    });
    expect(provider.listTokens).not.toHaveBeenCalled();
    expect(provider.getMarket).not.toHaveBeenCalled();
  });
  it("returns the token and the freshest market numbers", async () => {
    provider.listTokens.mockResolvedValue(
      ok({
        tokens: [token(ADDR, { market: { ...market, marketCapUsd: 1 } })],
        nextCursor: null,
        total: 1,
        skipped: 0,
      }),
    );
    provider.getMarket.mockResolvedValue(ok({ market }));
    const r = await loadTokenDetail(access, ADDR.toUpperCase().replace("0X", "0x"));
    expect(r).toMatchObject({ ok: true, marketLookupFailed: false, stale: false });
    expect(r.ok && r.market?.marketCapUsd).toBe(5);
    expect(provider.listTokens).toHaveBeenCalledWith({ limit: 1, q: ADDR });
  });
  it("accepts ONLY the exact address: a wallet or pool search match is not found", async () => {
    // The source answers a wallet-address search with tokens that wallet administers.
    provider.listTokens.mockResolvedValue(
      ok({
        tokens: [token("0x3d7de2ead40b90c9497a29318a5906740522fb07")],
        nextCursor: null,
        total: 1,
        skipped: 0,
      }),
    );
    provider.getMarket.mockResolvedValue(ok({ market: null }));
    expect(await loadTokenDetail(access, ADDR)).toEqual({ ok: false, code: "not_found" });
  });
  it("falls back to the list row's market (with its own age) when the market endpoint has none", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [token(ADDR, { market })], nextCursor: null, total: 1, skipped: 0 }),
    );
    provider.getMarket.mockResolvedValue(ok({ market: null }));
    const r = await loadTokenDetail(access, ADDR);
    expect(r.ok && r.market).toEqual(market);
  });
  it("keeps the page working when only the market endpoint fails, and says so", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [token(ADDR)], nextCursor: null, total: 1, skipped: 0 }),
    );
    provider.getMarket.mockResolvedValue(fail("upstream_unavailable"));
    const r = await loadTokenDetail(access, ADDR);
    expect(r).toMatchObject({ ok: true, marketLookupFailed: true });
    expect(r.ok && r.market).toBeNull();
  });
  it("fails when the token lookup fails", async () => {
    provider.listTokens.mockResolvedValue(fail("upstream_unavailable"));
    provider.getMarket.mockResolvedValue(ok({ market: null }));
    expect(await loadTokenDetail(access, ADDR)).toEqual({
      ok: false,
      code: "upstream_unavailable",
    });
  });
  it("marks stale data", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [token(ADDR)], nextCursor: null, total: 1, skipped: 0 }, true),
    );
    provider.getMarket.mockResolvedValue(ok({ market: null }));
    expect((await loadTokenDetail(access, ADDR)).ok && true).toBe(true);
    const r = await loadTokenDetail(access, ADDR);
    expect(r.ok && r.stale).toBe(true);
  });
});

describe("sortIgnored (searches where the source ignores sortBy)", () => {
  it.each([
    [undefined, false],
    ["bunker", false],
    ["@someone", true],
    ["0x1111111111111111111111111111111111111111", true],
    ["0x1111", false],
  ])("%s -> %s", (q, expected) => {
    expect(sortIgnored(q)).toBe(expected);
  });
});

describe("loadHolders", () => {
  it("refuses a malformed address without calling the provider", async () => {
    expect(await loadHolders(access, "nope")).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(provider.getHolders).not.toHaveBeenCalled();
  });
  it("asks the provider for the normalised address and passes its answer through", async () => {
    const snapshot = ok({ status: "disabled", count: null, top10Percent: null, holders: [] });
    provider.getHolders.mockResolvedValue(snapshot);
    expect(await loadHolders(access, ADDR.toUpperCase().replace("0X", "0x"))).toBe(snapshot);
    expect(provider.getHolders).toHaveBeenCalledWith(ADDR);
    provider.getHolders.mockResolvedValue(fail("rate_limited"));
    expect(await loadHolders(access, ADDR)).toEqual(fail("rate_limited"));
  });
});

describe("loadTrades", () => {
  it("refuses a malformed address without calling the provider", async () => {
    expect(await loadTrades(access, "nope")).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(provider.getTrades).not.toHaveBeenCalled();
  });
  it("passes the normalised address and the cursor (or none) to the provider unchanged", async () => {
    const page = ok({ available: true, trades: [], nextCursor: null });
    provider.getTrades.mockResolvedValue(page);
    expect(await loadTrades(access, ADDR.toUpperCase().replace("0X", "0x"))).toBe(page);
    expect(provider.getTrades).toHaveBeenLastCalledWith(ADDR, undefined);
    await loadTrades(access, ADDR, "abc=");
    expect(provider.getTrades).toHaveBeenLastCalledWith(ADDR, "abc=");
    provider.getTrades.mockResolvedValue(fail("invalid_request"));
    expect(await loadTrades(access, ADDR, "made-up")).toEqual(fail("invalid_request"));
  });
});

describe("loadCandles", () => {
  const POOL = "0x" + "cd".repeat(20);
  it("refuses a malformed address without calling the provider", async () => {
    expect(await loadCandles(access, "nope", POOL, "60")).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(provider.getCandles).not.toHaveBeenCalled();
  });
  it("asks for the newest 100 candles at the given timeframe for the normalised address", async () => {
    const series = ok({ candles: [], noMore: false });
    provider.getCandles.mockResolvedValue(series);
    expect(await loadCandles(access, ADDR.toUpperCase().replace("0X", "0x"), POOL, "240")).toBe(
      series,
    );
    expect(provider.getCandles).toHaveBeenCalledWith({
      token: ADDR,
      pool: POOL,
      resolution: "240",
      countback: 100,
    });
  });
});

describe("loadTopTraders", () => {
  it("refuses a malformed address without calling the provider", async () => {
    expect(await loadTopTraders(access, "nope", "day", "volume")).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(provider.getTopTraders).not.toHaveBeenCalled();
  });
  it("passes the normalised address, period and ranking to the provider and returns its answer", async () => {
    const snap = ok({ available: true, period: "week", sort: "profit", traders: [] });
    provider.getTopTraders.mockResolvedValue(snap);
    expect(
      await loadTopTraders(access, ADDR.toUpperCase().replace("0X", "0x"), "week", "profit"),
    ).toBe(snap);
    expect(provider.getTopTraders).toHaveBeenCalledWith(ADDR, "week", "profit");
    provider.getTopTraders.mockResolvedValue(fail("rate_limited"));
    expect(await loadTopTraders(access, ADDR, "day", "volume")).toEqual(fail("rate_limited"));
  });
});

describe("loadKnownTokens (the account page's bounded token list)", () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      token("0x" + (i + 16).toString(16).padStart(2, "0").repeat(20), {
        name: `Token ${i}`,
        symbol: `T${i}`,
        tax: i === 0 ? { buyPercent: 3, sellPercent: 4 } : null,
        warnings: i === 0 ? ["X"] : null,
      }),
    );

  it("uses the Discover list ranked by 24h volume, highest first, first page only", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: rows(20), nextCursor: "n", total: 150, skipped: 0 }),
    );
    await loadKnownTokens(access);
    expect(provider.listTokens).toHaveBeenCalledTimes(1);
    expect(provider.listTokens).toHaveBeenCalledWith({
      limit: 20,
      sortBy: "volume-h24",
      sort: undefined,
      offset: undefined,
      type: "all",
      q: undefined,
    });
    expect(KNOWN_TOKEN_COUNT).toBe(20);
  });
  it("keeps the source's order and carries tax and warnings (null stays null)", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: rows(3), nextCursor: null, total: 3, skipped: 0 }),
    );
    const r = await loadKnownTokens(access);
    expect(r.ok && r.data.tokens.map((t) => t.symbol)).toEqual(["T0", "T1", "T2"]);
    expect(r.ok && r.data.tokens[0]).toMatchObject({
      tax: { buyPercent: 3, sellPercent: 4 },
      warnings: ["X"],
    });
    expect(r.ok && r.data.tokens[1]).toMatchObject({ tax: null, warnings: null });
  });
  it("deduplicates addresses, lower-cases them and never returns more than 20", async () => {
    const many = rows(25);
    provider.listTokens.mockResolvedValue(
      ok({
        tokens: [
          many[0],
          { ...many[0], address: many[0].address.toUpperCase().replace("0X", "0x") },
          ...many.slice(1),
        ],
        nextCursor: null,
        total: 26,
        skipped: 0,
      }),
    );
    const r = await loadKnownTokens(access);
    expect(r.ok && r.data.tokens).toHaveLength(20);
    expect(r.ok && new Set(r.data.tokens.map((t) => t.address)).size).toBe(20);
    expect(r.ok && r.data.tokens.every((t) => t.address === t.address.toLowerCase())).toBe(true);
  });
  it("passes failures and staleness through unchanged, and does not retry", async () => {
    provider.listTokens.mockResolvedValue(fail("upstream_unavailable"));
    expect(await loadKnownTokens(access)).toEqual(fail("upstream_unavailable"));
    provider.listTokens.mockResolvedValue(
      ok({ tokens: rows(2), nextCursor: null, total: 2, skipped: 0 }, true),
    );
    const stale = await loadKnownTokens(access);
    expect(stale.ok && stale.stale).toBe(true);
  });
  it("an empty list is an empty list (not an error)", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [], nextCursor: null, total: 0, skipped: 0 }),
    );
    const r = await loadKnownTokens(access);
    expect(r.ok && r.data.tokens).toEqual([]);
  });
});
