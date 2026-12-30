import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const getTradeQuote = vi.fn();
vi.mock("@/server/trade", () => ({
  getTradeQuote: (...a: unknown[]) => getTradeQuote(...a),
}));

import { GET } from "./route";

const ADDR = "0xD08ff437A674571D7661a0D8aE9E324a6725cccC";
const AMOUNT = "10000000000000000";
// Every test is a different client, so the 10-a-minute limit only applies where a test asks for it.
let client = 0;
const call = (path: string, init?: RequestInit) =>
  GET(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { "x-real-ip": `198.51.100.${++client % 250}`, ...init?.headers },
    }),
  );
const url = (q = `amountIn=${AMOUNT}`) => `/api/tokens/${ADDR}/quote?${q}`;

beforeEach(() => {
  vi.clearAllMocks();
  // Rate limiting keys on the header the operator trusts; name it so each test is its own client.
  vi.stubEnv("TRUSTED_PROXY_HEADER", "x-real-ip");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/tokens/[address]/quote", () => {
  it("returns a quote, asking the engine for the lower-cased address, exact wei and default slippage", async () => {
    getTradeQuote.mockResolvedValue({ status: "quoted", token: ADDR.toLowerCase() });
    const res = await call(url());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("quoted");
    expect(typeof body.fetchedAt).toBe("string");
    expect(getTradeQuote).toHaveBeenCalledWith(ADDR.toLowerCase(), BigInt(AMOUNT), 100);
  });

  it("passes an explicit slippage through", async () => {
    getTradeQuote.mockResolvedValue({ status: "quoted" });
    await call(url(`amountIn=${AMOUNT}&slippageBps=250`));
    expect(getTradeQuote).toHaveBeenCalledWith(ADDR.toLowerCase(), BigInt(AMOUNT), 250);
  });

  it("keeps every digit of a large amount (no float in the path)", async () => {
    getTradeQuote.mockResolvedValue({ status: "refused" });
    await call(url("amountIn=1000000000000000001"));
    expect(getTradeQuote).toHaveBeenCalledWith(
      ADDR.toLowerCase(),
      BigInt("1000000000000000001"),
      100,
    );
  });

  it("never lets a response be cached", async () => {
    getTradeQuote.mockResolvedValue({ status: "quoted" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    getTradeQuote.mockResolvedValue({ status: "unverifiable", reason: "rpc_unavailable" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    expect((await call(url("amountIn=0"))).headers.get("Cache-Control")).toBe("no-store");
  });

  it.each([
    [{ status: "refused", reasons: ["tax_too_high"] }],
    [{ status: "unsupported", reason: "dividend_tracker" }],
  ])("returns %j as 200: a definite answer about the token", async (result) => {
    getTradeQuote.mockResolvedValue(result);
    const res = await call(url());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(result);
  });

  it("returns unverifiable as 503, never as a successful response", async () => {
    getTradeQuote.mockResolvedValue({ status: "unverifiable", reason: "price_impact_unverified" });
    const res = await call(url());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({
      error: "unverifiable",
      reason: "price_impact_unverified",
      retryAfter: 5,
    });
  });

  it("tells a busy server's callers to retry sooner", async () => {
    getTradeQuote.mockResolvedValue({ status: "unverifiable", reason: "busy" });
    const res = await call(url());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("2");
  });

  it.each([
    ["no amount", ""],
    ["a zero amount", "amountIn=0"],
    ["dust below 0.000001 ETH", "amountIn=999999999999"],
    ["a negative amount", "amountIn=-5"],
    ["a decimal amount", "amountIn=0.01"],
    ["scientific notation", "amountIn=1e16"],
    ["hex", "amountIn=0x2386f26fc10000"],
    ["a leading zero", "amountIn=010000000000000000"],
    ["a plus sign", "amountIn=%2B10000000000000000"],
    ["spaces", "amountIn=10000000000000000%20"],
    ["a 26-digit amount", `amountIn=1${"0".repeat(25)}`],
    ["slippage below 10", `amountIn=${AMOUNT}&slippageBps=9`],
    ["slippage above 1000", `amountIn=${AMOUNT}&slippageBps=1001`],
    ["fractional slippage", `amountIn=${AMOUNT}&slippageBps=100.5`],
    ["empty slippage", `amountIn=${AMOUNT}&slippageBps=`],
    ["an unknown parameter", `amountIn=${AMOUNT}&router=0x1`],
    ["a pool id parameter", `amountIn=${AMOUNT}&poolId=0x1`],
    ["a repeated amount", `amountIn=${AMOUNT}&amountIn=2`],
    ["a repeated slippage", `amountIn=${AMOUNT}&slippageBps=100&slippageBps=200`],
  ])("rejects %s without calling the engine", async (_n, q) => {
    const res = await call(url(q));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(getTradeQuote).not.toHaveBeenCalled();
  });

  it.each([
    "/api/tokens/not-an-address/quote?amountIn=10000000000000000",
    "/api/tokens/0x123/quote?amountIn=10000000000000000",
    `/api/tokens/${ADDR}x/quote?amountIn=10000000000000000`,
  ])("rejects a bad address: %s", async (path) => {
    expect((await call(path)).status).toBe(400);
    expect(getTradeQuote).not.toHaveBeenCalled();
  });

  it("does not leak internals when the engine throws", async () => {
    getTradeQuote.mockRejectedValue(new Error("secret https://rpc.example/key"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(url());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });

  it("is rate limited to 10 a minute per client", async () => {
    getTradeQuote.mockResolvedValue({ status: "refused", reasons: ["tax_too_high"] });
    const headers = { "x-real-ip": "203.0.113.78" };
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await call(url(), { headers })).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
