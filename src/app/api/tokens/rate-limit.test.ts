import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const provider = {
  listTokens: vi.fn().mockResolvedValue({
    ok: true,
    data: { tokens: [], nextCursor: null, total: null, skipped: 0 },
    stale: false,
    fetchedAt: 0,
  }),
  getTrending: vi
    .fn()
    .mockResolvedValue({ ok: true, data: { entries: [], skipped: 0 }, stale: false, fetchedAt: 0 }),
  getMarket: vi
    .fn()
    .mockResolvedValue({ ok: true, data: { market: null }, stale: false, fetchedAt: 0 }),
};
vi.mock("@/server/providers", () => ({ getTokenProvider: () => provider }));

import { GET as listGET } from "./route";
import { GET as trendingGET } from "./trending/route";
import { GET as marketGET } from "./[address]/market/route";

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";

async function statuses(handler: (r: Request) => Promise<Response>, path: string, n: number) {
  const out: number[] = [];
  let last: Response | undefined;
  for (let i = 0; i < n; i++) {
    last = await handler(new Request(`http://localhost${path}`));
    out.push(last.status);
  }
  return { out, last: last! };
}

describe("rate limiting (each route has its own bucket)", () => {
  it("limits the list route to 30 requests per window and stops calling the provider", async () => {
    const { out, last } = await statuses(listGET, "/api/tokens", 31);
    expect(out.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(out[30]).toBe(429);
    expect(last.headers.get("retry-after")).not.toBeNull();
    expect(provider.listTokens).toHaveBeenCalledTimes(30);
  });
  it("limits trending to 30", async () => {
    const { out } = await statuses(trendingGET, "/api/tokens/trending", 31);
    expect(out[29]).toBe(200);
    expect(out[30]).toBe(429);
  });
  it("limits market to 60", async () => {
    const { out } = await statuses(marketGET, `/api/tokens/${ADDR}/market`, 61);
    expect(out[59]).toBe(200);
    expect(out[60]).toBe(429);
  });
  it("counts invalid requests against the limit too (they are not free)", async () => {
    vi.resetModules(); // a fresh limiter: the previous test used up this route's bucket
    const { GET: freshGET } = await import("./[address]/market/route");
    const { out } = await statuses(freshGET, "/api/tokens/bad/market", 61);
    expect(out[0]).toBe(400);
    expect(out[60]).toBe(429);
  });
});
