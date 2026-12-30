import { describe, expect, it, vi } from "vitest";
import { createCache, onCloudflareWorkers } from "./cache";

function setup(opts: Partial<Parameters<typeof createCache>[0]> = {}) {
  let t = 0;
  const cache = createCache<string, string>({
    maxEntries: 3,
    ttlMs: 1000,
    staleOnErrorMs: 5000,
    now: () => t,
    ...opts,
  });
  return { cache, advance: (ms: number) => (t += ms) };
}
const ok = (v: string) => async () => ({ ok: true as const, value: v });
const fail = async () => ({ ok: false as const, error: "boom" });

describe("cache", () => {
  it("serves a fresh value without calling the loader again", async () => {
    const { cache, advance } = setup();
    const loader = vi.fn(ok("a"));
    await cache.get("k", loader);
    advance(999);
    const r = await cache.get("k", loader);
    expect(r).toMatchObject({ ok: true, value: "a", stale: false });
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it("reloads after the ttl", async () => {
    const { cache, advance } = setup();
    const loader = vi.fn(ok("a"));
    await cache.get("k", loader);
    advance(1000);
    await cache.get("k", loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it("coalesces concurrent requests for one key into one load", async () => {
    const { cache } = setup();
    const loader = vi.fn(async () => {
      await Promise.resolve();
      return { ok: true as const, value: "a" };
    });
    const results = await Promise.all([
      cache.get("k", loader),
      cache.get("k", loader),
      cache.get("k", loader),
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.ok)).toBe(true);
  });
  it("does not coalesce different keys", async () => {
    const { cache } = setup();
    const loader = vi.fn(ok("a"));
    await Promise.all([cache.get("a", loader), cache.get("b", loader)]);
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it("serves the old value marked stale when the source fails within the stale window", async () => {
    const { cache, advance } = setup();
    await cache.get("k", ok("a"));
    advance(3000);
    const r = await cache.get("k", fail);
    expect(r).toMatchObject({ ok: true, value: "a", stale: true, fetchedAt: 0 });
  });
  it("returns the error once the stale window has passed, and forgets the value", async () => {
    const { cache, advance } = setup();
    await cache.get("k", ok("a"));
    advance(6001);
    expect(await cache.get("k", fail)).toEqual({ ok: false, error: "boom" });
    expect(cache.size()).toBe(0);
  });
  it("never caches failures", async () => {
    const { cache } = setup();
    await cache.get("k", fail);
    expect(cache.size()).toBe(0);
    const loader = vi.fn(ok("a"));
    await cache.get("k", loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it("is bounded: evicts the oldest entries beyond maxEntries", async () => {
    const { cache } = setup({ maxEntries: 3 });
    for (const k of ["a", "b", "c", "d", "e"]) await cache.get(k, ok(k));
    expect(cache.size()).toBe(3);
    const loader = vi.fn(ok("again"));
    await cache.get("a", loader); // evicted earlier
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it("stays bounded under a flood of distinct keys", async () => {
    const { cache } = setup({ maxEntries: 50 });
    for (let i = 0; i < 5000; i++) await cache.get(`k${i}`, ok("x"));
    expect(cache.size()).toBe(50);
  });
  it("refuses very long keys", async () => {
    const { cache } = setup();
    await expect(cache.get("x".repeat(257), ok("a"))).rejects.toThrow();
  });
  it("does not leave in-flight entries behind after a failure", async () => {
    const { cache } = setup();
    await cache.get("k", fail);
    const loader = vi.fn(ok("a"));
    await cache.get("k", loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe("regression M6: stale data only for failures the caller allows", () => {
  type E = { code: string };
  function policy() {
    let t = 0;
    const cache = createCache<string, E>({
      maxEntries: 5,
      ttlMs: 1000,
      staleOnErrorMs: 5000,
      serveStaleOn: (e) => e.code === "upstream_unavailable",
      now: () => t,
    });
    return { cache, advance: (ms: number) => (t += ms) };
  }
  const good = async () => ({ ok: true as const, value: "v" });
  const failWith = (code: string) => async () => ({ ok: false as const, error: { code } });

  it("covers an allowed (temporary) failure with stale data", async () => {
    const { cache, advance } = policy();
    await cache.get("k", good);
    advance(2000);
    expect(await cache.get("k", failWith("upstream_unavailable"))).toMatchObject({
      ok: true,
      stale: true,
      value: "v",
    });
  });
  it.each(["not_found", "invalid_upstream", "invalid_request"])(
    "surfaces %s instead of old data",
    async (code) => {
      const { cache, advance } = policy();
      await cache.get("k", good);
      advance(2000);
      expect(await cache.get("k", failWith(code))).toEqual({ ok: false, error: { code } });
    },
  );
  it("forgets the old value after a definitive failure, so it cannot reappear later", async () => {
    const { cache, advance } = policy();
    await cache.get("k", good);
    advance(2000);
    await cache.get("k", failWith("not_found"));
    advance(10);
    expect(await cache.get("k", failWith("upstream_unavailable"))).toEqual({
      ok: false,
      error: { code: "upstream_unavailable" },
    });
  });
});

describe("createCache without shared loads (Cloudflare Workers)", () => {
  it("loads separately for callers asking at the same time, then serves the stored value", async () => {
    let calls = 0;
    const cache = createCache<number, string>({
      maxEntries: 10,
      ttlMs: 1_000,
      staleOnErrorMs: 0,
      shareInflight: false,
    });
    const loader = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true as const, value: 7 };
    };
    const [a, b] = await Promise.all([cache.get("k", loader), cache.get("k", loader)]);
    expect(a).toMatchObject({ ok: true, value: 7 });
    expect(b).toMatchObject({ ok: true, value: 7 });
    expect(calls).toBe(2);
    await cache.get("k", loader);
    expect(calls).toBe(2);
  });

  it("knows when it runs on Cloudflare Workers", () => {
    expect(onCloudflareWorkers()).toBe(false);
  });
});
