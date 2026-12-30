import "server-only";
import {
  DynamicBondingCurveClient,
  deriveDbcPoolAddress,
  NATIVE_MINT,
  U64_MAX,
  type DbcRpc,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import {
  appendTransactionMessageInstructions,
  createNoopSigner,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { bodycountCurve, type SolanaFeeBps } from "./curve";

/**
 * Builds the few Solana transactions Bodycount AI hands to a person's own wallet. The server never
 * holds a person's key: the wallet is only named as fee payer (a no-op signer here) and signs in
 * the wallet app. The only keys the server makes are brand-new throwaway ones that must sign once
 * (a coin's mint, a config's address); they sign here and are then dropped.
 */

export type Lifetime = { blockhash: Blockhash; lastValidBlockHeight: bigint };

export type WalletTransaction = {
  /** Base64 wire transaction, partly signed, for the wallet's signAndSendTransaction. */
  transaction: string;
  lastValidBlockHeight: string;
};

/** Compute budget: enough for a launch with a first buy; a small tip so it lands when busy. */
const COMPUTE_UNITS = 600_000;
const MICRO_LAMPORTS_PER_UNIT = 50_000n;

async function toWalletTransaction(
  wallet: Address,
  lifetime: Lifetime,
  instructions: readonly Instruction[],
  computeUnits = COMPUTE_UNITS,
): Promise<WalletTransaction> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitLimitInstruction({ units: computeUnits }),
          getSetComputeUnitPriceInstruction({ microLamports: MICRO_LAMPORTS_PER_UNIT }),
          ...instructions,
        ],
        m,
      ),
  );
  const signed = await partiallySignTransactionMessageWithSigners(message);
  return {
    transaction: getBase64EncodedWireTransaction(signed),
    lastValidBlockHeight: lifetime.lastValidBlockHeight.toString(),
  };
}

/** Solana's limit on one transaction's size, in bytes. */
export const MAX_TRANSACTION_BYTES = 1232;

export type SetupTransaction = WalletTransaction & {
  templates: { feeBps: SolanaFeeBps; address: Address }[];
};

const wireBytes = (base64: string) => Buffer.from(base64, "base64").length;

/**
 * The owner's setup: one launch template per fee level asked for, paid by and paying fees to the
 * owner's own wallet, plus Bodycount AI's partner name when `partner` is given (the first setup).
 * Packed into as few transactions as Solana's size limit allows, so the owner approves as few as
 * possible; each template's one-time address key signs here and is then dropped.
 */
export async function buildSetupTransactions(
  rpc: DbcRpc,
  lifetime: Lifetime,
  owner: Address,
  partner: { name: string; website: string; logo: string } | null,
  feeLevels: readonly SolanaFeeBps[],
): Promise<SetupTransaction[]> {
  const client = new DynamicBondingCurveClient(rpc);
  const ownerSigner = createNoopSigner(owner);
  const pieces: { feeBps: SolanaFeeBps | null; address: Address | null; ix: Instruction[] }[] = [];
  if (partner) {
    const { instructions } = await client.partner.createPartnerMetadata({
      ...partner,
      feeClaimer: ownerSigner,
      payer: ownerSigner,
    });
    pieces.push({ feeBps: null, address: null, ix: instructions });
  }
  for (const feeBps of feeLevels) {
    const config = await generateKeyPairSigner();
    const { instructions } = await client.partner.createConfig({
      config,
      feeClaimer: owner,
      leftoverReceiver: owner,
      payer: ownerSigner,
      quoteMint: NATIVE_MINT,
      ...bodycountCurve(feeBps),
    });
    pieces.push({ feeBps, address: config.address, ix: instructions });
  }
  const units = (n: number) => Math.min(1_400_000, 50_000 + 150_000 * n);
  const build = (group: typeof pieces) =>
    toWalletTransaction(
      owner,
      lifetime,
      group.flatMap((p) => p.ix),
      units(group.length),
    );
  const out: SetupTransaction[] = [];
  let group: typeof pieces = [];
  for (const piece of pieces) {
    const next = [...group, piece];
    if (group.length > 0 && wireBytes((await build(next)).transaction) > MAX_TRANSACTION_BYTES) {
      out.push(await finish(group));
      group = [piece];
    } else group = next;
  }
  if (group.length > 0) out.push(await finish(group));
  return out;

  async function finish(g: typeof pieces): Promise<SetupTransaction> {
    const tx = await build(g);
    if (wireBytes(tx.transaction) > MAX_TRANSACTION_BYTES)
      throw new Error("A setup piece doesn't fit in one Solana transaction");
    return {
      ...tx,
      templates: g.flatMap((p) =>
        p.feeBps !== null && p.address !== null ? [{ feeBps: p.feeBps, address: p.address }] : [],
      ),
    };
  }
}

/** The first setup with only the 1% template, as before (kept for the end-to-end tests). */
export async function buildSetupTransaction(
  rpc: DbcRpc,
  lifetime: Lifetime,
  owner: Address,
  partner: { name: string; website: string; logo: string },
): Promise<WalletTransaction & { config: Address }> {
  const [tx] = await buildSetupTransactions(rpc, lifetime, owner, partner, [100]);
  if (!tx) throw new Error("No setup transaction");
  return { ...tx, config: tx.templates[0]!.address };
}

export type LaunchRequest = {
  config: Address;
  creator: Address;
  name: string;
  symbol: string;
  uri: string;
  /** SOL the creator spends on their own first buy, in lamports; 0 for none. */
  firstBuyLamports: bigint;
  /** Fewest coins (base units) the first buy may return; 0 with no first buy. */
  firstBuyMinimumOut: bigint;
};

/** A new coin on the Bodycount AI template, with the creator's optional first buy in the same transaction. */
export async function buildLaunchTransaction(
  rpc: DbcRpc,
  lifetime: Lifetime,
  req: LaunchRequest,
  /** The coin's one-time mint key, when it was made earlier (its address names the coin's files). */
  mintKey?: KeyPairSigner,
): Promise<WalletTransaction & { mint: Address; pool: Address }> {
  const client = new DynamicBondingCurveClient(rpc);
  const creator = createNoopSigner(req.creator);
  const mint = mintKey ?? (await generateKeyPairSigner());
  const { instructions } = await client.creator.createPoolWithFirstBuy({
    createPoolParam: {
      baseMint: mint,
      config: req.config,
      name: req.name,
      symbol: req.symbol,
      uri: req.uri,
      payer: creator,
      poolCreator: creator,
    },
    firstBuyParam:
      req.firstBuyLamports > 0n
        ? {
            buyer: creator,
            buyAmount: req.firstBuyLamports,
            minimumAmountOut: req.firstBuyMinimumOut,
            referralTokenAccount: null,
          }
        : undefined,
  });
  const tx = await toWalletTransaction(req.creator, lifetime, instructions);
  const pool = await deriveDbcPoolAddress(NATIVE_MINT, mint.address, req.config);
  return { ...tx, mint: mint.address, pool };
}

export type ClaimRole = "platform" | "creator";

/** Claim the SOL trading fees owed to one side of a pool, paid to the same wallet that signs. */
export async function buildClaimTransaction(
  rpc: DbcRpc,
  lifetime: Lifetime,
  pool: Address,
  wallet: Address,
  role: ClaimRole,
): Promise<WalletTransaction> {
  const client = new DynamicBondingCurveClient(rpc);
  const signer = createNoopSigner(wallet);
  const params = {
    pool,
    payer: signer,
    maxBaseAmount: 0n,
    maxQuoteAmount: U64_MAX,
    receiver: wallet,
  };
  const { instructions } =
    role === "platform"
      ? await client.partner.claimPartnerTradingFeeToReceiver({ ...params, feeClaimer: signer })
      : await client.creator.claimCreatorTradingFeeToReceiver({ ...params, creator: signer });
  return toWalletTransaction(wallet, lifetime, instructions, 200_000);
}
