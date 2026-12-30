// A local Solana bank for tests: LiteSVM running Meteora's real on-chain programs, copied from
// MeteoraAg/dynamic-bonding-curve-sdk tests/fixtures (MIT licence; sha256 in ../solana-programs/SOURCE.md).
// The JSON-RPC adapter below is adapted from that repository's tests/utils/rpc.ts.
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendTransactionMessageInstructions,
  createSolanaRpcFromTransport,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase58Encoder,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  lamports,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { getMintEncoder, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from "litesvm";
import {
  DAMM_V2_PROGRAM_ID,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  METAPLEX_PROGRAM_ID,
  NATIVE_MINT,
  type DbcRpc,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import type { Lifetime } from "@/server/solana/tx";

const here = path.dirname(fileURLToPath(import.meta.url));
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const START_TIME = 1_798_560_000n; // 2026-12-29 UTC

export function newBank(): LiteSVM {
  const svm = new LiteSVM();
  const clock = svm.getClock();
  clock.unixTimestamp = START_TIME;
  svm.setClock(clock);
  for (const [id, file] of [
    [DYNAMIC_BONDING_CURVE_PROGRAM_ID, "dynamic_bonding_curve.so"],
    [DAMM_V2_PROGRAM_ID, "cp_amm.so"],
    [METAPLEX_PROGRAM_ID, "metaplex.so"],
  ] as const) {
    svm.addProgramFromFile(id, path.resolve(here, "../solana-programs", file));
  }
  const data = new Uint8Array(
    getMintEncoder().encode({
      mintAuthority: null,
      supply: 0n,
      decimals: 9,
      isInitialized: true,
      freezeAuthority: null,
    }),
  );
  svm.setAccount({
    address: NATIVE_MINT,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    data,
    programAddress: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    space: BigInt(data.length),
  });
  return svm;
}

export async function fundedWallet(svm: LiteSVM, sol = 100n): Promise<KeyPairSigner> {
  const w = await generateKeyPairSigner();
  svm.airdrop(w.address, lamports(sol * LAMPORTS_PER_SOL));
  return w;
}

export function lifetime(svm: LiteSVM): Lifetime {
  return {
    blockhash: svm.latestBlockhash() as Lifetime["blockhash"],
    lastValidBlockHeight: 1_000_000n,
  };
}

export function advance(svm: LiteSVM, seconds: bigint): void {
  const clock = svm.getClock();
  clock.unixTimestamp += seconds;
  clock.slot += seconds * 2n;
  svm.setClock(clock);
  svm.warpToSlot(clock.slot);
}

function check(result: TransactionMetadata | FailedTransactionMetadata): TransactionMetadata {
  if (result instanceof FailedTransactionMetadata) {
    throw new Error(`${result.err()}\n${result.meta().prettyLogs()}`);
  }
  return result;
}

/** Sends instructions signed by their own key signers (test helpers, other traders). */
export async function sendInstructions(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
): Promise<TransactionMetadata> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime(svm), m),
    (m) =>
      appendTransactionMessageInstructions(
        [getSetComputeUnitLimitInstruction({ units: 1_400_000 }), ...instructions],
        m,
      ),
  );
  const result = svm.sendTransaction(await signTransactionMessageWithSigners(message));
  svm.expireBlockhash();
  return check(result);
}

/**
 * What a wallet app does with a transaction Bodycount AI hands it: decode the wire bytes, add its
 * own signature, send. Throws with the program logs when the bank refuses it.
 */
export async function walletSignAndSend(
  svm: LiteSVM,
  wallet: KeyPairSigner,
  base64: string,
): Promise<TransactionMetadata> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const signed = await partiallySignTransaction([wallet.keyPair], tx);
  const result = svm.sendTransaction(signed);
  svm.expireBlockhash();
  return check(result);
}

export function decodeWire(base64: string) {
  return getTransactionDecoder().decode(getBase64Encoder().encode(base64));
}

type JsonRpcRequest = { jsonrpc: "2.0"; id: string | number; method: string; params?: unknown[] };
type Filter =
  | { dataSize: number | bigint }
  | { memcmp: { offset: number | bigint; bytes: string; encoding?: "base58" | "base64" } };

type Slice = { offset: number; length: number } | undefined;

function encodeAccount(svm: LiteSVM, address: Address, slice?: Slice) {
  const account = svm.getAccount(address);
  if (!account.exists) return null;
  const data = slice ? account.data.slice(slice.offset, slice.offset + slice.length) : account.data;
  return {
    lamports: account.lamports,
    owner: account.programAddress,
    data: [getBase64Decoder().decode(data), "base64"],
    executable: account.executable,
    rentEpoch: 0,
    space: account.data.length,
  };
}

function matches(data: ReadonlyUint8Array, filter: Filter): boolean {
  if ("dataSize" in filter) return data.length === Number(filter.dataSize);
  const { offset, bytes, encoding = "base58" } = filter.memcmp;
  const expected = (encoding === "base58" ? getBase58Encoder() : getBase64Encoder()).encode(bytes);
  const start = Number(offset);
  return data.length >= start + expected.length && expected.every((b, i) => data[start + i] === b);
}

/** Counts every JSON-RPC call the app makes, by method, so tests can hold reads to a budget. */
export type RpcLog = Record<string, number>;

/** Answers one JSON-RPC request from the bank's state (also used by the local preview server). */
export function bankRespond(svm: LiteSVM, payload: unknown, log: RpcLog = {}): unknown {
  const { id, method, params = [] } = payload as JsonRpcRequest;
  log[method] = (log[method] ?? 0) + 1;
  const clock = svm.getClock();
  const context = { slot: Number(clock.slot) };
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "getAccountInfo":
      return ok({ context, value: encodeAccount(svm, params[0] as Address) });
    case "getMultipleAccounts":
      return ok({ context, value: (params[0] as Address[]).map((a) => encodeAccount(svm, a)) });
    case "getSlot":
      return ok(context.slot);
    case "getBlockTime":
      return ok(Number(clock.unixTimestamp));
    case "getEpochInfo": {
      const { slotsPerEpoch } = svm.getEpochSchedule();
      return ok({
        absoluteSlot: context.slot,
        blockHeight: context.slot,
        epoch: Number(clock.epoch),
        slotIndex: Number(clock.slot % slotsPerEpoch),
        slotsInEpoch: Number(slotsPerEpoch),
        transactionCount: null,
      });
    }
    case "getBalance":
      return ok({ context, value: Number(svm.getBalance(params[0] as Address) ?? 0n) });
    case "getLatestBlockhash":
      return ok({
        context,
        value: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1_000_000 },
      });
    case "getMinimumBalanceForRentExemption":
      return ok(Number(svm.minimumBalanceForRentExemption(BigInt(params[0] as number))));
    case "getSignatureStatuses":
      return ok({
        context,
        value: (params[0] as string[]).map(() => ({
          slot: context.slot,
          confirmations: null,
          err: null,
          confirmationStatus: "confirmed",
        })),
      });
    case "getProgramAccounts": {
      const opts = params[1] as { filters?: Filter[]; dataSlice?: Slice } | undefined;
      const filters = opts?.filters ?? [];
      return ok(
        svm
          .getProgramAccounts(params[0] as Address)
          .filter((a) => filters.every((f) => matches(a.data, f)))
          .map((a) => ({
            pubkey: a.address,
            account: encodeAccount(svm, a.address, opts?.dataSlice),
          })),
      );
    }
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `bank has no ${method}` },
      };
  }
}

export function bankRpc(svm: LiteSVM, log: RpcLog = {}): DbcRpc {
  return createSolanaRpcFromTransport(
    async <T>({ payload }: { payload: unknown }) => bankRespond(svm, payload, log) as T,
  ) as DbcRpc;
}
