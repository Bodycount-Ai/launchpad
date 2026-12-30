import "server-only";
import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  DAMM_V2_PROGRAM_ID,
  deriveDammV2PoolAddress,
  deriveDbcPoolAuthority,
  DynamicBondingCurveClient,
  getPriceFromSqrtPrice,
  METAPLEX_PROGRAM_ID,
  MigrationFeeOption,
  NATIVE_MINT,
  type DbcRpc,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  fetchEncodedAccounts,
  getAddressDecoder,
  getAddressEncoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  type Address,
  type Base58EncodedBytes,
} from "@solana/kit";
import { BODYCOUNT_SOLANA_TERMS } from "./curve";

/**
 * Read-only views of Bodycount AI's Solana coins, straight from Solana (the Meteora pools under
 * Bodycount's one template, their Metaplex metadata and their token accounts). Nothing here comes
 * from a third-party list, so a coin shows up here only if it really was launched on the template.
 */

export type SolanaCoin = {
  mint: Address;
  pool: Address;
  /** The launch template the coin was made on (one per trading fee level). */
  config: Address;
  creator: Address;
  /** On-chain name, symbol and metadata link (unsanitised: the page sanitises). */
  name: string;
  symbol: string;
  uri: string;
  /** Unix seconds the pool opened, from the pool itself. */
  launchedAt: number | null;
  graduated: boolean;
  /** SOL in the curve as a share of the graduation threshold, 0 to 100. */
  progressPercent: number;
  /** SOL per whole coin; null when the price could not be read. */
  priceSol: number | null;
  marketCapSol: number | null;
};

const BASE_DECIMALS = 6;
const QUOTE_DECIMALS = 9;

/** DAMM v2 Pool account offsets, from Meteora's damm_v2 IDL (checked in tests/solana/reads.test.ts). */
const DAMM_TOKEN_A_MINT = 168;
const DAMM_SQRT_PRICE = 456;

/** The DAMM v2 config a Bodycount coin graduates into on mainnet (MigrationFeeOption.FixedBps100). */
export const MAINNET_DAMM_CONFIG = DAMM_V2_MIGRATION_FEE_ADDRESS[
  MigrationFeeOption.FixedBps100
] as Address;

function readU128(data: Uint8Array, offset: number): bigint {
  const view = new DataView(data.buffer, data.byteOffset);
  return view.getBigUint64(offset, true) | (view.getBigUint64(offset + 8, true) << 64n);
}

function priceOf(sqrtPrice: bigint): number | null {
  const p = Number(getPriceFromSqrtPrice(sqrtPrice, BASE_DECIMALS, QUOTE_DECIMALS));
  return Number.isFinite(p) && p > 0 ? p : null;
}

async function metadataPda(mint: Address): Promise<Address> {
  const enc = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: METAPLEX_PROGRAM_ID as Address,
    seeds: ["metadata", enc.encode(METAPLEX_PROGRAM_ID as Address), enc.encode(mint)],
  });
  return pda;
}

/** name, symbol and uri from a Metaplex Token Metadata account (key, update authority, mint, then three borsh strings). */
export function decodeTokenMetadata(
  data: Uint8Array,
): { name: string; symbol: string; uri: string } | null {
  let at = 1 + 32 + 32;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const text = new TextDecoder("utf-8", { fatal: false });
  const out: string[] = [];
  for (const max of [32, 10, 200]) {
    if (at + 4 > data.length) return null;
    const len = view.getUint32(at, true);
    at += 4;
    if (len > max + 64 || at + len > data.length) return null;
    out.push(
      text
        .decode(data.subarray(at, at + len))
        .replace(/\0+$/u, "")
        .trim(),
    );
    at += len;
  }
  return { name: out[0], symbol: out[1], uri: out[2] };
}

async function dammPrices(
  rpc: DbcRpc,
  mints: Address[],
  dammConfig: Address,
): Promise<Map<Address, number | null>> {
  const out = new Map<Address, number | null>();
  if (mints.length === 0) return out;
  const pools = await Promise.all(
    mints.map((m) => deriveDammV2PoolAddress(dammConfig, m, NATIVE_MINT)),
  );
  const accounts = await fetchEncodedAccounts(rpc, pools);
  const dec = getAddressDecoder();
  accounts.forEach((acct, i) => {
    if (
      !acct.exists ||
      acct.programAddress !== DAMM_V2_PROGRAM_ID ||
      acct.data.length < DAMM_SQRT_PRICE + 16
    ) {
      out.set(mints[i], null);
      return;
    }
    const data = acct.data as Uint8Array;
    const tokenA = dec.decode(data.subarray(DAMM_TOKEN_A_MINT, DAMM_TOKEN_A_MINT + 32));
    out.set(mints[i], tokenA === mints[i] ? priceOf(readU128(data, DAMM_SQRT_PRICE)) : null);
  });
  return out;
}

type PoolRow = {
  pool: Address;
  config: Address;
  baseMint: Address;
  creator: Address;
  sqrtPrice: bigint;
  quoteReserve: bigint;
  isMigrated: number;
  activationPoint: bigint;
};

type PoolAccount = { publicKey: Address; account: { poolState: Omit<PoolRow, "pool"> } };

function toRow(p: PoolAccount): PoolRow {
  const s = p.account.poolState;
  return {
    pool: p.publicKey,
    config: s.config,
    baseMint: s.baseMint,
    creator: s.creator,
    sqrtPrice: s.sqrtPrice,
    quoteReserve: s.quoteReserve,
    isMigrated: s.isMigrated,
    activationPoint: s.activationPoint,
  };
}

async function toCoins(
  rpc: DbcRpc,
  rows: PoolRow[],
  threshold: bigint,
  dammConfig: Address,
): Promise<SolanaCoin[]> {
  const metas = await fetchEncodedAccounts(
    rpc,
    await Promise.all(rows.map((r) => metadataPda(r.baseMint))),
  );
  const graduated = rows.filter((r) => r.isMigrated === 1).map((r) => r.baseMint);
  const dammPrice = await dammPrices(rpc, graduated, dammConfig);
  const coins: SolanaCoin[] = [];
  rows.forEach((r, i) => {
    const meta = metas[i];
    const decoded =
      meta.exists && meta.programAddress === METAPLEX_PROGRAM_ID
        ? decodeTokenMetadata(meta.data as Uint8Array)
        : null;
    if (!decoded) return; // every Bodycount coin is made with metadata; one without is skipped
    const isGraduated = r.isMigrated === 1;
    const priceSol = isGraduated ? (dammPrice.get(r.baseMint) ?? null) : priceOf(r.sqrtPrice);
    const progress =
      threshold > 0n ? Math.min(100, Number((r.quoteReserve * 10_000n) / threshold) / 100) : 0;
    coins.push({
      mint: r.baseMint,
      pool: r.pool,
      config: r.config,
      creator: r.creator,
      ...decoded,
      launchedAt: r.activationPoint > 0n ? Number(r.activationPoint) : null,
      graduated: isGraduated,
      progressPercent: isGraduated ? 100 : progress,
      priceSol,
      marketCapSol: priceSol === null ? null : priceSol * BODYCOUNT_SOLANA_TERMS.totalSupply,
    });
  });
  return coins;
}

const asList = (configs: Address | readonly Address[]): readonly Address[] =>
  typeof configs === "string" ? [configs] : configs;

/**
 * Every coin launched on Bodycount AI's templates (one per fee level), newest first. The templates
 * differ only in their fee, so they share the graduation threshold; each one's own is still used.
 */
export async function listSolanaCoins(
  rpc: DbcRpc,
  configs: Address | readonly Address[],
  dammConfig: Address = MAINNET_DAMM_CONFIG,
): Promise<SolanaCoin[]> {
  const client = new DynamicBondingCurveClient(rpc);
  const list = asList(configs);
  const per = await Promise.all(
    list.map(async (config) => {
      const [pools, cfg] = await Promise.all([
        client.state.getPoolsByConfig(config),
        client.state.getPoolConfig(config),
      ]);
      if (!cfg) throw new Error("A Bodycount AI Solana template was not found");
      return toCoins(rpc, pools.map(toRow), cfg.migrationQuoteThreshold, dammConfig);
    }),
  );
  return per.flat().sort((a, b) => (b.launchedAt ?? 0) - (a.launchedAt ?? 0));
}

/** One coin by its mint, only if its pool is on one of Bodycount AI's templates. */
export async function getSolanaCoin(
  rpc: DbcRpc,
  configs: Address | readonly Address[],
  mint: Address,
  dammConfig: Address = MAINNET_DAMM_CONFIG,
): Promise<SolanaCoin | null> {
  const client = new DynamicBondingCurveClient(rpc);
  const p = await client.state.getPoolByBaseMint(mint);
  if (!p || !asList(configs).includes(p.account.poolState.config)) return null;
  const cfg = await client.state.getPoolConfig(p.account.poolState.config);
  if (!cfg) return null;
  const [coin] = await toCoins(rpc, [toRow(p)], cfg.migrationQuoteThreshold, dammConfig);
  return coin ?? null;
}

let dammAuthority: Address | null = null;
async function dammPoolAuthority(): Promise<Address> {
  if (!dammAuthority) {
    [dammAuthority] = await getProgramDerivedAddress({
      programAddress: DAMM_V2_PROGRAM_ID,
      seeds: ["pool_authority"],
    });
  }
  return dammAuthority;
}

/**
 * Body count: wallets holding any of the coin, read from Solana's token accounts in one call.
 * The curve's and the graduated pool's own vaults are not people, so they don't count.
 */
export async function countSolanaHolders(rpc: DbcRpc, mint: Address): Promise<number> {
  const accounts = await rpc
    .getProgramAccounts(TOKEN_PROGRAM_ADDRESS, {
      encoding: "base64",
      dataSlice: { offset: 32, length: 40 },
      filters: [
        { dataSize: 165n },
        {
          memcmp: { offset: 0n, bytes: mint as unknown as Base58EncodedBytes, encoding: "base58" },
        },
      ],
    })
    .send();
  const skip = new Set<string>([await deriveDbcPoolAuthority(), await dammPoolAuthority()]);
  const dec = getAddressDecoder();
  const owners = new Set<string>();
  for (const a of accounts) {
    const bytes = getBase64Encoder().encode(a.account.data[0]) as Uint8Array;
    if (bytes.length < 40) continue;
    const amount = new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(32, true);
    if (amount === 0n) continue;
    const owner = dec.decode(bytes.subarray(0, 32));
    if (!skip.has(owner)) owners.add(owner);
  }
  return owners.size;
}
