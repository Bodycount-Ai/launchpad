import "server-only";

import { z } from "zod";
import { TRADE_CHAIN_ID } from "./registry";
import { ChainReadError } from "./reader";
import { isVerifiedSimulation } from "./swap-encode";
import { parseReceiptAnswer, parseTransactionAnswer, type ReceiptLimits } from "./tx-answer";
import type { AccountChange, TxObservation } from "./tx-answer";
import type { RpcGate } from "./rpc-budget";
import type {
  BlockRef,
  CallOutcome,
  ChainReader,
  ChainSnapshot,
  SimulatedTransaction,
} from "./reader";

/**
 * Server-side, READ-ONLY JSON-RPC client for the trade registry. It is the only module (besides
 * the Clanker HTTP client) that makes outbound requests, and the only one on the server that names
 * RPC methods. Like the wallet RPC module it exports no generic request function: `post` is
 * private, the method list is a fixed set of four reads, and the public surface is
 * `createChainReader`, which exposes block pinning (and the re-read that confirms the pin),
 * `eth_call` and `eth_getCode` only. There is no method here that signs or sends a transaction, and
 * tests/guards.ts fails the build if another method name appears in this file.
 *
 * Phase 4.5b PR A adds two more reads (owner decision D8, read-only methods), used only by
 * `createTxReader` to follow a transaction the person's own wallet sent: the transaction by hash
 * and its receipt. Neither sends, signs or changes anything.
 *
 * Trust model: every endpoint is untrusted. Each answer is validated for shape; a snapshot pins a
 * block that every endpoint has and requires them to agree on its hash; every call is made at that
 * exact block on every endpoint and succeeds only if all return identical bytes; and before a job
 * answers, `confirmCanonical` re-reads the pinned height on every endpoint and requires the same
 * hash again. Disagreement or failure is an error, never a best guess.
 */
const METHODS = [
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_call",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  // Phase 4.5b PR C (owner decision D8, read-only): the ETH a sent sell paid the account.
  "eth_getBalance",
  "eth_getTransactionCount",
] as const;
type Method = (typeof METHODS)[number];

export interface ChainRpcOptions {
  timeoutMs: number;
  maxBytes: number;
  fetch: typeof fetch;
  /**
   * Budget and backoff (rpc-budget.ts). When set, every request must be admitted first; a refused
   * request is never sent and fails as `unavailable`. Outcomes are reported back: a genuine
   * success (`result`, no `error`) as ok; 429, 5xx and -32005 as failures on any method; timeouts,
   * network failures and other non-2xx replies as failures on `eth_chainId` and
   * `eth_getBlockByNumber` only; any other JSON-RPC error as nothing. Absent in tests that
   * exercise the wire format only.
   */
  gate?: RpcGate;
  /**
   * The chain every endpoint must report. Default: Base (8453). Only fork mode (fork.ts) sets it,
   * to the local fork's own chain id.
   */
  chainId?: number;
  /**
   * How many endpoints a snapshot needs. Default 2 (independent endpoints must agree). Only fork
   * mode sets 1: a local fork is one node, and fork mode can never run in production.
   */
  minEndpoints?: number;
  /**
   * Receipt bounds for the transaction reader. Default: a swap's (tx-answer.ts). Bodycount's launch
   * status reader passes the wider launch bounds, because a launch deploys a token and a pool.
   */
  receiptLimits?: ReceiptLimits;
}

export const DEFAULT_RPC_OPTIONS: ChainRpcOptions = {
  timeoutMs: 6_000,
  // Contract code is at most ~24.5 KB (EIP-170), which is ~49 KB of hex.
  maxBytes: 256_000,
  fetch: (input, init) => fetch(input, init),
};

const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

const HEX = /^0x(?:[0-9a-f]{2})*$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/;
const HASH = /^0x[0-9a-f]{64}$/;

const block = z.object({
  number: z.string().regex(QUANTITY),
  hash: z.string().regex(HASH),
  timestamp: z.string().regex(QUANTITY),
});

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new ChainReadError("malformed");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ChainReadError("malformed");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

let nextId = 1;

const rateLimitError = z.object({ code: z.literal(-32005) });

/**
 * The two methods every job sends first, with no user input in them: the chain id, and a block by
 * number (the head, or the pinned block worked out from the heads). Only their timeouts, network
 * failures and non-2xx replies start a backoff. `eth_call` and `eth_getCode` carry addresses and
 * calldata a client chose, and backoff is global (every job needs every endpoint), so letting
 * their failures open a window would let one crafted request switch trade reads off for everyone.
 */
const BACKOFF_ON_ANY_FAILURE: ReadonlySet<Method> = new Set([
  "eth_chainId",
  "eth_getBlockByNumber",
]);

/** What an endpoint sent back, after the envelope was validated. */
interface Reply {
  result?: unknown;
  error?: unknown;
}

/** The single place a request leaves this module. PRIVATE (see the header). */
async function send(
  url: string,
  method: Method,
  params: readonly unknown[],
  o: ChainRpcOptions,
): Promise<Reply> {
  if (!(METHODS as readonly string[]).includes(method)) throw new ChainReadError("malformed");
  const gate = o.gate;
  if (gate && !gate.admit(url)) throw new ChainReadError("unavailable");
  const id = nextId++;
  let response: Response;
  try {
    response = await o.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      redirect: "manual", // a 3xx is refused below as !ok; Workers rejects "error"
      cache: "no-store",
      signal: AbortSignal.timeout(o.timeoutMs),
    });
  } catch {
    // A timeout, a refused connection, DNS, a redirect (refused above): no reply at all.
    if (BACKOFF_ON_ANY_FAILURE.has(method)) {
      gate?.report(url, { kind: "server_error", retryAfter: null });
    }
    throw new ChainReadError("unavailable");
  }
  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after");
    if (response.status === 429) {
      gate?.report(url, { kind: "throttled", retryAfter });
    } else if (response.status >= 500) {
      gate?.report(url, { kind: "server_error", retryAfter });
    } else if (BACKOFF_ON_ANY_FAILURE.has(method)) {
      // 401, 403, 404 and the like: a revoked key or a wrong path fails every job the same way.
      gate?.report(url, { kind: "server_error", retryAfter: null });
    }
    void response.body?.cancel();
    throw new ChainReadError("unavailable");
  }
  let json: unknown;
  try {
    json = JSON.parse(await readLimited(response, o.maxBytes));
  } catch (e) {
    // A body that never arrives whole is a black hole too. The timeout also covers the body
    // (TimeoutError / AbortError), and a connection reset after the headers rejects the read
    // (Node's fetch throws TypeError "terminated"). On the block reads, any body failure except
    // this module's own refusal (ChainReadError, an oversized body) and unparseable JSON
    // (SyntaxError) is a network failure and backs off. eth_call and eth_getCode still report
    // nothing here, so a crafted request cannot switch trade reads off for everyone.
    if (
      BACKOFF_ON_ANY_FAILURE.has(method) &&
      !(e instanceof ChainReadError) &&
      !(e instanceof SyntaxError)
    ) {
      gate?.report(url, { kind: "server_error", retryAfter: null });
      throw new ChainReadError("unavailable");
    }
    throw e instanceof ChainReadError ? e : new ChainReadError("malformed");
  }
  const parsed = envelope.safeParse(json);
  if (!parsed.success || parsed.data.id !== id) throw new ChainReadError("malformed");
  if (parsed.data.error !== undefined) {
    // EIP-1474 -32005 "limit exceeded" is a rate limit sent as a JSON-RPC error with HTTP 200.
    // It is still an error to every caller (post / postCall refuse it); here it also backs off.
    // Any other JSON-RPC error (a revert, "header not found", an internal error) is reported as
    // nothing: it is not a success, so it must not reset the failure count, and it is not
    // counted as a failure either, because an eth_call can be made to revert on purpose.
    if (rateLimitError.safeParse(parsed.data.error).success) {
      gate?.report(url, { kind: "throttled", retryAfter: response.headers.get("retry-after") });
    }
  } else if (parsed.data.result !== undefined) {
    // Only a reply that carries a result and no error is a genuine success.
    gate?.report(url, { kind: "ok" });
  }
  return { result: parsed.data.result, error: parsed.data.error };
}

/** A read whose JSON-RPC error (including an EVM revert) is not data: never turned into a value. */
async function post(
  url: string,
  method: Method,
  params: readonly unknown[],
  o: ChainRpcOptions,
): Promise<unknown> {
  const reply = await send(url, method, params, o);
  if (reply.error !== undefined || reply.result === undefined) {
    throw new ChainReadError("unavailable");
  }
  return reply.result;
}

/** Revert payloads this large are not a Quoter answer; refuse rather than carry them around. */
const MAX_REVERT_BYTES = 4_096;
const revertError = z.object({
  code: z.number(),
  message: z.string(),
  data: z.string().regex(HEX),
});

/**
 * An `eth_call` that may revert. A revert is recognised only in the shape execution clients
 * return it: an error object whose message starts with "execution reverted" and that carries the
 * revert data as hex. Anything else in `error` (rate limit, out of gas, internal error, a revert
 * with no data) is an unavailable endpoint, not an answer. The message text is only used to tell a
 * revert from other errors; it is never returned or logged.
 */
async function postCall(
  url: string,
  params: readonly unknown[],
  o: ChainRpcOptions,
): Promise<CallOutcome> {
  const reply = await send(url, "eth_call", params, o);
  if (reply.error !== undefined) {
    const e = revertError.safeParse(reply.error);
    if (
      !e.success ||
      !/^execution reverted/i.test(e.data.message) ||
      (e.data.data.length - 2) / 2 > MAX_REVERT_BYTES
    ) {
      throw new ChainReadError("unavailable");
    }
    return { ok: false, revertData: e.data.data as `0x${string}` };
  }
  if (typeof reply.result !== "string" || !HEX.test(reply.result)) {
    throw new ChainReadError("malformed");
  }
  return { ok: true, data: reply.result as `0x${string}` };
}

/**
 * Snapshots are pinned this many blocks behind the lowest head (Base produces a block about every
 * 0.2 s, measured 2026-12-15: 100 blocks span 20 s, so this is about one second, not ten). Public RPC
 * endpoints are load balanced across nodes that are not all at the same height: asking for state
 * at the very newest block fails intermittently with "block not found" (seen live, 2026-12-15).
 * Being slightly behind makes reads reliable. It is NOT a finality guarantee: about one second is
 * far shorter than Base's finality, so a pinned block can still be reorged. Every answer is a
 * statement about the block it carries, and nothing is signed or sent from it.
 */
export const PIN_DEPTH = 5;

const quantity = (hex: string) => BigInt(hex);
const toHexQuantity = (n: bigint) => `0x${n.toString(16)}`;

function parseBlock(value: unknown): BlockRef {
  const b = block.safeParse(value);
  if (!b.success) throw new ChainReadError("malformed");
  return {
    number: quantity(b.data.number),
    hash: b.data.hash as `0x${string}`,
    timestamp: quantity(b.data.timestamp),
  };
}

/** All values equal (compared as strings), or a disagreement error. */
function agreed<T extends string>(values: readonly T[]): T {
  const first = values[0];
  if (first === undefined || values.some((v) => v !== first)) {
    throw new ChainReadError("disagreement");
  }
  return first;
}

/** Every endpoint must give the same outcome: the same success bytes, or the same revert data. */
function agreedOutcome(outcomes: readonly CallOutcome[]): CallOutcome {
  const first = outcomes[0];
  if (first === undefined) throw new ChainReadError("unavailable");
  for (const out of outcomes) {
    if (out.ok !== first.ok) throw new ChainReadError("disagreement");
    if (out.ok && first.ok && out.data !== first.data) throw new ChainReadError("disagreement");
    if (!out.ok && !first.ok && out.revertData !== first.revertData) {
      throw new ChainReadError("disagreement");
    }
  }
  return first;
}

/** Extra ETH the simulated sender is given, on top of the call's value (simulation only). */
const SIMULATION_HEADROOM_WEI = BigInt("1000000000000000000");

/**
 * The parameters of a simulated transaction. This is the ONLY place a call names `from` or
 * `value`, or an override: the override is the sender's `balance` and nothing else (no code,
 * storage or other account). `tests/guards.ts` enforces that.
 */
function simulationParams(
  tx: SimulatedTransaction,
  tag: { readonly blockHash: string; readonly requireCanonical: true },
): readonly unknown[] {
  return [
    { from: tx.from, to: tx.to, value: toHexQuantity(tx.value), data: tx.data },
    tag,
    { [tx.from]: { balance: toHexQuantity(tx.value + SIMULATION_HEADROOM_WEI) } },
  ];
}

/** At least one endpoint, and two unless fork mode said otherwise. */
const requiredEndpoints = (o: ChainRpcOptions) => Math.max(1, o.minEndpoints ?? 2);

/** The endpoint must be on the expected chain (Base, or the fork's own id in fork mode). */
async function checkChain(url: string, o: ChainRpcOptions): Promise<void> {
  const chain = await post(url, "eth_chainId", [], o);
  if (typeof chain !== "string" || !QUANTITY.test(chain)) throw new ChainReadError("malformed");
  if (quantity(chain) !== BigInt(o.chainId ?? TRADE_CHAIN_ID)) {
    throw new ChainReadError("chain_mismatch");
  }
}

export function createChainReader(
  urls: readonly string[],
  overrides: Partial<ChainRpcOptions> = {},
): ChainReader {
  const o: ChainRpcOptions = { ...DEFAULT_RPC_OPTIONS, ...overrides };

  const everywhere = <T>(fn: (url: string) => Promise<T>) => Promise.all(urls.map(fn));

  async function snapshot(): Promise<ChainSnapshot> {
    if (urls.length < requiredEndpoints(o)) throw new ChainReadError("unavailable");

    // 1. Right chain, and each endpoint's head.
    const heads = await everywhere(async (url) => {
      await checkChain(url, o);
      return parseBlock(await post(url, "eth_getBlockByNumber", ["latest", false], o));
    });

    // 2. Pin a block every endpoint has, and require the same hash for it from all of them.
    const lowestHead = heads.reduce((min, h) => (h.number < min ? h.number : min), heads[0].number);
    if (lowestHead <= BigInt(PIN_DEPTH)) throw new ChainReadError("malformed");
    const pinned = lowestHead - BigInt(PIN_DEPTH);
    const blocks = await everywhere(async (url) =>
      parseBlock(await post(url, "eth_getBlockByNumber", [toHexQuantity(pinned), false], o)),
    );
    if (blocks.some((b) => b.number !== pinned)) throw new ChainReadError("malformed");
    const hash = agreed(blocks.map((b) => b.hash));
    const timestamp = agreed(blocks.map((b) => b.timestamp.toString()));
    const ref: BlockRef = { number: pinned, hash, timestamp: BigInt(timestamp) };
    // EIP-1898: every read names the block by HASH and requires it to be canonical, so a read can
    // only ever describe the one block whose hash every endpoint agreed on. An endpoint that does
    // not know that block (a reorg, lag) answers an error, which fails the read; there is no
    // fallback to a block number.
    const tag = { blockHash: hash, requireCanonical: true } as const;

    return {
      block: ref,
      endpointCount: urls.length,
      async call(to, data) {
        const results = await everywhere(async (url) => {
          const r = await post(url, "eth_call", [{ to, data }, tag], o);
          if (typeof r !== "string" || !HEX.test(r)) throw new ChainReadError("malformed");
          return r as `0x${string}`;
        });
        return agreed(results);
      },
      async tryCall(to, data) {
        const outcomes = await everywhere((url) => postCall(url, [{ to, data }, tag], o));
        return agreedOutcome(outcomes);
      },
      async simulateTransaction(tx) {
        // Capability check: only a transaction sealed by swap-encode.ts (verified buy to the pinned
        // router) may be run with a sender, a value and a balance override. Anything else is refused
        // before a single request is made.
        if (!isVerifiedSimulation(tx)) throw new ChainReadError("malformed");
        const outcomes = await everywhere((url) => postCall(url, simulationParams(tx, tag), o));
        return agreedOutcome(outcomes);
      },
      async code(address) {
        const results = await everywhere(async (url) => {
          const r = await post(url, "eth_getCode", [address, tag], o);
          if (typeof r !== "string" || !HEX.test(r)) throw new ChainReadError("malformed");
          return r as `0x${string}`;
        });
        return agreed(results);
      },
      async confirmCanonical() {
        // `requireCanonical` alone cannot be relied on: the reth builds behind both configured
        // providers do not consult it on `eth_call` / `eth_getCode` (docs/READINESS-4.4.1.md,
        // section 2.2, from reading their code), so a read may describe a block that was reorged
        // out while the job ran. Asking for the pinned height BY NUMBER returns whatever block is
        // canonical there now; it must still be the pinned one on every endpoint. Every endpoint
        // is asked and every answer awaited, so a changed hash anywhere is reported as a reorg
        // even if another endpoint's re-read failed. A failed re-read is a block-read failure
        // (send() reports it to the budget), never a pass.
        const settled = await Promise.allSettled(
          urls.map(async (url) =>
            parseBlock(await post(url, "eth_getBlockByNumber", [toHexQuantity(pinned), false], o)),
          ),
        );
        let failure: unknown = null;
        let reorged = false;
        for (const s of settled) {
          if (s.status === "rejected") {
            failure ??= s.reason;
          } else if (s.value.number !== pinned) {
            failure ??= new ChainReadError("malformed");
          } else if (s.value.hash !== hash) {
            reorged = true;
          }
        }
        if (reorged) throw new ChainReadError("reorged");
        if (failure !== null) {
          throw failure instanceof ChainReadError ? failure : new ChainReadError("unavailable");
        }
      },
    };
  }

  return { snapshot };
}

/**
 * Follows ONE transaction by hash (Phase 4.5b PR A): read-only. For each endpoint: the chain id,
 * the transaction, its receipt, the block at the receipt's height (is the receipt's block still the
 * canonical one?) and the head. Every endpoint must give the same normalised answer; heads may
 * differ, and the lowest is used. Nothing here sends, signs or rebroadcasts anything. At most five
 * requests per endpoint (rpc-budget.ts `JOB_COST.status`); a sell's `balanceChange` adds five more
 * (`JOB_COST.sellStatus`).
 */
export function createTxReader(urls: readonly string[], overrides: Partial<ChainRpcOptions> = {}) {
  const o: ChainRpcOptions = { ...DEFAULT_RPC_OPTIONS, ...overrides };

  async function observeOne(url: string, hash: `0x${string}`): Promise<TxObservation> {
    await checkChain(url, o);
    const head = parseBlock(await post(url, "eth_getBlockByNumber", ["latest", false], o)).number;
    const found = parseTransactionAnswer(
      await send(url, "eth_getTransactionByHash", [hash], o).then(resultOrThrow),
    );
    if (found === null || found.hash !== hash) {
      if (found !== null) throw new ChainReadError("malformed");
      return { tx: null, receipt: null, canonical: false, head };
    }
    if (found.blockHash === null) return { tx: found, receipt: null, canonical: false, head };
    const receipt = parseReceiptAnswer(
      await send(url, "eth_getTransactionReceipt", [hash], o).then(resultOrThrow),
      o.receiptLimits,
    );
    if (receipt === null) return { tx: found, receipt: null, canonical: false, head };
    if (receipt.transactionHash !== hash) throw new ChainReadError("malformed");
    const atHeight = parseBlock(
      await post(
        url,
        "eth_getBlockByNumber",
        [toHexQuantity(BigInt(receipt.blockNumber)), false],
        o,
      ),
    );
    const canonical = atHeight.hash === receipt.blockHash && found.blockHash === receipt.blockHash;
    return { tx: found, receipt, canonical, head };
  }

  async function observe(hash: `0x${string}`): Promise<TxObservation> {
    if (urls.length < requiredEndpoints(o) || !HASH.test(hash)) {
      throw new ChainReadError("unavailable");
    }
    const all = await Promise.all(urls.map((url) => observeOne(url, hash)));
    const key = (x: TxObservation) => JSON.stringify([x.tx, x.receipt, x.canonical]);
    agreed(all.map(key));
    const head = all.reduce((min, x) => (x.head < min ? x.head : min), all[0].head);
    return { ...all[0], head };
  }

  /**
   * Phase 4.5b PR C: the account's ETH balance and transaction count at the block before the
   * receipt's block and at the receipt's block, on every endpoint (two `eth_getBalance` and two
   * `eth_getTransactionCount` reads each; the receipt's block is pinned by hash with
   * `requireCanonical`). Every endpoint must give the same four values. Read-only, like `observe`.
   */
  async function accountChange(
    observed: TxObservation,
    account: `0x${string}`,
  ): Promise<AccountChange> {
    const receipt = observed.receipt;
    if (!receipt || !observed.canonical || !ADDRESS_LOWER.test(account.toLowerCase())) {
      throw new ChainReadError("unavailable");
    }
    const height = BigInt(receipt.blockNumber);
    if (height < BigInt(1) || urls.length < requiredEndpoints(o)) {
      throw new ChainReadError("unavailable");
    }
    const who = account.toLowerCase();
    const atBlock = { blockHash: receipt.blockHash, requireCanonical: true } as const;
    const prior = toHexQuantity(height - BigInt(1));
    const one = async (url: string): Promise<AccountChange> => {
      await checkChain(url, o);
      const [b0, b1, n0, n1] = [
        await post(url, "eth_getBalance", [who, prior], o),
        await post(url, "eth_getBalance", [who, atBlock], o),
        await post(url, "eth_getTransactionCount", [who, prior], o),
        await post(url, "eth_getTransactionCount", [who, atBlock], o),
      ].map(parseWideQuantity);
      return { weiBefore: b0, weiAfter: b1, sentBefore: n0, sentAfter: n1 };
    };
    const all = await Promise.all(urls.map(one));
    const key = (x: AccountChange) => `${x.weiBefore}:${x.weiAfter}:${x.sentBefore}:${x.sentAfter}`;
    agreed(all.map(key));
    return all[0];
  }

  return { observe, balanceChange: accountChange };
}

const ADDRESS_LOWER = /^0x[0-9a-f]{40}$/;
/** A uint256 quantity (a balance can be wider than the 64-bit block quantities above). */
const WIDE_QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;

function parseWideQuantity(value: unknown): bigint {
  if (typeof value !== "string" || !WIDE_QUANTITY.test(value)) {
    throw new ChainReadError("malformed");
  }
  return BigInt(value);
}

/**
 * A JSON-RPC answer that may be `null` (unknown hash, no receipt yet). An error is never data. The
 * result must be present: a reply with neither is malformed.
 */
function resultOrThrow(reply: Reply): unknown {
  if (reply.error !== undefined) throw new ChainReadError("unavailable");
  if (reply.result === undefined) throw new ChainReadError("malformed");
  return reply.result;
}
