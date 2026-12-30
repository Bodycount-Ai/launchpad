import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/swaps-70869286.json";
import { buildPoolKey, computePoolId } from "./pool";
import { REGISTRY } from "./registry";
import {
  BUY_ACTIONS,
  BUY_CALLDATA_BYTES,
  EXECUTE_SELECTOR,
  V4_SWAP_COMMAND,
  buildBuyTransaction,
  decodeBuyCalldata,
  goldenBuyCalldata,
  isVerifiedSimulation,
  sealSimulation,
  verifyBuyTransaction,
} from "./swap-encode";
import type { BuyPlan } from "./swap-encode";

const TOKEN = fixture.token.toLowerCase() as `0x${string}`;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
const HOOK = REGISTRY.hook.address.toLowerCase() as `0x${string}`;
const ROUTER = REGISTRY.universalRouter.address;
const POOL = buildPoolKey({
  tokenA: "0x0000000000000000000000000000000000000000",
  tokenB: TOKEN,
  hooks: HOOK,
});

const plan = (over: Partial<BuyPlan> = {}): BuyPlan => ({
  router: ROUTER,
  poolKey: POOL,
  poolId: computePoolId(POOL),
  token: TOKEN,
  amountIn: BigInt("100000000000000000"),
  minAmountOut: BigInt("254649252440049691096486"),
  deadline: BigInt(1_800_000_120),
  ...over,
});

describe("the layout constants", () => {
  it("the selector is execute(bytes,bytes[],uint256), not the 2-argument overload or executeSigned", () => {
    const sel = (sig: string) => keccak256(new TextEncoder().encode(sig)).slice(0, 10);
    expect(sel("execute(bytes,bytes[],uint256)")).toBe(EXECUTE_SELECTOR);
    expect(sel("execute(bytes,bytes[])")).not.toBe(EXECUTE_SELECTOR);
  });
  it("the actions are SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL and the command is V4_SWAP without the allow-revert flag", () => {
    expect(BUY_ACTIONS).toBe("0x060c0f");
    expect(V4_SWAP_COMMAND).toBe("0x10");
    expect(Number.parseInt(V4_SWAP_COMMAND.slice(2), 16) & 0x80).toBe(0);
  });
});

describe("the two independent encoders", () => {
  it("agree byte for byte on a grid of plans", () => {
    const amounts = [
      BigInt(1_000_000_000_000),
      BigInt("100000000000000000"),
      BigInt(10) ** BigInt(18),
      BigInt(10) ** BigInt(19),
    ];
    const mins = [
      BigInt(1),
      BigInt("254649252440049691096486"),
      (BigInt(1) << BigInt(128)) - BigInt(1),
    ];
    const deadlines = [BigInt(1), BigInt(1_800_000_120), BigInt(1) << BigInt(64)];
    for (const amountIn of amounts)
      for (const minAmountOut of mins)
        for (const deadline of deadlines) {
          const p = plan({ amountIn, minAmountOut, deadline });
          const built = buildBuyTransaction(p);
          expect(built.data).toBe(goldenBuyCalldata(p));
          expect(built.data.length).toBe(2 + BUY_CALLDATA_BYTES * 2);
          expect(verifyBuyTransaction(built, p)).toEqual([]);
        }
  });

  it("agree on random plans (fixed seed)", () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const big = (bits: number) => {
      let v = BigInt(0);
      for (let i = 0; i < Math.ceil(bits / 30); i++) v = (v << BigInt(30)) | BigInt(rnd());
      return (v % ((BigInt(1) << BigInt(bits)) - BigInt(1))) + BigInt(1);
    };
    for (let i = 0; i < 200; i++) {
      const p = plan({ amountIn: big(100), minAmountOut: big(120), deadline: big(60) });
      expect(buildBuyTransaction(p).data).toBe(goldenBuyCalldata(p));
    }
  });

  it("reproduce the calldata that a real simulation accepted on Base (recorded, two endpoints)", () => {
    for (const c of fixture.cases) {
      const p = plan({
        amountIn: BigInt(c.amountIn),
        minAmountOut: BigInt(c.minReceived),
        deadline: BigInt(c.deadline),
      });
      expect(buildBuyTransaction(p).data).toBe(c.calldata);
      expect(goldenBuyCalldata(p)).toBe(c.calldata);
      const control = plan({
        amountIn: BigInt(c.amountIn),
        minAmountOut: BigInt(2) ** BigInt(127),
        deadline: BigInt(c.deadline),
      });
      expect(goldenBuyCalldata(control)).toBe(c.controlCalldata);
    }
  });

  it("the recorded simulations: final calldata succeeds; the control reveals the Quoter's amount to the wei", () => {
    const V4_TOO_LITTLE = "0x8b063d73";
    for (const c of fixture.cases) {
      for (const ep of ["base", "pub"] as const) {
        const e = c.perEndpoint[ep];
        expect(e.quote).toBe(c.quote);
        expect(e.final).toEqual({ ok: true, data: "0x" });
        for (const probe of [e.plusOne, e.huge]) {
          expect(probe.ok).toBe(false);
          const data = (probe as { revertData: string }).revertData;
          expect(data.startsWith(V4_TOO_LITTLE)).toBe(true);
          expect(data.length).toBe(10 + 128);
          const actual = BigInt(`0x${data.slice(10 + 64)}`);
          expect(actual).toBe(BigInt(c.quote));
        }
      }
    }
  });
});

describe("verifyBuyTransaction: the good transaction", () => {
  it("has no violations and decodes to exactly the plan", () => {
    const p = plan();
    const tx = buildBuyTransaction(p);
    expect(tx.to).toBe(ROUTER);
    expect(tx.value).toBe(p.amountIn);
    expect(verifyBuyTransaction(tx, p)).toEqual([]);
    const d = decodeBuyCalldata(tx.data)!;
    expect(d).toMatchObject({
      selector: EXECUTE_SELECTOR,
      commands: "0x10",
      actions: "0x060c0f",
      zeroForOne: true,
      swapAmountIn: p.amountIn,
      swapAmountOutMinimum: p.minAmountOut,
      minHopPriceX36: BigInt(0),
      hookDataLength: BigInt(0),
      settleCurrency: "0x0000000000000000000000000000000000000000",
      settleMaxAmount: p.amountIn,
      takeCurrency: TOKEN,
      takeMinAmount: p.minAmountOut,
      deadline: p.deadline,
    });
    expect(d.poolKey).toEqual(POOL);
  });
});

describe("verifyBuyTransaction: adversarial transactions are all rejected", () => {
  const p = plan();
  const good = buildBuyTransaction(p);
  const bad = (tx: { to?: string; value?: bigint; data?: string }, against = p) =>
    verifyBuyTransaction({ ...good, ...tx } as never, against);

  it("a wrong target, a different router, the zero address, the token or Permit2", () => {
    for (const to of [
      "0x000000000022D473030F116dDEE9F6B43aC78BA3", // Permit2
      "0xFdf682F51FE81Aa4898F0AE2163d8A55c127fbC7", // UR 2.1.1
      "0x6fF5693b99212Da76ad316178A184AB56D299b43", // UR 2.0
      TOKEN,
      "0x0000000000000000000000000000000000000000",
      REGISTRY.poolManager.address,
    ]) {
      expect(bad({ to }), to).toContain("target is not the router");
    }
  });

  it("a wrong value: lower, higher, zero, and the value of another amount", () => {
    for (const value of [
      BigInt(0),
      p.amountIn - BigInt(1),
      p.amountIn + BigInt(1),
      p.amountIn * BigInt(2),
    ]) {
      expect(bad({ value })).toContain("value is not the swap's input");
    }
  });

  it("L1: a pool whose hook is not the pinned registry hook is rejected, even with a matching id", () => {
    for (const hooks of [
      "0x000000000000000000000000000000000000dead",
      "0x0000000000000000000000000000000000000000",
      REGISTRY.poolManager.address.toLowerCase() as `0x${string}`,
    ] as `0x${string}`[]) {
      const poolKey = { ...POOL, hooks };
      // a self-consistent plan for that pool: key, id and calldata all agree with each other
      const other = plan({ poolKey, poolId: computePoolId(poolKey) });
      const tx = buildBuyTransaction(other);
      expect(verifyBuyTransaction(tx, other), hooks).toContain(
        "pool hook is not the pinned registry hook",
      );
    }
  });

  it("L1: a pool id that is not the recomputed id of the key is rejected", () => {
    const otherKey = { ...POOL, fee: POOL.fee, tickSpacing: POOL.tickSpacing, currency1: USDC };
    for (const poolId of [
      computePoolId(otherKey), // the id of a different pool
      `0x${"00".repeat(32)}`,
      `0x${"ab".repeat(32)}`,
    ] as const) {
      const tampered = plan({ poolId });
      expect(verifyBuyTransaction(buildBuyTransaction(tampered), tampered), poolId).toContain(
        "pool id differs from the quoted pool id",
      );
    }
  });

  it("L1: a tampered key against the quoted id is rejected (the id binds every key field)", () => {
    const quotedId = computePoolId(POOL);
    for (const poolKey of [
      { ...POOL, tickSpacing: POOL.tickSpacing + 1 },
      { ...POOL, fee: POOL.fee + 1 },
      { ...POOL, currency1: USDC },
      { ...POOL, currency0: USDC },
    ]) {
      const tampered = plan({ poolKey, poolId: quotedId });
      expect(verifyBuyTransaction(buildBuyTransaction(tampered), tampered)).toContain(
        "pool id differs from the quoted pool id",
      );
    }
  });

  it("L1: the quoted id and the pinned hook compare case-insensitively (no false alarm)", () => {
    // the registry's checksummed hook address (mixed case) against a lower-case key, upper-case id
    const ok = plan({
      poolKey: { ...POOL, hooks: REGISTRY.hook.address as never },
      poolId: computePoolId(POOL).toUpperCase().replace("0X", "0x") as never,
    });
    expect(verifyBuyTransaction(buildBuyTransaction(ok), ok)).toEqual([]);
  });

  it("every single-byte change anywhere in the calldata is caught", () => {
    const bytes = good.data.slice(2);
    let checked = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      for (const xor of [0x01, 0x80, 0xff]) {
        const b = (parseInt(bytes.slice(i, i + 2), 16) ^ xor).toString(16).padStart(2, "0");
        const mutated = `0x${bytes.slice(0, i)}${b}${bytes.slice(i + 2)}`;
        expect(
          verifyBuyTransaction({ ...good, data: mutated as `0x${string}` }, p).length,
          `byte ${i / 2} ^ ${xor}`,
        ).toBeGreaterThan(0);
        checked += 1;
      }
    }
    expect(checked).toBe(BUY_CALLDATA_BYTES * 3);
  });

  it("truncated, extended, empty, non-hex, upper-case and 0x-less calldata", () => {
    const d = good.data;
    for (const data of [
      "0x",
      d.slice(0, -2),
      d.slice(0, -64),
      d + "00",
      d + "0".repeat(64),
      d.toUpperCase().replace("0X", "0x"),
      d.slice(2),
      d.replace(/.$/, "g"),
      "",
    ]) {
      expect(
        verifyBuyTransaction({ ...good, data: data as `0x${string}` }, p).length,
      ).toBeGreaterThan(0);
    }
  });

  it("calldata for a different plan: amount, minimum, deadline, token, pool, hook", () => {
    const others: Partial<BuyPlan>[] = [
      { amountIn: p.amountIn + BigInt(1) },
      { minAmountOut: p.minAmountOut - BigInt(1) },
      { minAmountOut: BigInt(1) },
      { deadline: p.deadline + BigInt(1) },
      {
        token: ("0x" + "cd".repeat(20)) as `0x${string}`,
        poolKey: { ...POOL, currency1: ("0x" + "cd".repeat(20)) as `0x${string}` },
      },
      { poolKey: { ...POOL, hooks: ("0x" + "ee".repeat(20)) as `0x${string}` } },
      { poolKey: { ...POOL, tickSpacing: 60 } },
      { poolKey: { ...POOL, fee: 3000 } },
    ];
    for (const o of others) {
      const other = buildBuyTransaction({ ...p, ...o, ...(o.amountIn ? {} : {}) });
      // the other plan's own transaction is not acceptable for THIS plan
      expect(
        verifyBuyTransaction(other, p).length,
        JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
      ).toBeGreaterThan(0);
    }
  });

  it("a plan whose pool is not (ETH, token) with the Clanker v5 fee and spacing", () => {
    const swapped = {
      ...POOL,
      currency0: TOKEN,
      currency1: "0x0000000000000000000000000000000000000000" as `0x${string}`,
    };
    expect(
      verifyBuyTransaction(
        buildBuyTransaction(plan({ poolKey: swapped })),
        plan({ poolKey: swapped }),
      ),
    ).toEqual(
      expect.arrayContaining(["pool input is not native ETH", "pool output is not the token"]),
    );
    const usdc = {
      ...POOL,
      currency0: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as `0x${string}`,
    };
    expect(
      verifyBuyTransaction(buildBuyTransaction(plan({ poolKey: usdc })), plan({ poolKey: usdc })),
    ).toContain("pool input is not native ETH");
    const odd = { ...POOL, fee: 10000, tickSpacing: 200 };
    expect(
      verifyBuyTransaction(buildBuyTransaction(plan({ poolKey: odd })), plan({ poolKey: odd })),
    ).toContain("pool fee or tick spacing is not the Clanker v5 pair type");
  });

  it("hand-made calldata with a different structure: another command, action, recipient or flag", () => {
    const w = good.data.slice(10);
    const swapWord = (i: number, hex64: string) =>
      `0x${good.data.slice(2, 10)}${w.slice(0, i * 64)}${hex64}${w.slice((i + 1) * 64)}`;
    const cases: [string, string][] = [
      ["allow-revert flag set on the command", swapWord(4, "90" + "0".repeat(62))],
      ["a different command (V3_SWAP_EXACT_IN)", swapWord(4, "00" + "0".repeat(62))],
      [
        "TAKE instead of TAKE_ALL (an explicit recipient action)",
        swapWord(11, "060c0e" + "0".repeat(58)),
      ],
      ["SETTLE instead of SETTLE_ALL", swapWord(11, "060b0f" + "0".repeat(58))],
      ["an extra action byte", swapWord(11, "060c0f0f" + "0".repeat(56))],
      ["actions in another order", swapWord(11, "0c060f" + "0".repeat(58))],
      ["exact-output swap", swapWord(11, "080c0f" + "0".repeat(58))],
      ["zeroForOne false", swapWord(23, "0".repeat(64))],
      ["a per-hop floor", swapWord(26, "0".repeat(63) + "1")],
      ["non-empty hook data length", swapWord(28, "0".repeat(63) + "1")],
      ["a different commands length", swapWord(3, "0".repeat(63) + "2")],
    ];
    for (const [name, data] of cases) {
      expect(
        verifyBuyTransaction({ ...good, data: data as `0x${string}` }, p).length,
        name,
      ).toBeGreaterThan(0);
    }
  });

  it("swap minimum and TAKE_ALL minimum must match each other and the plan", () => {
    const w = good.data.slice(10);
    const set = (i: number, n: bigint) =>
      `0x${good.data.slice(2, 10)}${w.slice(0, i * 64)}${n.toString(16).padStart(64, "0")}${w.slice((i + 1) * 64)}` as `0x${string}`;
    const swapMinLower = set(25, p.minAmountOut - BigInt(1));
    const takeMinLower = set(34, p.minAmountOut - BigInt(1));
    expect(verifyBuyTransaction({ ...good, data: swapMinLower }, p)).toContain(
      "swap minimum output differs",
    );
    expect(verifyBuyTransaction({ ...good, data: takeMinLower }, p)).toContain(
      "take minimum differs from the swap's",
    );
  });

  it("settle maximum above the input would let the router spend more: rejected", () => {
    const w = good.data.slice(10);
    const data =
      `0x${good.data.slice(2, 10)}${w.slice(0, 31 * 64)}${(p.amountIn * BigInt(2)).toString(16).padStart(64, "0")}${w.slice(32 * 64)}` as `0x${string}`;
    expect(verifyBuyTransaction({ ...good, data }, p)).toContain(
      "settle maximum differs from the input",
    );
  });
});

describe("plan ranges", () => {
  it.each([
    ["zero input", { amountIn: BigInt(0) }],
    ["input above uint128", { amountIn: BigInt(1) << BigInt(128) }],
    ["zero minimum", { minAmountOut: BigInt(0) }],
    ["minimum above uint128", { minAmountOut: BigInt(1) << BigInt(128) }],
    ["zero deadline", { deadline: BigInt(0) }],
    ["deadline above uint256", { deadline: BigInt(1) << BigInt(256) }],
    ["negative input", { amountIn: BigInt(-1) }],
  ])("%s is refused by both encoders", (_n, over) => {
    expect(() => buildBuyTransaction(plan(over))).toThrow(RangeError);
    expect(() => goldenBuyCalldata(plan(over))).toThrow(RangeError);
  });
  it("decode refuses anything that is not exactly the one layout", () => {
    expect(decodeBuyCalldata("0x")).toBeNull();
    expect(decodeBuyCalldata(buildBuyTransaction(plan()).data + "00")).toBeNull();
  });
});

describe("sealSimulation: only the pinned router and a legitimate sender can produce a VerifiedSimulation", () => {
  const SENDER = "0x00000000000000000000000000000000deadbeef" as const;
  const FOREIGN = "0x4200000000000000000000000000000000000006" as const;
  const seal = (from: `0x${string}`, p: BuyPlan, to?: `0x${string}`) => {
    const built = buildBuyTransaction(p);
    return sealSimulation(from, to ? { ...built, to } : built, p);
  };

  it("control: the pinned router and an ordinary sender are sealed", () => {
    const sim = seal(SENDER, plan());
    expect(sim).not.toBeNull();
    expect(isVerifiedSimulation(sim)).toBe(true);
    expect(sim!.to.toLowerCase()).toBe(ROUTER.toLowerCase());
  });

  it.each([
    ["a foreign router in the plan (target follows the plan)", FOREIGN],
    ["the zero address as the router", "0x0000000000000000000000000000000000000000" as const],
    ["the token as the router", TOKEN],
    ["Permit2 as the router", "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const],
    ["the hook as the router", HOOK],
  ])("refuses %s, even though the plan and the transaction agree with each other", (_n, router) => {
    const p = plan({ router });
    // the unpatched verifier compared the target only with plan.router, so this used to pass
    expect(verifyBuyTransaction(buildBuyTransaction(p), p).length).toBeGreaterThan(0);
    expect(seal(SENDER, p)).toBeNull();
  });

  it("refuses a transaction whose target differs from the pinned router, even with an honest plan", () => {
    expect(seal(SENDER, plan(), FOREIGN)).toBeNull();
    expect(seal(SENDER, plan(), TOKEN)).toBeNull();
  });

  it.each([
    ["the zero address", "0x0000000000000000000000000000000000000000"],
    ["the router", ROUTER],
    ["the router in another case", ROUTER.toUpperCase().replace("0X", "0x")],
    ["the hook", HOOK],
    ["the token", TOKEN],
    ["not an address", "0x1234"],
    ["an empty string", ""],
    ["a non-hex address", "0xzz00000000000000000000000000000000000000"],
  ])("refuses %s as the sender", (_n, from) => {
    expect(seal(from as `0x${string}`, plan())).toBeNull();
  });

  it("refuses a plan that fails verification for any other reason (no seal without verification)", () => {
    expect(seal(SENDER, plan({ poolId: `0x${"ab".repeat(32)}` }))).toBeNull();
    expect(seal(SENDER, plan({ poolKey: { ...POOL, hooks: FOREIGN } }))).toBeNull();
  });
});

/**
 * M-A (time-of-check/time-of-use): a getter or a Proxy that answers one value when the verifier reads
 * it and another when the sealing step reads it must not be able to change what is sealed. Each
 * field, of the transaction, the plan and the pool key, is replaced in turn by a getter that flips
 * after its first read. The capability must read it exactly once: honest first means the result is
 * exactly the honest seal; foreign first means no seal.
 */
describe("sealSimulation reads every input exactly once (getter and Proxy TOCTOU)", () => {
  const SENDER = "0x00000000000000000000000000000000deadbeef" as const;
  const FOREIGN = "0x4200000000000000000000000000000000000006" as const;
  const honestPlan = plan();
  const honestTx = buildBuyTransaction(honestPlan);
  const otherPlan = plan({ minAmountOut: honestPlan.minAmountOut - BigInt(1) });
  const honestSeal = sealSimulation(SENDER, honestTx, honestPlan)!;
  const fields = (o: object) => ({ ...(o as Record<string, unknown>) });

  /** A copy of `base` whose `field` returns `first` on the first read and `later` afterwards. */
  function flipping<T extends object>(base: T, field: string, first: unknown, later: unknown) {
    const counter = { reads: 0 };
    const o = { ...(base as Record<string, unknown>) };
    delete o[field];
    Object.defineProperty(o, field, {
      enumerable: true,
      get() {
        counter.reads += 1;
        return counter.reads === 1 ? first : later;
      },
    });
    return { o: o as T, counter };
  }

  const txCases: [string, unknown][] = [
    ["to", FOREIGN],
    ["value", BigInt(10) ** BigInt(30)],
    ["data", buildBuyTransaction(otherPlan).data],
  ];
  const planCases: [string, unknown][] = [
    ["router", FOREIGN],
    ["poolKey", { ...POOL, hooks: FOREIGN }],
    ["poolId", `0x${"ab".repeat(32)}`],
    ["token", USDC],
    ["amountIn", honestPlan.amountIn + BigInt(1)],
    ["minAmountOut", BigInt(1)],
    ["deadline", honestPlan.deadline + BigInt(1)],
  ];
  const keyCases: [string, unknown][] = [
    ["currency0", USDC],
    ["currency1", USDC],
    ["fee", 3000],
    ["tickSpacing", 60],
    ["hooks", FOREIGN],
  ];

  it("control: the honest inputs are sealed", () => {
    expect(honestSeal).not.toBeNull();
    expect(Object.isFrozen(honestSeal)).toBe(true);
  });

  describe.each(txCases)("transaction field %s", (field, evil) => {
    const honest = (honestTx as unknown as Record<string, unknown>)[field];
    it("honest first, foreign later: read once, and the seal is exactly the honest one", () => {
      const { o, counter } = flipping(honestTx, field, honest, evil);
      const s = sealSimulation(SENDER, o, honestPlan);
      expect(counter.reads).toBe(1);
      expect(s).not.toBeNull();
      expect(fields(s!)).toEqual(fields(honestSeal));
    });
    it("foreign first, honest later: read once, and nothing is sealed", () => {
      const { o, counter } = flipping(honestTx, field, evil, honest);
      expect(sealSimulation(SENDER, o, honestPlan)).toBeNull();
      expect(counter.reads).toBe(1);
    });
  });

  describe.each(planCases)("plan field %s", (field, evil) => {
    const honest = (honestPlan as unknown as Record<string, unknown>)[field];
    it("honest first, foreign later: read once, and the seal is exactly the honest one", () => {
      const { o, counter } = flipping(honestPlan, field, honest, evil);
      const s = sealSimulation(SENDER, honestTx, o);
      expect(counter.reads).toBe(1);
      expect(fields(s!)).toEqual(fields(honestSeal));
    });
    it("foreign first, honest later: read once, and nothing is sealed", () => {
      const { o, counter } = flipping(honestPlan, field, evil, honest);
      expect(sealSimulation(SENDER, honestTx, o)).toBeNull();
      expect(counter.reads).toBe(1);
    });
  });

  describe.each(keyCases)("pool key field %s", (field, evil) => {
    const honest = (POOL as unknown as Record<string, unknown>)[field];
    it("honest first, foreign later: read once, and the seal is exactly the honest one", () => {
      const { o, counter } = flipping(POOL, field, honest, evil);
      const s = sealSimulation(SENDER, honestTx, { ...honestPlan, poolKey: o });
      expect(counter.reads).toBe(1);
      expect(fields(s!)).toEqual(fields(honestSeal));
    });
    it("foreign first, honest later: read once, and nothing is sealed", () => {
      const { o, counter } = flipping(POOL, field, evil, honest);
      expect(sealSimulation(SENDER, honestTx, { ...honestPlan, poolKey: o })).toBeNull();
      expect(counter.reads).toBe(1);
    });
  });

  it("a Proxy that flips every field after the first read is read once per field and seals the honest values", () => {
    const reads = new Map<PropertyKey, number>();
    const flipper = <T extends object>(target: T, evil: Record<string, unknown>) =>
      new Proxy(target, {
        get(t, key, r) {
          const n = (reads.get(key) ?? 0) + 1;
          reads.set(key, n);
          return n > 1 && typeof key === "string" && key in evil
            ? evil[key]
            : Reflect.get(t, key, r);
        },
      });
    const tx = flipper(honestTx, { to: FOREIGN, value: BigInt(1) });
    const p = flipper(honestPlan, { router: FOREIGN });
    const s = sealSimulation(SENDER, tx, p);
    expect(fields(s!)).toEqual(fields(honestSeal));
    for (const [key, n] of reads) expect(n, String(key)).toBe(1);
  });

  it.each([
    ["a String object", new String(SENDER)],
    ["an object with toString", { toString: () => SENDER }],
    ["a number", 1],
    ["undefined", undefined],
    ["an object with valueOf", { valueOf: (): string => SENDER }],
  ])("refuses a sender that is not a string: %s", (_n, from) => {
    expect(sealSimulation(from as unknown as `0x${string}`, honestTx, honestPlan)).toBeNull();
  });

  it("a getter that throws refuses instead of throwing", () => {
    const tx = { ...honestTx };
    Object.defineProperty(tx, "data", {
      get() {
        throw new Error("boom");
      },
    });
    expect(sealSimulation(SENDER, tx, honestPlan)).toBeNull();
  });

  it.each([
    ["value as a number", { ...honestTx, value: 1 }],
    ["to as a non-address", { ...honestTx, to: "router" }],
    ["data that is not hex", { ...honestTx, data: "0xzz" }],
    ["null", null],
  ])("refuses a transaction with %s", (_n, tx) => {
    expect(sealSimulation(SENDER, tx as never, honestPlan)).toBeNull();
  });

  it("the sealed values are primitives taken from the snapshot, never the caller's objects", () => {
    const s = sealSimulation(SENDER, { ...honestTx }, { ...honestPlan })!;
    expect(typeof s.from).toBe("string");
    expect(typeof s.to).toBe("string");
    expect(typeof s.value).toBe("bigint");
    expect(typeof s.data).toBe("string");
  });
});

/**
 * L-1: the snapshot's TYPE checks are what stop a non-primitive from reaching the verifier and the
 * seal. Each field in turn is replaced by a "liar": an object (a Proxy) that forwards every property
 * to the honest primitive, so `toLowerCase`, `slice`, `length`, `valueOf` and `toString` all give the
 * honest answers, but `toJSON` gives a foreign one (what would go on the wire). Without the type check
 * the verifier would consult the liar and could accept it. With it, the liar is refused before ANY
 * property of it is touched. Each case asserts both: no seal, and zero property accesses.
 */
describe("sealSimulation refuses non-primitive look-alikes before touching them (snapshot type checks)", () => {
  const SENDER = "0x00000000000000000000000000000000deadbeef" as const;
  const FOREIGN = "0x4200000000000000000000000000000000000006";
  const honestPlan = plan();
  const honestTx = buildBuyTransaction(honestPlan);

  function liar(honest: unknown) {
    const touched = { n: 0 };
    const boxed = Object(honest) as Record<PropertyKey, unknown>;
    const o = new Proxy(
      {},
      {
        get(_t, key) {
          touched.n += 1;
          if (key === "toJSON") return () => FOREIGN;
          const v = boxed[key];
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(honest) : v;
        },
      },
    );
    return { o, touched };
  }

  it("control: the liar really is convincing (string and bigint methods give the honest answers)", () => {
    const a = liar(ROUTER).o as unknown as string;
    expect(a.toLowerCase()).toBe(ROUTER.toLowerCase());
    expect(a.slice(0, 4)).toBe(ROUTER.slice(0, 4));
    expect(JSON.stringify({ a })).toBe(`{"a":"${FOREIGN}"}`);
    const n = liar(honestPlan.amountIn).o as unknown as bigint;
    expect(n.valueOf()).toBe(honestPlan.amountIn);
  });

  const txFields = ["to", "value", "data"] as const;
  const planFields = ["router", "poolId", "token", "amountIn", "minAmountOut", "deadline"] as const;
  const keyFields = ["currency0", "currency1", "fee", "tickSpacing", "hooks"] as const;

  it.each(txFields)("transaction field %s", (field) => {
    const { o, touched } = liar(honestTx[field]);
    expect(sealSimulation(SENDER, { ...honestTx, [field]: o } as never, honestPlan)).toBeNull();
    expect(touched.n).toBe(0);
  });

  it.each(planFields)("plan field %s", (field) => {
    const { o, touched } = liar(honestPlan[field]);
    expect(sealSimulation(SENDER, honestTx, { ...honestPlan, [field]: o } as never)).toBeNull();
    expect(touched.n).toBe(0);
  });

  it.each(keyFields)("pool key field %s", (field) => {
    const { o, touched } = liar(POOL[field]);
    const p = { ...honestPlan, poolKey: { ...POOL, [field]: o } } as never;
    expect(sealSimulation(SENDER, honestTx, p)).toBeNull();
    expect(touched.n).toBe(0);
  });

  it("the transaction value and the plan's amountIn as the SAME liar (so they compare equal) are refused", () => {
    const { o, touched } = liar(honestPlan.amountIn);
    const s = sealSimulation(
      SENDER,
      { ...honestTx, value: o } as never,
      { ...honestPlan, amountIn: o } as never,
    );
    expect(s).toBeNull();
    expect(touched.n).toBe(0);
  });

  it.each([
    ["a function", () => POOL],
    ["null", null],
    ["a string", "pool"],
  ])("a pool key that is %s is refused", (_n, key) => {
    expect(sealSimulation(SENDER, honestTx, { ...honestPlan, poolKey: key } as never)).toBeNull();
  });

  it("a sender liar is refused before it is touched", () => {
    const { o, touched } = liar(SENDER);
    expect(sealSimulation(o as never, honestTx, honestPlan)).toBeNull();
    expect(touched.n).toBe(0);
  });
});
