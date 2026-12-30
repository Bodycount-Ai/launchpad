import { afterEach, describe, expect, it, vi } from "vitest";
import list from "./__fixtures__/list.json";
import holdersTe from "./__fixtures__/holders-te.json";
import holdersBlue from "./__fixtures__/holders-blue.json";
import tradesTe from "./__fixtures__/trades-te.json";
import tradesBlue from "./__fixtures__/trades-blue.json";
import ohlcvTe from "./__fixtures__/ohlcv-te-60.json";
import ohlcvBlue from "./__fixtures__/ohlcv-blue-60.json";
import tradersTeDay from "./__fixtures__/traders-te-day-volume.json";
import tradersTeMonth from "./__fixtures__/traders-te-month-volume.json";
import tradersTeWeekLoss from "./__fixtures__/traders-te-week-loss.json";
import tradersBlue from "./__fixtures__/traders-blue-day-volume.json";
import { mapCandles, mapHolders, mapMarket, mapToken, mapTraders, mapTrades } from "./map";

vi.mock("server-only", () => ({}));
afterEach(() => vi.restoreAllMocks());

// The JSON files are REAL responses (2026-12-15), trimmed. Tests marked SYNTHETIC are hand-made.
const HASH = "0x" + "ab".repeat(32);
const WALLET = "0x" + "12".repeat(20);
const trade = (o = {}) => ({
  id: `${HASH}:1`,
  txHash: HASH,
  timestamp: 1_797_323_347,
  maker: WALLET,
  side: "buy",
  amount: 10,
  priceUsd: 0.5,
  valueUsd: 5,
  ...o,
});

describe("pool address and extra market fields on tokens", () => {
  it("maps the recorded pool address (20-byte or 32-byte id) in lower case", () => {
    for (const t of list.data) {
      const m = mapToken(t)!;
      expect(m.poolAddress).toBe(t.pool_address.toLowerCase());
    }
  });
  it.each([undefined, null, 5, "0x123", "0x" + "g".repeat(40), "https://evil.example"])(
    "SYNTHETIC: a bad pool address (%j) is null, and the token survives",
    (pool_address) => {
      const m = mapToken({ ...list.data[0], pool_address });
      expect(m?.poolAddress).toBeNull();
    },
  );
  it("maps buyers, sellers and 4h/12h changes, and leaves absent ones null", () => {
    const full = mapMarket({
      priceUsd: 1,
      priceChangePercent4h: -4.1,
      priceChangePercent12h: 17.09,
      buyers24h: 2344,
      sellers24h: 2988,
    });
    expect(full).toMatchObject({
      priceChange4hPercent: -4.1,
      priceChange12hPercent: 17.09,
      buyers24h: 2344,
      sellers24h: 2988,
    });
    expect(mapMarket({ priceUsd: 1 })).toMatchObject({
      priceChange4hPercent: null,
      buyers24h: null,
    });
  });
});

describe("holders", () => {
  it("maps the recorded enabled response (labels kept, addresses lower-cased)", () => {
    const r = mapHolders(holdersTe);
    expect(r.ok && r.data).toMatchObject({ status: "enabled", count: 165 });
    expect(r.ok && r.data.holders).toHaveLength(50);
    expect(r.ok && r.data.holders.every((h) => h.address === h.address.toLowerCase())).toBe(true);
    expect(r.ok && r.data.holders.some((h) => h.label !== null)).toBe(true);
  });
  it("maps the recorded disabled response: no list, no count, and that is not 'zero holders'", () => {
    const r = mapHolders(holdersBlue);
    expect(r.ok && r.data).toEqual({
      status: "disabled",
      count: null,
      top10Percent: null,
      holders: [],
    });
  });
  it.each([
    ["unknown status", { status: "maybe", count: 1, top10Percent: 1, holders: [] }],
    ["disabled but with rows", { status: "disabled", holders: holdersTe.holders }],
    ["percent over 100", { ...holdersTe, holders: [{ ...holdersTe.holders[0], percent: 250 }] }],
    ["negative amount", { ...holdersTe, holders: [{ ...holdersTe.holders[0], amount: -1 }] }],
    ["bad address", { ...holdersTe, holders: [{ ...holdersTe.holders[0], address: "0x1" }] }],
    ["not an object", "oops"],
    ["too many rows", { ...holdersTe, holders: Array(101).fill(holdersTe.holders[0]) }],
  ])("SYNTHETIC: rejects %s as invalid (never shown as data)", (_n, raw) => {
    expect(mapHolders(raw).ok).toBe(false);
  });
  it("SYNTHETIC: hostile labels are sanitised and an empty one becomes null", () => {
    const r = mapHolders({
      ...holdersTe,
      holders: [
        { ...holdersTe.holders[0], label: "<img src=x onerror=alert(1)>‮ Pool" },
        { ...holdersTe.holders[1], label: "​‮" },
      ],
    });
    expect(r.ok && r.data.holders[0].label).not.toMatch(/‮|​/);
    expect(r.ok && r.data.holders[1].label).toBeNull();
  });
});

describe("trades", () => {
  it("maps the recorded page: newest first as given, hashes and makers lower-case, cursor kept", () => {
    const r = mapTrades(tradesTe);
    expect(r.ok && r.data.available).toBe(true);
    expect(r.ok && r.data.trades).toHaveLength(8);
    expect(r.ok && r.data.nextCursor).toBe(tradesTe.cursor);
    expect(r.ok && r.data.trades.every((t) => /^0x[0-9a-f]{64}$/.test(t.txHash))).toBe(true);
  });
  it("maps the recorded empty page as available with no trades and no cursor", () => {
    const r = mapTrades(tradesBlue);
    expect(r.ok && r.data).toEqual({ available: true, trades: [], nextCursor: null });
  });
  it("keeps a missing USD price as null, not 0", () => {
    const r = mapTrades({
      available: true,
      trades: [trade({ priceUsd: null, valueUsd: undefined })],
    });
    expect(r.ok && r.data.trades[0]).toMatchObject({ priceUsd: null, valueUsd: null });
  });
  it.each([
    ["side not buy/sell", { side: "swap" }],
    ["short hash", { txHash: "0x12" }],
    ["bad maker", { maker: "wallet" }],
    ["negative amount", { amount: -3 }],
    ["fractional timestamp", { timestamp: 1.5 }],
    ["NaN price", { priceUsd: NaN }],
  ])("SYNTHETIC: drops a trade with %s but keeps the rest", (_n, bad) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = mapTrades({ available: true, trades: [trade(), trade(bad)] });
    expect(r.ok && r.data.trades).toHaveLength(1);
  });
  it("SYNTHETIC: a page where every trade is invalid is invalid_upstream, not 'no trades'", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mapTrades({ available: true, trades: [trade({ side: "x" })] }).ok).toBe(false);
  });
  it("SYNTHETIC: unavailable with trades, or more than 100 trades, is rejected", () => {
    expect(mapTrades({ available: false, trades: [trade()] }).ok).toBe(false);
    expect(mapTrades({ available: true, trades: Array(101).fill(trade()) }).ok).toBe(false);
    expect(mapTrades({ available: false, trades: [], cursor: null }).ok).toBe(true);
  });
});

describe("candles", () => {
  it("maps recorded candles ascending with unique times", () => {
    const r = mapCandles(ohlcvTe);
    expect(r.ok && r.data.candles).toHaveLength(ohlcvTe.bars.length);
    const times = r.ok ? r.data.candles.map((c) => c.time) : [];
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
    expect(r.ok && r.data.candles.every((c) => c.low <= c.high)).toBe(true);
  });
  it("maps the recorded sparse series (a single candle) without filling gaps", () => {
    const r = mapCandles(ohlcvBlue);
    expect(r.ok && r.data.candles).toHaveLength(1);
  });
  it("SYNTHETIC: an empty series with noMore is valid and empty", () => {
    expect(mapCandles({ bars: [], noMore: true })).toEqual({
      ok: true,
      data: { candles: [], noMore: true },
    });
  });
  it("SYNTHETIC: sorts out-of-order bars and keeps the later of duplicate times", () => {
    const b = (time: number, close: number) => ({
      time,
      open: 1,
      high: 3,
      low: 0.5,
      close,
      volume: 1,
    });
    const r = mapCandles({ bars: [b(200, 1), b(100, 2), b(200, 9)], noMore: false });
    expect(r.ok && r.data.candles.map((c) => [c.time, c.close])).toEqual([
      [100, 2],
      [200, 9],
    ]);
  });
  it.each([
    ["low above high", { low: 5, high: 1 }],
    ["negative price", { open: -1 }],
    ["infinite volume", { volume: Infinity }],
    ["fractional time", { time: 10.5 }],
  ])("SYNTHETIC: drops a bar with %s", (_n, bad) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ok = { time: 100, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 };
    const r = mapCandles({ bars: [ok, { ...ok, time: 200, ...bad }], noMore: false });
    expect(r.ok && r.data.candles.map((c) => c.time)).toEqual([100]);
  });
  it("SYNTHETIC: all bars invalid, or too many bars, is invalid_upstream", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mapCandles({ bars: [{ time: "x" }], noMore: false }).ok).toBe(false);
    expect(mapCandles({ bars: Array(1501).fill({}), noMore: false }).ok).toBe(false);
  });
});

describe("top traders", () => {
  const row = (o = {}) => ({
    address: WALLET.toUpperCase().replace("0X", "0x"),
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
  const env = (traders: unknown[], o = {}) => ({
    available: true,
    period: "day",
    sort: "volume",
    traders,
    ...o,
  });
  const map = (raw: unknown) => {
    const r = mapTraders(raw);
    if (!r.ok) throw new Error("did not map");
    return r.data;
  };

  it("maps the recorded day/volume response in the source's order, addresses lower-cased", () => {
    const d = map(tradersTeDay);
    expect(d).toMatchObject({ available: true, period: "day", sort: "volume" });
    expect(d.traders).toHaveLength(tradersTeDay.traders.length);
    expect(d.traders.map((t) => t.volumeUsd)).toEqual(tradersTeDay.traders.map((t) => t.volumeUsd));
    for (const t of d.traders) expect(t.address).toBe(t.address.toLowerCase());
    expect(d.traders[0]).toMatchObject({ buys: 1, sells: 1, isBot: false, label: null });
  });
  it("maps the full recorded month (50 wallets) and a loss ranking with bot flags kept as given", () => {
    expect(map(tradersTeMonth).traders).toHaveLength(50);
    const loss = map(tradersTeWeekLoss);
    expect(loss.sort).toBe("loss");
    expect(loss.traders.some((t) => t.isBot)).toBe(true);
    expect(loss.traders.every((t) => (t.realizedProfitUsd ?? 0) <= 0)).toBe(true);
  });
  it("maps the recorded empty answer as available with no wallets (an empty list, not an error)", () => {
    expect(map(tradersBlue)).toMatchObject({ available: true, traders: [] });
  });
  it("SYNTHETIC: missing profit figures are null, not 0, while a real zero stays 0", () => {
    const d = map(
      env([
        row({ realizedProfitUsd: null, realizedProfitPercent: undefined }),
        row({ address: "0x" + "34".repeat(20), realizedProfitUsd: 0, realizedProfitPercent: 0 }),
      ]),
    );
    expect(d.traders[0]).toMatchObject({ realizedProfitUsd: null, realizedProfitPercent: null });
    expect(d.traders[1]).toMatchObject({ realizedProfitUsd: 0, realizedProfitPercent: 0 });
  });
  it("SYNTHETIC: negative profit is kept as given", () => {
    const d = map(env([row()]));
    expect(d.traders).toHaveLength(1);
    expect(d.traders[0].realizedProfitUsd).toBe(-5.5);
  });
  it("SYNTHETIC: ONE invalid row rejects the whole answer (no silent drop that shifts ranks)", () => {
    const bad = [
      { volumeUsd: -1 },
      { buys: -1 },
      { buys: 1.5 },
      { boughtUsd: NaN },
      { address: "0x123" },
      { isBot: "yes" },
    ];
    for (const o of bad) {
      for (const at of [0, 1, 2]) {
        const rows: unknown[] = [row(), row(), row()];
        rows[at] = row(o);
        expect(mapTraders(env(rows)).ok, JSON.stringify([o, at])).toBe(false);
      }
    }
    // a non-object row and a row missing a field are invalid too, wherever they sit
    expect(mapTraders(env([row(), null, row()])).ok).toBe(false);
    expect(mapTraders(env([row(), { nope: 1 }])).ok).toBe(false);
  });
  it("SYNTHETIC: a list of valid rows is kept whole, in order, with none dropped", () => {
    const d = map(env([row({ volumeUsd: 3 }), row({ volumeUsd: 2 }), row({ volumeUsd: 1 })]));
    expect(d.traders.map((t) => t.volumeUsd)).toEqual([3, 2, 1]);
  });
  it("SYNTHETIC: hostile or empty labels are sanitised, a missing label is null", () => {
    const d = map(
      env([
        row({ label: "Po\u202eol\u200b" }),
        row({ label: "\u200b\u202e" }),
        row({ label: "<img src=x onerror=alert(1)>" }),
        row({ label: undefined }),
      ]),
    );
    expect(d.traders.map((t) => t.label)).toEqual([
      "Pool",
      null,
      "<img src=x onerror=alert(1)>",
      null,
    ]);
  });
  it("SYNTHETIC: never re-ranks: the order sent is the order kept, even if it looks wrong", () => {
    const d = map(env([row({ volumeUsd: 1 }), row({ volumeUsd: 999 })]));
    expect(d.traders.map((t) => t.volumeUsd)).toEqual([1, 999]);
  });
  it("SYNTHETIC: a list where every row is invalid is invalid_upstream, not 'no traders'", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mapTraders(env([{ nope: 1 }, { also: 2 }])).ok).toBe(false);
  });
  it("SYNTHETIC: unavailable with wallets, more than 100 rows, or an unknown period or ranking is rejected", () => {
    expect(mapTraders(env([row()], { available: false })).ok).toBe(false);
    expect(mapTraders(env(Array.from({ length: 101 }, () => row()))).ok).toBe(false);
    expect(mapTraders(env([row()], { period: "year" })).ok).toBe(false);
    expect(mapTraders(env([row()], { sort: "best" })).ok).toBe(false);
    expect(mapTraders(env([row()], { period: undefined })).ok).toBe(false);
  });
  it("SYNTHETIC: unavailable with no wallets is the 'source does not index this token' state", () => {
    expect(map(env([], { available: false }))).toMatchObject({ available: false, traders: [] });
  });
  it("rejects non-object bodies", () => {
    for (const bad of [null, "x", 5, [], { available: "yes" }])
      expect(mapTraders(bad).ok).toBe(false);
  });
});
