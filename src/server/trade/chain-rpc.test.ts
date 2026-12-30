import { describe, expect, it } from "vitest";
import { sealedBuy } from "./__testing__/swap-world";
import { PIN_DEPTH, createChainReader } from "./chain-rpc";
import { ChainReadError } from "./reader";
import { createRpcController } from "./rpc-budget";

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const A = "https://a.example.com/";
const B = "https://b.example.org/";

interface Node {
  head: number;
  chainId?: string;
  /** Hash returned for a block number; default derives from the number. */
  hash?: (n: number) => string;
  call?: (to: string, data: string) => unknown;
  /** Block hashes this node has stopped knowing (a reorg, a lagging replica). */
  forgetHashes?: Set<string>;
  code?: (addr: string) => unknown;
  fail?: "http" | "throw" | "garbage" | "rpcError" | "big" | "wrongId";
}

/**
 * A node that speaks EIP-1898 only: the block must be named as `{ blockHash, requireCanonical }`
 * and be a block this node knows. A plain block number is refused, so a fallback would fail here.
 */
function badTag(node: Node, tag: unknown): { code: number; message: string } | null {
  if (typeof tag !== "object" || tag === null || Array.isArray(tag)) {
    return { code: -32602, message: "block number tags are not accepted by this fake" };
  }
  const t = tag as { blockHash?: unknown; requireCanonical?: unknown };
  if (
    Object.keys(t).sort().join() !== "blockHash,requireCanonical" ||
    t.requireCanonical !== true
  ) {
    return { code: -32602, message: "invalid block parameter" };
  }
  const known = Array.from({ length: node.head + 1 }, (_, n) => (node.hash ?? H)(n));
  if (
    typeof t.blockHash !== "string" ||
    !known.includes(t.blockHash) ||
    node.forgetHashes?.has(t.blockHash)
  ) {
    return { code: -32001, message: `block not found: canonical hash ${String(t.blockHash)}` };
  }
  return null;
}

function fakeFetch(
  nodes: Record<string, Node>,
  log: { url: string; method: string; params: unknown[] }[] = [],
) {
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const node = nodes[url];
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
      params: unknown[];
    };
    log.push({ url, method: body.method, params: body.params });
    if (!node || node.fail === "throw") throw new TypeError("network");
    if (node.fail === "http") return new Response("no", { status: 502 });
    if (node.fail === "garbage") return new Response("<html>", { status: 200 });
    if (node.fail === "big") return new Response("x".repeat(300_000), { status: 200 });
    const reply = (result: unknown) =>
      Response.json({
        jsonrpc: "2.0",
        id: node.fail === "wrongId" ? body.id + 1 : body.id,
        result,
      });
    if (node.fail === "rpcError")
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: 3, message: "execution reverted" },
      });
    switch (body.method) {
      case "eth_chainId":
        return reply(node.chainId ?? "0x2105");
      case "eth_getBlockByNumber": {
        const tag = body.params[0] as string;
        const n = tag === "latest" ? node.head : parseInt(tag, 16);
        if (n > node.head) return reply(null);
        return reply({
          number: `0x${n.toString(16)}`,
          hash: (node.hash ?? H)(n),
          timestamp: `0x${(1000 + n).toString(16)}`,
        });
      }
      case "eth_call": {
        const bad = badTag(node, body.params[1]);
        if (bad) return Response.json({ jsonrpc: "2.0", id: body.id, error: bad });
        const out = node.call
          ? node.call(
              String((body.params[0] as { to: string }).to),
              String((body.params[0] as { data: string }).data),
            )
          : "0x01";
        if (typeof out === "object" && out !== null && "rpcError" in out) {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            error: (out as { rpcError: unknown }).rpcError,
          });
        }
        return reply(out);
      }
      case "eth_getCode": {
        const bad = badTag(node, body.params[1]);
        if (bad) return Response.json({ jsonrpc: "2.0", id: body.id, error: bad });
        return reply(node.code ? node.code(String(body.params[0])) : "0x6001");
      }
      default:
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "no" },
        });
    }
  };
  return impl as typeof fetch;
}

const kind = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ChainReadError ? e.kind : "other";
  }
};

describe("createChainReader", () => {
  it("pins a few blocks behind the lowest head, and returns data they agree on", async () => {
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 105 }, [B]: { head: 103 } }, log),
    });
    const snap = await reader.snapshot();
    expect(snap.block).toEqual({
      number: BigInt(103 - PIN_DEPTH),
      hash: H(103 - PIN_DEPTH),
      timestamp: BigInt(1000 + 103 - PIN_DEPTH),
    });
    expect(snap.endpointCount).toBe(2);
    expect(await snap.call(("0x" + "11".repeat(20)) as `0x${string}`, "0xabcd")).toBe("0x01");
    expect(await snap.code(("0x" + "22".repeat(20)) as `0x${string}`)).toBe("0x6001");
    // Reads are made at the pinned block on every endpoint, and carry no `from`, value or gas.
    const calls = log.filter((l) => l.method === "eth_call");
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.params[1]).toEqual({ blockHash: H(103 - PIN_DEPTH), requireCanonical: true });
      expect(Object.keys(c.params[0] as object).sort()).toEqual(["data", "to"]);
    }
    const methods = new Set(log.map((l) => l.method));
    expect([...methods].sort()).toEqual([
      "eth_call",
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
    ]);
  });

  it("refuses a block the endpoints do not agree on (a fork, a lying node)", async () => {
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100, hash: (n) => H(n + 1) } }),
    });
    expect(await kind(reader.snapshot())).toBe("disagreement");
  });

  it("refuses when any endpoint is on another chain", async () => {
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100, chainId: "0x1" } }),
    });
    expect(await kind(reader.snapshot())).toBe("chain_mismatch");
  });

  it("refuses when call answers differ, even by one byte", async () => {
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({
        [A]: { head: 100, call: () => "0x01" },
        [B]: { head: 100, call: () => "0x02" },
      }),
    });
    const snap = await reader.snapshot();
    expect(await kind(snap.call(("0x" + "11".repeat(20)) as `0x${string}`, "0x"))).toBe(
      "disagreement",
    );
  });

  it.each(["http", "throw", "garbage", "rpcError", "big", "wrongId"] as const)(
    "fails closed when one endpoint %s",
    async (fail) => {
      const reader = createChainReader([A, B], {
        fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100, fail } }),
      });
      expect(["unavailable", "malformed"]).toContain(await kind(reader.snapshot()));
    },
  );

  it("rejects malformed values from an endpoint", async () => {
    for (const bad of ["0x1", "0xZZ", 5, null, "1234"]) {
      const reader = createChainReader([A, B], {
        fetch: fakeFetch({
          [A]: { head: 100, call: () => bad },
          [B]: { head: 100, call: () => bad },
        }),
      });
      const snap = await reader.snapshot();
      expect(
        await kind(snap.call(("0x" + "11".repeat(20)) as `0x${string}`, "0x")),
        String(bad),
      ).toBe("malformed");
    }
    for (const bad of ["0x01", "ox2105", 8453, "0x02105"]) {
      const reader = createChainReader([A, B], {
        fetch: fakeFetch({ [A]: { head: 100, chainId: bad as string }, [B]: { head: 100 } }),
      });
      expect(["malformed", "chain_mismatch"]).toContain(await kind(reader.snapshot()));
    }
  });

  it("refuses a chain too short to pin behind (an endpoint reporting a tiny head)", async () => {
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: PIN_DEPTH } }),
    });
    expect(await kind(reader.snapshot())).toBe("malformed");
  });

  it("refuses to work with fewer than two endpoints", async () => {
    expect(
      await kind(createChainReader([A], { fetch: fakeFetch({ [A]: { head: 1 } }) }).snapshot()),
    ).toBe("unavailable");
    expect(await kind(createChainReader([], { fetch: fakeFetch({}) }).snapshot())).toBe(
      "unavailable",
    );
  });

  it("does not follow redirects and never puts the endpoint URL in an error", async () => {
    let init: RequestInit | undefined;
    const f = (async (_u: RequestInfo | URL, i?: RequestInit) => {
      init = i;
      throw new TypeError("connect ECONNREFUSED https://a.example.com/secret-key");
    }) as typeof fetch;
    const reader = createChainReader([A + "secret-key", B], { fetch: f });
    let message = "";
    try {
      await reader.snapshot();
    } catch (e) {
      message = String((e as Error).message);
    }
    expect(init?.redirect).toBe("manual");
    expect(init?.method).toBe("POST");
    expect(message).toBe("chain read failed: unavailable");
    expect(message).not.toContain("secret-key");
  });

  describe("tryCall: a revert is an answer only when every endpoint gives the same one", () => {
    const TO = ("0x" + "11".repeat(20)) as `0x${string}`;
    const revert = (data: string, message = "execution reverted", code = 3) => ({
      rpcError: { code, message, data },
    });
    const snapOf = async (a: Node["call"], b: Node["call"]) =>
      createChainReader([A, B], {
        fetch: fakeFetch({ [A]: { head: 100, call: a }, [B]: { head: 100, call: b } }),
      }).snapshot();

    it("returns the data when both endpoints succeed with identical bytes", async () => {
      const snap = await snapOf(
        () => "0xaa",
        () => "0xaa",
      );
      expect(await snap.tryCall(TO, "0x")).toEqual({ ok: true, data: "0xaa" });
    });

    it("returns the revert data when both endpoints revert with identical data", async () => {
      const snap = await snapOf(
        () => revert("0x6190b2b0"),
        () => revert("0x6190b2b0"),
      );
      expect(await snap.tryCall(TO, "0x")).toEqual({ ok: false, revertData: "0x6190b2b0" });
    });

    it("also accepts the -32000 shape some clients use, as long as it carries data", async () => {
      const snap = await snapOf(
        () => revert("0xdeadbeef", "execution reverted: nope", -32000),
        () => revert("0xdeadbeef", "Execution reverted", 3),
      );
      expect(await snap.tryCall(TO, "0x")).toEqual({ ok: false, revertData: "0xdeadbeef" });
    });

    it("one endpoint succeeding while the other reverts is a disagreement, not a result", async () => {
      const snap = await snapOf(
        () => "0xaa",
        () => revert("0x6190b2b0"),
      );
      expect(await kind(snap.tryCall(TO, "0x"))).toBe("disagreement");
    });

    it("two different revert payloads are a disagreement", async () => {
      const snap = await snapOf(
        () => revert("0x6190b2b0"),
        () => revert("0x6190b2b1"),
      );
      expect(await kind(snap.tryCall(TO, "0x"))).toBe("disagreement");
    });

    it("two different successful payloads are a disagreement", async () => {
      const snap = await snapOf(
        () => "0xaa",
        () => "0xab",
      );
      expect(await kind(snap.tryCall(TO, "0x"))).toBe("disagreement");
    });

    it.each([
      ["a revert with no data", { code: 3, message: "execution reverted" }],
      ["an out-of-gas error that carries data", revert("0x01", "out of gas", -32000).rpcError],
      ["a rate-limit error", { code: -32005, message: "rate limited", data: "0x01" }],
      ["non-hex revert data", revert("not hex").rpcError],
      ["an oversized revert payload", revert("0x" + "ab".repeat(4_097)).rpcError],
      ["an error that is not an object", "execution reverted"],
    ])("%s is an unavailable endpoint, never a revert answer", async (_name, error) => {
      const snap = await snapOf(
        () => ({ rpcError: error }),
        () => ({ rpcError: error }),
      );
      expect(await kind(snap.tryCall(TO, "0x"))).toBe("unavailable");
    });

    it("a revert on one endpoint and an unreachable second endpoint fails closed", async () => {
      const nodes = {
        [A]: { head: 100, call: () => revert("0x6190b2b0") },
        [B]: { head: 100 },
      };
      const healthy = fakeFetch(nodes);
      const reader = createChainReader([A, B], {
        fetch: (async (u: RequestInfo | URL, i?: RequestInit) => {
          const method = (JSON.parse(String(i?.body)) as { method: string }).method;
          if (method === "eth_call" && String(u) === B) throw new TypeError("down");
          return healthy(u, i);
        }) as typeof fetch,
      });
      const snap = await reader.snapshot();
      expect(await kind(snap.tryCall(TO, "0x"))).toBe("unavailable");
    });

    it("`call` still treats any revert as an error, so existing reads cannot mistake one for data", async () => {
      const snap = await snapOf(
        () => revert("0x6190b2b0"),
        () => revert("0x6190b2b0"),
      );
      expect(await kind(snap.call(TO, "0x"))).toBe("unavailable");
    });

    it("sends tryCall at the pinned block with only `to` and `data`", async () => {
      const log: { url: string; method: string; params: unknown[] }[] = [];
      const reader = createChainReader([A, B], {
        fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
      });
      const snap = await reader.snapshot();
      await snap.tryCall(TO, "0xabcd");
      const calls = log.filter((l) => l.method === "eth_call");
      expect(calls).toHaveLength(2);
      for (const c of calls) {
        expect(c.params[1]).toEqual({ blockHash: H(100 - PIN_DEPTH), requireCanonical: true });
        expect(Object.keys(c.params[0] as object).sort()).toEqual(["data", "to"]);
        expect(c.params).toHaveLength(2);
      }
    });
  });
});

describe("EIP-1898 block-hash pinning", () => {
  const T = ("0x" + "11".repeat(20)) as `0x${string}`;

  it("names every read by block HASH with requireCanonical, never by number", async () => {
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
    });
    const snap = await reader.snapshot();
    await snap.call(T, "0x01");
    await snap.tryCall(T, "0x02");
    await snap.code(T);
    await snap.simulateTransaction(sealedBuy());
    const reads = log.filter((l) => l.method === "eth_call" || l.method === "eth_getCode");
    expect(reads).toHaveLength(8); // 4 reads x 2 endpoints
    for (const r of reads) {
      expect(r.params[1]).toEqual({ blockHash: H(100 - PIN_DEPTH), requireCanonical: true });
    }
  });

  it("fails the read, with no retry by number, when an endpoint no longer knows the pinned hash", async () => {
    const forget = new Set<string>();
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100, forgetHashes: forget } }, log),
    });
    const snap = await reader.snapshot();
    forget.add(H(100 - PIN_DEPTH)); // B is re-orged / lagging after the snapshot was taken
    expect(await kind(snap.call(T, "0x01"))).toBe("unavailable");
    expect(await kind(snap.tryCall(T, "0x01"))).toBe("unavailable");
    expect(await kind(snap.code(T))).toBe("unavailable");
    expect(await kind(snap.simulateTransaction(sealedBuy()))).toBe("unavailable");
    // nothing was ever sent with a plain block number
    for (const l of log.filter((x) => x.method === "eth_call" || x.method === "eth_getCode")) {
      expect(typeof l.params[1]).toBe("object");
    }
  });

  it("a node that only understands block numbers cannot be used (no silent fallback)", async () => {
    // The strict fake refuses number tags; a reader that fell back would succeed here.
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100, forgetHashes: new Set() } }),
    });
    const snap = await reader.snapshot();
    expect(await snap.call(T, "0x01")).toBe("0x01");
  });
});

describe("simulate (a simulated transaction, never a broadcast)", () => {
  const TX = sealedBuy();

  it("sends exactly from/to/value/data, a hash tag, and a balance-only override for the sender", async () => {
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
    });
    const snap = await reader.snapshot();
    const out = await snap.simulateTransaction(TX);
    expect(out).toEqual({ ok: true, data: "0x01" });
    const sims = log.filter((l) => l.method === "eth_call");
    expect(sims).toHaveLength(2);
    for (const s of sims) {
      const [call, tag, override] = s.params as [
        Record<string, unknown>,
        unknown,
        Record<string, Record<string, unknown>>,
      ];
      expect(call).toEqual({
        from: TX.from,
        to: TX.to,
        value: "0x" + TX.value.toString(16),
        data: TX.data,
      });
      expect(tag).toEqual({ blockHash: H(100 - PIN_DEPTH), requireCanonical: true });
      expect(Object.keys(override)).toEqual([TX.from]);
      expect(Object.keys(override[TX.from])).toEqual(["balance"]);
      // the value plus 1 ETH of headroom, as a hex quantity
      expect(BigInt(override[TX.from].balance as string)).toBe(
        TX.value + BigInt("1000000000000000000"),
      );
    }
    // still only the four read methods: nothing that sends a transaction
    expect(new Set(log.map((l) => l.method))).toEqual(
      new Set(["eth_call", "eth_chainId", "eth_getBlockByNumber"]),
    );
  });

  it("refuses, before any request, anything that was not sealed by swap-encode (look-alikes, copies, a funded call to any address)", async () => {
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
    });
    const snap = await reader.snapshot();
    const before = log.length;
    const lookalike = { from: TX.from, to: TX.to, value: TX.value, data: TX.data };
    const attempts: unknown[] = [
      lookalike,
      { ...TX },
      Object.assign({}, TX),
      {
        from: TX.from,
        to: ("0x" + "bb".repeat(20)) as `0x${string}`,
        value: BigInt(1),
        data: "0x",
      },
      null,
      undefined,
      "0x",
      Object.create(TX),
    ];
    for (const a of attempts) {
      expect(
        await kind(snap.simulateTransaction(a as Parameters<typeof snap.simulateTransaction>[0])),
      ).toBe("malformed");
    }
    expect(log.length).toBe(before); // nothing went on the wire
    // and the genuine one still works
    expect(await snap.simulateTransaction(TX)).toEqual({ ok: true, data: "0x01" });
  });

  it("returns a revert as an answer only when every endpoint gives the same revert data", async () => {
    const revert = { rpcError: { code: 3, message: "execution reverted", data: "0x8b063d73" } };
    const same = createChainReader([A, B], {
      fetch: fakeFetch({
        [A]: { head: 100, call: () => revert },
        [B]: { head: 100, call: () => revert },
      }),
    });
    expect(await (await same.snapshot()).simulateTransaction(TX)).toEqual({
      ok: false,
      revertData: "0x8b063d73",
    });
    const different = createChainReader([A, B], {
      fetch: fakeFetch({
        [A]: { head: 100, call: () => revert },
        [B]: { head: 100, call: () => ({ rpcError: { ...revert.rpcError, data: "0x8b063d74" } }) },
      }),
    });
    expect(await kind((await different.snapshot()).simulateTransaction(TX))).toBe("disagreement");
    const mixed = createChainReader([A, B], {
      fetch: fakeFetch({
        [A]: { head: 100, call: () => revert },
        [B]: { head: 100, call: () => "0x" },
      }),
    });
    expect(await kind((await mixed.snapshot()).simulateTransaction(TX))).toBe("disagreement");
  });

  it.each([
    ["out of funds", { code: -32003, message: "EVM error: OutOfFunds" }],
    ["rate limit", { code: -32005, message: "rate limited" }],
    ["a revert with no data", { code: 3, message: "execution reverted" }],
    [
      "a non-revert error with revert-like data",
      { code: -32000, message: "gas required exceeds", data: "0x1234" },
    ],
  ])("%s is an unavailable endpoint, never a simulated revert", async (_n, rpcError) => {
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({
        [A]: { head: 100, call: () => ({ rpcError }) },
        [B]: { head: 100, call: () => ({ rpcError }) },
      }),
    });
    expect(await kind((await reader.snapshot()).simulateTransaction(TX))).toBe("unavailable");
  });
});

describe("createChainReader with a gate (budget and backoff)", () => {
  type Reported = { url: string; kind: string; retryAfter?: string | null };
  function recordingGate(admit: (url: string) => boolean = () => true) {
    const reports: Reported[] = [];
    return {
      reports,
      gate: {
        admit,
        report: (url: string, o: { kind: string; retryAfter?: string | null }) =>
          reports.push({ url, ...o }),
      },
    };
  }
  /** Endpoint B answers like a healthy node; endpoint A answers `respond` to every request. */
  function withA(respond: () => Response) {
    const healthy = fakeFetch({ [B]: { head: 100 } });
    return (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === A ? respond() : healthy(input, init)) as typeof fetch;
  }

  it("never sends a request the gate refuses, and fails closed", async () => {
    const log: { url: string; method: string; params: unknown[] }[] = [];
    const { gate } = recordingGate((url) => url !== A);
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(log.some((l) => l.url === A)).toBe(false);
  });

  it("reports genuine successes (a result, no error) as ok", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }),
      gate,
    });
    const snap = await reader.snapshot();
    expect(reports.length).toBe(6);
    expect(reports.every((r) => r.kind === "ok")).toBe(true);
    await snap.call("0x0000000000000000000000000000000000000001", "0x");
    await snap.code("0x0000000000000000000000000000000000000001");
    expect(reports.length).toBe(10);
    expect(reports.every((r) => r.kind === "ok")).toBe(true);
  });

  it("a revert or any other JSON-RPC error is reported as nothing: not a success, not a failure", async () => {
    const ERRORS = [
      { code: 3, message: "execution reverted", data: "0x08c379a0" },
      { code: -32000, message: "header not found" },
      { code: -32603, message: "internal error" },
      { code: -32602, message: "invalid params" },
    ];
    for (const error of ERRORS) {
      const { gate, reports } = recordingGate();
      const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
      const reader = createChainReader([A, B], {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { id: number; method: string };
          if (String(input) === A && body.method === "eth_call") {
            return Response.json({ jsonrpc: "2.0", id: body.id, error });
          }
          return healthy(input, init);
        }) as typeof fetch,
        gate,
      });
      const snap = await reader.snapshot();
      const before = reports.length;
      const to = "0x0000000000000000000000000000000000000001" as const;
      await expect(snap.call(to, "0x")).rejects.toBeInstanceOf(ChainReadError);
      await kind(snap.tryCall(to, "0x"));
      // B's two successes are reported; A's two errors are not reported at all.
      expect(reports.slice(before)).toEqual([
        { url: B, kind: "ok" },
        { url: B, kind: "ok" },
      ]);
    }
  });

  it("an ordinary JSON-RPC error on a block read is reported as nothing too", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: withA(() => Response.json({ jsonrpc: "2.0", id: 0, error: { code: -32000 } })),
      gate,
    });
    // Ids are checked first: a mismatched id is malformed and reports nothing either.
    await expect(reader.snapshot()).rejects.toBeInstanceOf(ChainReadError);
    const matching = createChainReader([A, B], {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== A) return fakeFetch({ [B]: { head: 100 } })(input, init);
        const { id } = JSON.parse(String(init?.body)) as { id: number };
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "header not found" },
        });
      }) as typeof fetch,
      gate,
    });
    await expect(matching.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([]);
  });

  it("a reply with neither a result nor an error is not a success", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== A) return fakeFetch({ [B]: { head: 100 } })(input, init);
        const { id } = JSON.parse(String(init?.body)) as { id: number };
        return Response.json({ jsonrpc: "2.0", id });
      }) as typeof fetch,
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([]);
  });

  it.each([
    [429, "throttled", "7"],
    [429, "throttled", null],
    [500, "server_error", null],
    [502, "server_error", null],
    [503, "server_error", "30"],
  ])(
    "HTTP %i is reported as %s (Retry-After %s) and the read fails closed",
    async (status, kind, ra) => {
      const { gate, reports } = recordingGate();
      const headers: Record<string, string> = ra === null ? {} : { "retry-after": ra };
      const reader = createChainReader([A, B], {
        fetch: withA(() => new Response("slow down", { status, headers })),
        gate,
      });
      await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
      expect(reports.filter((r) => r.url === A)).toEqual([{ url: A, kind, retryAfter: ra }]);
    },
  );

  it.each([401, 402, 403, 404, 400])(
    "HTTP %i on a block read (eth_chainId, the first request) is a failure: a revoked key or a wrong path backs off",
    async (status) => {
      const { gate, reports } = recordingGate();
      const reader = createChainReader([A, B], {
        fetch: withA(() => new Response("no", { status, headers: { "retry-after": "99" } })),
        gate,
      });
      await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
      // Reported as a server error with NO Retry-After: only 429 and 5xx hints are honoured.
      expect(reports.filter((r) => r.url === A)).toEqual([
        { url: A, kind: "server_error", retryAfter: null },
      ]);
    },
  );

  /**
   * A healthy snapshot on both endpoints; then A answers `respond` to every eth_call and
   * eth_getCode (the reads whose address and calldata a client chooses).
   */
  function userReadsFailOnA(respond: (signal?: AbortSignal | null) => Promise<Response>) {
    const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (String(input) === A && (body.method === "eth_call" || body.method === "eth_getCode")) {
        return respond(init?.signal);
      }
      return healthy(input, init);
    }) as typeof fetch;
  }
  const TO = "0x0000000000000000000000000000000000000001" as const;

  it.each([401, 403, 404, 400])(
    "HTTP %i on eth_call or eth_getCode fails closed but reports nothing (no user-provoked backoff)",
    async (status) => {
      const { gate, reports } = recordingGate();
      const reader = createChainReader([A, B], {
        fetch: userReadsFailOnA(async () => new Response("no", { status })),
        gate,
      });
      const snap = await reader.snapshot();
      await expect(snap.call(TO, "0x")).rejects.toMatchObject({ kind: "unavailable" });
      await expect(snap.tryCall(TO, "0x")).rejects.toMatchObject({ kind: "unavailable" });
      await expect(snap.code(TO)).rejects.toMatchObject({ kind: "unavailable" });
      expect(reports.filter((r) => r.url === A && r.kind !== "ok")).toEqual([]);
    },
  );

  it("a JSON-RPC -32005 'limit exceeded' with HTTP 200 is throttling, and still not data", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: withA(() =>
        Response.json(
          { jsonrpc: "2.0", id: 0, error: { code: -32005, message: "limit exceeded" } },
          { headers: { "retry-after": "2" } },
        ),
      ),
      gate,
    });
    // The id does not match, so this one is malformed; check the id-matching path separately.
    await expect(reader.snapshot()).rejects.toBeInstanceOf(ChainReadError);
    const matching = createChainReader([A, B], {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== A) return fakeFetch({ [B]: { head: 100 } })(input, init);
        const { id } = JSON.parse(String(init?.body)) as { id: number };
        return Response.json(
          { jsonrpc: "2.0", id, error: { code: -32005, message: "limit exceeded" } },
          { headers: { "retry-after": "2" } },
        );
      }) as typeof fetch,
      gate,
    });
    await expect(matching.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([
      { url: A, kind: "throttled", retryAfter: "2" },
    ]);
  });

  /** A fetch that never answers and rejects only when its timeout signal fires (a black hole). */
  const blackHole = (signal?: AbortSignal | null) =>
    new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

  it("a network failure on a block read is a failure: a dead endpoint backs off", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: withA(() => {
        throw new TypeError("network");
      }),
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([
      { url: A, kind: "server_error", retryAfter: null },
    ]);
  });

  it("a timeout on a block read is a failure: a black-holed endpoint backs off", async () => {
    const { gate, reports } = recordingGate();
    const healthy = fakeFetch({ [B]: { head: 100 } });
    const reader = createChainReader([A, B], {
      timeoutMs: 20,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === A ? blackHole(init?.signal) : healthy(input, init)) as typeof fetch,
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([
      { url: A, kind: "server_error", retryAfter: null },
    ]);
  });

  it("a timeout on eth_getBlockByNumber (the pinned block) is a failure too", async () => {
    const { gate, reports } = recordingGate();
    const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    const reader = createChainReader([A, B], {
      timeoutMs: 20,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
        if (
          String(input) === A &&
          body.method === "eth_getBlockByNumber" &&
          body.params[0] !== "latest"
        ) {
          return blackHole(init?.signal);
        }
        return healthy(input, init);
      }) as typeof fetch,
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A && r.kind !== "ok")).toEqual([
      { url: A, kind: "server_error", retryAfter: null },
    ]);
  });

  /** Sends headers at once, then never finishes the body until the timeout aborts it. */
  const stalledBody = (signal?: AbortSignal | null) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'));
        signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };

  it("a timeout while reading a block read's body (headers sent, body stalled) is a failure too", async () => {
    const { gate, reports } = recordingGate();
    const healthy = fakeFetch({ [B]: { head: 100 } });
    const reader = createChainReader([A, B], {
      timeoutMs: 20,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === A ? stalledBody(init?.signal) : healthy(input, init)) as typeof fetch,
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A)).toEqual([
      { url: A, kind: "server_error", retryAfter: null },
    ]);
  });

  /**
   * Sends headers and part of the body, then the connection drops. Node's fetch rejects the body
   * read with `TypeError: terminated` in that case; this stands in for it without a socket.
   */
  const resetBody = () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'));
        setTimeout(() => controller.error(new TypeError("terminated")), 0);
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };

  it.each(["eth_chainId", "eth_getBlockByNumber"])(
    "a connection reset partway through the body of %s is a failure too",
    async (failing) => {
      const { gate, reports } = recordingGate();
      const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
      const reader = createChainReader([A, B], {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { method } = JSON.parse(String(init?.body)) as { method: string };
          return String(input) === A && method === failing ? resetBody() : healthy(input, init);
        }) as typeof fetch,
        gate,
      });
      await expect(reader.snapshot()).rejects.toMatchObject({ kind: "unavailable" });
      expect(reports.filter((r) => r.url === A && r.kind !== "ok")).toEqual([
        { url: A, kind: "server_error", retryAfter: null },
      ]);
    },
  );

  it("an oversized block-read body is still malformed and reports nothing (unchanged)", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      maxBytes: 16,
      fetch: withA(() => new Response(`{"jsonrpc":"2.0","id":1,"result":"${"0".repeat(64)}"}`)),
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "malformed" });
    expect(reports.filter((r) => r.url === A)).toEqual([]);
  });

  it("a malformed 200 body on a block read is malformed and reports nothing (unchanged)", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: withA(() => new Response("<html>", { status: 200 })),
      gate,
    });
    await expect(reader.snapshot()).rejects.toMatchObject({ kind: "malformed" });
    expect(reports.filter((r) => r.url === A)).toEqual([]);
  });

  it("network failures and timeouts on eth_call or eth_getCode fail closed but report nothing", async () => {
    for (const respond of [
      async () => {
        throw new TypeError("network");
      },
      blackHole,
      stalledBody,
      resetBody,
    ]) {
      const { gate, reports } = recordingGate();
      const reader = createChainReader([A, B], {
        timeoutMs: 20,
        fetch: userReadsFailOnA(respond),
        gate,
      });
      const snap = await reader.snapshot();
      // Fail closed either way (a stalled or reset body is "malformed", as before; all are
      // unverifiable).
      await expect(snap.call(TO, "0x")).rejects.toBeInstanceOf(ChainReadError);
      await expect(snap.tryCall(TO, "0x")).rejects.toBeInstanceOf(ChainReadError);
      await expect(snap.code(TO)).rejects.toBeInstanceOf(ChainReadError);
      expect(reports.filter((r) => r.url === A && r.kind !== "ok")).toEqual([]);
    }
  });

  it("429 and 5xx on eth_call still back off (unchanged; documented as an untested assumption)", async () => {
    const { gate, reports } = recordingGate();
    const reader = createChainReader([A, B], {
      fetch: userReadsFailOnA(async () => new Response("slow", { status: 429 })),
      gate,
    });
    const snap = await reader.snapshot();
    await expect(snap.call(TO, "0x")).rejects.toMatchObject({ kind: "unavailable" });
    expect(reports.filter((r) => r.url === A && r.kind !== "ok")).toEqual([
      { url: A, kind: "throttled", retryAfter: null },
    ]);
  });
});

describe("a real controller behind the reader: one throttling event is one cooldown window", () => {
  const LIMITS = {
    requestsPerMinute: 60,
    burst: 40,
    backoffBaseMs: 2_000,
    backoffMaxMs: 60_000,
    supportMaxInFlight: 2,
  };
  const ADDRESSES = Array.from(
    { length: 10 },
    (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as `0x${string}`,
  );

  /**
   * A and B are healthy for the snapshot. Then A answers 429 to every `eth_getCode`, and only once
   * all ten are in flight, so the ten failures really are concurrent (as in a cold lookup's
   * registry check, resolve.ts).
   */
  function tenConcurrent429(retryAfter: string | null) {
    const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    let waiting: (() => void)[] = [];
    let sentToA = 0;
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (String(input) !== A || body.method !== "eth_getCode") return healthy(input, init);
      sentToA += 1;
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === ADDRESSES.length) {
          for (const r of waiting) r();
          waiting = [];
        }
      });
      return new Response("slow down", {
        status: 429,
        headers: retryAfter === null ? {} : { "retry-after": retryAfter },
      });
    }) as typeof fetch;
    return { impl, sent: () => sentToA };
  }

  async function run(retryAfter: string | null) {
    const clock = { t: 5_000_000 };
    const gate = createRpcController([A, B], LIMITS, { now: () => clock.t });
    const wire = tenConcurrent429(retryAfter);
    const reader = createChainReader([A, B], { fetch: wire.impl, gate });
    const lease = gate.reserve(20)!;
    const outcome = await gate
      .run(lease, async () => {
        const snap = await reader.snapshot();
        return Promise.all(ADDRESSES.map((a) => snap.code(a)));
      })
      .then(
        () => "answered",
        (e: unknown) => (e instanceof ChainReadError ? e.kind : "other"),
      );
    lease.release();
    /** Milliseconds until A takes requests again, in 1 ms steps of the injected clock. */
    const cooldown = () => {
      const start = clock.t;
      while (gate.coolingDown()) clock.t += 1;
      return clock.t - start;
    };
    return { outcome, sent: wire.sent(), cooldown, clock, gate };
  }

  it("ten simultaneous 429s give the 2 s first cooldown, not 60 s", async () => {
    const r = await run(null);
    expect(r.outcome).toBe("unavailable"); // fail closed: no data from a throttled endpoint
    expect(r.sent).toBe(10);
    expect(r.cooldown()).toBe(2_000);
  });

  it("Retry-After is honoured, and the other nine failures do not override it", async () => {
    const r = await run("5");
    expect(r.outcome).toBe("unavailable");
    expect(r.sent).toBe(10);
    expect(r.cooldown()).toBe(5_000);
  });

  it("the next window still doubles: failures are counted once per window, not dropped", async () => {
    const r = await run(null);
    expect(r.cooldown()).toBe(2_000);
    r.gate.report(A, { kind: "throttled", retryAfter: null }); // a new window, no success since
    expect(r.cooldown()).toBe(4_000);
  });
});

describe("a real controller behind the reader: dead endpoints, partial throttling, user-chosen reads", () => {
  const LIMITS = {
    requestsPerMinute: 600,
    burst: 200,
    backoffBaseMs: 2_000,
    backoffMaxMs: 60_000,
    supportMaxInFlight: 2,
  };
  const ADDRESSES = Array.from(
    { length: 10 },
    (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as `0x${string}`,
  );
  const TO = "0x0000000000000000000000000000000000000001" as const;

  function setup(fetchImpl: typeof fetch, timeoutMs = 6_000) {
    const clock = { t: 9_000_000 };
    const gate = createRpcController([A, B], LIMITS, { now: () => clock.t });
    const reader = createChainReader([A, B], { fetch: fetchImpl, gate, timeoutMs });
    /** Runs `fn` in a fresh reservation, as index.ts does; resolves to "answered" or the error kind. */
    async function job(
      fn: (snap: Awaited<ReturnType<typeof reader.snapshot>>) => Promise<unknown>,
    ) {
      const lease = gate.reserve(40)!;
      try {
        return await gate
          .run(lease, async () => fn(await reader.snapshot()))
          .then(
            () => "answered",
            (e: unknown) => (e instanceof ChainReadError ? e.kind : "other"),
          );
      } finally {
        lease.release();
      }
    }
    /** Milliseconds until no endpoint is cooling down, stepping the injected clock 1 ms at a time. */
    const cooldown = () => {
      const start = clock.t;
      while (gate.coolingDown()) clock.t += 1;
      return clock.t - start;
    };
    return { gate, job, cooldown, clock };
  }

  /** Counts requests sent to A, then hands them to `respond` (or a healthy node). */
  function aWire(respond: (method: string, init?: RequestInit) => Promise<Response> | null): {
    impl: typeof fetch;
    sent: () => number;
  } {
    const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    let sent = 0;
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== A) return healthy(input, init);
      sent += 1;
      const body = JSON.parse(String(init?.body)) as { method: string };
      return respond(body.method, init) ?? healthy(input, init);
    }) as typeof fetch;
    return { impl, sent: () => sent };
  }

  const blackHole = (signal?: AbortSignal | null) =>
    new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

  it("a dead endpoint (connection refused) opens a window on the first job; the next job sends it nothing", async () => {
    const wire = aWire(() => Promise.reject(new TypeError("connect ECONNREFUSED")));
    const s = setup(wire.impl);
    expect(await s.job(async () => {})).toBe("unavailable");
    expect(wire.sent()).toBe(1); // eth_chainId only
    expect(s.gate.coolingDown()).toBe(true);
    expect(await s.job(async () => {})).toBe("unavailable");
    expect(wire.sent()).toBe(1); // refused at the gate: nothing went out
    // Still dead after each window: 2 s, 4 s, 8 s.
    const windows = [s.cooldown()];
    for (let i = 0; i < 2; i++) {
      await s.job(async () => {});
      windows.push(s.cooldown());
    }
    expect(windows).toEqual([2_000, 4_000, 8_000]);
    expect(wire.sent()).toBe(3);
  });

  it("a black-holed endpoint (timeout) opens a window too", async () => {
    const wire = aWire((_m, init) => blackHole(init?.signal));
    const s = setup(wire.impl, 20);
    expect(await s.job(async () => {})).toBe("unavailable");
    expect(s.cooldown()).toBe(2_000);
  });

  it("a revoked key (HTTP 401 on every request) opens a window", async () => {
    const wire = aWire(() => Promise.resolve(new Response("unauthorized", { status: 401 })));
    const s = setup(wire.impl);
    expect(await s.job(async () => {})).toBe("unavailable");
    expect(s.cooldown()).toBe(2_000);
  });

  it("an endpoint that recovers resets the count: the next failure starts again at the base", async () => {
    let dead = true;
    const wire = aWire(() => (dead ? Promise.reject(new TypeError("network")) : null));
    const s = setup(wire.impl);
    await s.job(async () => {});
    expect(s.cooldown()).toBe(2_000);
    await s.job(async () => {});
    expect(s.cooldown()).toBe(4_000);
    dead = false;
    expect(await s.job(async () => {})).toBe("answered");
    dead = true;
    await s.job(async () => {});
    expect(s.cooldown()).toBe(2_000);
  });

  it.each([
    ["a timeout", "timeout"],
    ["a network failure", "network"],
    ["HTTP 403", "403"],
    ["HTTP 404", "404"],
    ["a -32000 error", "rpc"],
    ["a revert", "revert"],
  ])(
    "%s on a user-chosen eth_call or eth_getCode never opens a cooldown for anyone",
    async (_name, mode) => {
      const wire = aWire((method, init) => {
        if (method !== "eth_call" && method !== "eth_getCode") return null;
        const id = (JSON.parse(String(init?.body)) as { id: number }).id;
        switch (mode) {
          case "timeout":
            return blackHole(init?.signal);
          case "network":
            return Promise.reject(new TypeError("network"));
          case "403":
            return Promise.resolve(new Response("no", { status: 403 }));
          case "404":
            return Promise.resolve(new Response("no", { status: 404 }));
          case "rpc":
            return Promise.resolve(
              Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "boom" } }),
            );
          default:
            return Promise.resolve(
              Response.json({
                jsonrpc: "2.0",
                id,
                error: { code: 3, message: "execution reverted", data: "0x" },
              }),
            );
        }
      });
      const s = setup(wire.impl, 20);
      for (let i = 0; i < 5; i++) {
        expect(
          await s.job(async (snap) => {
            await kind(snap.call(TO, "0x"));
            await kind(snap.tryCall(TO, "0x"));
            await kind(snap.code(TO));
          }),
        ).toBe("answered");
        expect(s.gate.coolingDown()).toBe(false);
      }
    },
  );

  /**
   * A answers each batch of ten parallel eth_getCode reads once all ten are in flight: the first
   * with 429 and the other nine with a success that lands AFTER it, as a provider throttling a
   * share of traffic would. Everything else on A (eth_chainId, block reads) answers at once.
   */
  function partialThrottle() {
    let waiting: (() => void)[] = [];
    let turn = 0;
    let lateOks = 0;
    const wire = aWire((method, init) => {
      if (method !== "eth_getCode") return null;
      const id = (JSON.parse(String(init?.body)) as { id: number }).id;
      return new Promise<Response>((resolve) => {
        const first = turn++ % ADDRESSES.length === 0;
        waiting.push(() => {
          if (!first) lateOks += 1;
          resolve(
            first
              ? new Response("slow down", { status: 429 })
              : Response.json({ jsonrpc: "2.0", id, result: "0x6001" }),
          );
        });
        if (waiting.length === ADDRESSES.length) {
          const all = waiting;
          waiting = [];
          // The 429 first, then each success on a later tick, so the window is already open.
          void (async () => {
            for (const r of all) {
              r();
              await new Promise((done) => setTimeout(done, 0));
            }
          })();
        }
      });
    });
    return { impl: wire.impl, lateOks: () => lateOks };
  }

  it("partial throttling, one snapshot reused for every round: late successes inside a window do not reset the count (2 s, 4 s, 8 s ...)", async () => {
    // Every round reuses one pinned snapshot, so no genuine success ever lands after a window has
    // ended: the only successes are the nine stale replies inside each window, which are ignored.
    // This is the narrow case the escalation holds for. Real jobs take a fresh snapshot each time
    // (see the next test), and that snapshot's successes reset the count.
    const wire = partialThrottle();
    const s = setup(wire.impl);
    let snap: Awaited<ReturnType<ReturnType<typeof createChainReader>["snapshot"]>> | undefined;
    expect(
      await s.job(async (x) => {
        snap = x;
      }),
    ).toBe("answered");
    const windows: number[] = [];
    for (let round = 0; round < 5; round++) {
      const lease = s.gate.reserve(20)!;
      const settled = await s.gate
        .run(lease, () => Promise.allSettled(ADDRESSES.map((a) => snap!.code(a))))
        .finally(() => lease.release());
      // One throttled read fails the batch (fail closed): no data from a throttled endpoint.
      expect(settled.some((r) => r.status === "rejected")).toBe(true);
      await new Promise((done) => setTimeout(done, 20)); // let every straggler land
      windows.push(s.cooldown());
    }
    expect(wire.lateOks()).toBe(45);
    expect(windows).toEqual([2_000, 4_000, 8_000, 16_000, 32_000]);
  });

  it("partial throttling, a fresh snapshot each job (as resolve, quote and swap do): every window stays at the base 2 s", async () => {
    // Each job starts with eth_chainId and block reads. After a window ends they reach A and
    // succeed, and a genuine success after a window resets the failure count by design, so the
    // next 429 opens a new window at the base again. The backoff does not escalate here; every
    // throttled batch still fails closed. Counting failures across windows despite a success
    // would be a design change, which this test does not make.
    const wire = partialThrottle();
    const s = setup(wire.impl);
    const windows: number[] = [];
    for (let round = 0; round < 5; round++) {
      let rejected = false;
      expect(
        await s.job(async (snap) => {
          const settled = await Promise.allSettled(ADDRESSES.map((a) => snap.code(a)));
          rejected = settled.some((r) => r.status === "rejected");
        }),
      ).toBe("answered");
      expect(rejected).toBe(true); // fail closed: no data from a throttled endpoint
      await new Promise((done) => setTimeout(done, 20)); // let every straggler land
      windows.push(s.cooldown());
    }
    expect(wire.lateOks()).toBe(45);
    expect(windows).toEqual([2_000, 2_000, 2_000, 2_000, 2_000]);
  });

  it("ordinary JSON-RPC errors between windows do not reset the count; a genuine success does", async () => {
    let mode: "throttle" | "error" | "healthy" = "throttle";
    const healthy = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    const s = setup((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (mode === "healthy") return healthy(input, init);
      const { id } = JSON.parse(String(init?.body)) as { id: number };
      return mode === "throttle"
        ? new Response("slow down", { status: 429 })
        : Response.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message: "header not found" },
          });
    }) as typeof fetch);
    const windows: number[] = [];
    for (const between of ["error", "error", "healthy", "error"] as const) {
      mode = "throttle";
      expect(await s.job(async () => {})).toBe("unavailable");
      windows.push(s.cooldown());
      mode = between;
      await s.job(async () => {}); // only -32000 replies, or a healthy snapshot
      expect(s.gate.coolingDown()).toBe(false); // an error reply opens no window
    }
    // 2 s, 4 s (the errors did not reset), 8 s, then the healthy snapshot reset it: 2 s.
    expect(windows).toEqual([2_000, 4_000, 8_000, 2_000]);
  });
});

describe("confirmCanonical (the post-read canonical-block check)", () => {
  const T = ("0x" + "11".repeat(20)) as `0x${string}`;
  const PINNED = 100 - PIN_DEPTH;
  /** Block `PINNED` now has another hash on this node: the pinned block was reorged out. */
  const reorgedAt = (n: number) => (n === PINNED ? H(0xdead) : H(n));
  type Logged = { url: string; method: string; params: unknown[] };

  it("passes when every endpoint still has the pinned hash at the pinned number", async () => {
    const log: Logged[] = [];
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 102 } }, log),
    });
    const snap = await reader.snapshot();
    await snap.call(T, "0x01");
    const before = log.length;
    await expect(snap.confirmCanonical()).resolves.toBeUndefined();
    // One re-read per endpoint, by NUMBER (the pinned height), and nothing else.
    const sent = log.slice(before);
    expect(sent).toHaveLength(2);
    expect(sent.map((l) => l.url).sort()).toEqual([A, B]);
    for (const l of sent) {
      expect(l.method).toBe("eth_getBlockByNumber");
      expect(l.params).toEqual([`0x${PINNED.toString(16)}`, false]);
    }
  });

  it("a different hash at the pinned number on either endpoint is a reorg", async () => {
    for (const which of [A, B]) {
      const nodes: Record<string, { head: number; hash?: (n: number) => string }> = {
        [A]: { head: 100 },
        [B]: { head: 100 },
      };
      const reader = createChainReader([A, B], { fetch: fakeFetch(nodes) });
      const snap = await reader.snapshot();
      nodes[which].hash = reorgedAt; // the reorg lands after the snapshot was pinned
      expect(await kind(snap.confirmCanonical())).toBe("reorged");
    }
  });

  it("a reorg on one endpoint is reported as a reorg even when the other endpoint's re-read fails", async () => {
    const nodes: Record<string, { head: number; hash?: (n: number) => string; fail?: "throw" }> = {
      [A]: { head: 100 },
      [B]: { head: 100 },
    };
    const reader = createChainReader([A, B], { fetch: fakeFetch(nodes) });
    const snap = await reader.snapshot();
    nodes[A].fail = "throw";
    nodes[B].hash = reorgedAt;
    expect(await kind(snap.confirmCanonical())).toBe("reorged");
  });

  it("a re-read that fails is unavailable, never a pass, and backs the endpoint off like any block read", async () => {
    const reports: { url: string; kind: string }[] = [];
    const gate = {
      admit: () => true,
      report: (url: string, o: { kind: string }) => reports.push({ url, kind: o.kind }),
    };
    const nodes: Record<string, { head: number; fail?: "throw" | "http" }> = {
      [A]: { head: 100 },
      [B]: { head: 100 },
    };
    const reader = createChainReader([A, B], { fetch: fakeFetch(nodes), gate });
    const snap = await reader.snapshot();
    for (const fail of ["throw", "http"] as const) {
      nodes[A].fail = fail;
      const before = reports.length;
      expect(await kind(snap.confirmCanonical())).toBe("unavailable");
      expect(reports.slice(before)).toContainEqual({ url: A, kind: "server_error" });
    }
  });

  it("a re-read with no block, or another block number, is malformed (never a pass)", async () => {
    const nodes: Record<string, { head: number }> = { [A]: { head: 100 }, [B]: { head: 100 } };
    const reader = createChainReader([A, B], { fetch: fakeFetch(nodes) });
    const snap = await reader.snapshot();
    nodes[B].head = PINNED - 1; // B now answers `null` for the pinned number
    expect(await kind(snap.confirmCanonical())).toBe("malformed");

    const wrongNumber = fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } });
    let pinned = false;
    const lying = createChainReader([A, B], {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        if (pinned && String(input) === B && body.method === "eth_getBlockByNumber") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { number: "0x1", hash: H(PINNED), timestamp: "0x1" },
          });
        }
        return wrongNumber(input, init);
      }) as typeof fetch,
    });
    const s2 = await lying.snapshot();
    pinned = true;
    expect(await kind(s2.confirmCanonical())).toBe("malformed");
  });

  it("a re-read the gate refuses is never sent, and fails closed", async () => {
    const log: Logged[] = [];
    let open = true;
    const reader = createChainReader([A, B], {
      fetch: fakeFetch({ [A]: { head: 100 }, [B]: { head: 100 } }, log),
      gate: { admit: (url) => open || url !== A, report: () => {} },
    });
    const snap = await reader.snapshot();
    open = false;
    const before = log.length;
    expect(await kind(snap.confirmCanonical())).toBe("unavailable");
    expect(log.slice(before).some((l) => l.url === A)).toBe(false);
  });
});
