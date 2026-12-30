import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TradeQuote, TradeSupport, TradeSwapSimulation } from "@/lib/trade/types";

const TOKEN: `0x${string}` = "0xd08ff437a674571d7661a0d8ae9e324a6725cccc";
const URL_A = "https://a.example.com/";
const LIMITS = {
  requestsPerMinute: 300,
  burst: 120,
  backoffBaseMs: 2_000,
  backoffMaxMs: 60_000,
  supportMaxInFlight: 2,
};
const state = {
  fixture: false,
  config: { ok: true, urls: ["https://a.example.com/", "https://b.example.org/"] } as {
    ok: boolean;
    urls?: string[];
  },
  verdicts: [] as TradeSupport[],
  policy: { ok: true, policy: { maxTaxBps: 500 } } as { ok: boolean; policy?: unknown },
  limits: { ok: true, limits: { ...LIMITS } } as { ok: boolean; limits?: typeof LIMITS },
  /** The gate the last reader was built with (the shared budget-and-backoff controller). */
  gate: null as null | { admit(url: string): boolean; report(url: string, o: unknown): void },
  /** How many times each setting was read (index.ts must read them once per process). */
  reads: { config: 0, limits: 0 },
};
const resolve = vi.fn(async () => state.verdicts.shift()!);
const createReader = vi.fn((_urls: unknown, options?: { gate?: typeof state.gate }) => {
  state.gate = options?.gate ?? null;
  return { snapshot: vi.fn() };
});
const quoteFn = vi.fn(async (_request: unknown): Promise<TradeQuote> => {
  throw new Error("not set");
});
const createEngine = vi.fn((_deps: unknown) => ({ quote: quoteFn }));
const simulateFn = vi.fn(async (_request: unknown): Promise<TradeSwapSimulation> => {
  throw new Error("not set");
});
const createSwap = vi.fn((_deps: unknown) => ({ simulate: simulateFn }));

vi.mock("@/server/providers/fixture-mode", async () => ({
  ...(await vi.importActual<typeof import("@/server/providers/fixture-mode")>(
    "@/server/providers/fixture-mode",
  )),
  isFixtureMode: () => state.fixture,
}));
vi.mock("./config", () => ({
  readRpcConfig: () => (state.reads.config++, state.config),
  readQuotePolicy: () => state.policy,
  readRpcLimits: () => (state.reads.limits++, state.limits),
}));
vi.mock("./quote", () => ({ createQuoteEngine: (d: unknown) => createEngine(d) }));
vi.mock("./swap", async () => ({
  ...(await vi.importActual<typeof import("./swap")>("./swap")),
  createSwapEngine: (d: unknown) => createSwap(d),
}));
const observe = vi.fn();
const balanceChange = vi.fn();
const createTx = vi.fn(() => ({ observe, balanceChange }));
/** Phase 4.5b PR C: index.ts's own handling of a confirmed sell, with the state set by a test. */
const txStateOverride = { fn: null as null | ((...a: unknown[]) => unknown) };
vi.mock("./tx-status", async () => {
  const actual = await vi.importActual<typeof import("./tx-status")>("./tx-status");
  return {
    ...actual,
    txStateFor: (...a: Parameters<typeof actual.txStateFor>) =>
      txStateOverride.fn ? txStateOverride.fn(...a) : actual.txStateFor(...a),
  };
});
vi.mock("./chain-rpc", () => ({
  createChainReader: (...a: unknown[]) => createReader(...(a as [unknown])),
  createTxReader: () => createTx(),
  PIN_DEPTH: 5,
}));
const createResolver = vi.fn<(deps: unknown) => { resolve: typeof resolve }>(() => ({ resolve }));
vi.mock("./resolve", () => ({ createTradeResolver: (d: unknown) => createResolver(d) }));

const supported = (token: `0x${string}` = TOKEN) =>
  ({ status: "supported", token }) as unknown as TradeSupport;
const unverifiable = {
  status: "unverifiable",
  token: TOKEN,
  reason: "rpc_unavailable",
} as TradeSupport;
const unsupported = {
  status: "unsupported",
  token: TOKEN,
  reason: "no_liquidity",
} as unknown as TradeSupport;

async function load() {
  vi.resetModules();
  return (await import("./index")).getTradeSupport;
}
async function loadQuote() {
  vi.resetModules();
  return await import("./index");
}

beforeEach(() => {
  state.fixture = false;
  state.config = { ok: true, urls: ["https://a.example.com/", "https://b.example.org/"] };
  state.verdicts = [];
  state.policy = { ok: true, policy: { maxTaxBps: 500 } };
  state.limits = { ok: true, limits: { ...LIMITS } };
  state.gate = null;
  state.reads = { config: 0, limits: 0 };
  resolve.mockReset();
  resolve.mockImplementation(async () => state.verdicts.shift()!);
  resolve.mockClear();
  createResolver.mockClear();
  createReader.mockClear();
  quoteFn.mockReset();
  createEngine.mockClear();
  simulateFn.mockReset();
  createSwap.mockClear();
});

describe("getTradeSupport", () => {
  it("never touches the chain in fixture mode: recorded data is not a verdict", async () => {
    state.fixture = true;
    const get = await load();
    expect(await get(TOKEN)).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: "fixture_mode",
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(createReader).not.toHaveBeenCalled();
  });

  it("with an invalid RPC configuration nothing is ever supported", async () => {
    state.config = { ok: false };
    const get = await load();
    expect(await get(TOKEN)).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: "insufficient_endpoints",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("builds one reader from the configured endpoints and reuses it", async () => {
    const get = await load();
    state.verdicts = [supported(), supported("0x0000000000000000000000000000000000000002")];
    await get(TOKEN);
    await get("0x0000000000000000000000000000000000000002");
    expect(createReader).toHaveBeenCalledTimes(1);
    expect(createReader).toHaveBeenCalledWith(
      ["https://a.example.com/", "https://b.example.org/"],
      { gate: expect.objectContaining({ admit: expect.any(Function) }) },
    );
  });

  it("caches supported and unsupported verdicts briefly", async () => {
    const get = await load();
    state.verdicts = [supported(), unsupported];
    expect((await get(TOKEN)).status).toBe("supported");
    expect((await get(TOKEN)).status).toBe("supported");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("never caches an unverifiable verdict, and never serves an old supported one after a failure", async () => {
    const get = await load();
    state.verdicts = [unverifiable, supported(), unverifiable];
    expect((await get(TOKEN)).status).toBe("unverifiable");
    expect((await get(TOKEN)).status).toBe("supported");
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent requests for one token", async () => {
    const get = await load();
    state.verdicts = [supported()];
    const [a, b] = await Promise.all([get(TOKEN), get(TOKEN)]);
    expect(a).toEqual(b);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});

describe("getTradeQuote", () => {
  const quoted = { status: "quoted", token: TOKEN } as unknown as TradeQuote;
  const AMOUNT = BigInt("10000000000000000");

  it("never touches the chain in fixture mode: recorded data is not a quote", async () => {
    state.fixture = true;
    const { getTradeQuote } = await loadQuote();
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: "fixture_mode",
    });
    expect(createEngine).not.toHaveBeenCalled();
    expect(quoteFn).not.toHaveBeenCalled();
  });

  it("with invalid RPC endpoints there is no quote, and the reason says so", async () => {
    state.config = { ok: false };
    const { getTradeQuote } = await loadQuote();
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
      status: "unverifiable",
      reason: "insufficient_endpoints",
    });
    expect(createEngine).not.toHaveBeenCalled();
  });

  it("with an invalid policy there is no quote: never a silent default", async () => {
    state.policy = { ok: false };
    const { getTradeQuote } = await loadQuote();
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
      status: "unverifiable",
      reason: "policy_misconfigured",
    });
    expect(createEngine).not.toHaveBeenCalled();
  });

  it("builds one engine from the configured endpoints and policy, and passes the request through", async () => {
    quoteFn.mockResolvedValue(quoted);
    const { getTradeQuote } = await loadQuote();
    expect(await getTradeQuote(TOKEN, AMOUNT, 250)).toBe(quoted);
    await getTradeQuote(TOKEN, AMOUNT, 250);
    expect(createEngine).toHaveBeenCalledTimes(1);
    expect(createReader).toHaveBeenCalledWith(
      ["https://a.example.com/", "https://b.example.org/"],
      { gate: expect.objectContaining({ admit: expect.any(Function) }) },
    );
    expect(createEngine.mock.calls[0]![0]).toMatchObject({ policy: { maxTaxBps: 500 } });
    expect(quoteFn).toHaveBeenLastCalledWith({ token: TOKEN, amountIn: AMOUNT, slippageBps: 250 });
  });

  it("never caches a quote: every call asks the engine again", async () => {
    quoteFn.mockResolvedValue(quoted);
    const { getTradeQuote } = await loadQuote();
    await getTradeQuote(TOKEN, AMOUNT, 100);
    await getTradeQuote(TOKEN, AMOUNT, 100);
    expect(quoteFn).toHaveBeenCalledTimes(2);
  });

  it("limits concurrent quotes and says busy, then recovers", async () => {
    const { getTradeQuote, MAX_QUOTES_IN_FLIGHT } = await loadQuote();
    const releases: (() => void)[] = [];
    quoteFn.mockImplementation(
      () =>
        new Promise<TradeQuote>((resolve) => {
          releases.push(() => resolve(quoted));
        }),
    );
    const running = Array.from({ length: MAX_QUOTES_IN_FLIGHT }, () =>
      getTradeQuote(TOKEN, AMOUNT, 100),
    );
    await Promise.resolve();
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
      status: "unverifiable",
      reason: "busy",
    });
    expect(quoteFn).toHaveBeenCalledTimes(MAX_QUOTES_IN_FLIGHT);
    releases.forEach((r) => r());
    await Promise.all(running);
    quoteFn.mockResolvedValue(quoted);
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toBe(quoted);
  });

  it("releases its slot when the engine throws", async () => {
    const { getTradeQuote, MAX_QUOTES_IN_FLIGHT } = await loadQuote();
    quoteFn.mockRejectedValue(new Error("boom"));
    for (let i = 0; i < MAX_QUOTES_IN_FLIGHT + 2; i++) {
      await expect(getTradeQuote(TOKEN, AMOUNT, 100)).rejects.toThrow("boom");
    }
    quoteFn.mockResolvedValue(quoted);
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toBe(quoted);
  });
});

describe("getTradeSimulation", () => {
  const simulated = { status: "simulated", token: TOKEN } as unknown as TradeSwapSimulation;
  const AMOUNT = BigInt("10000000000000000");
  const SENDER: `0x${string}` = "0x00000000000000000000000000000000deadbeef";

  it("never touches the chain in fixture mode", async () => {
    state.fixture = true;
    const { getTradeSimulation } = await loadQuote();
    expect(await getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: "fixture_mode",
    });
    expect(createSwap).not.toHaveBeenCalled();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("with invalid endpoints or policy there is no simulation", async () => {
    state.config = { ok: false };
    let m = await loadQuote();
    expect(await m.getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toMatchObject({
      reason: "insufficient_endpoints",
    });
    state.config = { ok: true, urls: ["https://a.example.com/", "https://b.example.org/"] };
    state.policy = { ok: false };
    m = await loadQuote();
    expect(await m.getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toMatchObject({
      reason: "policy_misconfigured",
    });
    expect(createSwap).not.toHaveBeenCalled();
  });

  it("passes the request through, builds one engine and never caches", async () => {
    simulateFn.mockResolvedValue(simulated);
    const { getTradeSimulation } = await loadQuote();
    expect(await getTradeSimulation(TOKEN, AMOUNT, 250, SENDER)).toBe(simulated);
    await getTradeSimulation(TOKEN, AMOUNT, 250, SENDER);
    expect(createSwap).toHaveBeenCalledTimes(1);
    expect(createSwap.mock.calls[0]![0]).toMatchObject({ policy: { maxTaxBps: 500 } });
    expect(simulateFn).toHaveBeenCalledTimes(2);
    expect(simulateFn).toHaveBeenLastCalledWith({
      token: TOKEN,
      amountIn: AMOUNT,
      slippageBps: 250,
      sender: SENDER,
    });
  });

  it("shares the in-flight limit with quotes and releases its slot on error", async () => {
    const { getTradeSimulation, getTradeQuote, MAX_QUOTES_IN_FLIGHT } = await loadQuote();
    const releases: (() => void)[] = [];
    simulateFn.mockImplementation(
      () => new Promise<TradeSwapSimulation>((resolve) => releases.push(() => resolve(simulated))),
    );
    const running = Array.from({ length: MAX_QUOTES_IN_FLIGHT }, () =>
      getTradeSimulation(TOKEN, AMOUNT, 100, SENDER),
    );
    await Promise.resolve();
    expect(await getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toMatchObject({ reason: "busy" });
    expect(await getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({ reason: "busy" });
    releases.forEach((r) => r());
    await Promise.all(running);
    simulateFn.mockRejectedValue(new Error("boom"));
    for (let i = 0; i < MAX_QUOTES_IN_FLIGHT + 2; i++) {
      await expect(getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).rejects.toThrow("boom");
    }
    simulateFn.mockResolvedValue(simulated);
    expect(await getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toBe(simulated);
  });
});

describe("RPC reliability: in-flight limit, budgets and backoff", () => {
  const T2: `0x${string}` = "0x0000000000000000000000000000000000000002";
  const T3: `0x${string}` = "0x0000000000000000000000000000000000000003";
  const AMOUNT = BigInt("10000000000000000");
  const quoted = { status: "quoted", token: TOKEN } as unknown as TradeQuote;

  /** A resolve that waits until released, so lookups overlap. */
  function pendingResolves() {
    const releases: (() => void)[] = [];
    resolve.mockImplementation(
      (token?: `0x${string}`) =>
        new Promise<TradeSupport>((r) => releases.push(() => r(supported(token)))),
    );
    return releases;
  }

  it("runs at most supportMaxInFlight lookups for different tokens; the rest are busy, not cached", async () => {
    const get = await load();
    const releases = pendingResolves();
    const a = get(TOKEN);
    const b = get(T2);
    await new Promise((r) => setTimeout(r, 0));
    expect(await get(T3)).toEqual({ status: "unverifiable", token: T3, reason: "busy" });
    expect(resolve).toHaveBeenCalledTimes(2);
    releases.forEach((r) => r());
    expect((await a).status).toBe("supported");
    expect((await b).status).toBe("supported");
    // Busy was not cached: the same token now resolves.
    resolve.mockImplementation(async (token?: `0x${string}`) => supported(token));
    expect((await get(T3)).status).toBe("supported");
  });

  it("callers for a token already being looked up join it and need no slot", async () => {
    const get = await load();
    const releases = pendingResolves();
    const runs = [get(TOKEN), get(TOKEN), get(TOKEN), get(T2), get(T2)];
    await new Promise((r) => setTimeout(r, 0));
    expect(resolve).toHaveBeenCalledTimes(2);
    releases.forEach((r) => r());
    expect((await Promise.all(runs)).map((v) => v.status)).toEqual(Array(5).fill("supported"));
  });

  it("honours a configured in-flight limit, and releases slots when a lookup throws", async () => {
    state.limits = { ok: true, limits: { ...LIMITS, supportMaxInFlight: 1 } };
    const get = await load();
    const releases = pendingResolves();
    const a = get(TOKEN);
    await new Promise((r) => setTimeout(r, 0));
    expect((await get(T2)) as unknown).toMatchObject({ reason: "busy" });
    releases.forEach((r) => r());
    await a;
    resolve.mockRejectedValueOnce(new Error("boom"));
    await expect(get(T2)).rejects.toThrow("boom");
    resolve.mockImplementation(async (token?: `0x${string}`) => supported(token));
    expect((await get(T3)).status).toBe("supported");
  });

  it("budget exhaustion is busy and sends nothing; the budget refills and lookups recover", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      // A burst that covers exactly one simulation, refilling at one request a second.
      state.limits = {
        ok: true,
        limits: { ...LIMITS, requestsPerMinute: 60, burst: 20, supportMaxInFlight: 4 },
      };
      const get = await load();
      // Each lookup really spends its full reservation on every endpoint.
      resolve.mockImplementation(async (token?: `0x${string}`) => {
        for (let i = 0; i < 18; i++) {
          expect(state.gate!.admit(URL_A)).toBe(true);
          expect(state.gate!.admit("https://b.example.org/")).toBe(true);
        }
        return { status: "unsupported", token, reason: "no_liquidity" } as unknown as TradeSupport;
      });
      expect((await get(TOKEN)).status).toBe("unsupported");
      expect(await get(T2)).toEqual({ status: "unverifiable", token: T2, reason: "busy" });
      expect(resolve).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(15_999); // 2 + 15 = 17 units: still short of 18
      expect(await get(T2)).toMatchObject({ reason: "busy" });
      vi.advanceTimersByTime(1_000);
      expect((await get(T2)).status).toBe("unsupported");
      expect(resolve).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a job that tries to go past its reservation is refused at the gate", async () => {
    const get = await load();
    let refusedAt = -1;
    resolve.mockImplementation(async (token?: `0x${string}`) => {
      for (let i = 0; i < 40; i++) {
        if (!state.gate!.admit(URL_A)) {
          refusedAt = i;
          return { status: "unverifiable", token, reason: "rpc_unavailable" } as TradeSupport;
        }
      }
      return supported(token);
    });
    expect(await get(TOKEN)).toMatchObject({ status: "unverifiable", reason: "rpc_unavailable" });
    expect(refusedAt).toBe(18);
  });

  it("no request is admitted outside a job", async () => {
    const get = await load();
    state.verdicts = [supported()];
    await get(TOKEN);
    expect(state.gate!.admit(URL_A)).toBe(false);
  });

  it("an endpoint that answered 429 or 5xx is backed off: every job is rpc_unavailable without calling the engine, then recovers", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const m = await loadQuote();
      quoteFn.mockResolvedValue(quoted);
      await m.getTradeQuote(TOKEN, AMOUNT, 100); // builds the engine and the shared gate
      state.gate!.report(URL_A, { kind: "throttled", retryAfter: "10" });

      expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
        status: "unverifiable",
        reason: "rpc_unavailable",
      });
      expect(await m.getTradeSupport(T2)).toMatchObject({ reason: "rpc_unavailable" });
      expect(quoteFn).toHaveBeenCalledTimes(1);
      expect(resolve).not.toHaveBeenCalled();

      vi.advanceTimersByTime(10_000);
      expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toBe(quoted);
      resolve.mockImplementation(async (token?: `0x${string}`) => supported(token));
      expect((await m.getTradeSupport(T2)).status).toBe("supported");

      // A 5xx backs off too (base 2 s), and the readers share one controller.
      state.gate!.report("https://b.example.org/", { kind: "server_error", retryAfter: null });
      expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
        reason: "rpc_unavailable",
      });
      vi.advanceTimersByTime(2_000);
      expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toBe(quoted);
    } finally {
      vi.useRealTimers();
    }
  });

  it("quotes, simulations and lookups draw on one shared budget", async () => {
    // Room for one simulation's reservation (21) and nothing else while it runs.
    state.limits = { ok: true, limits: { ...LIMITS, requestsPerMinute: 1, burst: 21 } };
    const m = await loadQuote();
    let release: () => void = () => {};
    simulateFn.mockImplementation(
      () =>
        new Promise<TradeSwapSimulation>((r) => {
          release = () => r({ status: "simulated", token: TOKEN } as TradeSwapSimulation);
        }),
    );
    const sim = m.getTradeSimulation(
      TOKEN,
      AMOUNT,
      100,
      "0x00000000000000000000000000000000deadbeef",
    );
    await Promise.resolve();
    expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({ reason: "busy" });
    expect(await m.getTradeSupport(T2)).toMatchObject({ reason: "busy" });
    expect(quoteFn).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    release();
    expect((await sim).status).toBe("simulated");
    // Nothing was spent, so the whole reservation came back.
    quoteFn.mockResolvedValue(quoted);
    expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toBe(quoted);
  });

  it("invalid limits disable every trade read (fail closed), with a reason", async () => {
    state.limits = { ok: false };
    const m = await loadQuote();
    for (const out of [
      await m.getTradeSupport(TOKEN),
      await m.getTradeQuote(TOKEN, AMOUNT, 100),
      await m.getTradeSimulation(TOKEN, AMOUNT, 100, "0x00000000000000000000000000000000deadbeef"),
    ]) {
      expect(out).toMatchObject({ status: "unverifiable", reason: "policy_misconfigured" });
    }
    expect(createReader).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("RPC settings are read once, with the controller", () => {
  const AMOUNT = BigInt("10000000000000000");
  const SENDER: `0x${string}` = "0x00000000000000000000000000000000deadbeef";
  const quoted = { status: "quoted", token: TOKEN } as unknown as TradeQuote;
  const simulated = { status: "simulated", token: TOKEN } as unknown as TradeSwapSimulation;

  it("reads the endpoints and the limits once, however many lookups, quotes and simulations run", async () => {
    quoteFn.mockResolvedValue(quoted);
    simulateFn.mockResolvedValue(simulated);
    resolve.mockImplementation(async (token?: `0x${string}`) => supported(token));
    const m = await loadQuote();
    for (let i = 0; i < 3; i++) {
      await m.getTradeSupport(`0x${(i + 10).toString(16).padStart(40, "0")}`);
      await m.getTradeQuote(TOKEN, AMOUNT, 100);
      await m.getTradeSimulation(TOKEN, AMOUNT, 100, SENDER);
    }
    expect(state.reads).toEqual({ config: 1, limits: 1 });
    // One controller is shared: every reader was built with the same gate.
    const gates = createReader.mock.calls.map((c) => (c[1] as { gate: unknown }).gate);
    expect(gates).toHaveLength(3);
    expect(new Set(gates).size).toBe(1);
  });

  it("a later change in the settings changes nothing: the in-flight cap stays the one the budget was built with", async () => {
    state.limits = { ok: true, limits: { ...LIMITS, supportMaxInFlight: 1 } };
    const get = await load();
    resolve.mockImplementation(async (token?: `0x${string}`) => supported(token));
    expect((await get(TOKEN)).status).toBe("supported"); // reads the settings now

    // Settings that would now be invalid, or a larger cap: neither is seen.
    state.limits = { ok: false };
    state.config = { ok: false };
    const releases: (() => void)[] = [];
    resolve.mockImplementation(
      (token?: `0x${string}`) =>
        new Promise<TradeSupport>((r) => releases.push(() => r(supported(token)))),
    );
    const T2: `0x${string}` = "0x0000000000000000000000000000000000000002";
    const T3: `0x${string}` = "0x0000000000000000000000000000000000000003";
    const a = get(T2);
    await new Promise((r) => setTimeout(r, 0));
    // Still the cap of 1 it started with, and not switched off by the later invalid read.
    expect(await get(T3)).toEqual({ status: "unverifiable", token: T3, reason: "busy" });
    releases.forEach((r) => r());
    expect((await a).status).toBe("supported");
    expect(state.reads).toEqual({ config: 1, limits: 1 });
  });

  it("the misconfiguration reason comes from the same read: invalid limits are policy_misconfigured, even if the endpoints later read as invalid", async () => {
    state.limits = { ok: false };
    const m = await loadQuote();
    expect(await m.getTradeSupport(TOKEN)).toMatchObject({ reason: "policy_misconfigured" });
    state.config = { ok: false };
    expect(await m.getTradeQuote(TOKEN, AMOUNT, 100)).toMatchObject({
      reason: "policy_misconfigured",
    });
    expect(await m.getTradeSimulation(TOKEN, AMOUNT, 100, SENDER)).toMatchObject({
      reason: "policy_misconfigured",
    });
    expect(state.reads).toEqual({ config: 1, limits: 1 });
  });

  it("invalid endpoints are insufficient_endpoints for every trade read, from one read", async () => {
    state.config = { ok: false };
    const m = await loadQuote();
    for (const out of [
      await m.getTradeSupport(TOKEN),
      await m.getTradeQuote(TOKEN, AMOUNT, 100),
      await m.getTradeSimulation(TOKEN, AMOUNT, 100, SENDER),
    ]) {
      expect(out).toMatchObject({ status: "unverifiable", reason: "insufficient_endpoints" });
    }
    expect(createReader).not.toHaveBeenCalled();
    expect(state.reads).toEqual({ config: 1, limits: 1 });
  });
});

describe("buys (Phase 4.5b PR A): fork mode only", () => {
  const SENDER: `0x${string}` = "0x00000000000000000000000000000000deadbeef";
  const HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
  afterEach(() => vi.unstubAllEnvs());

  it("outside fork mode nothing is prepared or followed, and no chain is read", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", undefined as unknown as string);
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", undefined as unknown as string);
    const m = await loadQuote();
    expect(m.getBuyMode()).toBeNull();
    expect(await m.prepareTradeBuy(TOKEN, BigInt(10) ** BigInt(16), 100, SENDER)).toBeNull();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
    expect(createTx).not.toHaveBeenCalled();
  });

  it("never in fixture mode", async () => {
    state.fixture = true;
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "31337");
    const m = await loadQuote();
    expect(m.getBuyMode()).toBeNull();
  });

  it("an invalid fork configuration (Base's chain id) prepares nothing", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "8453");
    const m = await loadQuote();
    expect(m.getBuyMode()).toBeNull();
    expect(await m.prepareTradeBuy(TOKEN, BigInt(10) ** BigInt(16), 100, SENDER)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("in fork mode: one local endpoint, the fork's chain id, a send-purpose simulation", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "31337");
    simulateFn.mockResolvedValue({
      status: "simulated",
      chainId: 8453,
      token: TOKEN,
    } as unknown as TradeSwapSimulation);
    const m = await loadQuote();
    expect(m.getBuyMode()).toEqual({ network: "fork", chainId: 31337 });
    const out = await m.prepareTradeBuy(TOKEN, BigInt(10) ** BigInt(16), 100, SENDER);
    expect(out).toMatchObject({ status: "prepared", chainId: 31337, network: "fork" });
    expect(simulateFn).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "send", sender: SENDER }),
    );
    expect(createReader).toHaveBeenCalledWith(
      ["http://127.0.0.1:8545/"],
      expect.objectContaining({ chainId: 31337, minEndpoints: 1 }),
    );
    expect(createSwap).toHaveBeenCalledWith(expect.objectContaining({ minEndpoints: 1 }));
    // the normal RPC settings are not used in fork mode
    expect(state.reads.config).toBe(0);
  });

  it("the token check needs one endpoint in fork mode only; normal mode keeps two", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "31337");
    state.verdicts = [supported()];
    await (await loadQuote()).getTradeSupport(TOKEN);
    expect(createResolver).toHaveBeenCalledTimes(1);
    expect(createResolver.mock.calls[0][0]).toMatchObject({ minEndpoints: 1 });

    vi.unstubAllEnvs();
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", undefined as unknown as string);
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", undefined as unknown as string);
    createResolver.mockClear();
    state.verdicts = [supported()];
    await (await loadQuote()).getTradeSupport(TOKEN);
    expect(createResolver).toHaveBeenCalledTimes(1);
    // undefined, so the resolver's default of two endpoints applies (resolve.test.ts)
    expect(
      (createResolver.mock.calls[0][0] as { minEndpoints?: number }).minEndpoints,
    ).toBeUndefined();
    quoteFn.mockResolvedValue({ status: "unverifiable" } as unknown as TradeQuote);
    simulateFn.mockResolvedValue({ status: "unverifiable" } as unknown as TradeSwapSimulation);
    const m = await loadQuote();
    await m.getTradeQuote(TOKEN, BigInt(10) ** BigInt(16), 100);
    await m.getTradeSimulation(TOKEN, BigInt(10) ** BigInt(16), 100, SENDER);
    expect(createEngine).toHaveBeenCalledTimes(1);
    expect(createSwap).toHaveBeenCalledTimes(1);
    for (const deps of [createEngine.mock.calls[0][0], createSwap.mock.calls[0][0]]) {
      expect((deps as { minEndpoints?: number }).minEndpoints).toBeUndefined();
    }
  });
});

describe("Base mainnet trading (owner decision 2026-12-16): off unless explicitly enabled", () => {
  const SENDER: `0x${string}` = "0x00000000000000000000000000000000deadbeef";
  const HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
  const AMOUNT = BigInt(10) ** BigInt(16);
  const noFork = () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", undefined as unknown as string);
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", undefined as unknown as string);
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    observe.mockReset();
  });

  it("is off by default: nothing is prepared or followed", async () => {
    noFork();
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", undefined as unknown as string);
    const m = await loadQuote();
    expect(m.getBuyMode()).toBeNull();
    expect(await m.prepareTradeBuy(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it.each(["1", "true", "Enabled", "on"])(
    "a value other than exactly enabled (%j) stays off",
    async (v) => {
      noFork();
      vi.stubEnv("BODYCOUNT_MAINNET_TRADING", v);
      const m = await loadQuote();
      expect(m.getBuyMode()).toBeNull();
      expect(await m.prepareTradeBuy(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    },
  );

  it("with fork mode also set, no Base trade is prepared (startup refuses this combination)", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "31337");
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    const m = await loadQuote();
    // Fork settings still drive the reads; no Base mainnet trade is ever prepared alongside them.
    expect(m.getBuyMode()).not.toMatchObject({ network: "base" });
  });

  it("never in fixture mode", async () => {
    noFork();
    state.fixture = true;
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    const m = await loadQuote();
    expect(m.getBuyMode()).toBeNull();
  });

  it("when enabled: Base 8453 for launches and fee claims, but Bodycount prepares no buy", async () => {
    noFork();
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    const m = await loadQuote();
    expect(m.getBuyMode()).toEqual({ network: "base", chainId: 8453 });
    expect(m.getSwapMode()).toBeNull();
    expect(await m.prepareTradeBuy(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("when enabled: Bodycount prepares no sell either", async () => {
    noFork();
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    const m = await loadQuote();
    expect(await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("when enabled but the RPC settings are invalid, still no buy or sell is prepared", async () => {
    noFork();
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    state.config = { ok: false };
    const m = await loadQuote();
    expect(await m.prepareTradeBuy(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("when enabled: no buy or sell transaction is followed on Base", async () => {
    noFork();
    vi.stubEnv("BODYCOUNT_MAINNET_TRADING", "enabled");
    const m = await loadQuote();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN)).toBeNull();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN, "sell")).toBeNull();
    expect(observe).not.toHaveBeenCalled();
  });
});

describe("sells (Phase 4.5b PR C): fork mode only", () => {
  const SENDER: `0x${string}` = "0x00000000000000000000000000000000deadbeef";
  const HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
  const AMOUNT = BigInt(10) ** BigInt(21);
  const fork = () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", "http://127.0.0.1:8545");
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", "31337");
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    txStateOverride.fn = null;
    observe.mockReset();
    balanceChange.mockReset();
  });

  it("outside fork mode no sell is prepared or followed", async () => {
    vi.stubEnv("BODYCOUNT_FORK_RPC_URL", undefined as unknown as string);
    vi.stubEnv("BODYCOUNT_FORK_CHAIN_ID", undefined as unknown as string);
    const m = await loadQuote();
    expect(await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER)).toBeNull();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN, "sell")).toBeNull();
    expect(simulateFn).not.toHaveBeenCalled();
  });

  it("in fork mode: a send-purpose sell simulation, labelled with the fork's chain id", async () => {
    fork();
    simulateFn.mockResolvedValue({
      status: "sell_previewed",
      chainId: 8453,
      token: TOKEN,
      transaction: null,
      approvals: [],
    } as unknown as TradeSwapSimulation);
    const m = await loadQuote();
    const out = await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER);
    expect(out).toMatchObject({ status: "sell_prepared", chainId: 31337, network: "fork" });
    expect(simulateFn).toHaveBeenCalledWith(
      expect.objectContaining({ side: "sell", purpose: "send", sender: SENDER, amountIn: AMOUNT }),
    );
  });

  it("passes a refusal or an unverifiable answer through unchanged", async () => {
    fork();
    simulateFn.mockResolvedValue({
      status: "unverifiable",
      token: TOKEN,
      reason: "simulation_failed",
    } as unknown as TradeSwapSimulation);
    const m = await loadQuote();
    expect(await m.prepareTradeSell(TOKEN, AMOUNT, 100, SENDER)).toMatchObject({
      status: "unverifiable",
      reason: "simulation_failed",
    });
  });

  it("a sell that is not confirmed reads no balances", async () => {
    fork();
    observe.mockResolvedValue({ tx: null, receipt: null, canonical: false, head: BigInt(1) });
    const m = await loadQuote();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN, "sell")).toMatchObject({
      kind: "sell",
      state: "not_found",
      ethReceived: { status: "unavailable", reason: "not_confirmed" },
    });
    expect(balanceChange).not.toHaveBeenCalled();
  });

  it("a confirmed sell whose balances cannot be read stays confirmed, with the ETH unreadable", async () => {
    fork();
    observe.mockResolvedValue({ tx: {}, receipt: {}, canonical: true, head: BigInt(9) });
    txStateOverride.fn = () => ({
      status: "observed",
      kind: "sell",
      state: "confirmed",
      ethReceived: { status: "unavailable", reason: "not_confirmed" },
    });
    balanceChange.mockRejectedValue(new Error("rpc down"));
    const m = await loadQuote();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN, "sell")).toMatchObject({
      state: "confirmed",
      ethReceived: { status: "unavailable", reason: "unreadable" },
    });
  });

  it("an approval never reads balances, even when confirmed", async () => {
    fork();
    observe.mockResolvedValue({ tx: {}, receipt: {}, canonical: true, head: BigInt(9) });
    txStateOverride.fn = () => ({ status: "observed", kind: "token_approval", state: "confirmed" });
    const m = await loadQuote();
    expect(await m.getTradeTxStatus(HASH, SENDER, TOKEN, "token_approval")).toMatchObject({
      state: "confirmed",
    });
    expect(balanceChange).not.toHaveBeenCalled();
  });
});
