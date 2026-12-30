import { encodeFunctionResult } from "viem";
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import bunker from "./__fixtures__/bunker-v4-70808004.json";
import clank from "./__fixtures__/clank-70808004.json";
import { decodeBatch, multicall3Abi } from "./abi";
import { sqrtPriceAtTick } from "./quote-math";
import { ChainReadError } from "./reader";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import { createTradeResolver } from "./resolve";
import { FAKE_REGISTRY, TOKEN, USDC, correctId, harness, lc, world } from "./__testing__/chain";
import type { Addr, Harness, World } from "./__testing__/chain";

const run = (
  w: World,
  opts?: Parameters<typeof harness>[1],
  extra: { now?: () => number; ttl?: number; minEndpoints?: number } = {},
) => {
  const h = harness(w, opts);
  const r = createTradeResolver({
    reader: h.reader,
    registryEntries: FAKE_REGISTRY,
    now: extra.now,
    registryTtlMs: extra.ttl,
    minEndpoints: extra.minEndpoints,
  });
  return { h, r, resolve: (t: Addr = TOKEN) => r.resolve(t) };
};

describe("createTradeResolver: supported", () => {
  it("a v5 ETH-pair token with every check passing is supported, with the recomputed pool id", async () => {
    const v = await run(world()).resolve();
    expect(v).toMatchObject({
      status: "supported",
      token: TOKEN,
      chainId: 8453,
      pair: "ETH",
      poolId: correctId(ZERO_ADDRESS),
      poolKey: {
        currency0: ZERO_ADDRESS,
        currency1: TOKEN,
        fee: 0,
        tickSpacing: 200,
        hooks: lc(REGISTRY.hook.address),
      },
      tax: { buyRate: 1_000_000, sellRate: 2_000_000, rateScale: 100_000_000 },
      effectiveBuy: { surchargeRate: "0", exactOutputRestricted: false },
      block: { number: 70808004 },
    });
    if (v.status === "supported") expect(v.checks).toContain("pool_id_recomputed");
  });

  it("reports an active launch surcharge and the exact-output restriction", async () => {
    const v = await run(
      world({ surcharge: BigInt(5) * BigInt(10) ** BigInt(23), exactOutputRestricted: true }),
    ).resolve();
    expect(v).toMatchObject({
      status: "supported",
      effectiveBuy: { surchargeRate: "500000000000000000000000", exactOutputRestricted: true },
    });
  });

  it("lower-cases the token, so a checksummed or upper-case input gives the same verdict", async () => {
    const v = await run(world()).resolve("0xD08ff437A674571D7661a0D8aE9E324a6725cccC" as Addr);
    expect(v).toMatchObject({ status: "supported", token: TOKEN });
  });

  it("makes exactly two batched reads (wiring + token, then pool) and checks code once", async () => {
    const { h, resolve } = run(world());
    await resolve();
    expect(h.calls).toHaveLength(2);
    expect(h.codeReads).toBe(FAKE_REGISTRY.length);
  });
});

describe("createTradeResolver: replaying REAL Base data (block 70,808,004)", () => {
  const replay = (fixture: { calls: { data: string; result: string }[] }): Harness => {
    const byData = new Map(fixture.calls.map((c) => [c.data, c.result]));
    const h = harness(world(), {
      rawCall: (to, data) => {
        const hit = byData.get(data);
        // The request must be byte-identical to the one that produced the recorded answer.
        if (hit === undefined) throw new ChainReadError("unavailable");
        expect(lc(to)).toBe(lc(REGISTRY.multicall3.address));
        return hit as Hex;
      },
    });
    h.snapshots = 0;
    return h;
  };

  it("CLANK (v5, ETH pair) is supported, and every request we build equals the recorded one", async () => {
    const h = replay(clank);
    const resolver = createTradeResolver({ reader: h.reader, registryEntries: [] });
    const v = await resolver.resolve(clank.token as Addr);
    expect(v).toMatchObject({
      status: "supported",
      poolId: clank.verdict.poolId,
      tax: { buyRate: 1_000_000, sellRate: 1_000_000 },
    });
    expect(h.calls.map((c) => c.data)).toEqual(clank.calls.map((c) => c.data));
  });

  it("a clanker_v4 token is unsupported: not a launch token of the v5 factory", async () => {
    const h = replay(bunker);
    const v = await createTradeResolver({ reader: h.reader, registryEntries: [] }).resolve(
      bunker.token as Addr,
    );
    expect(v).toMatchObject({ status: "unsupported", reason: "not_registry_launch_token" });
  });

  it("the recorded answers decode to what the registry expects", () => {
    const phase1 = decodeBatch(clank.calls[0].result as Hex);
    expect(phase1).toHaveLength(13);
    expect(phase1.every((r) => r.success)).toBe(true);
  });
});

describe("createTradeResolver: unsupported (the chain answered, and the answer is no)", () => {
  it("not a launch token of the registry factory", async () => {
    expect(await run(world({ isLaunch: false })).resolve()).toMatchObject({
      status: "unsupported",
      reason: "not_registry_launch_token",
    });
  });
  it("pool paired with something other than ETH (and a pool id that still proves out)", async () => {
    expect(await run(world({ quote: USDC })).resolve()).toMatchObject({
      status: "unsupported",
      reason: "not_eth_pair",
    });
  });
  it("not 18 decimals", async () => {
    expect(await run(world({ decimals: 6 })).resolve()).toMatchObject({
      status: "unsupported",
      reason: "unsupported_decimals",
    });
  });
  it("pool not initialised / no liquidity", async () => {
    expect(await run(world({ sqrtPrice: BigInt(0) })).resolve()).toMatchObject({
      status: "unsupported",
      reason: "pool_not_initialized",
    });
    expect(await run(world({ liquidity: BigInt(0) })).resolve()).toMatchObject({
      status: "unsupported",
      reason: "no_liquidity",
    });
  });
  it("an untraded pool counts only when its price is exactly on the edge of a range below it", async () => {
    const L = BigInt(5_000);
    const edge = { liquidity: BigInt(0), tickLiquidity: [L, -L] as const };
    // Off the edge: the price is not the tick's own price.
    expect(
      await run(world({ ...edge, sqrtPrice: BigInt(2) ** BigInt(96) + BigInt(1) })).resolve(),
    ).toMatchObject({ status: "unsupported", reason: "no_liquidity" });
    // A tick that is not on the pool's spacing (200).
    expect(
      await run(world({ ...edge, tick: 100, sqrtPrice: sqrtPriceAtTick(100) })).resolve(),
    ).toMatchObject({ status: "unsupported", reason: "no_liquidity" });
    // Crossing down would remove liquidity, or the edge has none.
    for (const tickLiquidity of [
      [L, L],
      [BigInt(0), BigInt(0)],
      [L, -(L + BigInt(1))],
    ] as const) {
      expect(await run(world({ liquidity: BigInt(0), tickLiquidity })).resolve()).toMatchObject({
        status: "unsupported",
        reason: "no_liquidity",
      });
    }
    // The edge read failing is not data.
    expect(
      await run(world({ ...edge, failCalls: new Set(["getTickLiquidity"]) })).resolve(),
    ).toMatchObject({ status: "unverifiable" });
    // On the edge, with liquidity below: supported.
    expect(await run(world(edge)).resolve()).toMatchObject({ status: "supported" });
  });
  it("carries the block it was decided at", async () => {
    const v = await run(world({ isLaunch: false })).resolve();
    expect(v).toMatchObject({ block: { number: 70808004, hash: `0x${"ab".repeat(32)}` } });
  });
  it("an address with no code is unsupported, not supported and not an error", async () => {
    const w = world({ isLaunch: false, decimals: "fail" });
    expect(await run(w).resolve("0x0000000000000000000000000000000000000001")).toMatchObject({
      status: "unsupported",
    });
  });
});

describe("createTradeResolver: dividend trackers are never treated as tradeable", () => {
  const TRACKER = lc("0xBf680dc4522dD9776BE1Ffa7C17a2125Ec1f918e");

  it("a token with the zero address everywhere and dividends off is supported, and says it checked", async () => {
    const v = await run(world()).resolve();
    expect(v.status).toBe("supported");
    if (v.status === "supported") expect(v.checks).toContain("no_dividend_tracker");
  });

  it.each([
    ["the token's own tracker is set (what its transfers call)", { tokenDividend: TRACKER }],
    ["the hook's pool record names a tracker", { hookDividend: TRACKER }],
    ["both name a tracker", { tokenDividend: TRACKER, hookDividend: TRACKER }],
    [
      "dividends are enabled but no tracker is set yet (transfers would revert)",
      { dividendsEnabled: true },
    ],
    [
      "enabled, with a tracker on both sides",
      { dividendsEnabled: true, tokenDividend: TRACKER, hookDividend: TRACKER },
    ],
    [
      "a tracker that differs between token and hook",
      { tokenDividend: TRACKER, hookDividend: USDC },
    ],
  ] as [string, Partial<World>][])(
    "is unsupported (dividend_tracker) when %s",
    async (_n, over) => {
      const v = await run(world(over)).resolve();
      expect(v).toMatchObject({ status: "unsupported", reason: "dividend_tracker" });
      expect(v).not.toHaveProperty("poolKey");
      expect(v).not.toHaveProperty("checks");
    },
  );

  it("the verdict never contains the tracker address, so nothing downstream can pick it up as a target", async () => {
    const v = await run(world({ tokenDividend: TRACKER })).resolve();
    expect(JSON.stringify(v).toLowerCase()).not.toContain(TRACKER.slice(2));
  });

  it("an unreadable dividend getter on a launch token is unverifiable, never a pass", async () => {
    for (const fn of ["dividend", "dividendsEnabled"]) {
      expect(await run(world({ failCalls: new Set([fn]) })).resolve()).toMatchObject({
        status: "unverifiable",
        reason: "inconsistent_onchain_data",
      });
    }
  });

  it("a token that is not a launch token is decided before its dividend getters matter", async () => {
    const w = world({ isLaunch: false, failCalls: new Set(["dividend", "dividendsEnabled"]) });
    expect(await run(w).resolve()).toMatchObject({
      status: "unsupported",
      reason: "not_registry_launch_token",
    });
  });

  it("the other unsupported reasons are still reported first (not ETH pair, decimals)", async () => {
    expect(await run(world({ quote: USDC, tokenDividend: TRACKER })).resolve()).toMatchObject({
      reason: "not_eth_pair",
    });
    expect(await run(world({ decimals: 6, tokenDividend: TRACKER })).resolve()).toMatchObject({
      reason: "unsupported_decimals",
    });
  });
});

describe("createTradeResolver: unverifiable (contradictions are never papered over)", () => {
  const reason = async (w: World, opts?: Parameters<typeof harness>[1]) =>
    (await run(w, opts).resolve()) as { status: string; reason: string };

  it("the factory's pool id does not match the independently recomputed one", async () => {
    const r = await reason(world({ rightsPoolId: `0x${"cd".repeat(32)}` }));
    expect(r).toMatchObject({ status: "unverifiable", reason: "inconsistent_onchain_data" });
  });
  it("a zero pool id", async () => {
    expect(await reason(world({ rightsPoolId: `0x${"00".repeat(32)}` }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it("the hook has no (or another token's) record of the pool", async () => {
    expect(await reason(world({ cfgInitialized: false }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
    expect(await reason(world({ cfgToken: USDC }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it("the hook's tokenIsCurrency0 contradicts the address order", async () => {
    expect(await reason(world({ cfgTokenIsCurrency0: true }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it("tax rates beyond 100%", async () => {
    expect(await reason(world({ buyTax: 100_000_001 }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it("an ERC-20 that will not report decimals", async () => {
    expect(await reason(world({ decimals: "fail" }))).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it.each([
    ["factory.hook() is another address", { factoryHook: USDC }],
    ["factory.poolManager() is another address", { factoryPoolManager: USDC }],
    ["tick spacing is not 200", { tickSpacing: 60 }],
    ["hook.factory() is another address", { hookFactory: USDC }],
    ["hook.poolManager() is another address", { hookPoolManager: USDC }],
    ["hook.feeEscrow() is another address", { feeEscrow: USDC }],
    ["the hook is not wired", { wired: false }],
    ["the rate scale differs", { rateScale: BigInt(10) ** BigInt(18) }],
  ] as [string, Partial<World>][])("registry mismatch: %s", async (_n, over) => {
    expect(await reason(world(over))).toMatchObject({
      status: "unverifiable",
      reason: "registry_mismatch",
    });
  });
  it("a failing wiring read is not treated as a pass", async () => {
    expect(await reason(world({ failCalls: new Set(["wired"]) }))).toMatchObject({
      status: "unverifiable",
    });
    expect(await reason(world({ failCalls: new Set(["isLaunchToken"]) }))).toMatchObject({
      status: "unverifiable",
    });
  });
  it("garbage or short multicall answers", async () => {
    expect(await reason(world(), { rawCall: () => "0x" })).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
    expect(await reason(world(), { rawCall: () => "0xdeadbeef" })).toMatchObject({
      status: "unverifiable",
    });
    const short = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: [],
    });
    expect(await reason(world(), { rawCall: () => short })).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
  });
  it("fewer than two endpoints agreeing", async () => {
    expect(await reason(world(), { endpointCount: 1 })).toMatchObject({
      status: "unverifiable",
      reason: "insufficient_endpoints",
    });
  });
  it("normal mode (minEndpoints unset or undefined) still requires two endpoints", async () => {
    for (const minEndpoints of [undefined, 2]) {
      expect(await run(world(), { endpointCount: 1 }, { minEndpoints }).resolve()).toMatchObject({
        status: "unverifiable",
        reason: "insufficient_endpoints",
      });
      expect((await run(world(), { endpointCount: 2 }, { minEndpoints }).resolve()).status).toBe(
        "supported",
      );
    }
  });
  it("fork mode (minEndpoints 1) accepts its one endpoint", async () => {
    expect((await run(world(), { endpointCount: 1 }, { minEndpoints: 1 }).resolve()).status).toBe(
      "supported",
    );
  });
  it("minEndpoints below 1 is treated as 1: no endpoint is never enough", async () => {
    for (const minEndpoints of [0, -1]) {
      expect(await run(world(), { endpointCount: 0 }, { minEndpoints }).resolve()).toMatchObject({
        status: "unverifiable",
        reason: "insufficient_endpoints",
      });
    }
  });
  it.each([
    ["unavailable", "rpc_unavailable"],
    ["malformed", "rpc_unavailable"],
    ["disagreement", "rpc_disagreement"],
    ["chain_mismatch", "chain_mismatch"],
    ["reorged", "block_reorged"],
  ] as const)("reader error %s maps to %s", async (kind, expected) => {
    const resolver = createTradeResolver({
      reader: {
        snapshot: async () => {
          throw new ChainReadError(kind);
        },
      },
      registryEntries: FAKE_REGISTRY,
    });
    expect(await resolver.resolve(TOKEN)).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: expected,
    });
  });
  it("an unexpected exception is a failed verification, never a verdict about the token", async () => {
    const resolver = createTradeResolver({
      reader: {
        snapshot: async () => {
          throw new Error("boom");
        },
      },
      registryEntries: FAKE_REGISTRY,
    });
    expect(await resolver.resolve(TOKEN)).toMatchObject({ status: "unverifiable" });
  });
});

describe("createTradeResolver: registry code check", () => {
  it("a registry contract whose code is not the pinned code makes everything unverifiable", async () => {
    expect(await run(world(), { code: "0x6080604053" }).resolve()).toMatchObject({
      status: "unverifiable",
      reason: "registry_mismatch",
    });
    // Same hash is not enough: the length must match too.
    expect(await run(world(), { code: "0x" }).resolve()).toMatchObject({
      status: "unverifiable",
      reason: "registry_mismatch",
    });
  });
  it("a passing check is reused until its TTL, a failing one is never cached", async () => {
    let t = 0;
    const good = run(world(), undefined, { now: () => t, ttl: 1000 });
    await good.resolve();
    await good.resolve();
    expect(good.h.codeReads).toBe(1);
    t = 1001;
    await good.resolve();
    expect(good.h.codeReads).toBe(2);

    const bad = run(world(), { code: "0x00" }, { now: () => t, ttl: 1000 });
    await bad.resolve();
    await bad.resolve();
    expect(bad.h.codeReads).toBe(2);
  });
  it("the pinned registry has the expected shape: nine distinct, checksummed-length addresses", async () => {
    const { REGISTRY_ENTRIES } = await import("./registry");
    expect(REGISTRY_ENTRIES).toHaveLength(9);
    expect(new Set(REGISTRY_ENTRIES.map((c) => c.address.toLowerCase())).size).toBe(9);
    for (const c of REGISTRY_ENTRIES) {
      expect(c.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(c.codeHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(c.codeBytes).toBeGreaterThan(0);
    }
  });
});

describe("createTradeResolver: the pinned block is re-checked after the last read", () => {
  it("a supported verdict is returned only after the canonical check, which comes last", async () => {
    const { h, resolve } = run(world());
    expect((await resolve()).status).toBe("supported");
    expect(h.confirms).toBe(1);
    expect(h.order.at(-1)).toBe("confirm");
    expect(h.order.filter((o) => o === "confirm")).toHaveLength(1);
  });

  it("an unsupported verdict (cached by the caller too) is checked the same way", async () => {
    const { h, resolve } = run(world({ isLaunch: false }));
    expect((await resolve()).status).toBe("unsupported");
    expect(h.order.at(-1)).toBe("confirm");
  });

  it("a reorg found by the check is block_reorged, never the verdict", async () => {
    for (const w of [world(), world({ isLaunch: false })]) {
      expect(await run(w, { confirmError: "reorged" }).resolve()).toEqual({
        status: "unverifiable",
        token: TOKEN,
        reason: "block_reorged",
      });
    }
  });

  it("a failed re-read is rpc_unavailable, never the verdict", async () => {
    for (const kind of ["unavailable", "malformed"] as const) {
      expect(await run(world(), { confirmError: kind }).resolve()).toEqual({
        status: "unverifiable",
        token: TOKEN,
        reason: "rpc_unavailable",
      });
    }
  });

  it("an unverifiable verdict needs no check (nothing about the chain is returned)", async () => {
    const { h, resolve } = run(world({ rightsPoolId: `0x${"0".repeat(64)}` }), {
      confirmError: "reorged",
    });
    expect(await resolve()).toMatchObject({
      status: "unverifiable",
      reason: "inconsistent_onchain_data",
    });
    expect(h.confirms).toBe(0);
  });

  it("resolveOnSnapshot leaves the check to its caller (the quote engine checks after its own reads)", async () => {
    const h = harness(world());
    const r = createTradeResolver({ reader: h.reader, registryEntries: FAKE_REGISTRY });
    const snap = await h.reader.snapshot();
    expect((await r.resolveOnSnapshot(TOKEN, snap)).verdict.status).toBe("supported");
    expect(h.confirms).toBe(0);
  });
});
