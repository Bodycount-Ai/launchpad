import "server-only";
import {
  derivePartnerMetadata,
  DynamicBondingCurveClient,
  type DbcRpc,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { fetchEncodedAccounts, generateKeyPairSigner, type Address } from "@solana/kit";
import { checkDraft } from "@/lib/launch/draft";
import { isSolanaAddress } from "@/lib/solana";
import { SITE } from "@/lib/site";
import type { SolanaEnv } from "./env";
import { getSolanaCoin } from "./reads";
import type { CoinStore } from "./storage";
import { isSolanaFeeBps, type SolanaFeeBps } from "./curve";
import {
  buildClaimTransaction,
  buildLaunchTransaction,
  buildSetupTransactions,
  type ClaimRole,
  type Lifetime,
  type SetupTransaction,
  type WalletTransaction,
} from "./tx";

/**
 * What the Solana API routes do, kept apart from the routes so the local Solana bank can test them.
 * Every answer is a transaction for the person's own wallet to sign; nothing here signs for them,
 * sends anything or holds a key beyond a new coin's one-time mint key.
 */

export type Refusal =
  | "solana_off"
  | "not_set_up"
  | "already_set_up"
  | "not_owner"
  | "storage_off"
  | "invalid_request"
  | "not_found"
  | "nothing_to_claim"
  | "unavailable";

export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal; detail?: string };

/** The most SOL a creator's own first buy may spend in the launch transaction. */
export const MAX_FIRST_BUY_SOL = 10;
/** Metaplex limits a name to 32 bytes and a symbol to 10. */
const NAME_MAX_BYTES = 32;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * The owner's setup, one transaction at a time for the fee wallet to sign: each holds up to two
 * fee levels' templates (Solana's size limit), plus Bodycount AI's partner name the first time.
 * The page asks again after each one confirms, naming the levels it has just made in `made`, so
 * every transaction carries a fresh blockhash however long the owner takes to approve. Refused
 * for any other wallet and once every level exists.
 */
export async function prepareSolanaSetup(
  env: SolanaEnv,
  lifetime: () => Promise<Lifetime>,
  wallet: unknown,
  made: unknown = [],
): Promise<Outcome<{ transaction: SetupTransaction; remaining: number }>> {
  if (env.state === "off" || env.state === "misconfigured")
    return { ok: false, refusal: "solana_off" };
  if (env.state === "ready" && env.missingFeeBps.length === 0)
    return { ok: false, refusal: "already_set_up" };
  if (!isSolanaAddress(wallet)) return { ok: false, refusal: "invalid_request" };
  if (wallet !== env.feeWallet) return { ok: false, refusal: "not_owner" };
  if (!Array.isArray(made) || !made.every(isSolanaFeeBps))
    return { ok: false, refusal: "invalid_request" };
  const levels: readonly SolanaFeeBps[] = env.missingFeeBps.filter((f) => !made.includes(f));
  if (levels.length === 0) return { ok: false, refusal: "already_set_up" };
  // Bodycount AI's partner name is made once per fee wallet; a later setup skips it.
  const named = await hasPartnerMetadata(env.rpc, env.feeWallet);
  const transactions = await buildSetupTransactions(
    env.rpc,
    await lifetime(),
    env.feeWallet,
    named ? null : { name: SITE.name, website: SITE.url, logo: `${SITE.url}/apple-icon.png` },
    levels,
  );
  const [transaction] = transactions;
  if (!transaction) return { ok: false, refusal: "unavailable" };
  return {
    ok: true,
    value: { transaction, remaining: levels.length - transaction.templates.length },
  };
}

/** Whether the fee wallet already has Bodycount AI's partner name on Meteora. */
async function hasPartnerMetadata(rpc: DbcRpc, feeWallet: Address): Promise<boolean> {
  const pda = await derivePartnerMetadata(feeWallet);
  const [acct] = await fetchEncodedAccounts(rpc, [pda]);
  return acct?.exists === true;
}

export type SolanaLaunchInput = {
  creator: unknown;
  draft: unknown;
  firstBuySol: unknown;
  /** The trading fee the launcher picked, in basis points; 1% when left out. */
  feeBps?: unknown;
};

function decodeDataUrl(url: string): { bytes: Uint8Array; type: string; ext: string } | null {
  const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!m) return null;
  return {
    bytes: new Uint8Array(Buffer.from(m[2]!, "base64")),
    type: `image/${m[1]}`,
    ext: m[1] === "jpeg" ? "jpg" : m[1]!,
  };
}

export async function prepareSolanaLaunch(
  env: SolanaEnv,
  store: CoinStore | null,
  lifetime: () => Promise<Lifetime>,
  input: SolanaLaunchInput,
): Promise<Outcome<WalletTransaction & { mint: Address; pool: Address; metadataUrl: string }>> {
  if (env.state === "off" || env.state === "misconfigured")
    return { ok: false, refusal: "solana_off" };
  if (env.state === "needs_setup") return { ok: false, refusal: "not_set_up" };
  if (!env.canStore || !store) return { ok: false, refusal: "storage_off" };
  if (!isSolanaAddress(input.creator))
    return { ok: false, refusal: "invalid_request", detail: "creator" };
  if (!input.draft || typeof input.draft !== "object")
    return { ok: false, refusal: "invalid_request", detail: "draft" };
  // Solana coins carry no buy or sell tax; the shared checks still want the fields.
  const checked = checkDraft({ ...(input.draft as object), buyTaxPercent: 1, sellTaxPercent: 1 });
  if (!checked.ok) return { ok: false, refusal: "invalid_request", detail: checked.problem };
  const d = checked.draft;
  if (bytes(d.name) > NAME_MAX_BYTES)
    return { ok: false, refusal: "invalid_request", detail: "name" };
  if (!d.imageDataUrl) return { ok: false, refusal: "invalid_request", detail: "image" };
  const image = decodeDataUrl(d.imageDataUrl);
  if (!image) return { ok: false, refusal: "invalid_request", detail: "image" };
  const sol = input.firstBuySol;
  if (typeof sol !== "number" || !Number.isFinite(sol) || sol < 0 || sol > MAX_FIRST_BUY_SOL)
    return { ok: false, refusal: "invalid_request", detail: "first_buy" };
  const firstBuyLamports = BigInt(Math.round(sol * 1e9));
  const feeBps = input.feeBps === undefined ? 100 : input.feeBps;
  const template = isSolanaFeeBps(feeBps)
    ? env.templates.find((t) => t.feeBps === feeBps)
    : undefined;
  if (!template) return { ok: false, refusal: "invalid_request", detail: "fee" };

  const mint = await generateKeyPairSigner();
  let metadataUrl: string;
  try {
    const imageUrl = await store.put(
      `solana/${mint.address}/logo.${image.ext}`,
      image.bytes,
      image.type,
    );
    const json = {
      name: d.name,
      symbol: d.symbol,
      description: d.description,
      image: imageUrl,
      external_url: `${SITE.url}/token/${mint.address}`,
      extensions: {
        ...(d.website ? { website: d.website } : {}),
        ...(d.x ? { twitter: d.x } : {}),
        ...(d.telegram ? { telegram: d.telegram } : {}),
        ...(d.github ? { github: d.github } : {}),
      },
      properties: { files: [{ uri: imageUrl, type: image.type }], category: "image" },
    };
    metadataUrl = await store.put(
      `solana/${mint.address}/metadata.json`,
      new TextEncoder().encode(JSON.stringify(json)),
      "application/json",
    );
  } catch {
    return { ok: false, refusal: "unavailable", detail: "storage" };
  }
  if (bytes(metadataUrl) > 200)
    return { ok: false, refusal: "unavailable", detail: "metadata_link" };

  const tx = await buildLaunchTransaction(
    env.rpc,
    await lifetime(),
    {
      config: template.address,
      creator: input.creator as Address,
      name: d.name,
      symbol: d.symbol,
      uri: metadataUrl,
      firstBuyLamports,
      firstBuyMinimumOut: firstBuyLamports > 0n ? 1n : 0n,
    },
    mint,
  );
  return { ok: true, value: { ...tx, metadataUrl } };
}

export type ClaimableRow = {
  pool: Address;
  mint: Address;
  name: string;
  symbol: string;
  role: ClaimRole;
  /** Unclaimed SOL fees for this side, in lamports, as a string. */
  lamports: string;
};

/** The SOL fees a wallet can claim right now: as each coin's creator, and as the owner. */
export async function solanaClaimable(
  env: SolanaEnv,
  wallet: unknown,
): Promise<Outcome<ClaimableRow[]>> {
  if (env.state !== "ready")
    return { ok: false, refusal: env.state === "needs_setup" ? "not_set_up" : "solana_off" };
  if (!isSolanaAddress(wallet)) return { ok: false, refusal: "invalid_request" };
  const rows = await claimableRows(
    env.rpc,
    env.templates.map((t) => t.address),
    env.feeWallet,
    wallet as Address,
  );
  return { ok: true, value: rows };
}

async function claimableRows(
  rpc: DbcRpc,
  configs: readonly Address[],
  feeWallet: Address,
  wallet: Address,
): Promise<ClaimableRow[]> {
  const client = new DynamicBondingCurveClient(rpc);
  const pools =
    wallet === feeWallet
      ? (await Promise.all(configs.map((c) => client.state.getPoolsByConfig(c)))).flat()
      : (await client.state.getPoolsByCreator(wallet)).filter((p) =>
          configs.includes(p.account.poolState.config),
        );
  const out: ClaimableRow[] = [];
  for (const p of pools) {
    const s = p.account.poolState;
    const sides: [ClaimRole, bigint][] = [];
    if (s.creator === wallet) sides.push(["creator", s.creatorQuoteFee]);
    if (wallet === feeWallet) sides.push(["platform", s.partnerQuoteFee]);
    for (const [role, lamports] of sides) {
      if (lamports <= 0n) continue;
      const coin = await getSolanaCoin(rpc, configs, s.baseMint);
      out.push({
        pool: p.publicKey,
        mint: s.baseMint,
        name: coin?.name ?? "",
        symbol: coin?.symbol ?? "",
        role,
        lamports: lamports.toString(),
      });
    }
  }
  return out;
}

export async function prepareSolanaClaim(
  env: SolanaEnv,
  lifetime: () => Promise<Lifetime>,
  input: { wallet: unknown; pool: unknown; role: unknown },
): Promise<Outcome<WalletTransaction>> {
  if (env.state !== "ready")
    return { ok: false, refusal: env.state === "needs_setup" ? "not_set_up" : "solana_off" };
  const { wallet, pool, role } = input;
  if (
    !isSolanaAddress(wallet) ||
    !isSolanaAddress(pool) ||
    (role !== "creator" && role !== "platform")
  )
    return { ok: false, refusal: "invalid_request" };
  const client = new DynamicBondingCurveClient(env.rpc);
  const p = await client.state.getPool(pool as Address);
  if (!p || !env.templates.some((t) => t.address === p.poolState.config))
    return { ok: false, refusal: "not_found" };
  const s = p.poolState;
  if (role === "creator" && s.creator !== wallet) return { ok: false, refusal: "not_owner" };
  if (role === "platform" && env.feeWallet !== wallet) return { ok: false, refusal: "not_owner" };
  const owed = role === "creator" ? s.creatorQuoteFee : s.partnerQuoteFee;
  if (owed <= 0n) return { ok: false, refusal: "nothing_to_claim" };
  return {
    ok: true,
    value: await buildClaimTransaction(
      env.rpc,
      await lifetime(),
      pool as Address,
      wallet as Address,
      role,
    ),
  };
}
