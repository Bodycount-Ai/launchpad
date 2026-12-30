import { beforeEach, describe, expect, it, vi } from "vitest";

// `connection()` only works inside a Next.js request scope, so stub it in unit tests.
vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));

const provider = {
  listTokens: vi.fn(),
  getTrending: vi.fn(),
  getMarket: vi.fn(),
};
vi.mock("@/server/providers", () => ({ getTokenProvider: () => provider }));

import { GET as listGET } from "./route";
import { GET as trendingGET } from "./trending/route";
import { GET as marketGET } from "./[address]/market/route";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";
const ok = <T>(data: T, stale = false) => ({
  ok: true as const,
  data,
  stale,
  fetchedAt: 1_700_000_000_000,
});
const failure = (code: string, retryAfterSeconds?: number) => ({
  ok: false as const,
  error: { code, retryAfterSeconds },
});
const call = (handler: (r: Request) => Promise<Response>, path: string, init?: RequestInit) =>
  handler(new Request(`http://localhost${path}`, init));

beforeEach(() => vi.clearAllMocks());

describe("GET /api/tokens", () => {
  it("returns provider data in the standard envelope", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [], nextCursor: null, total: 0, skipped: 0 }),
    );
    const res = await call(listGET, "/api/tokens?limit=5&sortBy=market-cap&type=tax&q=bunker");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { tokens: [], nextCursor: null, total: 0, skipped: 0 },
      stale: false,
      fetchedAt: "2023-11-14T22:13:20.000Z",
    });
    expect(provider.listTokens).toHaveBeenCalledWith({
      limit: 5,
      sortBy: "market-cap",
      type: "tax",
      q: "bunker",
    });
  });
  it("marks stale data", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [], nextCursor: null, total: null, skipped: 0 }, true),
    );
    expect((await (await call(listGET, "/api/tokens")).json()).stale).toBe(true);
  });
  it.each(["?limit=99", "?sortBy=bad", "?q=a", "?extra=1", "?limit=1&limit=2"])(
    "rejects %s with 400 and never calls the provider",
    async (qs) => {
      const res = await call(listGET, `/api/tokens${qs}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
      expect(provider.listTokens).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["not_found", 404],
    ["rate_limited", 429],
    ["upstream_unavailable", 503],
    ["invalid_upstream", 502],
    ["invalid_request", 400],
  ])("maps provider failure %s to %d", async (code, status) => {
    provider.listTokens.mockResolvedValue(failure(code, 12));
    const res = await call(listGET, "/api/tokens");
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
  });
  it("never leaks internals when the provider throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    provider.listTokens.mockRejectedValue(new Error("secret internal detail at /srv/app"));
    const res = await call(listGET, "/api/tokens");
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('{"error":"internal_error"}');
    log.mockRestore();
  });
  it("sends rate-limit headers on success", async () => {
    provider.listTokens.mockResolvedValue(
      ok({ tokens: [], nextCursor: null, total: null, skipped: 0 }),
    );
    const res = await call(listGET, "/api/tokens");
    expect(res.headers.get("ratelimit-limit")).toBe("30");
  });
});

describe("GET /api/tokens/trending", () => {
  it("returns the ranked list", async () => {
    provider.getTrending.mockResolvedValue(ok({ entries: [], skipped: 0 }));
    const res = await call(trendingGET, "/api/tokens/trending");
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ entries: [], skipped: 0 });
  });
  it("accepts no parameters", async () => {
    const res = await call(trendingGET, "/api/tokens/trending?page=2");
    expect(res.status).toBe(400);
    expect(provider.getTrending).not.toHaveBeenCalled();
  });
  it("maps upstream failure to 503 with Retry-After", async () => {
    provider.getTrending.mockResolvedValue(failure("upstream_unavailable"));
    const res = await call(trendingGET, "/api/tokens/trending");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
  });
});

describe("GET /api/tokens/[address]/market", () => {
  it("normalises the address and returns the market", async () => {
    provider.getMarket.mockResolvedValue(ok({ market: null }));
    const res = await call(
      marketGET,
      `/api/tokens/${ADDR.toUpperCase().replace("0X", "0x")}/market`,
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ market: null });
    expect(provider.getMarket).toHaveBeenCalledWith(ADDR);
  });
  it.each([
    "/api/tokens/0x123/market",
    "/api/tokens/zzz/market",
    `/api/tokens/${ADDR}/market?chainId=1`,
  ])("rejects %s with 400", async (path) => {
    const res = await call(marketGET, path);
    expect(res.status).toBe(400);
    expect(provider.getMarket).not.toHaveBeenCalled();
  });
  it("returns 404 when the source does not know the token", async () => {
    provider.getMarket.mockResolvedValue(failure("not_found"));
    expect((await call(marketGET, `/api/tokens/${ADDR}/market`)).status).toBe(404);
  });
});

describe("methods", () => {
  it("exports GET only", async () => {
    for (const path of ["./route", "./trending/route", "./[address]/market/route"]) {
      const mod = await import(/* @vite-ignore */ path);
      expect(Object.keys(mod).sort()).toEqual(["GET"]);
    }
  });
});
