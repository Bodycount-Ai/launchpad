import { describe, expect, it } from "vitest";
import { PIN_DEPTH, createTxReader } from "./chain-rpc";
import { ChainReadError } from "./reader";
import { JOB_COST } from "./rpc-budget";
import { REGISTRY } from "./registry";
import { parseReceiptAnswer, parseTransactionAnswer, type TxObservation } from "./tx-answer";
import { TRANSFER_TOPIC, isPreparedBuy, receivedBy, txState } from "./tx-status";
import { ETH_001, SENDER, caseFor, fixture } from "./__testing__/swap-world";

/** Phase 4.5b PR A (D7, D8): following a buy the person's wallet sent, by read-only methods. */
const HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
const BLOCK_HASH = `0x${"12".repeat(32)}`;
const ROUTER = REGISTRY.universalRouter.address.toLowerCase();
const TOKEN = fixture.token.toLowerCase() as `0x${string}`;
const ACCOUNT = SENDER.toLowerCase() as `0x${string}`;
const OTHER = "0x00000000000000000000000000000000000abc12" as `0x${string}`;
const CALLDATA = caseFor(ETH_001).calldata;
const pad = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;

const rawTx = (over: Record<string, unknown> = {}) => ({
  hash: HASH,
  from: SENDER,
  to: REGISTRY.universalRouter.address,
  value: `0x${BigInt(ETH_001).toString(16)}`,
  input: CALLDATA,
  blockHash: BLOCK_HASH,
  blockNumber: "0x64",
  nonce: "0x1", // extra fields are ignored
  ...over,
});
const transferLog = (to: string, amount: bigint, address: string = TOKEN) => ({
  address,
  topics: [TRANSFER_TOPIC, pad(ROUTER), pad(to)],
  data: word(amount),
});
const rawReceipt = (over: Record<string, unknown> = {}) => ({
  transactionHash: HASH,
  blockHash: BLOCK_HASH,
  blockNumber: "0x64",
  status: "0x1",
  logs: [transferLog(ACCOUNT, BigInt(500))],
  ...over,
});

const kind = (f: () => unknown) => {
  try {
    f();
    return "ok";
  } catch (e) {
    return e instanceof ChainReadError ? e.kind : "other";
  }
};

describe("parseTransactionAnswer / parseReceiptAnswer", () => {
  it("normalises a transaction and a receipt", () => {
    expect(parseTransactionAnswer(rawTx())).toEqual({
      hash: HASH,
      from: ACCOUNT,
      to: ROUTER,
      value: ETH_001,
      input: CALLDATA.toLowerCase(),
      blockHash: BLOCK_HASH,
      blockNumber: "100",
    });
    expect(parseReceiptAnswer(rawReceipt())).toMatchObject({
      blockNumber: "100",
      succeeded: true,
      logs: [{ address: TOKEN }],
    });
    expect(parseReceiptAnswer(rawReceipt({ status: "0x0" }))?.succeeded).toBe(false);
  });

  it("null is an unknown hash or a missing receipt, never an error", () => {
    expect(parseTransactionAnswer(null)).toBeNull();
    expect(parseReceiptAnswer(null)).toBeNull();
  });

  it("a pending transaction has neither block field", () => {
    const p = parseTransactionAnswer(rawTx({ blockHash: null, blockNumber: null }));
    expect(p).toMatchObject({ blockHash: null, blockNumber: null });
  });

  it.each([
    ["only a block hash", rawTx({ blockNumber: null })],
    ["only a block number", rawTx({ blockHash: null })],
    ["a bad sender", rawTx({ from: "0x12" })],
    ["a non-hex input", rawTx({ input: "0xzz" })],
    ["a leading-zero value", rawTx({ value: "0x01" })],
    ["a string", "0xdead"],
  ])("refuses a transaction with %s", (_, value) => {
    expect(kind(() => parseTransactionAnswer(value))).toBe("malformed");
  });

  it.each([
    ["an unknown status", rawReceipt({ status: "0x2" })],
    [
      "a removed log",
      rawReceipt({ logs: [{ ...transferLog(ACCOUNT, BigInt(1)), removed: true }] }),
    ],
    ["too many logs", rawReceipt({ logs: Array(65).fill(transferLog(ACCOUNT, BigInt(1))) })],
    [
      "too many topics",
      rawReceipt({ logs: [{ address: TOKEN, topics: Array(5).fill(HASH), data: "0x" }] }),
    ],
  ])("refuses a receipt with %s", (_, value) => {
    expect(kind(() => parseReceiptAnswer(value))).toBe("malformed");
  });
});

describe("isPreparedBuy", () => {
  const tx = parseTransactionAnswer(rawTx())!;
  it("accepts the recorded buy from its sender", () => {
    expect(isPreparedBuy(tx, ACCOUNT, TOKEN)).toBe(true);
  });
  it.each([
    ["another sender", { ...tx, from: OTHER }],
    ["another target", { ...tx, to: OTHER }],
    ["a contract creation", { ...tx, to: null }],
    ["a different value", { ...tx, value: "1" }],
    ["another selector", { ...tx, input: `0x12345678${tx.input.slice(10)}` as `0x${string}` }],
    ["truncated calldata", { ...tx, input: tx.input.slice(0, 200) as `0x${string}` }],
  ])("refuses %s", (_, t) => {
    expect(isPreparedBuy(t, ACCOUNT, TOKEN)).toBe(false);
  });
  it("refuses another token", () => {
    expect(isPreparedBuy(tx, ACCOUNT, OTHER)).toBe(false);
  });
});

describe("receivedBy", () => {
  it("sums only Transfer logs of the token to the account", () => {
    const r = parseReceiptAnswer(
      rawReceipt({
        logs: [
          transferLog(ACCOUNT, BigInt(7)),
          transferLog(ACCOUNT, BigInt(3)),
          transferLog(OTHER, BigInt(1000)),
          transferLog(ACCOUNT, BigInt(1000), OTHER),
          { ...transferLog(ACCOUNT, BigInt(1000)), topics: [HASH, pad(ROUTER), pad(ACCOUNT)] },
        ],
      }),
    )!;
    expect(receivedBy(r, ACCOUNT, TOKEN)).toBe(BigInt(10));
  });
});

describe("txState", () => {
  const tx = parseTransactionAnswer(rawTx())!;
  const receipt = parseReceiptAnswer(rawReceipt())!;
  const at = (over: Partial<TxObservation>) =>
    txState(
      { tx, receipt, canonical: true, head: BigInt(100 + PIN_DEPTH - 1), ...over },
      HASH,
      ACCOUNT,
      TOKEN,
    );

  it("confirmed: a successful canonical receipt PIN_DEPTH deep with tokens received", () => {
    expect(at({})).toEqual({
      status: "observed",
      hash: HASH,
      token: TOKEN,
      account: ACCOUNT,
      state: "confirmed",
      blockNumber: 100,
      confirmations: PIN_DEPTH,
      received: "500",
      requiredConfirmations: PIN_DEPTH,
    });
  });
  it("included: not deep enough yet", () => {
    expect(at({ head: BigInt(100) })).toMatchObject({ state: "included", confirmations: 1 });
  });
  it("included, never confirmed, when no tokens reached the account", () => {
    const none = parseReceiptAnswer(rawReceipt({ logs: [] }))!;
    expect(at({ receipt: none, head: BigInt(200) })).toMatchObject({
      state: "included",
      received: "0",
    });
  });
  it("failed: a reverted receipt", () => {
    const failed = parseReceiptAnswer(rawReceipt({ status: "0x0" }))!;
    expect(at({ receipt: failed })).toMatchObject({ state: "failed", blockNumber: 100 });
  });
  it("not_canonical: the receipt's block is no longer the chain's", () => {
    expect(at({ canonical: false })).toMatchObject({ state: "not_canonical" });
  });
  it("pending: known but not in a block, or no receipt yet", () => {
    expect(at({ tx: { ...tx, blockHash: null, blockNumber: null }, receipt: null })).toMatchObject({
      state: "pending",
    });
    expect(at({ receipt: null })).toMatchObject({ state: "pending" });
  });
  it("not_found and mismatch", () => {
    expect(at({ tx: null, receipt: null })).toMatchObject({ state: "not_found" });
    expect(at({ tx: { ...tx, from: OTHER } })).toMatchObject({ state: "mismatch" });
  });
});

const FORK = "http://127.0.0.1:8545/";
const SECOND = "http://localhost:8546/";

interface FakeNode {
  chainId?: string;
  head?: number;
  tx?: unknown;
  receipt?: unknown;
  hashAt?: (n: number) => string;
  error?: string;
  /** Phase 4.5b PR C: the account's balance / nonce, by the block parameter's JSON. */
  balance?: (block: string) => string;
  nonce?: (block: string) => string;
  seen?: unknown[][];
}

function fakeFetch(nodes: Record<string, FakeNode>, log: string[] = []) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const node = nodes[String(input)];
    const body = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
      params: unknown[];
    };
    log.push(body.method);
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (node.error === body.method) {
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "x" } });
    }
    switch (body.method) {
      case "eth_chainId":
        return reply(node.chainId ?? "0x7a69");
      case "eth_getBlockByNumber": {
        const tag = body.params[0] as string;
        const n = tag === "latest" ? (node.head ?? 110) : parseInt(tag, 16);
        return reply({
          number: `0x${n.toString(16)}`,
          hash: (node.hashAt ?? (() => BLOCK_HASH))(n),
          timestamp: "0x3e8",
        });
      }
      case "eth_getTransactionByHash":
        return reply(node.tx === undefined ? rawTx() : node.tx);
      case "eth_getTransactionReceipt":
        return reply(node.receipt === undefined ? rawReceipt() : node.receipt);
      case "eth_getBalance":
        node.seen?.push(body.params);
        return reply((node.balance ?? (() => "0x0"))(JSON.stringify(body.params[1])));
      case "eth_getTransactionCount":
        node.seen?.push(body.params);
        return reply((node.nonce ?? (() => "0x0"))(JSON.stringify(body.params[1])));
      default:
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "no" },
        });
    }
  }) as typeof fetch;
}

const fork = (nodes: Record<string, FakeNode>, log?: string[]) =>
  createTxReader(Object.keys(nodes), {
    fetch: fakeFetch(nodes, log),
    chainId: 31337,
    minEndpoints: 1,
  });

describe("createTxReader", () => {
  it("reads the chain id, head, transaction, receipt and the receipt's block, nothing else", async () => {
    const log: string[] = [];
    const obs = await fork({ [FORK]: {} }, log).observe(HASH);
    expect(obs.canonical).toBe(true);
    expect(obs.head).toBe(BigInt(110));
    expect(obs.tx?.from).toBe(ACCOUNT);
    expect(obs.receipt?.blockNumber).toBe("100");
    expect(log).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getTransactionByHash",
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
    ]);
    // the status job's reservation covers its longest path
    expect(JOB_COST.status).toBeGreaterThanOrEqual(log.length);
  });

  it("an unknown hash is no transaction; a pending one has no receipt read", async () => {
    expect((await fork({ [FORK]: { tx: null } }).observe(HASH)).tx).toBeNull();
    const log: string[] = [];
    const pending = await fork(
      { [FORK]: { tx: rawTx({ blockHash: null, blockNumber: null }) } },
      log,
    ).observe(HASH);
    expect(pending.receipt).toBeNull();
    expect(log).not.toContain("eth_getTransactionReceipt");
  });

  it("not canonical when the block at that height has another hash", async () => {
    const obs = await fork({ [FORK]: { hashAt: () => `0x${"99".repeat(32)}` } }).observe(HASH);
    expect(obs.canonical).toBe(false);
  });

  it("refuses the wrong chain, Base included", async () => {
    await expect(fork({ [FORK]: { chainId: "0x2105" } }).observe(HASH)).rejects.toBeInstanceOf(
      ChainReadError,
    );
  });

  it("refuses an answer for another hash and an RPC error", async () => {
    await expect(
      fork({ [FORK]: { tx: rawTx({ hash: `0x${"cd".repeat(32)}` }) } }).observe(HASH),
    ).rejects.toMatchObject({ kind: "malformed" });
    await expect(
      fork({ [FORK]: { error: "eth_getTransactionReceipt" } }).observe(HASH),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("refuses a malformed hash before any request", async () => {
    const log: string[] = [];
    await expect(fork({ [FORK]: {} }, log).observe("0x12" as `0x${string}`)).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect(log).toEqual([]);
  });

  it("outside fork mode it needs two endpoints, and they must agree", async () => {
    const one = createTxReader([FORK], { fetch: fakeFetch({ [FORK]: { chainId: "0x2105" } }) });
    await expect(one.observe(HASH)).rejects.toMatchObject({ kind: "unavailable" });
    const two = createTxReader([FORK, SECOND], {
      fetch: fakeFetch({
        [FORK]: { chainId: "0x2105" },
        [SECOND]: { chainId: "0x2105", receipt: null },
      }),
    });
    await expect(two.observe(HASH)).rejects.toBeInstanceOf(ChainReadError);
    const agree = createTxReader([FORK, SECOND], {
      fetch: fakeFetch({
        [FORK]: { chainId: "0x2105", head: 120 },
        [SECOND]: { chainId: "0x2105", head: 115 },
      }),
    });
    expect((await agree.observe(HASH)).head).toBe(BigInt(115));
  });
});

describe("createTxReader: balanceChange (Phase 4.5b PR C)", () => {
  const PRIOR = JSON.stringify("0x63");
  const node = (over: Partial<FakeNode> = {}): FakeNode => ({
    balance: (b) => (b === PRIOR ? "0x1000" : "0x3000"),
    nonce: (b) => (b === PRIOR ? "0x7" : "0x8"),
    ...over,
  });

  it("reads balance and nonce at the block before and at the receipt's block, pinned by hash", async () => {
    const log: string[] = [];
    const seen: unknown[][] = [];
    const reader = fork({ [FORK]: node({ seen }) }, log);
    const observed = await reader.observe(HASH);
    log.splice(0);
    await expect(reader.balanceChange(observed, ACCOUNT)).resolves.toEqual({
      weiBefore: BigInt(0x1000),
      weiAfter: BigInt(0x3000),
      sentBefore: BigInt(7),
      sentAfter: BigInt(8),
    });
    expect(log).toEqual([
      "eth_chainId",
      "eth_getBalance",
      "eth_getBalance",
      "eth_getTransactionCount",
      "eth_getTransactionCount",
    ]);
    const pinned = { blockHash: BLOCK_HASH, requireCanonical: true };
    expect(seen).toEqual([
      [ACCOUNT, "0x63"],
      [ACCOUNT, pinned],
      [ACCOUNT, "0x63"],
      [ACCOUNT, pinned],
    ]);
    expect(JOB_COST.sellStatus).toBeGreaterThanOrEqual(5 + log.length);
  });

  it("refuses without a canonical receipt, and before any request", async () => {
    const log: string[] = [];
    const reader = fork({ [FORK]: node() }, log);
    const observed = await reader.observe(HASH);
    log.splice(0);
    await expect(
      reader.balanceChange({ ...observed, canonical: false }, ACCOUNT),
    ).rejects.toMatchObject({ kind: "unavailable" });
    await expect(
      reader.balanceChange({ ...observed, receipt: null }, ACCOUNT),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(log).toEqual([]);
  });

  it("refuses a malformed quantity and endpoints that disagree", async () => {
    const bad = fork({ [FORK]: node({ balance: () => "0x01" }) });
    await expect(bad.balanceChange(await bad.observe(HASH), ACCOUNT)).rejects.toMatchObject({
      kind: "malformed",
    });
    const two = createTxReader([FORK, SECOND], {
      fetch: fakeFetch({
        [FORK]: node({ chainId: "0x2105" }),
        [SECOND]: node({ chainId: "0x2105", nonce: () => "0x9" }),
      }),
    });
    await expect(two.balanceChange(await two.observe(HASH), ACCOUNT)).rejects.toBeInstanceOf(
      ChainReadError,
    );
  });
});
