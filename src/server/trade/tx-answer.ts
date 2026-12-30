import "server-only";

import { z } from "zod";
import { ChainReadError } from "./reader";

/**
 * Parses what an endpoint says about ONE transaction (`eth_getTransactionByHash`) and its receipt
 * (`eth_getTransactionReceipt`) into a small, normalised shape (Phase 4.5b PR A, owner decision D8:
 * read-only methods). Kept out of chain-rpc.ts on purpose: that module may not name transaction
 * fields such as the sender or value (tests/guards.ts), because there they would be call fields.
 * Here they are only read back out of an answer.
 *
 * Every endpoint is untrusted: anything that does not match exactly is `malformed`, never a guess.
 * Normalising (lower-case hex, only the fields used) also makes the answers of two endpoints
 * comparable as strings.
 */
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
/** A buy produces a handful of logs; a receipt with far more is not one of ours. */
const MAX_LOGS = 64;
const MAX_TOPICS = 4;
const MAX_LOG_DATA_HEX = 2 + 64 * 8;

const tx = z.object({
  hash: z.string().regex(HASH),
  from: z.string().regex(ADDRESS),
  to: z.string().regex(ADDRESS).nullable(),
  value: z.string().regex(QUANTITY),
  input: z.string().regex(HEX),
  blockHash: z.string().regex(HASH).nullable().optional(),
  blockNumber: z.string().regex(QUANTITY).nullable().optional(),
});

/** How large a receipt may be before it is refused as not one of ours. */
export interface ReceiptLimits {
  maxLogs: number;
  maxLogDataHex: number;
}

export const SWAP_RECEIPT_LIMITS: ReceiptLimits = {
  maxLogs: MAX_LOGS,
  maxLogDataHex: MAX_LOG_DATA_HEX,
};
/**
 * A Clanker launch deploys a token, a Uniswap v4 pool and its liquidity, and emits metadata with
 * strings, so its receipt is larger. Still bounded.
 */
export const LAUNCH_RECEIPT_LIMITS: ReceiptLimits = { maxLogs: 256, maxLogDataHex: 2 + 64 * 96 };

const logFor = (l: ReceiptLimits) =>
  z.object({
    address: z.string().regex(ADDRESS),
    topics: z.array(z.string().regex(HASH)).max(MAX_TOPICS),
    data: z.string().regex(HEX).max(l.maxLogDataHex),
    removed: z.boolean().optional(),
  });

const receiptFor = (l: ReceiptLimits) =>
  z.object({
    transactionHash: z.string().regex(HASH),
    blockHash: z.string().regex(HASH),
    blockNumber: z.string().regex(QUANTITY),
    status: z.enum(["0x0", "0x1"]),
    logs: z.array(logFor(l)).max(l.maxLogs),
    // Phase 4.5b PR C: what the sender paid, to measure the ETH a sell returned. Optional: an
    // answer without them is still a receipt, but no ETH figure can be measured from it.
    gasUsed: z.string().regex(QUANTITY).optional(),
    effectiveGasPrice: z.string().regex(QUANTITY).optional(),
    // The OP Stack (Base) L1 data fee. A local fork leaves it out.
    l1Fee: z.string().regex(QUANTITY).nullable().optional(),
  });
const receipt = receiptFor(SWAP_RECEIPT_LIMITS);
const launchReceipt = receiptFor(LAUNCH_RECEIPT_LIMITS);

export interface TxAnswer {
  hash: `0x${string}`;
  from: `0x${string}`;
  to: `0x${string}` | null;
  /** Decimal wei. */
  value: string;
  input: `0x${string}`;
  /** Null while the transaction is pending. */
  blockHash: `0x${string}` | null;
  blockNumber: string | null;
}

export interface ReceiptLog {
  address: `0x${string}`;
  topics: readonly `0x${string}`[];
  data: `0x${string}`;
}

export interface ReceiptAnswer {
  transactionHash: `0x${string}`;
  blockHash: `0x${string}`;
  /** Decimal. */
  blockNumber: string;
  succeeded: boolean;
  logs: readonly ReceiptLog[];
  /** Decimal wei: gasUsed * effectiveGasPrice, or null if either is missing. */
  l2Fee: string | null;
  /** Decimal wei, or null when the receipt carries no L1 data fee. */
  l1Fee: string | null;
}

/**
 * The account's ETH balance (wei) and transaction count at the block before a receipt's block and
 * at that block, as every endpoint agreed. Read only to measure what a sell paid out.
 */
export interface AccountChange {
  weiBefore: bigint;
  weiAfter: bigint;
  sentBefore: bigint;
  sentAfter: bigint;
}

const lower = <T extends string>(s: string) => s.toLowerCase() as T;

/** `null` (the node does not know the hash) or a validated transaction. */
export function parseTransactionAnswer(value: unknown): TxAnswer | null {
  if (value === null) return null;
  const t = tx.safeParse(value);
  if (!t.success) throw new ChainReadError("malformed");
  const d = t.data;
  const blockHash = d.blockHash ?? null;
  const blockNumber = d.blockNumber ?? null;
  // Both, or neither: a half-included transaction is not an answer.
  if ((blockHash === null) !== (blockNumber === null)) throw new ChainReadError("malformed");
  return {
    hash: lower(d.hash),
    from: lower(d.from),
    to: d.to === null ? null : lower<`0x${string}`>(d.to),
    value: BigInt(d.value).toString(),
    input: lower(d.input),
    blockHash: blockHash === null ? null : lower<`0x${string}`>(blockHash),
    blockNumber: blockNumber === null ? null : BigInt(blockNumber).toString(),
  };
}

/** `null` (no receipt yet) or a validated receipt. Removed logs are refused, not filtered. */
export function parseReceiptAnswer(
  value: unknown,
  limits: ReceiptLimits = SWAP_RECEIPT_LIMITS,
): ReceiptAnswer | null {
  if (value === null) return null;
  const schema =
    limits === LAUNCH_RECEIPT_LIMITS
      ? launchReceipt
      : limits === SWAP_RECEIPT_LIMITS
        ? receipt
        : receiptFor(limits);
  const r = schema.safeParse(value);
  if (!r.success) throw new ChainReadError("malformed");
  const d = r.data;
  if (d.logs.some((l) => l.removed === true)) throw new ChainReadError("malformed");
  return {
    transactionHash: lower(d.transactionHash),
    blockHash: lower(d.blockHash),
    blockNumber: BigInt(d.blockNumber).toString(),
    succeeded: d.status === "0x1",
    l2Fee:
      d.gasUsed === undefined || d.effectiveGasPrice === undefined
        ? null
        : (BigInt(d.gasUsed) * BigInt(d.effectiveGasPrice)).toString(),
    l1Fee: d.l1Fee === undefined || d.l1Fee === null ? null : BigInt(d.l1Fee).toString(),
    logs: d.logs.map((l) => ({
      address: lower(l.address),
      topics: l.topics.map((t) => lower<`0x${string}`>(t)),
      data: lower(l.data),
    })),
  };
}

/**
 * What every endpoint agreed on about one transaction hash, at the moment it was asked.
 * - `tx` null: no endpoint knows the hash (never sent, not yet seen, or dropped).
 * - `receipt` null with `tx.blockHash` set: included, but the receipt is not indexed yet.
 * - `canonical`: the receipt's block is the block every endpoint has at that height now.
 * - `head`: the lowest head among the endpoints.
 */
export interface TxObservation {
  tx: TxAnswer | null;
  receipt: ReceiptAnswer | null;
  canonical: boolean;
  head: bigint;
}
