import { describe, expect, it } from "vitest";
import { createBudget, createEndpointBudgets } from "./budget";

describe("upstream budget", () => {
  it("allows up to max per window, then reports the real time until reset", () => {
    let t = 1_000;
    const b = createBudget({ max: 2, windowMs: 10_000, now: () => t });
    expect(b.take()).toEqual({ ok: true });
    expect(b.take()).toEqual({ ok: true });
    t = 4_500;
    expect(b.take()).toEqual({ ok: false, retryAfterSeconds: 7 });
  });
  it("starts a fresh window once the window has passed", () => {
    let t = 0;
    const b = createBudget({ max: 1, windowMs: 1_000, now: () => t });
    expect(b.take().ok).toBe(true);
    expect(b.take().ok).toBe(false);
    t = 1_000;
    expect(b.take().ok).toBe(true);
  });
  it("never reports a wait below one second", () => {
    let t = 0;
    const b = createBudget({ max: 1, windowMs: 1_000, now: () => t });
    b.take();
    t = 999;
    expect(b.take()).toEqual({ ok: false, retryAfterSeconds: 1 });
  });
});

describe("per-endpoint budgets", () => {
  const cfg = {
    perEndpoint: {
      list: 2,
      trending: 1,
      market: 2,
      holders: 2,
      trades: 2,
      ohlcv: 2,
      traders: 2,
      creator: 2,
    },
    overall: 4,
    windowMs: 60_000,
  };
  it("one endpoint running out does not stop the others", () => {
    const b = createEndpointBudgets(cfg, () => 0);
    expect(b.take("list").ok).toBe(true);
    expect(b.take("list").ok).toBe(true);
    expect(b.take("list").ok).toBe(false);
    expect(b.take("holders").ok).toBe(true);
    expect(b.take("market").ok).toBe(true);
  });
  it("the overall ceiling applies across endpoints, with the real wait", () => {
    let t = 0;
    const b = createEndpointBudgets(cfg, () => t);
    for (const e of ["list", "list", "market", "market"] as const) expect(b.take(e).ok).toBe(true);
    t = 10_000;
    expect(b.take("holders")).toEqual({ ok: false, retryAfterSeconds: 50 });
  });
  it("an endpoint's own refusal reports its own wait", () => {
    const b = createEndpointBudgets(cfg, () => 0);
    b.take("trending");
    expect(b.take("trending")).toEqual({ ok: false, retryAfterSeconds: 60 });
  });
});
