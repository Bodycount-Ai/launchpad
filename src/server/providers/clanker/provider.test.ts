import { afterEach, describe, expect, it, vi } from "vitest";
import list from "./__fixtures__/list.json";
import trending from "./__fixtures__/trending.json";
import market from "./__fixtures__/market.json";
import marketEmpty from "./__fixtures__/market-empty.json";
import type { ClankerHttp } from "./http";
import { createClankerProvider } from "./provider";
import { createBudget } from "./budget";

type Response = Awaited<ReturnType<ClankerHttp["getJson"]>>;
const okJson = (json: unknown): Response => ({ ok: true, json });
const ADDR = "0x1111111111111111111111111111111111111111";

function setup(...responses: Response[]) {
  const queue = [...responses];
  const getJson = vi.fn(async (...args: [string, Record<string, unknown>?]) => {
    void args;
    return queue.shift() ?? ({ ok: false, code: "upstream_unavailable" } as Response);
  });
  return { provider: createClankerProvider({ getJson } as unknown as ClankerHttp), getJson };
}

describe("listTokens", () => {
  it("fetches Base tokens with market data and returns domain tokens", async () => {
    const { provider, getJson } = setup(okJson(list));
    const r = await provider.listTokens({ limit: 7 });
    expect(r.ok && r.data.tokens.length).toBe(list.data.length);
    expect(r.ok && r.stale).toBe(false);
    expect(getJson).toHaveBeenCalledWith("/api/tokens", {
      chainId: 8453,
      limit: 7,
      includeMarket: true,
      cursor: undefined,
      sortBy: undefined,
      type: undefined,
      q: undefined,
    });
  });
  it("passes validated filters through; 'all' sends no type filter", async () => {
    const { provider, getJson } = setup(okJson(list), okJson(list));
    await provider.listTokens({
      limit: 5,
      sortBy: "market-cap",
      type: "tax",
      q: "bunker",
      cursor: "eyJvZmZzZXQiOjIzfQ==",
    });
    await provider.listTokens({ limit: 5, type: "all" });
    expect(getJson.mock.calls[0][1]).toMatchObject({
      sortBy: "market-cap",
      type: "tax",
      q: "bunker",
      cursor: "eyJvZmZzZXQiOjIzfQ==",
    });
    expect(getJson.mock.calls[1][1]).toMatchObject({ type: undefined });
  });
  it.each([
    [{ limit: 0 }],
    [{ limit: 21 }],
    [{ limit: 1.5 }],
    [{ limit: 5, cursor: "has space" }],
    [{ limit: 5, cursor: "x".repeat(2049) }],
    [{ limit: 5, sortBy: "price" }],
    [{ limit: 5, type: "v4" }],
    [{ limit: 5, q: "a" }],
    [{ limit: 5, q: "bad‮query" }],
    [{ limit: 5, q: "x".repeat(101) }],
  ])("rejects invalid params %j without calling the source", async (params) => {
    const { provider, getJson } = setup();
    const r = await provider.listTokens(params as never);
    expect(r).toEqual({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("caches identical requests, and different params get different entries", async () => {
    const { provider, getJson } = setup(okJson(list), okJson(list));
    await provider.listTokens({ limit: 5 });
    await provider.listTokens({ limit: 5 });
    expect(getJson).toHaveBeenCalledTimes(1);
    await provider.listTokens({ limit: 6 });
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("maps an upstream failure to a typed error and does not cache it", async () => {
    const { provider, getJson } = setup(
      { ok: false, code: "rate_limited", retryAfterSeconds: 30 },
      okJson(list),
    );
    expect(await provider.listTokens({ limit: 5 })).toEqual({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: 30 },
    });
    expect((await provider.listTokens({ limit: 5 })).ok).toBe(true);
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("reports invalid_upstream when the response does not match the schema", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = setup(okJson({ unexpected: true }));
    expect(await provider.listTokens({ limit: 5 })).toEqual({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
});

describe("listTokens sorting, paging and upstream usage", () => {
  it("sends sort direction and offset only when they are not the default", async () => {
    const { provider, getJson } = setup(okJson(list), okJson(list), okJson(list));
    await provider.listTokens({ limit: 20, sortBy: "volume-h24", sort: "desc", offset: 0 });
    await provider.listTokens({ limit: 20, sortBy: "volume-h24", sort: "asc", offset: 40 });
    expect(getJson.mock.calls[0][1]).toMatchObject({ sort: undefined, offset: undefined });
    expect(getJson.mock.calls[1][1]).toMatchObject({ sort: "asc", offset: 40 });
  });
  it("treats default-equivalent requests as one cache entry", async () => {
    const { provider, getJson } = setup(okJson(list), okJson(list));
    await provider.listTokens({ limit: 20, sortBy: "market-cap" });
    await provider.listTokens({ limit: 20, sortBy: "market-cap", sort: "desc", offset: 0 });
    expect(getJson).toHaveBeenCalledTimes(1);
    await provider.listTokens({ limit: 20, sortBy: "market-cap", sort: "asc" });
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("trending ignores direction, so ascending cannot create extra entries", async () => {
    const { provider, getJson } = setup(okJson(list), okJson(list));
    await provider.listTokens({ limit: 20, sortBy: "trending" });
    await provider.listTokens({ limit: 20, sortBy: "trending", sort: "asc" });
    expect(getJson).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ limit: 20, offset: -20 }],
    [{ limit: 20, offset: 1.5 }],
    [{ limit: 20, offset: 1001 }],
    [{ limit: 20, offset: 20, cursor: "abc" }],
    [{ limit: 20, sort: "sideways" }],
    [{ limit: 20, sortBy: "price-percent-h1" }],
  ])("rejects invalid paging/sort input %j before any upstream call", async (params) => {
    const { provider, getJson } = setup(okJson(list));
    const r = await provider.listTokens(params as never);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("keeps free-text searches out of the browse cache", async () => {
    const getJson = vi.fn(async () => okJson(list));
    const budget = createBudget({ max: 10_000, windowMs: 60_000 });
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    await provider.listTokens({ limit: 20, sortBy: "market-cap" });
    for (let i = 0; i < 320; i++) {
      await provider.listTokens({ limit: 20, q: `spam${i}` });
    }
    getJson.mockClear();
    await provider.listTokens({ limit: 20, sortBy: "market-cap" });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("spends the budget only on cache misses and reports the real wait when empty", async () => {
    let t = 0;
    const budget = createBudget({ max: 2, windowMs: 60_000, now: () => t });
    const getJson = vi.fn(async () => okJson(list));
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    await provider.listTokens({ limit: 20 });
    await provider.listTokens({ limit: 20 }); // cache hit: free
    await provider.listTokens({ limit: 19 });
    t = 20_000;
    const r = await provider.listTokens({ limit: 18 });
    expect(r).toEqual({ ok: false, error: { code: "rate_limited", retryAfterSeconds: 40 } });
    expect(getJson).toHaveBeenCalledTimes(2);
    expect((await provider.listTokens({ limit: 20 })).ok).toBe(true);
  });
});

describe("why stale data was served", () => {
  const dataset = okJson(list);
  it("says local_budget when our own budget refused the refresh, and never leaks the flag", async () => {
    const t = 0;
    const budget = createBudget({ max: 1, windowMs: 600_000, now: () => t });
    let clock = 0;
    const getJson = vi.fn(async () => dataset);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    await provider.listTokens({ limit: 20 });
    clock = 20_000; // past the 15 s ttl, still inside the stale window
    const r = await provider.listTokens({ limit: 20 });
    expect(r).toMatchObject({ ok: true, stale: true, staleCause: "local_budget" });
    const e = await provider.listTokens({ limit: 19 });
    expect(e).toEqual({ ok: false, error: { code: "rate_limited", retryAfterSeconds: 600 } });
    expect(JSON.stringify(e)).not.toContain("local");
    expect(getJson).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
  it("says upstream when the source itself failed", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { provider } = setup(dataset, { ok: false, code: "upstream_unavailable" });
    await provider.listTokens({ limit: 20 });
    clock = 20_000;
    const r = await provider.listTokens({ limit: 20 });
    expect(r).toMatchObject({ ok: true, stale: true, staleCause: "upstream" });
    vi.restoreAllMocks();
  });
  it("fresh data has no cause", async () => {
    const { provider } = setup(dataset);
    const r = await provider.listTokens({ limit: 20 });
    expect(r.ok && r.staleCause).toBeUndefined();
  });
});

describe("getTrending", () => {
  it("returns ranked entries", async () => {
    const { provider, getJson } = setup(okJson(trending));
    const r = await provider.getTrending();
    expect(r.ok && r.data.entries.map((e) => e.rank)).toEqual([1, 2]);
    expect(getJson).toHaveBeenCalledWith("/api/tokens/trending", { chainId: 8453 });
  });
});

describe("getMarket", () => {
  it("normalises the address, validates it, and maps the response", async () => {
    const { provider, getJson } = setup(okJson(market));
    const r = await provider.getMarket(ADDR.toUpperCase().replace("0X", "0x"));
    expect(r.ok && r.data.market?.marketCapUsd).toBe(market.market.marketCap);
    expect(getJson).toHaveBeenCalledWith(`/api/tokens/${ADDR}/market`, { chainId: 8453 });
  });
  it("treats upstream null market as available-but-empty, not as an error", async () => {
    const { provider } = setup(okJson(marketEmpty));
    expect(await provider.getMarket(ADDR)).toMatchObject({ ok: true, data: { market: null } });
  });
  it.each([
    "",
    "0x123",
    "../../etc/passwd",
    `${ADDR}/../x`,
    `${ADDR}?chainId=1`,
    "0xZZ11111111111111111111111111111111111111",
  ])("rejects address %j before any request", async (address) => {
    const { provider, getJson } = setup();
    expect(await provider.getMarket(address)).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("maps not_found", async () => {
    const { provider } = setup({ ok: false, code: "not_found" });
    expect(await provider.getMarket(ADDR)).toEqual({
      ok: false,
      error: { code: "not_found", retryAfterSeconds: undefined },
    });
  });
});

describe("regression M6 (provider): stale only covers temporary outages", () => {
  const T0 = new Date("2026-12-15T10:00:00Z");
  afterEach(() => vi.useRealTimers());

  async function afterTtl(second: Response) {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { provider } = setup(okJson(list), second);
    expect((await provider.listTokens({ limit: 5 })).ok).toBe(true);
    vi.setSystemTime(new Date(T0.getTime() + 60_000)); // past the 15 s ttl, inside the stale window
    return provider.listTokens({ limit: 5 });
  }

  it.each([
    [{ ok: false, code: "upstream_unavailable" } as Response],
    [{ ok: false, code: "rate_limited", retryAfterSeconds: 30 } as Response],
  ])("serves stale data, flagged, during %j", async (failure) => {
    const r = await afterTtl(failure);
    expect(r).toMatchObject({ ok: true, stale: true });
  });
  it("surfaces not_found rather than stale data", async () => {
    expect(await afterTtl({ ok: false, code: "not_found" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
  it("surfaces invalid_upstream (schema drift) rather than stale data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await afterTtl(okJson({ unexpected: true }));
    expect(r).toEqual({ ok: false, error: { code: "invalid_upstream" } });
  });
});

describe("regression H1 (provider): a fully invalid page is an error, not an empty list", () => {
  it("returns invalid_upstream when every item fails validation", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const drifted = { ...list, data: list.data.map((t) => ({ ...t, warnings: [{ tag: "X" }] })) };
    const { provider } = setup(okJson(drifted));
    expect(await provider.listTokens({ limit: 5 })).toEqual({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
  it("does not cache the failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const drifted = { ...list, data: list.data.map((t) => ({ ...t, warnings: [{ tag: "X" }] })) };
    const { provider, getJson } = setup(okJson(drifted), okJson(list));
    await provider.listTokens({ limit: 5 });
    expect((await provider.listTokens({ limit: 5 })).ok).toBe(true);
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("trending: invalid_upstream when no pool resolves to a token", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = setup(okJson({ ...trending, tokens: {} }));
    expect(await provider.getTrending()).toEqual({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
});

describe("regression M1 (provider): launch placeholder markets are unavailable", () => {
  it("a /market response flagged isLaunchMarket maps to market: null", async () => {
    const { provider } = setup(
      okJson({ market: { ...market.market, isLaunchMarket: true }, holders: null }),
    );
    expect(await provider.getMarket(ADDR)).toMatchObject({ ok: true, data: { market: null } });
  });
});
