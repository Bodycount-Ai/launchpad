import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const getTradeSimulation = vi.fn();
vi.mock("@/server/trade", async () => {
  // the real sender rules (pure), a mocked engine
  const { senderIsAllowed } =
    await vi.importActual<typeof import("@/server/trade/swap")>("@/server/trade/swap");
  return {
    getTradeSimulation: (...a: unknown[]) => getTradeSimulation(...a),
    senderIsAllowed,
  };
});

import { GET } from "./route";

const ADDR = "0xD08ff437A674571D7661a0D8aE9E324a6725cccC";
const SENDER = "0x00000000000000000000000000000000deadbeef";
const AMOUNT = "10000000000000000";
let client = 0;
const call = (path: string, init?: RequestInit) =>
  GET(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { "x-real-ip": `198.51.100.${++client % 250}`, ...init?.headers },
    }),
  );
const url = (q = `amountIn=${AMOUNT}&sender=${SENDER}`) => `/api/tokens/${ADDR}/simulate?${q}`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TRUSTED_PROXY_HEADER", "x-real-ip");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/tokens/[address]/simulate", () => {
  it("asks the engine with the lower-cased token, exact wei, default slippage and the sender", async () => {
    getTradeSimulation.mockResolvedValue({ status: "simulated" });
    const res = await call(url());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("simulated");
    expect(typeof body.fetchedAt).toBe("string");
    expect(getTradeSimulation).toHaveBeenCalledWith(
      ADDR.toLowerCase(),
      BigInt(AMOUNT),
      100,
      SENDER,
    );
  });

  it("lower-cases a mixed-case sender and passes slippage through", async () => {
    getTradeSimulation.mockResolvedValue({ status: "simulated" });
    await call(
      url(`amountIn=${AMOUNT}&slippageBps=250&sender=0x00000000000000000000000000000000DEADBEEF`),
    );
    expect(getTradeSimulation).toHaveBeenCalledWith(
      ADDR.toLowerCase(),
      BigInt(AMOUNT),
      250,
      SENDER,
    );
  });

  it("never lets a response be cached", async () => {
    getTradeSimulation.mockResolvedValue({ status: "simulated" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    getTradeSimulation.mockResolvedValue({ status: "unverifiable", reason: "simulation_failed" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    expect((await call(url("amountIn=0"))).headers.get("Cache-Control")).toBe("no-store");
  });

  it.each([
    [{ status: "refused", reasons: ["tax_too_high"] }],
    [{ status: "unsupported", reason: "dividend_tracker" }],
  ])("returns %j as 200", async (result) => {
    getTradeSimulation.mockResolvedValue(result);
    const res = await call(url());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(result);
  });

  it.each([
    "simulation_failed",
    "simulation_mismatch",
    "quote_expired",
    "calldata_verification_failed",
  ])("returns unverifiable (%s) as 503, never as success, with no transaction", async (reason) => {
    getTradeSimulation.mockResolvedValue({
      status: "unverifiable",
      reason,
      transaction: { to: "0x1" },
    });
    const res = await call(url());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({ error: "unverifiable", reason, retryAfter: 5 });
  });

  it("tells a busy server's callers to retry sooner", async () => {
    getTradeSimulation.mockResolvedValue({ status: "unverifiable", reason: "busy" });
    expect((await call(url())).headers.get("Retry-After")).toBe("2");
  });

  it.each([
    ["no sender", `amountIn=${AMOUNT}`],
    ["an empty sender", `amountIn=${AMOUNT}&sender=`],
    ["a short sender", `amountIn=${AMOUNT}&sender=0x1234`],
    ["a non-hex sender", `amountIn=${AMOUNT}&sender=0x${"g".repeat(40)}`],
    ["the zero address", `amountIn=${AMOUNT}&sender=0x${"0".repeat(40)}`],
    ["the token as sender", `amountIn=${AMOUNT}&sender=${ADDR}`],
    [
      "the router as sender",
      `amountIn=${AMOUNT}&sender=0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40`,
    ],
    ["a repeated sender", `amountIn=${AMOUNT}&sender=${SENDER}&sender=${SENDER}`],
    ["no amount", `sender=${SENDER}`],
    ["a zero amount", `amountIn=0&sender=${SENDER}`],
    ["a decimal amount", `amountIn=0.01&sender=${SENDER}`],
    ["slippage below 10", `amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`],
    ["an unknown router parameter", `amountIn=${AMOUNT}&sender=${SENDER}&router=0x1`],
    ["a to parameter", `amountIn=${AMOUNT}&sender=${SENDER}&to=0x1`],
    ["a recipient parameter", `amountIn=${AMOUNT}&sender=${SENDER}&recipient=0x1`],
    ["a calldata parameter", `amountIn=${AMOUNT}&sender=${SENDER}&data=0x`],
  ])("rejects %s without calling the engine", async (_n, q) => {
    const res = await call(url(q));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(getTradeSimulation).not.toHaveBeenCalled();
  });

  it.each([
    "/api/tokens/not-an-address/simulate?amountIn=10000000000000000&sender=" + SENDER,
    `/api/tokens/${ADDR}x/simulate?amountIn=10000000000000000&sender=${SENDER}`,
  ])("rejects a bad token address: %s", async (path) => {
    expect((await call(path)).status).toBe(400);
    expect(getTradeSimulation).not.toHaveBeenCalled();
  });

  it("does not leak internals when the engine throws", async () => {
    getTradeSimulation.mockRejectedValue(new Error("secret https://rpc.example/key"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(url());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });

  it("is rate limited to 6 a minute per client", async () => {
    getTradeSimulation.mockResolvedValue({ status: "refused", reasons: ["tax_too_high"] });
    const headers = { "x-real-ip": "203.0.113.79" };
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await call(url(), { headers })).status);
    expect(statuses.slice(0, 6).every((s) => s === 200)).toBe(true);
    expect(statuses[6]).toBe(429);
  });
});
