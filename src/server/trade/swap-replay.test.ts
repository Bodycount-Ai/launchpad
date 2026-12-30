import { describe, expect, it } from "vitest";
import { createChainReader } from "./chain-rpc";
import { REGISTRY } from "./registry";
import type { CallOutcome, SimulatedTransaction } from "./reader";
import { parseTooLittleReceived } from "./swap";
import {
  B,
  BLOCK_TS,
  ETH_001,
  SENDER,
  caseFor,
  engine,
  fixture,
  swapWorld,
} from "./__testing__/swap-world";

/**
 * M3: the RECORDED per-endpoint RPC outcomes (swaps-70869286.json: what mainnet.base.org and
 * base-rpc.publicnode.com really answered at block 70869286) are served, as JSON-RPC replies, by a
 * fake `fetch` behind the REAL chain reader (EIP-1898 tag check, revert parsing, endpoint
 * agreement), and the real simulation engine runs on top of them. Nothing here models the router:
 * every simulation answer is a recorded one.
 *
 * What this does NOT replay: the snapshot, registry and Quoter reads (they come from the fake chain
 * in swap-world.ts, whose pool state and Quoter answer are the recorded ones).
 */

type Label = "base" | "pub";
const URL_OF: Record<Label, string> = { base: "https://base.test/", pub: "https://pub.test/" };
const LABEL_OF = (url: string): Label => (url === URL_OF.base ? "base" : "pub");
const BLOCK = fixture.block;
const hex = (n: number) => `0x${n.toString(16)}`;

type Recorded = {
  ok: boolean;
  data?: string;
  revertData?: string;
  code?: number;
  message?: string;
};

/** The recorded outcome for one calldata on one endpoint, with optional per-test substitutions. */
type Seen = {
  tags: unknown[];
  overrides: unknown[];
  calls: { label: Label; data: string; to?: string; value?: string; from?: string }[];
  /** Calls whose calldata is neither the recorded transaction nor the recorded control. */
  unknown: string[];
};
function replayFetch(
  pick: (label: Label, which: "final" | "control", calldata: string) => Recorded,
  amountIn: string = ETH_001,
  seen: Seen = { tags: [], overrides: [], calls: [], unknown: [] },
) {
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const label = LABEL_OF(url);
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const reply = (extra: object) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...extra }), {
        headers: { "content-type": "application/json" },
      });
    const header = (n: number) => ({
      number: hex(n),
      hash: n === BLOCK.number ? BLOCK.hash : `0x${"cd".repeat(32)}`,
      timestamp: hex(BLOCK.timestamp),
    });
    if (body.method === "eth_chainId") return reply({ result: "0x2105" });
    if (body.method === "eth_getBlockByNumber") {
      return reply({
        result: header(body.params[0] === "latest" ? BLOCK.number + 5 : BLOCK.number),
      });
    }
    if (body.method === "eth_call") {
      const [call, tag, override] = body.params as [
        { data: string; from?: string; to?: string; value?: string },
        unknown,
        unknown,
      ];
      seen.tags.push(tag);
      seen.overrides.push(override);
      seen.calls.push({ label, data: call.data, to: call.to, value: call.value, from: call.from });
      const c = caseFor(amountIn);
      // Exactly the two recorded calldatas are known to the fake. Anything else (a changed byte, a
      // different amount, a different deadline) is not "a control": it gets an error and is counted.
      if (call.data !== c.calldata && call.data !== c.controlCalldata) {
        seen.unknown.push(call.data);
        return reply({ error: { code: -32000, message: "unrecorded calldata" } });
      }
      const which = call.data === c.calldata ? "final" : "control";
      const r = pick(label, which, call.data);
      return r.ok
        ? reply({ result: r.data })
        : reply({
            error: {
              code: r.code ?? 3,
              message: r.message ?? "execution reverted",
              data: r.revertData,
            },
          });
    }
    return reply({ error: { code: -32601, message: "unexpected" } });
  };
  return { fetch: fetchFn as typeof fetch, seen };
}

const recorded = (label: Label, key: "final" | "plusOne" | "huge", amountIn: string = ETH_001) =>
  caseFor(amountIn).perEndpoint[label][key] as Recorded;
const asHonestFor = (amountIn: string) => (label: Label, which: "final" | "control") =>
  recorded(label, which === "final" ? "final" : "huge", amountIn);
const asHonest = asHonestFor(ETH_001);

/** An engine whose simulations are answered by the real reader over the recorded replies. */
function replayEngine(pick: Parameters<typeof replayFetch>[0], amountIn: string = ETH_001) {
  const { fetch, seen } = replayFetch(pick, amountIn);
  const reader = createChainReader([URL_OF.base, URL_OF.pub], { fetch });
  const e = engine(swapWorld(amountIn), {
    now: BLOCK_TS * 1000,
    simulate: async (tx: SimulatedTransaction): Promise<CallOutcome> =>
      (await reader.snapshot()).simulateTransaction(tx),
  });
  return { ...e, seen };
}

describe("the recorded outcomes of both endpoints, replayed through the real reader and engine", () => {
  it("the fixture is what the replay assumes: two endpoints, a block hash, matching quotes", () => {
    expect(fixture.endpoints).toEqual(["base", "pub"]);
    expect(BLOCK.hash).toMatch(/^0x[0-9a-f]{64}$/);
    const c = caseFor(ETH_001);
    expect(c.perEndpoint.base.quote).toBe(c.quote);
    expect(c.perEndpoint.pub.quote).toBe(c.quote);
  });

  it("simulates successfully: recorded success for the real transaction, recorded revert for the control", async () => {
    const { run, h, seen } = replayEngine(asHonest);
    const r = await run({ amountIn: ETH_001 });
    if (r.status !== "simulated") throw new Error(`not simulated: ${JSON.stringify(r)}`);
    expect(r.simulation).toEqual({
      succeeded: true,
      simulatedOut: caseFor(ETH_001).quote,
      endpoints: 2,
    });
    // both endpoints were asked for both transactions, pinned by hash with requireCanonical
    expect(seen.calls).toHaveLength(4);
    expect(
      seen.tags.every(
        (t) =>
          JSON.stringify(t) === JSON.stringify({ blockHash: BLOCK.hash, requireCanonical: true }),
      ),
    ).toBe(true);
    // the sender, and only the sender, is funded
    for (const o of seen.overrides) expect(Object.keys(o as object)).toEqual([SENDER]);
    expect(h.simulations).toHaveLength(2);
  });

  it("the recorded control revert really reports the quote (what the engine relies on)", () => {
    for (const label of ["base", "pub"] as const) {
      const huge = recorded(label, "huge");
      expect(parseTooLittleReceived(huge.revertData!)?.actual).toBe(B(caseFor(ETH_001).quote));
    }
  });

  it("a recorded +1 minimum revert (a different minimum) cannot stand in for the control", async () => {
    // plusOne reverts with min = quote + 1, not the control minimum: the engine must not accept it
    const { run } = replayEngine((label, which) =>
      which === "control" ? recorded(label, "plusOne") : recorded(label, "final"),
    );
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "simulation_mismatch",
    });
  });

  it("a recorded real revert as the answer for the real transaction is a failed simulation", async () => {
    const { run, h } = replayEngine((label) => recorded(label, "huge"));
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "simulation_failed",
    });
    expect(h.simulations).toHaveLength(1); // stopped at the first failure
  });

  it("a node that answers 'ok' to the control (the recorded success) is caught", async () => {
    const { run } = replayEngine((label) => recorded(label, "final"));
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "simulation_mismatch",
    });
  });

  it("one endpoint's recorded success against the other's recorded revert is a disagreement", async () => {
    const { run } = replayEngine((label, which) =>
      label === "pub" && which === "final" ? recorded("pub", "huge") : asHonest(label, which),
    );
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "rpc_disagreement",
    });
  });

  it("two recorded reverts that differ by one wei of output are a disagreement, never a result", async () => {
    const huge = recorded("pub", "huge");
    const off = {
      ...huge,
      revertData: `${huge.revertData!.slice(0, -1)}${huge.revertData!.endsWith("7") ? "8" : "7"}`,
    };
    const { run } = replayEngine((label, which) =>
      label === "pub" && which === "control" ? off : asHonest(label, which),
    );
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "rpc_disagreement",
    });
  });

  it("recorded revert replies in the -32000 shape or without data are not results", async () => {
    for (const shape of [
      { ok: false, code: 3, message: "execution reverted" }, // no data
      { ok: false, code: -32000, message: "out of gas", revertData: "0x" },
    ] as Recorded[]) {
      const { run } = replayEngine((label, which) =>
        which === "control" ? shape : asHonest(label, which),
      );
      const r = await run({ amountIn: ETH_001 });
      expect(r.status).toBe("unverifiable");
    }
  });

  it("an endpoint that rejects the block hash (the EIP-1898 error shape) fails the simulation", async () => {
    const { run } = replayEngine((label, which) =>
      label === "pub"
        ? { ok: false, code: -32001, message: "block not found: canonical hash 0x00" }
        : asHonest(label, which),
    );
    expect(await run({ amountIn: ETH_001 })).toMatchObject({
      status: "unverifiable",
      reason: "rpc_unavailable",
    });
  });
});

/**
 * L-C: what the engine actually SENT, not only what it was told. The fake knows exactly two
 * calldatas per amount (the recorded transaction and the recorded control); each request is
 * checked for its target, value and sender, and the bytes are compared with the recorded ones.
 * An engine that sent value 0, another target, another sender or another byte fails here.
 */
describe.each(fixture.cases.map((c) => [c.amountIn] as const))(
  "what is sent for %s wei, against the recorded calldata (L-C)",
  (amountIn) => {
    const c = caseFor(amountIn);
    const ROUTER = REGISTRY.universalRouter.address.toLowerCase();

    it("sends the recorded transaction and the recorded control, to the router, with the swap's value, from the sender", async () => {
      const { run, seen } = replayEngine(asHonestFor(amountIn), amountIn);
      const r = await run({ amountIn });
      if (r.status !== "simulated") throw new Error(`not simulated: ${JSON.stringify(r)}`);
      expect(r.simulation).toEqual({ succeeded: true, simulatedOut: c.quote, endpoints: 2 });
      expect(seen.unknown).toEqual([]);
      // 2 transactions x 2 endpoints
      expect(seen.calls).toHaveLength(4);
      for (const call of seen.calls) {
        expect(call.to?.toLowerCase()).toBe(ROUTER);
        expect(BigInt(call.value ?? "0x")).toBe(BigInt(amountIn));
        expect(call.from?.toLowerCase()).toBe(SENDER.toLowerCase());
      }
      // the bytes: the real transaction is the recorded calldata, the control the recorded control
      const byLabel = (label: Label) =>
        seen.calls.filter((x) => x.label === label).map((x) => x.data);
      for (const label of ["base", "pub"] as const) {
        expect(byLabel(label)).toEqual([c.calldata, c.controlCalldata]);
      }
      // the sender, and only the sender, is funded, with the value plus headroom
      for (const o of seen.overrides) expect(Object.keys(o as object)).toEqual([SENDER]);
      for (const o of seen.overrides) {
        const balance = BigInt((o as Record<string, { balance: string }>)[SENDER].balance);
        expect(balance).toBe(BigInt(amountIn) + BigInt("1000000000000000000"));
      }
    });

    it("the control differs from the transaction only in the minimum output (it is the same swap)", () => {
      expect(c.controlCalldata).not.toBe(c.calldata);
      expect(c.controlCalldata.length).toBe(c.calldata.length);
      let differing = 0;
      for (let i = 0; i < c.calldata.length; i += 64) {
        if (c.calldata.slice(i, i + 64) !== c.controlCalldata.slice(i, i + 64)) differing += 1;
      }
      // the minimum appears twice (swap step and TAKE_ALL), so exactly two 32-byte words differ
      // (the word grid starts after the 4-byte selector, so compare on that grid instead)
      const words = (d: string) => d.slice(10).match(/.{64}/g) ?? [];
      const diff = words(c.calldata).filter((w, i) => w !== words(c.controlCalldata)[i]);
      expect(diff.length).toBe(2);
      expect(differing).toBeGreaterThan(0);
    });

    it("every request carries the recorded block hash and requireCanonical, and no number", async () => {
      const { run, seen } = replayEngine(asHonestFor(amountIn), amountIn);
      await run({ amountIn });
      for (const t of seen.tags) {
        expect(t).toEqual({ blockHash: BLOCK.hash, requireCanonical: true });
      }
    });
  },
);
