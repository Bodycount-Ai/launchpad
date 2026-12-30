// @vitest-environment node
/**
 * Live check of the trade registry against real Base RPC endpoints. Skipped unless
 * TRADE_LIVE=1, and never part of CI (CI must not depend on, or send traffic to, third-party
 * RPC providers). Uses the real pinned registry, so it also proves every registry code hash still
 * matches the chain. Makes about 40 requests.
 *   TRADE_LIVE=1 npx vitest run src/server/trade/live.test.ts
 * Token choice is as of 2026-12-15; if a token stops matching, check it before editing the test.
 */
import { describe, expect, it } from "vitest";
import { createChainReader } from "./chain-rpc";
import { DEFAULT_RPC_URLS } from "./config";
import { DEFAULT_QUOTE_POLICY } from "./config";
import { createTradeResolver } from "./resolve";
import { createSwapEngine } from "./swap";

describe.skipIf(process.env.TRADE_LIVE !== "1")("live trade registry on Base", () => {
  const resolver = createTradeResolver({ reader: createChainReader([...DEFAULT_RPC_URLS]) });

  it("a real v5 ETH-pair token (CLANK) is supported, and the pool id matches the Clanker API's", async () => {
    const v = await resolver.resolve("0xd08ff437a674571d7661a0d8ae9e324a6725cccc");
    console.log(JSON.stringify(v));
    expect(v.status).toBe("supported");
    if (v.status === "supported") {
      expect(v.poolId).toBe("0xc01c38cec8b3744dcf15fd1519fe86bb2335d40310484d90aa491c59d3cbea2b");
    }
  }, 60_000);

  it("a real clanker_v4 token and WETH are unsupported", async () => {
    const v4 = await resolver.resolve("0xce16ef461d88256d2d80dfd31f0d9e7a9fd59213");
    expect(v4).toMatchObject({ status: "unsupported", reason: "not_registry_launch_token" });
    const weth = await resolver.resolve("0x4200000000000000000000000000000000000006");
    expect(weth).toMatchObject({ status: "unsupported", reason: "not_registry_launch_token" });
  }, 60_000);

  it("a real buy of CLANK is built, verified and simulated on one pinned block (nothing is sent)", async () => {
    const engine = createSwapEngine({
      reader: createChainReader([...DEFAULT_RPC_URLS]),
      policy: DEFAULT_QUOTE_POLICY,
    });
    const r = await engine.simulate({
      token: "0xd08ff437a674571d7661a0d8ae9e324a6725cccc",
      amountIn: BigInt("10000000000000000"),
      slippageBps: 100,
      sender: "0x00000000000000000000000000000000deadbeef",
    });
    console.log(JSON.stringify({ ...r, transaction: undefined }));
    expect(r.status).toBe("simulated");
    if (r.status === "simulated") {
      expect(r.transaction.to).toBe("0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40");
      expect(r.simulation.succeeded).toBe(true);
      expect(r.transaction.data.startsWith("0x3593564c")).toBe(true);
    }
  }, 60_000);
});
