import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_QUOTE_POLICY } from "./config";
import { createQuoteEngine } from "./quote";
import type { ChainReader, ChainSnapshot } from "./reader";
import { REGISTRY_ENTRIES } from "./registry";
import { createTradeResolver } from "./resolve";
import { JOB_COST, MAX_JOB_COST, createRpcController, parseRetryAfter } from "./rpc-budget";
import type { RpcLimits } from "./rpc-budget";
import { createSwapEngine } from "./swap";
import { FAKE_REGISTRY, TOKEN, harness, world } from "./__testing__/chain";
import {
  B,
  BLOCK_TS,
  ENTRIES,
  ETH_001,
  NOW_MS,
  SELL_ENTRIES,
  SENDER,
  TOKENS_25K,
  caseFor,
  routerModel,
  sellOut,
  sellRouterModel,
  sellWorld,
  swapWorld,
} from "./__testing__/swap-world";

const A = "https://a.example.com/";
const C = "https://c.example.org/";
const LIMITS: RpcLimits = {
  requestsPerMinute: 60, // one a second
  burst: 40,
  backoffBaseMs: 1_000,
  backoffMaxMs: 8_000,
  supportMaxInFlight: 2,
};

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

describe("budget reservations", () => {
  it("reserves a job's whole cost on every endpoint at once, or not at all", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now });
    const first = g.reserve(25);
    expect(first).not.toBeNull();
    // 15 left on each endpoint: a 20-unit job is refused outright, nothing is debited.
    expect(g.reserve(20)).toBeNull();
    expect(g.reserve(15)).not.toBeNull();
    expect(g.reserve(1)).toBeNull();
  });

  it("refuses costs it could never cover, and junk costs", () => {
    const g = createRpcController([A, C], LIMITS, { now: clock().now });
    expect(g.reserve(LIMITS.burst + 1)).toBeNull();
    expect(g.reserve(0)).toBeNull();
    expect(g.reserve(-1)).toBeNull();
    expect(g.reserve(1.5)).toBeNull();
    expect(g.reserve(Number.NaN)).toBeNull();
    expect(createRpcController([], LIMITS).reserve(1)).toBeNull();
  });

  it("refunds what a job did not use, once, and never above the burst", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now });
    const lease = g.reserve(30)!;
    expect(lease.take(A)).toBe(true);
    expect(lease.take(A)).toBe(true);
    expect(lease.take(C)).toBe(true);
    lease.release();
    lease.release(); // idempotent
    // A spent 2 and C spent 1, so 38 are free on A: a 39-unit job fails, a 38-unit one fits.
    expect(g.reserve(39)).toBeNull();
    const big = g.reserve(38)!;
    expect(big).not.toBeNull();
    big.release();
    // A long idle period refills only up to the burst.
    c.t += 3_600_000;
    expect(g.reserve(LIMITS.burst)).not.toBeNull();
    expect(g.reserve(1)).toBeNull();
  });

  it("refills at the configured rate", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now });
    expect(g.reserve(40)).not.toBeNull();
    expect(g.reserve(1)).toBeNull();
    c.t += 4_999;
    expect(g.reserve(5)).toBeNull();
    c.t += 1;
    expect(g.reserve(5)).not.toBeNull();
  });

  it("a lease covers at most its cost per endpoint and nothing after release", () => {
    const g = createRpcController([A, C], LIMITS, { now: clock().now });
    const lease = g.reserve(2)!;
    expect([lease.take(A), lease.take(A), lease.take(A)]).toEqual([true, true, false]);
    expect(lease.take(C)).toBe(true);
    expect(lease.take("https://unknown.example.net/")).toBe(false);
    lease.release();
    expect(lease.take(C)).toBe(false);
  });

  it("admits a request only inside a job, and charges it to that job's lease", async () => {
    const g = createRpcController([A, C], LIMITS, { now: clock().now });
    expect(g.admit(A)).toBe(false); // no lease: production readers never read unbudgeted
    const lease = g.reserve(2)!;
    const inside = await g.run(lease, async () => {
      await Promise.resolve();
      return [g.admit(A), g.admit(A), g.admit(A)];
    });
    expect(inside).toEqual([true, true, false]);
    expect(g.admit(A)).toBe(false);
    // Stragglers that run after the job released its lease are refused too.
    let straggler: (() => boolean) | undefined;
    const late = g.reserve(2)!;
    await g.run(late, async () => {
      straggler = () => g.admit(C);
    });
    late.release();
    await expect(g.run(late, async () => straggler!())).resolves.toBe(false);
  });

  it("keeps concurrent jobs' leases apart", async () => {
    const g = createRpcController([A, C], LIMITS, { now: clock().now });
    const one = g.reserve(1)!;
    const two = g.reserve(1)!;
    const tick = () => new Promise((r) => setTimeout(r, 1));
    const [a, b] = await Promise.all([
      g.run(one, async () => {
        await tick();
        return [g.admit(A), g.admit(A)];
      }),
      g.run(two, async () => {
        await tick();
        return [g.admit(A), g.admit(A)];
      }),
    ]);
    expect(a).toEqual([true, false]);
    expect(b).toEqual([true, false]);
  });

  it("can run without leases where a caller opts out (tests of the wire format)", () => {
    const g = createRpcController([A, C], LIMITS, { requireLease: false });
    expect(g.admit(A)).toBe(true);
    expect(g.admit("https://unknown.example.net/")).toBe(false);
  });
});

describe("the default clock", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is monotonic: stepping the wall clock back does not stretch a cooldown", () => {
    let mono = 1_000;
    let wall = Date.parse("2026-12-16T12:00:00Z");
    vi.spyOn(performance, "now").mockImplementation(() => mono);
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    const g = createRpcController([A, C], LIMITS, { requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: null });
    wall -= 3_600_000; // an NTP step back by one hour
    mono += 999;
    expect(g.admit(A)).toBe(false);
    mono += 1;
    expect(g.admit(A)).toBe(true); // 1 s later, not an hour and a second later
  });
});

describe("backoff", () => {
  it("backs off an endpoint after a 429, doubling per failure in a row, capped", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: null });
    expect(g.coolingDown()).toBe(true);
    expect(g.admit(A)).toBe(false);
    expect(g.admit(C)).toBe(true);
    c.t += 999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.coolingDown()).toBe(false);
    expect(g.admit(A)).toBe(true); // recovered: requests flow again

    // Further failures without a success in between: 2 s, 4 s, 8 s, 8 s.
    for (const expected of [2_000, 4_000, 8_000, 8_000]) {
      g.report(A, { kind: "server_error", retryAfter: null });
      c.t += expected - 1;
      expect(g.admit(A)).toBe(false);
      c.t += 1;
      expect(g.admit(A)).toBe(true);
    }
  });

  it("a success resets the failure count", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 1_000;
    g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 2_000;
    g.report(A, { kind: "ok" });
    g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 1_000;
    expect(g.admit(A)).toBe(true);
  });

  it("ignores a success that lands inside a running window: partial throttling still escalates", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    // Ten parallel requests: one 429, nine successes arriving after it (all sent before the window).
    const windows: number[] = [];
    for (let round = 0; round < 5; round++) {
      g.report(A, { kind: "throttled", retryAfter: null });
      for (let i = 0; i < 9; i++) g.report(A, { kind: "ok" });
      const start = c.t;
      while (!g.admit(A)) c.t += 1;
      windows.push(c.t - start);
    }
    // 1 s, 2 s, 4 s, 8 s, 8 s (capped): before the fix every window stayed at 1 s.
    expect(windows).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);

    // A success after a window has ended still resets the count.
    g.report(A, { kind: "ok" });
    g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);
  });

  it("a success inside a window neither shortens nor ends it", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: "4" });
    c.t += 1_000;
    g.report(A, { kind: "ok" });
    expect(g.coolingDown()).toBe(true);
    c.t += 2_999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);
  });

  it("honours Retry-After within [base, max], and never shortens a running cooldown", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: "5" });
    c.t += 4_999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);

    g.report(C, { kind: "throttled", retryAfter: "86400" }); // clamped to max (8 s)
    c.t += 8_000;
    expect(g.admit(C)).toBe(true);

    const d = clock();
    const h = createRpcController([A, C], LIMITS, { now: d.now, requireLease: false });
    h.report(A, { kind: "throttled", retryAfter: "0" }); // never below base
    d.t += 999;
    expect(h.admit(A)).toBe(false);
    d.t += 1;
    expect(h.admit(A)).toBe(true);

    // A long cooldown is not cut short by a later, shorter one (a stale success, which is ignored
    // inside the window, then a failure that belongs to the same window).
    h.report(C, { kind: "throttled", retryAfter: "6" });
    h.report(C, { kind: "ok" });
    h.report(C, { kind: "throttled", retryAfter: null }); // would be 1 s on its own
    d.t += 5_999;
    expect(h.admit(C)).toBe(false);
    d.t += 1;
    expect(h.admit(C)).toBe(true);
  });

  it("counts concurrent failures once: ten at the same moment are one window, not ten", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    for (let i = 0; i < 10; i++) g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true); // 1 s (the base), not 8 s (the max)

    // Failures that land later inside a running window do not extend or double it either.
    g.report(A, { kind: "server_error", retryAfter: null }); // a new window: 2 s
    c.t += 1_500;
    for (let i = 0; i < 5; i++) g.report(A, { kind: "server_error", retryAfter: null });
    c.t += 499;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);

    // The next window doubles once: 4 s.
    g.report(A, { kind: "throttled", retryAfter: null });
    c.t += 3_999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);
  });

  it("inside a window, a Retry-After may lengthen it (within max) but nothing shortens it", () => {
    const c = clock();
    const g = createRpcController([A, C], LIMITS, { now: c.now, requireLease: false });
    g.report(A, { kind: "throttled", retryAfter: "3" });
    for (let i = 0; i < 9; i++) g.report(A, { kind: "throttled", retryAfter: null });
    g.report(A, { kind: "throttled", retryAfter: "1" }); // shorter: ignored
    c.t += 2_999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true); // exactly the server's 3 s

    g.report(C, { kind: "throttled", retryAfter: "2" });
    c.t += 1_000;
    g.report(C, { kind: "throttled", retryAfter: "5" }); // a later, longer hint: 1 s + 5 s
    c.t += 4_999;
    expect(g.admit(C)).toBe(false);
    c.t += 1;
    expect(g.admit(C)).toBe(true);

    g.report(C, { kind: "throttled", retryAfter: null }); // a new window: 2 s (second in a row)
    g.report(C, { kind: "throttled", retryAfter: "86400" }); // clamped to max, 8 s
    c.t += 7_999;
    expect(g.admit(C)).toBe(false);
    c.t += 1;
    expect(g.admit(C)).toBe(true);
  });

  it("reads a Retry-After HTTP-date against the wall clock, but times the cooldown monotonically", () => {
    const c = clock(10);
    const wall = Date.parse("2026-12-16T00:00:00Z");
    const g = createRpcController([A, C], LIMITS, {
      now: c.now,
      wallNow: () => wall,
      requireLease: false,
    });
    g.report(A, { kind: "throttled", retryAfter: "Wed, 16 Dec 2026 00:00:04 GMT" });
    c.t += 3_999;
    expect(g.admit(A)).toBe(false);
    c.t += 1;
    expect(g.admit(A)).toBe(true);
  });

  it("parses Retry-After as seconds or an HTTP date, and nothing else", () => {
    const now = Date.parse("2026-12-16T00:00:00Z");
    expect(parseRetryAfter("3", now)).toBe(3_000);
    expect(parseRetryAfter(" 10 ", now)).toBe(10_000);
    expect(parseRetryAfter("Wed, 16 Dec 2026 00:00:07 GMT", now)).toBe(7_000);
    expect(parseRetryAfter("Tue, 15 Dec 2026 00:00:00 GMT", now)).toBe(0);
    for (const junk of [null, "", "-1", "1.5", "1e3", "soon", "0x10", "1234567890"]) {
      expect(parseRetryAfter(junk, now)).toBeNull();
    }
  });

  it("ignores reports for endpoints it does not know", () => {
    const g = createRpcController([A, C], LIMITS, { requireLease: false });
    g.report("https://unknown.example.net/", { kind: "throttled", retryAfter: null });
    expect(g.coolingDown()).toBe(false);
  });
});

/**
 * Counts what a job asks of each endpoint: every snapshot is 3 requests, every read is 1, and so is
 * the canonical-block re-read after the last read.
 */
function counting(reader: ChainReader) {
  const n = { requests: 0, code: 0 };
  const counted: ChainReader = {
    async snapshot() {
      n.requests += 3;
      const s = await reader.snapshot();
      const wrap: ChainSnapshot = {
        ...s,
        call: (to, data) => ((n.requests += 1), s.call(to, data)),
        tryCall: (to, data) => ((n.requests += 1), s.tryCall(to, data)),
        code: (a) => ((n.requests += 1), (n.code += 1), s.code(a)),
        simulateTransaction: (tx) => ((n.requests += 1), s.simulateTransaction(tx)),
        confirmCanonical: () => ((n.requests += 1), s.confirmCanonical()),
      };
      return wrap;
    },
  };
  return { n, reader: counted };
}

describe("JOB_COST covers the longest path of every job", () => {
  const prodEntries = REGISTRY_ENTRIES.length;
  const prodRead = REGISTRY_ENTRIES.filter((c) => c.use === "read").length;

  it("resolve: a cold supported lookup, scaled to the production registry", async () => {
    const { n, reader } = counting(harness(world()).reader);
    const r = createTradeResolver({ reader, registryEntries: FAKE_REGISTRY });
    expect((await r.resolve(TOKEN)).status).toBe("supported");
    expect(n.code).toBe(FAKE_REGISTRY.length);
    const production = n.requests - n.code + prodEntries;
    expect(production).toBe(15);
    expect(JOB_COST.resolve).toBeGreaterThanOrEqual(production);
    // The hourly check is cached afterwards: a warm lookup is the snapshot, two batches and the
    // canonical-block re-read.
    const before = n.requests;
    await r.resolve(TOKEN);
    expect(n.requests - before).toBe(6);
  });

  it("resolve: a pool no one has traded yet costs one more batch", async () => {
    const L = BigInt(5_000);
    const edge = world({ liquidity: BigInt(0), tickLiquidity: [L, -L] });
    const { n, reader } = counting(harness(edge).reader);
    const r = createTradeResolver({ reader, registryEntries: FAKE_REGISTRY });
    expect((await r.resolve(TOKEN)).status).toBe("supported");
    const production = n.requests - n.code + prodEntries;
    expect(production).toBe(16);
    expect(JOB_COST.resolve).toBeGreaterThanOrEqual(production);
  });

  it("quote: a successful quote, scaled to the production registry", async () => {
    const h = harness(swapWorld(), { blockTimestamp: BLOCK_TS });
    const { n, reader } = counting(h.reader);
    const e = createQuoteEngine({
      reader,
      policy: DEFAULT_QUOTE_POLICY,
      now: () => NOW_MS,
      registryEntries: ENTRIES,
    });
    expect((await e.quote({ token: TOKEN, amountIn: B(ETH_001), slippageBps: 100 })).status).toBe(
      "quoted",
    );
    const production = n.requests - n.code + prodRead;
    expect(production).toBe(16);
    expect(JOB_COST.quote).toBeGreaterThanOrEqual(production);
  });

  it("simulate: a successful simulation, scaled to the production registry", async () => {
    const h = harness(swapWorld(), {
      blockTimestamp: BLOCK_TS,
      simulate: routerModel(B(caseFor(ETH_001).quote)),
    });
    const { n, reader } = counting(h.reader);
    const e = createSwapEngine({
      reader,
      policy: DEFAULT_QUOTE_POLICY,
      now: () => NOW_MS,
      registryEntries: ENTRIES,
    });
    const out = await e.simulate({
      token: TOKEN,
      amountIn: B(ETH_001),
      slippageBps: 100,
      sender: SENDER,
    });
    expect(out.status).toBe("simulated");
    const production = n.requests - n.code + prodRead;
    expect(production).toBe(18);
    expect(JOB_COST.simulate).toBeGreaterThanOrEqual(production);
  });

  it("sellPreview: a ready sender (the longest sell path), scaled to the production registry", async () => {
    const h = harness(sellWorld(), {
      blockTimestamp: BLOCK_TS,
      simulate: sellRouterModel(sellOut()),
    });
    const { n, reader } = counting(h.reader);
    const e = createSwapEngine({
      reader,
      policy: DEFAULT_QUOTE_POLICY,
      now: () => NOW_MS,
      registryEntries: SELL_ENTRIES,
    });
    const out = await e.simulate({
      side: "sell",
      token: TOKEN,
      amountIn: B(TOKENS_25K),
      slippageBps: 100,
      sender: SENDER,
    });
    expect(out.status).toBe("sell_previewed");
    // the per-quote code checks of the `read` entries, plus Permit2's own check
    const fakeRead = SELL_ENTRIES.filter((c) => c.use === "read").length;
    expect(n.code).toBe(fakeRead + 1);
    const production = n.requests - n.code + prodRead + 1;
    expect(production).toBe(20);
    expect(JOB_COST.sellPreview).toBeGreaterThanOrEqual(production);
    expect(MAX_JOB_COST).toBe(JOB_COST.sellPreview);
  });

  it("the reservations are the structural maxima plus the margin of 2, canonical check included", () => {
    expect(JOB_COST).toEqual({
      resolve: 18,
      quote: 19,
      simulate: 21,
      sellPreview: 23,
      status: 7, // Phase 4.5b PR A: one sent transaction, fork mode only
      sellStatus: 12, // Phase 4.5b PR C: a sent sell, plus the account's balance and nonce change
      launchRead: 9, // snapshot (3), two code-hash reads, one eth_call, canonical check, margin
      tokenNames: 10, // snapshot (3), two code-hash reads, two eth_calls, canonical check, margin
      launchStatus: 7, // a sent launch or fee claim: the same five reads as status
    });
    expect(MAX_JOB_COST).toBe(23);
  });
});
