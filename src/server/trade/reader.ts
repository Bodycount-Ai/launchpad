import "server-only";
import type { VerifiedSimulation } from "./swap-encode";

/**
 * What the resolver needs from a chain, and nothing more. The real implementation
 * (chain-rpc.ts) reads from several independent RPC endpoints and only returns data they all
 * agree on; tests use an in-memory fake. There is no method here that sends a transaction or
 * signs anything, and no way to name an RPC method.
 */
export interface BlockRef {
  number: bigint;
  hash: `0x${string}`;
  /** Unix seconds. */
  timestamp: bigint;
}

/**
 * The outcome of an `eth_call` that is ALLOWED to revert. A revert is an answer (the contract ran
 * and refused), unlike a timeout or a malformed reply, which are errors and never an answer.
 */
export type CallOutcome =
  { ok: true; data: `0x${string}` } | { ok: false; revertData: `0x${string}` };

/** Only a buy that `swap-encode.ts` verified and sealed can be simulated (see `sealSimulation`). */
export type SimulatedTransaction = VerifiedSimulation;

export interface ChainSnapshot {
  block: BlockRef;
  /** How many independent endpoints agreed on everything in this snapshot. */
  endpointCount: number;
  /** `eth_call` at exactly this block. Resolves only when every endpoint returned the same bytes. */
  call(to: `0x${string}`, data: `0x${string}`): Promise<`0x${string}`>;
  /**
   * Like `call`, but a revert is returned as `{ ok: false, revertData }` instead of an error. Every
   * endpoint must return the same outcome: all success with identical bytes, or all revert with
   * identical revert data. One endpoint succeeding while another reverts, or two different revert
   * payloads, is a disagreement. A reply that is neither a result nor a revert that carries data
   * (timeout, HTTP error, out of gas, malformed) is still an error, never a revert.
   */
  tryCall(to: `0x${string}`, data: `0x${string}`): Promise<CallOutcome>;
  /**
   * A SIMULATION of one VERIFIED buy transaction (see `sealSimulation`; any other value is refused)
   * at exactly this block: `eth_call` from `from`, to `to`, with
   * `value` wei attached. It changes nothing on any chain and signs nothing. The sender is given
   * enough ETH for the call in the simulation only (a balance override for `from`, nothing else),
   * because the address is an unauthenticated claim and its real balance proves nothing; a real
   * transaction still needs real funds. Same agreement rule and revert handling as `tryCall`.
   */
  simulateTransaction(tx: SimulatedTransaction): Promise<CallOutcome>;
  /** Deployed runtime code at exactly this block (same agreement rule). */
  code(address: `0x${string}`): Promise<`0x${string}`>;
  /**
   * Re-reads the pinned block BY NUMBER on every endpoint and requires each answer to carry the
   * pinned hash. A job calls this after its last chain read and before it returns any answer that
   * describes the chain, because an endpoint may ignore `requireCanonical` on `eth_call` and
   * `eth_getCode`. A different hash on any endpoint fails as `reorged`; a re-read that fails or is
   * malformed fails as `unavailable` or `malformed`. It shows only that the block was still
   * canonical on every endpoint at the end of the job, not that every read used it, and not
   * finality: a later reorg can still remove it.
   */
  confirmCanonical(): Promise<void>;
}

export interface ChainReader {
  /** Pin one block that every endpoint has, and agree on its hash. */
  snapshot(): Promise<ChainSnapshot>;
}

export type ChainReadErrorKind =
  | "unavailable"
  | "disagreement"
  | "chain_mismatch"
  | "malformed"
  /** The pinned block is no longer the canonical block at its height on some endpoint. */
  | "reorged";

export class ChainReadError extends Error {
  constructor(readonly kind: ChainReadErrorKind) {
    super(`chain read failed: ${kind}`);
    this.name = "ChainReadError";
  }
}
