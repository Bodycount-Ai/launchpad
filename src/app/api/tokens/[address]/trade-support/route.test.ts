import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const getTradeSupport = vi.fn();
vi.mock("@/server/trade", () => ({ getTradeSupport: (a: string) => getTradeSupport(a) }));

import { GET } from "./route";

const ADDR = "0xD08ff437A674571D7661a0D8aE9E324a6725cccC";
const call = (path: string, init?: RequestInit) =>
  GET(new Request(`http://localhost${path}`, init));

beforeEach(() => vi.clearAllMocks());

describe("GET /api/tokens/[address]/trade-support", () => {
  it("returns a supported verdict, asking the resolver for the lower-cased address", async () => {
    getTradeSupport.mockResolvedValue({ status: "supported", token: ADDR.toLowerCase() });
    const res = await call(`/api/tokens/${ADDR}/trade-support`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("supported");
    expect(typeof body.fetchedAt).toBe("string");
    expect(getTradeSupport).toHaveBeenCalledWith(ADDR.toLowerCase());
  });

  it("returns an unsupported verdict as 200 with the reason", async () => {
    getTradeSupport.mockResolvedValue({
      status: "unsupported",
      reason: "not_registry_launch_token",
    });
    const res = await call(`/api/tokens/${ADDR}/trade-support`);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      status: "unsupported",
      reason: "not_registry_launch_token",
    });
  });

  it("returns unverifiable as 503, never as a successful response", async () => {
    getTradeSupport.mockResolvedValue({ status: "unverifiable", reason: "rpc_disagreement" });
    const res = await call(`/api/tokens/${ADDR}/trade-support`);
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({
      error: "unverifiable",
      reason: "rpc_disagreement",
      retryAfter: 5,
    });
  });

  it.each([
    "/api/tokens/not-an-address/trade-support",
    "/api/tokens/0x123/trade-support",
    `/api/tokens/${ADDR}/trade-support?poolId=0x1`,
    `/api/tokens/${ADDR}/trade-support?x=1`,
    `/api/tokens/${ADDR}x/trade-support`,
  ])("rejects %s without calling the resolver", async (path) => {
    const res = await call(path);
    expect(res.status).toBe(400);
    expect(getTradeSupport).not.toHaveBeenCalled();
  });

  it("does not leak internals when the resolver throws", async () => {
    getTradeSupport.mockRejectedValue(new Error("secret https://rpc.example/key"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(`/api/tokens/${ADDR}/trade-support`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });

  it("is rate limited", async () => {
    getTradeSupport.mockResolvedValue({ status: "unsupported", reason: "no_liquidity" });
    const headers = { "x-forwarded-for": "203.0.113.77" };
    let last = 200;
    for (let i = 0; i < 40; i++)
      last = (await call(`/api/tokens/${ADDR}/trade-support`, { headers })).status;
    expect(last).toBe(429);
  });
});
