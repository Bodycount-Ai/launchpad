import { describe, expect, it, vi } from "vitest";

// `connection()` only works inside a Next.js request scope, so stub it in unit tests.
vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));

import { GET } from "./route";

describe("GET /api/health", () => {
  it("returns status ok and nothing else", async () => {
    const res = await GET(new Request("http://localhost/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("is rate limited", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      statuses.push((await GET(new Request("http://localhost/api/health"))).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});
