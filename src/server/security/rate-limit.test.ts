import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit";

function setup(opts: { limit?: number; windowMs?: number; maxKeys?: number } = {}) {
  let t = 1_000;
  const limiter = createRateLimiter({
    limit: opts.limit ?? 3,
    windowMs: opts.windowMs ?? 10_000,
    maxKeys: opts.maxKeys,
    now: () => t,
  });
  return { limiter, advance: (ms: number) => (t += ms) };
}

describe("createRateLimiter", () => {
  it("allows up to the limit then blocks", () => {
    const { limiter } = setup();
    expect([1, 2, 3].map(() => limiter.check("a").allowed)).toEqual([true, true, true]);
    const blocked = limiter.check("a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it("tracks keys independently", () => {
    const { limiter } = setup({ limit: 1 });
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(false);
    expect(limiter.check("b").allowed).toBe(true);
  });

  it("resets after the window", () => {
    const { limiter, advance } = setup({ limit: 1, windowMs: 5_000 });
    limiter.check("a");
    expect(limiter.check("a").allowed).toBe(false);
    advance(5_000);
    expect(limiter.check("a").allowed).toBe(true);
  });

  it("caps memory: unknown keys are refused once maxKeys live windows exist", () => {
    const { limiter } = setup({ maxKeys: 2 });
    limiter.check("a");
    limiter.check("b");
    expect(limiter.check("c").allowed).toBe(false);
    expect(limiter.size()).toBe(2);
    // existing keys keep working
    expect(limiter.check("a").allowed).toBe(true);
  });

  it("frees space by pruning expired windows before refusing", () => {
    const { limiter, advance } = setup({ maxKeys: 2, windowMs: 1_000 });
    limiter.check("a");
    limiter.check("b");
    advance(1_000);
    expect(limiter.check("c").allowed).toBe(true);
    expect(limiter.size()).toBeLessThanOrEqual(2);
  });
});

describe("createRateLimiter under a unique-key flood", () => {
  it("scans for expired keys at most once per second, not on every refused request", () => {
    let t = 1_000;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 50, now: () => t });
    for (let i = 0; i < 50; i++) limiter.check(`k${i}`);

    const entries = Map.prototype.entries;
    let scans = 0;
    // Count full scans by observing iteration over the internal map via Symbol.iterator calls.
    const original = Map.prototype[Symbol.iterator];
    Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
      scans += 1;
      return original.call(this);
    };
    try {
      for (let i = 0; i < 500; i++) limiter.check(`flood${i}`);
      expect(scans).toBeLessThanOrEqual(1);
      t += 1_000;
      limiter.check("later");
      expect(scans).toBeLessThanOrEqual(2);
    } finally {
      Map.prototype[Symbol.iterator] = original;
      void entries;
    }
  });
});
