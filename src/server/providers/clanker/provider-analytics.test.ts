import { afterEach, describe, expect, it, vi } from "vitest";
import holdersTe from "./__fixtures__/holders-te.json";
import tradesTe from "./__fixtures__/trades-te.json";
import tradesTe2 from "./__fixtures__/trades-te-2.json";
import ohlcvTe from "./__fixtures__/ohlcv-te-60.json";
import tradersDay from "./__fixtures__/traders-te-day-volume.json";
import tradersWeekProfit from "./__fixtures__/traders-te-week-profit.json";
import list from "./__fixtures__/list.json";
import { createEndpointBudgets, DEFAULT_ENDPOINT_BUDGETS } from "./budget";
import type { ClankerHttp } from "./http";
import { CURSOR_REGISTRY, createClankerProvider } from "./provider";

vi.mock("server-only", () => ({}));
afterEach(() => vi.restoreAllMocks());

type Response = Awaited<ReturnType<ClankerHttp["getJson"]>>;
const ok = (json: unknown): Response => ({ ok: true, json });
const A = "0xa4ccdeaeb02e574aaf89eb39bca73169327dcccc";
const B = "0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc";
const POOL = "0x3c01d63bec8ea9611e449ccbbb4f5bad6e1f2abaac23dc2d1eb33700c236ce8e";

function make(handler: (path: string, q?: Record<string, unknown>) => Response, budget?: never) {
  const getJson = vi.fn(async (path: string, q?: Record<string, unknown>) => handler(path, q));
  const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
  return { provider, getJson };
}

describe("getHolders", () => {
  it("validates the address before any upstream call, and caches the answer", async () => {
    const { provider, getJson } = make(() => ok(holdersTe));
    expect(await provider.getHolders("nope")).toMatchObject({ ok: false });
    expect(getJson).not.toHaveBeenCalled();
    const r = await provider.getHolders(A.toUpperCase().replace("0X", "0x"));
    expect(r.ok && r.data.count).toBe(165);
    await provider.getHolders(A);
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(getJson.mock.calls[0][0]).toBe(`/api/tokens/${A}/holders`);
  });
  it("maps an unknown token to not_found and does not cache it", async () => {
    const { provider, getJson } = make(() => ({ ok: false, code: "not_found" }));
    expect(await provider.getHolders(A)).toEqual({
      ok: false,
      error: { code: "not_found", retryAfterSeconds: undefined },
    });
    await provider.getHolders(A);
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("a malformed body is invalid_upstream, never stale data", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = make(() => ok({ status: "enabled", holders: "x" }));
    expect(await provider.getHolders(A)).toMatchObject({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
});

describe("getTopTraders", () => {
  it("validates address, period and ranking before any upstream call", async () => {
    const { provider, getJson } = make(() => ok(tradersDay));
    expect(await provider.getTopTraders("nope", "day", "volume")).toMatchObject({ ok: false });
    expect(await provider.getTopTraders(A, "year" as never, "volume")).toMatchObject({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(await provider.getTopTraders(A, "day", "best" as never)).toMatchObject({ ok: false });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("sends period and sort, caches each combination on its own, and serves repeats from cache", async () => {
    const { provider, getJson } = make((_p, q) =>
      ok(q?.sort === "profit" ? { ...tradersWeekProfit } : tradersDay),
    );
    const a = await provider.getTopTraders(A.toUpperCase().replace("0X", "0x"), "day", "volume");
    expect(a.ok && a.data.traders.length).toBe(tradersDay.traders.length);
    await provider.getTopTraders(A, "day", "volume");
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(getJson.mock.calls[0][0]).toBe(`/api/tokens/${A}/top-traders`);
    expect(getJson.mock.calls[0][1]).toEqual({ period: "day", sort: "volume" });
    const b = await provider.getTopTraders(A, "week", "profit");
    expect(b.ok && b.data.sort).toBe("profit");
    expect(getJson).toHaveBeenCalledTimes(2);
    expect(getJson.mock.calls[1][1]).toEqual({ period: "week", sort: "profit" });
  });
  it("a day view is cached for 5 minutes and a week or month view for 15 (the source's own windows)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
      const { provider, getJson } = make((_p, q) =>
        ok({ ...tradersDay, period: q?.period, sort: q?.sort }),
      );
      await provider.getTopTraders(A, "day", "volume");
      await provider.getTopTraders(A, "week", "volume");
      expect(getJson).toHaveBeenCalledTimes(2);
      vi.setSystemTime(new Date("2026-12-15T12:04:00Z"));
      await provider.getTopTraders(A, "day", "volume");
      await provider.getTopTraders(A, "week", "volume");
      expect(getJson).toHaveBeenCalledTimes(2); // both still fresh
      vi.setSystemTime(new Date("2026-12-15T12:06:00Z"));
      await provider.getTopTraders(A, "day", "volume");
      expect(getJson).toHaveBeenCalledTimes(3); // the day view expired
      await provider.getTopTraders(A, "week", "volume");
      expect(getJson).toHaveBeenCalledTimes(3); // the week view did not
      vi.setSystemTime(new Date("2026-12-15T12:16:00Z"));
      await provider.getTopTraders(A, "week", "volume");
      expect(getJson).toHaveBeenCalledTimes(4); // now it did
    } finally {
      vi.useRealTimers();
    }
  });
  it("an answer to a different period or ranking than asked is invalid_upstream, never shown as this one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = make(() => ok(tradersDay)); // a day/volume body
    expect(await provider.getTopTraders(A, "week", "volume")).toMatchObject({
      ok: false,
      error: { code: "invalid_upstream" },
    });
    expect(await provider.getTopTraders(A, "day", "loss")).toMatchObject({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
  it("maps an unknown token to not_found and does not cache failures", async () => {
    const { provider, getJson } = make(() => ({ ok: false, code: "not_found" }));
    expect(await provider.getTopTraders(A, "day", "volume")).toEqual({
      ok: false,
      error: { code: "not_found", retryAfterSeconds: undefined },
    });
    await provider.getTopTraders(A, "day", "volume");
    expect(getJson).toHaveBeenCalledTimes(2);
  });
  it("a malformed body is invalid_upstream", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = make(() => ok({ available: true, traders: "x" }));
    expect(await provider.getTopTraders(A, "day", "volume")).toMatchObject({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
  it("one invalid row makes the whole answer invalid_upstream (ranks are never shifted by a dropped row)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rows = [...tradersDay.traders];
    const body = {
      ...tradersDay,
      traders: [rows[0], { ...rows[1], volumeUsd: -1 }, ...rows.slice(2)],
    };
    const { provider } = make(() => ok(body));
    expect(await provider.getTopTraders(A, "day", "volume")).toMatchObject({
      ok: false,
      error: { code: "invalid_upstream" },
    });
  });
  it("has its own budget bucket: exhausting it leaves holders working, and it reports the real wait", async () => {
    const budget = createEndpointBudgets(
      {
        perEndpoint: { ...DEFAULT_ENDPOINT_BUDGETS.perEndpoint, traders: 1 },
        overall: 100,
        windowMs: 60_000,
      },
      () => 0,
    );
    const getJson = vi.fn(async (path: string) =>
      path.includes("top-traders") ? ok(tradersDay) : ok(holdersTe),
    );
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    await provider.getTopTraders(A, "day", "volume");
    expect(await provider.getTopTraders(B, "day", "volume")).toEqual({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: 60 },
    });
    expect((await provider.getHolders(A)).ok).toBe(true);
  });
});

describe("getTrades: only cursors this process issued are sent upstream", () => {
  const handler = (_p: string, q?: Record<string, unknown>) => ok(q?.cursor ? tradesTe2 : tradesTe);
  it("refuses a made-up cursor without calling the source (it answers 502 and would trip the breaker)", async () => {
    const { provider, getJson } = make(handler);
    const r = await provider.getTrades(A, "eyJmYWtlIjoxfQ");
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("follows the cursor of the page it just returned", async () => {
    const { provider, getJson } = make(handler);
    const first = await provider.getTrades(A);
    expect(first.ok && first.data.nextCursor).toBe(tradesTe.cursor);
    const second = await provider.getTrades(A, tradesTe.cursor!);
    expect(second.ok && second.data.trades).toHaveLength(tradesTe2.trades.length);
    expect(getJson.mock.calls[1][1]).toMatchObject({ cursor: tradesTe.cursor });
    expect(second.ok && second.data.nextCursor).toBeNull();
  });
  it("a cursor issued for one token is refused for another", async () => {
    const { provider, getJson } = make(handler);
    await provider.getTrades(A);
    const r = await provider.getTrades(B, tradesTe.cursor!);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).toHaveBeenCalledTimes(1);
  });
  it("an issued cursor expires, and malformed cursors are refused outright", async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { provider } = make(handler);
    await provider.getTrades(A);
    clock += CURSOR_REGISTRY.ttlMs + 1;
    expect(await provider.getTrades(A, tradesTe.cursor!)).toMatchObject({ ok: false });
    expect(await provider.getTrades(A, "has space")).toMatchObject({ ok: false });
  });
  it("the registry is bounded: the oldest cursors are forgotten", async () => {
    let n = 0;
    const addrs = Array.from(
      { length: CURSOR_REGISTRY.maxEntries + 5 },
      (_, i) => "0x" + i.toString(16).padStart(40, "0"),
    );
    const budget = createEndpointBudgets(
      {
        ...DEFAULT_ENDPOINT_BUDGETS,
        overall: 1e9,
        perEndpoint: { ...DEFAULT_ENDPOINT_BUDGETS.perEndpoint, trades: 1e9 },
      },
      () => 0,
    );
    const p = createClankerProvider(
      {
        getJson: async () => ok({ available: true, trades: [], cursor: `c${n++}` }),
      } as unknown as ClankerHttp,
      budget,
    );
    for (const a of addrs) await p.getTrades(a);
    expect(await p.getTrades(addrs[0], "c0")).toMatchObject({ ok: false });
    expect(await p.getTrades(addrs.at(-1)!, `c${addrs.length - 1}`)).toMatchObject({ ok: true });
  });
  it("newest pages and older pages are cached separately (different lifetimes)", async () => {
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { provider, getJson } = make(handler);
    await provider.getTrades(A);
    await provider.getTrades(A, tradesTe.cursor!);
    clock = 20_000; // newest page (15 s) has expired, the older page (5 min) has not
    await provider.getTrades(A);
    await provider.getTrades(A, tradesTe.cursor!);
    expect(getJson).toHaveBeenCalledTimes(3);
  });
});

describe("getCandles", () => {
  const params = { token: A, pool: POOL, resolution: "60", countback: 24 } as const;
  const NOW = 1_797_332_770; // 2026-12-15 mid-hour
  it("sends network=base, the lower-cased pool and a `to` aligned down to the candle size", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
    const { provider, getJson } = make(() => ok(ohlcvTe));
    await provider.getCandles({ ...params, pool: POOL.toUpperCase().replace("0X", "0x") });
    expect(getJson).toHaveBeenCalledWith("/api/tokens/ohlcv", {
      network: "base",
      pool: POOL,
      token: A,
      resolution: "60",
      to: Math.floor(NOW / 3600) * 3600,
      countback: 24,
    });
  });
  it("one upstream call serves every request within the same candle period", async () => {
    let clock = NOW * 1000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { provider, getJson } = make(() => ok(ohlcvTe));
    await provider.getCandles(params);
    clock += 10_000;
    await provider.getCandles(params);
    expect(getJson).toHaveBeenCalledTimes(1);
    await provider.getCandles({ ...params, resolution: "1D" });
    await provider.getCandles({ ...params, countback: 25 });
    expect(getJson).toHaveBeenCalledTimes(3);
  });
  it("returns only the newest `countback` candles even though the source sends more", async () => {
    const { provider } = make(() => ok(ohlcvTe));
    const r = await provider.getCandles({ ...params, countback: 5 });
    expect(r.ok && r.data.candles).toHaveLength(5);
    expect(r.ok && r.data.candles.at(-1)?.time).toBe(ohlcvTe.bars.at(-1)!.time);
  });
  it.each([
    [{ token: "0x1" }],
    [{ pool: "0x1234" }],
    [{ pool: "https://evil.example" }],
    [{ resolution: "2" }],
    [{ countback: 0 }],
    [{ countback: 1001 }],
    [{ countback: 1.5 }],
    [{ to: 0 }],
    [{ to: 4_000_000_000 }],
    [{ to: 1.5 }],
  ])("refuses invalid input %j before any upstream call", async (bad) => {
    vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
    const { provider, getJson } = make(() => ok(ohlcvTe));
    const r = await provider.getCandles({ ...params, ...bad } as never);
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("an empty, no-more series is a valid answer", async () => {
    const { provider } = make(() => ok({ bars: [], noMore: true }));
    const r = await provider.getCandles(params);
    expect(r.ok && r.data).toEqual({ candles: [], noMore: true });
  });
});

describe("per-endpoint budgets in the provider", () => {
  it("exhausting list searches leaves holders, trades and candles working", async () => {
    const budget = createEndpointBudgets(
      {
        perEndpoint: {
          list: 1,
          trending: 1,
          market: 1,
          holders: 1,
          trades: 1,
          ohlcv: 1,
          traders: 1,
          creator: 1,
        },
        overall: 10,
        windowMs: 60_000,
      },
      () => 0,
    );
    const getJson = vi.fn(async (path: string) =>
      path === "/api/tokens"
        ? ok(list)
        : path.endsWith("/holders")
          ? ok(holdersTe)
          : path.endsWith("/trades")
            ? ok(tradesTe)
            : ok(ohlcvTe),
    );
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    expect((await provider.listTokens({ limit: 20, q: "aa" })).ok).toBe(true);
    expect(await provider.listTokens({ limit: 20, q: "bb" })).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });
    expect((await provider.getHolders(A)).ok).toBe(true);
    expect((await provider.getTrades(A)).ok).toBe(true);
    expect(
      (await provider.getCandles({ token: A, pool: POOL, resolution: "60", countback: 5 })).ok,
    ).toBe(true);
  });
  it("each analytics endpoint reports its own exhaustion as local rate_limited with the real wait", async () => {
    const budget = createEndpointBudgets(
      {
        perEndpoint: {
          list: 1,
          trending: 1,
          market: 1,
          holders: 1,
          trades: 1,
          ohlcv: 1,
          traders: 1,
          creator: 1,
        },
        overall: 10,
        windowMs: 60_000,
      },
      () => 0,
    );
    const getJson = vi.fn(async () => ok(holdersTe));
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp, budget);
    await provider.getHolders(A);
    expect(await provider.getHolders(B)).toEqual({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: 60 },
    });
  });
});
