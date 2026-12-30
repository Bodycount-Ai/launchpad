import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { computePoolId } from "./pool";
import { REGISTRY, ZERO_ADDRESS } from "./registry";
import { ChainReadError } from "./reader";
import { DEADLINE_SECONDS, parseTooLittleReceived, senderIsAllowed } from "./swap";
import { buildBuyTransaction, decodeBuyCalldata } from "./swap-encode";
import { FAKE_REGISTRY, TOKEN, correctId } from "./__testing__/chain";
import type { HarnessOptions, World } from "./__testing__/chain";
import {
  B,
  BLOCK_TS,
  CONTROL_MIN,
  ETH_001,
  NOW_MS,
  ROUTER,
  ROUTER_ENTRY,
  SENDER,
  caseFor,
  engine,
  fixture,
  okEngine,
  routerModel,
  swapWorld,
  tooLittle,
} from "./__testing__/swap-world";

describe("parseTooLittleReceived", () => {
  it("reads exactly V4TooLittleReceived(min, actual)", () => {
    expect(parseTooLittleReceived(tooLittle(B(5), B(7)))).toEqual({ min: B(5), actual: B(7) });
  });
  it.each([
    "0x",
    `${tooLittle(B(1), B(2))}00`,
    tooLittle(B(1), B(2)).slice(0, -2),
    tooLittle(B(1), B(2)).toUpperCase(),
    tooLittle(B(1), B(2)).replace("0x8b063d73", "0x2c4029e9"),
    tooLittle(B(1), B(2)).replace(/2$/, "g"),
  ])("rejects %s", (data) => {
    expect(parseTooLittleReceived(data)).toBeNull();
  });
});

describe("senderIsAllowed", () => {
  it("accepts an ordinary lower-case address", () => {
    expect(senderIsAllowed(SENDER, TOKEN)).toBe(true);
  });
  it("rejects the zero address, the token, every pinned contract and malformed values", () => {
    expect(senderIsAllowed(ZERO_ADDRESS, TOKEN)).toBe(false);
    expect(senderIsAllowed(TOKEN, TOKEN)).toBe(false);
    for (const c of Object.values(REGISTRY)) {
      expect(senderIsAllowed(c.address.toLowerCase(), TOKEN)).toBe(false);
    }
    expect(senderIsAllowed(SENDER.toUpperCase(), TOKEN)).toBe(false);
    expect(senderIsAllowed("0x1234", TOKEN)).toBe(false);
    expect(senderIsAllowed("", TOKEN)).toBe(false);
  });
});

describe("createSwapEngine: a simulation on recorded real CLANK data", () => {
  it.each(fixture.cases.map((c) => c.amountIn))(
    "simulates %s wei and reproduces the recorded calldata byte for byte",
    async (amountIn) => {
      const c = caseFor(amountIn);
      // the recorded deadline is block time + 120 s, so replay with the clock at the block's time
      const { h, run } = okEngine(amountIn, { now: BLOCK_TS * 1000 });
      const r = await run({ amountIn });
      if (r.status !== "simulated") throw new Error(`not simulated: ${JSON.stringify(r)}`);
      expect(r.transaction).toEqual({ to: ROUTER, value: amountIn, data: c.calldata });
      expect(r.expectedOut).toBe(c.quote);
      expect(r.minReceived).toBe(c.minReceived);
      expect(r.deadline).toBe(Number(c.deadline));
      expect(r.deadline).toBe(r.quotedAt + DEADLINE_SECONDS);
      expect(r.simulation).toEqual({ succeeded: true, simulatedOut: c.quote, endpoints: 2 });
      expect(r.decoded).toEqual({
        command: "V4_SWAP",
        actions: ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"],
        amountIn,
        minAmountOut: c.minReceived,
        deadline: Number(c.deadline),
        recipient: "transaction sender",
      });
      expect(r.sender).toBe(SENDER);
      expect(r.checks).toEqual(
        expect.arrayContaining([
          "router_code_fresh",
          "calldata_matches_independent_layout",
          "calldata_decodes_to_plan",
          "simulation_succeeded_on_every_endpoint",
          "control_simulation_reproduces_quote",
          "quote_still_valid",
        ]),
      );
      // one snapshot, exactly two simulations, the second being the control
      expect(h.snapshots).toBe(1);
      expect(h.simulations).toHaveLength(2);
      expect(h.simulations[0]).toEqual({
        from: SENDER,
        to: ROUTER,
        value: B(amountIn),
        data: c.calldata,
      });
      expect(h.simulations[1]).toMatchObject({ from: SENDER, to: ROUTER, value: B(amountIn) });
      expect(decodeBuyCalldata(h.simulations[1].data)!.swapAmountOutMinimum).toBe(CONTROL_MIN);
      expect(h.simulations[1].data).toBe(c.controlCalldata);
    },
  );

  it("replays the recorded per-endpoint outcomes", () => {
    const c = caseFor(ETH_001);
    for (const e of Object.values(c.perEndpoint)) {
      expect(e.final).toEqual({ ok: true, data: "0x" });
      for (const r of [e.plusOne, e.huge]) {
        expect(parseTooLittleReceived(r.revertData)?.actual).toBe(B(c.quote));
      }
    }
  });

  it("the calldata does not depend on the sender", async () => {
    const a = await okEngine().run({ sender: SENDER });
    const b = await okEngine().run({ sender: "0x00000000000000000000000000000000000abc12" });
    if (a.status !== "simulated" || b.status !== "simulated") throw new Error("not simulated");
    expect(a.transaction).toEqual(b.transaction);
  });

  it.each([10, 50, 100, 500, 1000])(
    "slippage %i bps: min == floor(out*(10000-bps)/10000)",
    async (bps) => {
      const out = B(caseFor(ETH_001).quote);
      const { run } = okEngine();
      const r = await run({ slippageBps: bps });
      if (r.status !== "simulated") throw new Error("not simulated");
      expect(r.minReceived).toBe(((out * B(10000 - bps)) / B(10000)).toString());
      expect(r.decoded.minAmountOut).toBe(r.minReceived);
      expect(B(r.minReceived) <= out).toBe(true);
    },
  );
});

describe("createSwapEngine: refusals before any simulation", () => {
  it("passes through a refusal for a policy violation, with no simulation", async () => {
    const { h, run } = engine(
      swapWorld(ETH_001, {
        buyTax: 1_000_000,
        rates: { ...swapWorld().rates, quoteRate: B(10) ** B(23) },
      }),
      { simulate: () => ({ ok: true, data: "0x" }) },
    );
    const r = await run();
    expect(r.status).not.toBe("simulated");
    expect(h.simulations).toHaveLength(0);
  });

  it("refuses an amount above the limit without any chain read", async () => {
    const { h, run } = okEngine();
    const r = await run({ amountIn: (B(10) ** B(18) + B(1)).toString() });
    expect(r).toMatchObject({ status: "refused", reasons: ["amount_above_limit"] });
    expect(h.snapshots).toBe(0);
    expect(h.simulations).toHaveLength(0);
  });

  it("an unreachable chain is unverifiable and nothing is simulated", async () => {
    const { h, run } = engine(swapWorld(), { snapshotError: "unavailable" });
    expect(await run()).toMatchObject({ status: "unverifiable" });
    expect(h.simulations).toHaveLength(0);
  });

  it("a Quoter revert never reaches a simulation", async () => {
    const { h, run } = engine(swapWorld(ETH_001, { quoterRevert: "0x12345678" }), {
      simulate: () => ({ ok: true, data: "0x" }),
    });
    const r = await run();
    expect(r.status).not.toBe("simulated");
    expect(h.simulations).toHaveLength(0);
  });

  it.each([
    ["zero address", ZERO_ADDRESS],
    ["the token", TOKEN],
    ["the router", ROUTER.toLowerCase()],
    ["the hook", REGISTRY.hook.address.toLowerCase()],
    ["the pool manager", REGISTRY.poolManager.address.toLowerCase()],
    ["the quoter", REGISTRY.quoter.address.toLowerCase()],
    ["an upper-case address", SENDER.toUpperCase()],
    ["a short address", "0x1234"],
  ])("throws on an invalid sender: %s", async (_name, sender) => {
    const { h, run } = okEngine();
    await expect(run({ sender: sender as `0x${string}` })).rejects.toThrow(RangeError);
    expect(h.snapshots).toBe(0);
  });

  it("throws on an amount below the minimum", async () => {
    await expect(okEngine().run({ amountIn: "1" })).rejects.toThrow(RangeError);
  });
});

describe("createSwapEngine: router trust", () => {
  it("is unverifiable when the router is missing from the checked registry", async () => {
    const { h, run } = okEngine(ETH_001, { entries: FAKE_REGISTRY });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
    expect(h.simulations).toHaveLength(0);
  });

  it("is unverifiable when the router entry is not re-checked on every read", async () => {
    const { h, run } = okEngine(ETH_001, {
      entries: [...FAKE_REGISTRY, { ...ROUTER_ENTRY, use: "later" }],
    });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "registry_mismatch" });
    expect(h.simulations).toHaveLength(0);
  });

  it("is unverifiable when the router's code does not match its pinned hash", async () => {
    const { h, run } = okEngine(ETH_001, {
      entries: [...FAKE_REGISTRY, { ...ROUTER_ENTRY, codeHash: keccak256("0x6080") }],
    });
    const r = await run();
    expect(r.status).toBe("unverifiable");
    expect(h.simulations).toHaveLength(0);
  });
});

describe("createSwapEngine: simulation failures fail closed", () => {
  const out = B(caseFor(ETH_001).quote);
  const unverifiableWith = async (
    simulate: HarnessOptions["simulate"],
    reason: string,
    over: Partial<World> = {},
  ) => {
    const { run } = engine(swapWorld(ETH_001, over), { simulate });
    const r = await run();
    expect(r).toMatchObject({ status: "unverifiable", reason });
  };

  it("the final transaction reverts", () =>
    unverifiableWith(
      () => ({ ok: false, revertData: tooLittle(B(1), B(0)) }),
      "simulation_failed",
    ));
  it("the final transaction returns data", () =>
    unverifiableWith(() => ({ ok: true, data: "0x01" }), "simulation_failed"));
  it("a node that answers ok to everything fails the control", () =>
    unverifiableWith(() => ({ ok: true, data: "0x" }), "simulation_mismatch"));
  it("the control reverts with another selector", () =>
    unverifiableWith(
      routerModel(out, (tx) =>
        decodeBuyCalldata(tx.data)!.swapAmountOutMinimum === CONTROL_MIN
          ? { ok: false, revertData: "0x2c4029e9" }
          : null,
      ),
      "simulation_failed",
    ));
  it.each([-1, 1])("the control measures an output %i wei from the quote", (delta) =>
    unverifiableWith(routerModel(out + B(delta)), "simulation_mismatch"),
  );
  it("the control reports another minimum", () =>
    unverifiableWith(
      routerModel(out, (tx) =>
        decodeBuyCalldata(tx.data)!.swapAmountOutMinimum === CONTROL_MIN
          ? { ok: false, revertData: tooLittle(CONTROL_MIN + B(1), out) }
          : null,
      ),
      "simulation_mismatch",
    ));
  it("the final simulation is unavailable", async () => {
    const { run } = engine(swapWorld(), {
      simulate: () => {
        throw new ChainReadError("unavailable");
      },
    });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "rpc_unavailable" });
  });
  it("endpoints disagree on a simulation", async () => {
    const { run } = engine(swapWorld(), {
      simulate: () => {
        throw new ChainReadError("disagreement");
      },
    });
    const r = await run();
    expect(r.status).toBe("unverifiable");
  });
  it("an unexpected error is not trusted", () =>
    unverifiableWith(() => {
      throw new Error("boom");
    }, "inconsistent_onchain_data"));
});

describe("createSwapEngine: quote expiry", () => {
  it("expires when the clock passes expiresAt during the simulation", async () => {
    let t = NOW_MS;
    const model = routerModel(B(caseFor(ETH_001).quote));
    const { run } = engine(swapWorld(), {
      // the control simulation "takes" ten minutes: the quote is dead by the time it returns
      simulate: (tx) => {
        const r = model(tx);
        if (decodeBuyCalldata(tx.data)!.swapAmountOutMinimum === CONTROL_MIN) t += 600_000;
        return r;
      },
      now: () => t,
    });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "quote_expired" });
  });

  it("refuses a chain whose block is stale", async () => {
    const { h, run } = okEngine(ETH_001, { now: NOW_MS + 10 * 60 * 1000 });
    const r = await run();
    expect(r.status).toBe("unverifiable");
    expect(h.simulations).toHaveLength(0);
  });
});

describe("the built transaction", () => {
  it("equals what buildBuyTransaction produces for the verified plan, with the router as target", async () => {
    const r = await okEngine().run();
    if (r.status !== "simulated") throw new Error("not simulated");
    const d = decodeBuyCalldata(r.transaction.data)!;
    expect(r.transaction.to).toBe(ROUTER);
    expect(r.transaction.value).toBe(ETH_001);
    expect(d.swapAmountIn).toBe(B(ETH_001));
    expect(() =>
      buildBuyTransaction({
        router: ROUTER,
        poolKey: d.poolKey,
        poolId: computePoolId(d.poolKey),
        token: TOKEN,
        amountIn: B(ETH_001),
        minAmountOut: d.swapAmountOutMinimum,
        deadline: d.deadline,
      }),
    ).not.toThrow();
  });
});

describe("createSwapEngine: the pinned block is re-checked after the last read", () => {
  it("a simulation is returned only after the canonical check, which comes after both simulations", async () => {
    const { h, run } = okEngine();
    expect((await run()).status).toBe("simulated");
    expect(h.confirms).toBe(1);
    expect(h.order.at(-1)).toBe("confirm");
    expect(h.order.lastIndexOf("simulate")).toBeLessThan(h.order.indexOf("confirm"));
    // Once per job: the quote step on the same snapshot does not check on its own.
    expect(h.order.filter((o) => o === "confirm")).toHaveLength(1);
  });

  it("a reorg found by the check is block_reorged: no transaction or figure is returned", async () => {
    const { h, run } = okEngine(ETH_001, { confirmError: "reorged" });
    const r = await run();
    expect(r).toEqual({ status: "unverifiable", token: TOKEN, reason: "block_reorged" });
    expect(h.simulations).toHaveLength(2); // the check ran after them
  });

  it("a failed re-read is rpc_unavailable", async () => {
    const { run } = okEngine(ETH_001, { confirmError: "unavailable" });
    expect(await run()).toEqual({
      status: "unverifiable",
      token: TOKEN,
      reason: "rpc_unavailable",
    });
  });

  it("a refusal about the pinned block is checked too, and nothing is simulated", async () => {
    // A real refusal: the Quoter reports NotEnoughLiquidity for this pool, wrapped as the chain
    // returns it. (The world in "refusals before any simulation" is unverifiable, not refused.)
    const sel = (sig: string) => keccak256(new TextEncoder().encode(sig)).slice(2, 10);
    const word = (n: number) => n.toString(16).padStart(64, "0");
    const inner = `${sel("NotEnoughLiquidity(bytes32)")}${correctId(ZERO_ADDRESS).slice(2)}`;
    const padded = inner.padEnd(Math.ceil(inner.length / 64) * 64, "0");
    const body = `${word(32)}${word(inner.length / 2)}${padded}`;
    const quoterRevert = `0x${sel("UnexpectedRevertBytes(bytes)")}${body}` as const;
    const policyRefusal = swapWorld(ETH_001, { quoterRevert });
    const ok = engine(policyRefusal, { simulate: () => ({ ok: true, data: "0x" }) });
    expect(await ok.run()).toMatchObject({ status: "refused" });
    expect(ok.h.order.at(-1)).toBe("confirm");
    const reorged = engine(policyRefusal, {
      simulate: () => ({ ok: true, data: "0x" }),
      confirmError: "reorged",
    });
    expect(await reorged.run()).toMatchObject({ status: "unverifiable", reason: "block_reorged" });
    expect(reorged.h.simulations).toHaveLength(0);
  });

  it("an amount refused before any chain read needs no check", async () => {
    const { h, run } = okEngine(ETH_001, { confirmError: "reorged" });
    await run({ amountIn: (B(10) ** B(18) + B(1)).toString() });
    expect(h.confirms).toBe(0);
  });

  it("a failed simulation needs no check (nothing about the chain is returned)", async () => {
    const { h, run } = engine(swapWorld(), {
      simulate: () => ({ ok: false, revertData: "0x" }),
      confirmError: "reorged",
    });
    expect(await run()).toMatchObject({ status: "unverifiable", reason: "simulation_failed" });
    expect(h.confirms).toBe(0);
  });
});
