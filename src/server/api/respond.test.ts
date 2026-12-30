import { describe, expect, it } from "vitest";
import { errorResponse, providerResponse } from "./respond";

describe("errorResponse", () => {
  it.each([
    ["invalid_request", 400],
    ["not_found", 404],
    ["rate_limited", 429],
    ["upstream_unavailable", 503],
    ["invalid_upstream", 502],
  ] as const)("%s -> %d with only an error code", async (code, status) => {
    const res = errorResponse(code);
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body.error).toBe(code);
    expect(Object.keys(body).every((k) => ["error", "retryAfter"].includes(k))).toBe(true);
  });
  it("adds a bounded Retry-After for rate limits and outages only", async () => {
    expect(errorResponse("rate_limited", 30).headers.get("retry-after")).toBe("30");
    expect(errorResponse("rate_limited", 99999).headers.get("retry-after")).toBe("300");
    expect(errorResponse("rate_limited", -5).headers.get("retry-after")).toBe("1");
    expect(errorResponse("rate_limited", 2.2).headers.get("retry-after")).toBe("3");
    expect(errorResponse("upstream_unavailable").headers.get("retry-after")).toBe("5");
    expect(errorResponse("not_found").headers.get("retry-after")).toBeNull();
    expect((await errorResponse("rate_limited", 7).json()).retryAfter).toBe(7);
  });
});

describe("providerResponse", () => {
  it("wraps data with stale and an ISO fetchedAt", async () => {
    const res = providerResponse({ ok: true, data: { a: 1 }, stale: true, fetchedAt: 0 });
    expect(await res.json()).toEqual({
      data: { a: 1 },
      stale: true,
      fetchedAt: "1970-01-01T00:00:00.000Z",
    });
  });
  it("maps failures", async () => {
    const res = providerResponse({ ok: false, error: { code: "not_found" } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});
