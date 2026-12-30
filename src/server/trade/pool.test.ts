import { describe, expect, it } from "vitest";
import { buildPoolKey, computePoolId } from "./pool";
import { REGISTRY, ZERO_ADDRESS } from "./registry";

const CLANK = "0xd08ff437a674571d7661a0d8ae9e324a6725cccc" as const;
const HOOK = REGISTRY.hook.address;

describe("pool key and pool id", () => {
  it("reproduces the real CLANK pool id (the same id the Clanker API and the factory report)", () => {
    // Independently derived in the Phase 4.0 spike with a separate keccak and hand-built ABI
    // encoding, and equal to creatorRights(CLANK).poolId on Base at block 70,808,004.
    const key = buildPoolKey({ tokenA: CLANK, tokenB: ZERO_ADDRESS, hooks: HOOK });
    expect(key).toEqual({
      currency0: ZERO_ADDRESS,
      currency1: CLANK,
      fee: 0,
      tickSpacing: 200,
      hooks: HOOK.toLowerCase(),
    });
    expect(computePoolId(key)).toBe(
      "0xc01c38cec8b3744dcf15fd1519fe86bb2335d40310484d90aa491c59d3cbea2b",
    );
  });

  it("orders currencies numerically whichever way round they are given, and ignores case", () => {
    const a = buildPoolKey({ tokenA: CLANK, tokenB: ZERO_ADDRESS, hooks: HOOK });
    const b = buildPoolKey({
      tokenA: ZERO_ADDRESS,
      tokenB: CLANK.toUpperCase().replace("0X", "0x") as `0x${string}`,
      hooks: HOOK,
    });
    expect(b).toEqual(a);
    const low = "0x00000000000000000000000000000000000000aa" as const;
    const high = "0xffffffffffffffffffffffffffffffffffffffff" as const;
    expect(buildPoolKey({ tokenA: high, tokenB: low, hooks: HOOK }).currency0).toBe(low);
  });

  it("every field changes the id", () => {
    const base = buildPoolKey({ tokenA: CLANK, tokenB: ZERO_ADDRESS, hooks: HOOK });
    const id = computePoolId(base);
    const other = "0x1111111111111111111111111111111111111111" as const;
    for (const changed of [
      { ...base, currency1: other },
      { ...base, fee: 100 },
      { ...base, tickSpacing: 60 },
      { ...base, hooks: other },
    ])
      expect(computePoolId(changed)).not.toBe(id);
  });

  it("refuses a pool of a currency with itself", () => {
    expect(() => buildPoolKey({ tokenA: CLANK, tokenB: CLANK, hooks: HOOK })).toThrow();
  });
});
