import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const prepareTradeSell = vi.fn();
vi.mock("@/server/trade", async () => {
  const { senderIsAllowed } =
    await vi.importActual<typeof import("@/server/trade/swap")>("@/server/trade/swap");
  return { prepareTradeSell: (...a: unknown[]) => prepareTradeSell(...a), senderIsAllowed };
});

import { GET } from "./route";

/** Phase 4.5b PR C: the prepare-sell route (fork mode only; the server sends nothing). */
const ADDR = "0xD08ff437A674571D7661a0D8aE9E324a6725cccC";
const SENDER = "0x00000000000000000000000000000000deadbeef";
const AMOUNT = "5000000000000000000000";
let client = 0;
const call = (path: string, init?: RequestInit) =>
  GET(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { "x-real-ip": `203.0.113.${++client % 250}`, ...init?.headers },
    }),
  );
const url = (q = `amountIn=${AMOUNT}&sender=${SENDER}`) => `/api/tokens/${ADDR}/prepare-sell?${q}`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TRUSTED_PROXY_HEADER", "x-real-ip");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/tokens/[address]/prepare-sell", () => {
  it("asks for a sell with the lower-cased token, exact units, 1% default slippage and the sender", async () => {
    prepareTradeSell.mockResolvedValue({ status: "sell_prepared" });
    const res = await call(url());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect((await res.json()).data.status).toBe("sell_prepared");
    expect(prepareTradeSell).toHaveBeenCalledWith(ADDR.toLowerCase(), BigInt(AMOUNT), 100, SENDER);
  });

  it("is 404 when the server is not in fork mode", async () => {
    prepareTradeSell.mockResolvedValue(null);
    expect((await call(url())).status).toBe(404);
  });

  it("returns unverifiable as 503", async () => {
    prepareTradeSell.mockResolvedValue({ status: "unverifiable", reason: "simulation_failed" });
    const res = await call(url());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "unverifiable",
      reason: "simulation_failed",
      retryAfter: 5,
    });
  });

  it.each([
    `amountIn=${AMOUNT}&slippageBps=301&sender=${SENDER}`,
    `amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`,
    `amountIn=${AMOUNT}`,
    `amountIn=0&sender=${SENDER}`,
    `amountIn=${AMOUNT}&sender=${ADDR}`,
    `amountIn=${AMOUNT}&sender=0x0000000000000000000000000000000000000000`,
    `amountIn=${AMOUNT}&sender=${SENDER}&to=0x1111111111111111111111111111111111111111`,
  ])("refuses %s before any chain work", async (q) => {
    expect((await call(url(q))).status).toBe(400);
    expect(prepareTradeSell).not.toHaveBeenCalled();
  });

  it("is GET only and rate limited to 6 a minute per client", async () => {
    prepareTradeSell.mockResolvedValue({ status: "sell_prepared" });
    const headers = { "x-real-ip": "192.0.2.77" };
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) {
      codes.push((await GET(new Request(`http://localhost${url()}`, { headers }))).status);
    }
    expect(codes.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(codes[6]).toBe(429);
  });
});
