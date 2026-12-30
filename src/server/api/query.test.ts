import { describe, expect, it } from "vitest";
import {
  parseListQuery,
  parseMarketRequest,
  parseNoQuery,
  parseSellPreviewRequest,
  parseTradeQuoteRequest,
  parsePrepareBuyRequest,
  parseTradeSimulationRequest,
  parseTxStatusRequest,
} from "./query";

const req = (path: string) => new Request(`http://localhost${path}`);
const ADDR = "0xAbCdEf0123456789aBcDeF0123456789abcdef01";

describe("parseListQuery", () => {
  it("defaults to limit 10 with nothing else", () => {
    expect(parseListQuery(req("/api/tokens"))).toEqual({ ok: true, value: { limit: 10 } });
  });
  it("accepts every documented parameter", () => {
    const r = parseListQuery(
      req("/api/tokens?limit=20&cursor=eyJvIjoyfQ%3D%3D&sortBy=volume-h24&type=tax&q=bunker"),
    );
    expect(r).toEqual({
      ok: true,
      value: { limit: 20, cursor: "eyJvIjoyfQ==", sortBy: "volume-h24", type: "tax", q: "bunker" },
    });
  });
  it.each([
    "?limit=0",
    "?limit=21",
    "?limit=007",
    "?limit=1e1",
    "?limit=-1",
    "?limit=",
    "?limit=1&limit=2",
    "?sortBy=price",
    "?sortBy=",
    "?type=v4",
    "?q=a",
    "?q=",
    "?q=%E2%80%AEevil",
    `?q=${"x".repeat(101)}`,
    "?cursor=has%20space",
    `?cursor=${"a".repeat(2049)}`,
    "?cursor=",
    "?chainId=1",
    "?includeUser=true",
    "?offset=5",
    "?__proto__=x",
  ])("rejects %s", (qs) => {
    expect(parseListQuery(req(`/api/tokens${qs}`))).toEqual({ ok: false });
  });
});

describe("parseNoQuery", () => {
  it("accepts a bare path and rejects any parameter", () => {
    expect(parseNoQuery(req("/api/tokens/trending")).ok).toBe(true);
    expect(parseNoQuery(req("/api/tokens/trending?page=2")).ok).toBe(false);
    expect(parseNoQuery(req("/api/tokens/trending?")).ok).toBe(true);
  });
});

describe("parseMarketRequest", () => {
  it("returns a lower-cased address", () => {
    expect(parseMarketRequest(req(`/api/tokens/${ADDR}/market`))).toEqual({
      ok: true,
      value: ADDR.toLowerCase(),
    });
  });
  it.each([
    "/api/tokens/0x123/market",
    "/api/tokens/not-an-address/market",
    `/api/tokens/${ADDR}/market/extra`,
    `/api/tokens/${ADDR}`,
    `/api/tokens//market`,
    `/api/tokens/${ADDR}%2F..%2Fx/market`,
    `/api/tokens/${ADDR}/holders`,
    `/other/tokens/${ADDR}/market`,
    `/api/tokens/${ADDR}/market?chainId=1`,
    `/api/tokens/0x${"g".repeat(40)}/market`,
  ])("rejects %s", (path) => {
    expect(parseMarketRequest(req(path)).ok).toBe(false);
  });
});

describe("parseTradeQuoteRequest", () => {
  const AMOUNT = "10000000000000000";
  const path = (q: string, addr = ADDR) => `/api/tokens/${addr}/quote${q}`;

  it("returns the lower-cased token, the exact wei as a bigint and the default slippage", () => {
    expect(parseTradeQuoteRequest(req(path(`?amountIn=${AMOUNT}`)))).toEqual({
      ok: true,
      value: { token: ADDR.toLowerCase(), amountIn: BigInt(AMOUNT), slippageBps: 100 },
    });
  });

  it("keeps full precision above 2^53 and accepts the slippage bounds", () => {
    const big = "9007199254740993"; // 2^53 + 1: a float would round it
    const r = parseTradeQuoteRequest(req(path(`?amountIn=${big}&slippageBps=10`)));
    expect(r).toEqual({
      ok: true,
      value: { token: ADDR.toLowerCase(), amountIn: BigInt(big), slippageBps: 10 },
    });
    expect(parseTradeQuoteRequest(req(path(`?amountIn=${AMOUNT}&slippageBps=1000`))).ok).toBe(true);
  });

  it("accepts exactly the 0.000001 ETH minimum and not a wei less", () => {
    expect(parseTradeQuoteRequest(req(path("?amountIn=1000000000000"))).ok).toBe(true);
    expect(parseTradeQuoteRequest(req(path("?amountIn=999999999999"))).ok).toBe(false);
  });

  it("leaves the upper limit to policy: a huge but well-formed amount parses", () => {
    expect(parseTradeQuoteRequest(req(path(`?amountIn=1${"0".repeat(24)}`))).ok).toBe(true);
  });

  it.each([
    "",
    "?",
    "?amountIn=",
    "?amountIn=0",
    "?amountIn=-1",
    "?amountIn=1.5",
    "?amountIn=1e18",
    "?amountIn=0x10",
    "?amountIn=01",
    "?amountIn=%201",
    `?amountIn=1${"0".repeat(25)}`,
    `?amountIn=${AMOUNT}&slippageBps=0`,
    `?amountIn=${AMOUNT}&slippageBps=9`,
    `?amountIn=${AMOUNT}&slippageBps=1001`,
    `?amountIn=${AMOUNT}&slippageBps=-100`,
    `?amountIn=${AMOUNT}&slippageBps=1e2`,
    `?amountIn=${AMOUNT}&slippageBps=`,
    `?amountIn=${AMOUNT}&slippageBps=100&slippageBps=100`,
    `?amountIn=${AMOUNT}&amountIn=${AMOUNT}`,
    `?amountIn=${AMOUNT}&poolId=0x1`,
    `?amountIn=${AMOUNT}&router=0x1`,
    `?amountIn=${AMOUNT}&recipient=0x1`,
  ])("rejects the query %s", (q) => {
    expect(parseTradeQuoteRequest(req(path(q))).ok).toBe(false);
  });

  it.each([
    "/api/tokens/0x123/quote?amountIn=10000000000000000",
    `/api/tokens/${ADDR}/quote/extra?amountIn=10000000000000000`,
    `/api/tokens/${ADDR}/market?amountIn=10000000000000000`,
    `/api/tokens/${ADDR}%2F..%2Fx/quote?amountIn=10000000000000000`,
    `/other/tokens/${ADDR}/quote?amountIn=10000000000000000`,
  ])("rejects the path %s", (p) => {
    expect(parseTradeQuoteRequest(req(p)).ok).toBe(false);
  });
});

describe("parseTradeSimulationRequest", () => {
  const AMOUNT = "10000000000000000";
  const SENDER = "0x00000000000000000000000000000000deadbeef";
  const path = (q: string, addr = ADDR) => `/api/tokens/${addr}/simulate${q}`;

  it("returns the token and sender lower-cased, exact wei and default slippage", () => {
    expect(
      parseTradeSimulationRequest(
        req(path(`?amountIn=${AMOUNT}&sender=${SENDER.toUpperCase().replace("0X", "0x")}`)),
      ),
    ).toEqual({
      ok: true,
      value: {
        token: ADDR.toLowerCase(),
        amountIn: BigInt(AMOUNT),
        slippageBps: 100,
        sender: SENDER,
      },
    });
  });

  it("accepts an explicit slippage within bounds", () => {
    const r = parseTradeSimulationRequest(
      req(path(`?amountIn=${AMOUNT}&slippageBps=10&sender=${SENDER}`)),
    );
    expect(r.ok && r.value.slippageBps).toBe(10);
  });

  it.each([
    "",
    `?amountIn=${AMOUNT}`,
    `?sender=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=`,
    `?amountIn=${AMOUNT}&sender=0x123`,
    `?amountIn=${AMOUNT}&sender=${SENDER}00`,
    `?amountIn=${AMOUNT}&sender=${"0".repeat(40)}`,
    `?amountIn=${AMOUNT}&sender=0x${"0".repeat(40)}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&router=0x1`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&recipient=${SENDER}`,
    `?amountIn=0&sender=${SENDER}`,
    `?amountIn=1e18&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=1001&sender=${SENDER}`,
  ])("rejects %s", (qs) => {
    expect(parseTradeSimulationRequest(req(path(qs))).ok).toBe(false);
  });

  it("rejects a bad token address and a wrong path", () => {
    expect(
      parseTradeSimulationRequest(req(path(`?amountIn=${AMOUNT}&sender=${SENDER}`, "0x12"))).ok,
    ).toBe(false);
    expect(
      parseTradeSimulationRequest(
        req(`/api/tokens/${ADDR}/quote?amountIn=${AMOUNT}&sender=${SENDER}`),
      ).ok,
    ).toBe(false);
  });
});

describe("parsePrepareBuyRequest (Phase 4.5b PR A)", () => {
  const AMOUNT = "10000000000000000";
  const SENDER = "0x00000000000000000000000000000000deadbeef";
  const path = (q: string, addr = ADDR) => `/api/tokens/${addr}/prepare-buy${q}`;

  it("defaults to 1% slippage and allows up to 3%", () => {
    const d = parsePrepareBuyRequest(req(path(`?amountIn=${AMOUNT}&sender=${SENDER}`)));
    expect(d).toEqual({
      ok: true,
      value: {
        token: ADDR.toLowerCase(),
        amountIn: BigInt(AMOUNT),
        slippageBps: 100,
        sender: SENDER,
      },
    });
    const max = parsePrepareBuyRequest(
      req(path(`?amountIn=${AMOUNT}&slippageBps=300&sender=${SENDER}`)),
    );
    expect(max.ok && max.value.slippageBps).toBe(300);
  });

  it.each([
    `?amountIn=${AMOUNT}&slippageBps=301&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=1000&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`,
    `?amountIn=${AMOUNT}`,
    `?amountIn=${AMOUNT}&sender=0x${"0".repeat(40)}`,
    `?amountIn=1&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&to=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&chainId=8453`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&deadline=1`,
  ])("rejects %s", (qs) => {
    expect(parsePrepareBuyRequest(req(path(qs))).ok).toBe(false);
  });

  it("rejects another path", () => {
    expect(
      parsePrepareBuyRequest(
        req(`/api/tokens/${ADDR}/simulate?amountIn=${AMOUNT}&sender=${SENDER}`),
      ).ok,
    ).toBe(false);
    expect(
      parsePrepareBuyRequest(req(path(`?amountIn=${AMOUNT}&sender=${SENDER}`, "0x12"))).ok,
    ).toBe(false);
  });
});

describe("parseTxStatusRequest (Phase 4.5b PR A)", () => {
  const HASH = `0x${"Ab".repeat(32)}`;
  const ACCOUNT = "0x00000000000000000000000000000000deadbeef";
  const ok = `?account=${ACCOUNT}&token=${ADDR}`;

  it("returns the hash and addresses lower-cased", () => {
    expect(parseTxStatusRequest(req(`/api/tx/${HASH}${ok}`))).toEqual({
      ok: true,
      value: { hash: HASH.toLowerCase(), account: ACCOUNT, token: ADDR.toLowerCase(), kind: "buy" },
    });
  });

  it.each(["buy", "sell", "token_approval", "permit2_approval"] as const)(
    "accepts the transaction kind %s",
    (kind) => {
      const r = parseTxStatusRequest(req(`/api/tx/${HASH}${ok}&kind=${kind}`));
      expect(r.ok && r.value.kind).toBe(kind);
    },
  );

  it.each(["", "BUY", "swap", "approve", "sell&kind=buy"])("refuses the kind %j", (kind) => {
    expect(parseTxStatusRequest(req(`/api/tx/${HASH}${ok}&kind=${kind}`)).ok).toBe(false);
  });

  it.each([
    `/api/tx/0x12${ok}`,
    `/api/tx/${HASH}00${ok}`,
    `/api/tx/${HASH}?account=${ACCOUNT}`,
    `/api/tx/${HASH}?token=${ADDR}`,
    `/api/tx/${HASH}?account=0x${"0".repeat(40)}&token=${ADDR}`,
    `/api/tx/${HASH}?account=${ACCOUNT}&token=0x${"0".repeat(40)}`,
    `/api/tx/${HASH}${ok}&rpc=http://x`,
    `/api/tx/${HASH}/extra${ok}`,
  ])("rejects %s", (p) => {
    expect(parseTxStatusRequest(req(p)).ok).toBe(false);
  });
});

describe("parseSellPreviewRequest", () => {
  const AMOUNT = "5000000000000000000000";
  const SENDER = "0x00000000000000000000000000000000deadbeef";
  const path = (q: string, addr = ADDR) => `/api/tokens/${addr}/sell-preview${q}`;

  it("returns the token and sender lower-cased, exact token units and the 1% default slippage", () => {
    expect(
      parseSellPreviewRequest(
        req(path(`?amountIn=${AMOUNT}&sender=${SENDER.toUpperCase().replace("0X", "0x")}`)),
      ),
    ).toEqual({
      ok: true,
      value: {
        token: ADDR.toLowerCase(),
        amountIn: BigInt(AMOUNT),
        slippageBps: 100,
        sender: SENDER,
      },
    });
  });

  it.each([10, 300])("accepts slippage %i, the bounds of a sell", (bps) => {
    const r = parseSellPreviewRequest(
      req(path(`?amountIn=${AMOUNT}&slippageBps=${bps}&sender=${SENDER}`)),
    );
    expect(r.ok && r.value.slippageBps).toBe(bps);
  });

  it("accepts 30 digits of token units and no more", () => {
    const max = "9".repeat(30);
    const ok = parseSellPreviewRequest(req(path(`?amountIn=${max}&sender=${SENDER}`)));
    expect(ok.ok && ok.value.amountIn).toBe(BigInt(max));
    const tooLong = `?amountIn=1${"0".repeat(30)}&sender=${SENDER}`;
    expect(parseSellPreviewRequest(req(path(tooLong))).ok).toBe(false);
  });

  it.each([
    "",
    `?amountIn=${AMOUNT}`,
    `?sender=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=`,
    `?amountIn=${AMOUNT}&sender=0x123`,
    `?amountIn=${AMOUNT}&sender=0x${"0".repeat(40)}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&permit=0x`,
    `?amountIn=${AMOUNT}&sender=${SENDER}&recipient=${SENDER}`,
    `?amountIn=0&sender=${SENDER}`,
    `?amountIn=1&sender=${SENDER}`,
    `?amountIn=05000&sender=${SENDER}`,
    `?amountIn=1e21&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=301&sender=${SENDER}`,
    `?amountIn=${AMOUNT}&slippageBps=1000&sender=${SENDER}`,
  ])("rejects %s", (qs) => {
    expect(parseSellPreviewRequest(req(path(qs))).ok).toBe(false);
  });

  it("rejects a bad token address and the other trade routes' paths", () => {
    const q = `?amountIn=${AMOUNT}&sender=${SENDER}`;
    expect(parseSellPreviewRequest(req(path(q, "0x12"))).ok).toBe(false);
    for (const route of ["quote", "simulate", "sell", "sell-preview/x"]) {
      expect(parseSellPreviewRequest(req(`/api/tokens/${ADDR}/${route}${q}`)).ok).toBe(false);
    }
  });
});
