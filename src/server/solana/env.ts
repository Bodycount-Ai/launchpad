import "server-only";
import { createSolanaRpc, type Address } from "@solana/kit";
import type { DbcRpc } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { isSolanaAddress } from "@/lib/solana";
import { SOLANA_FEE_LEVELS_BPS, type SolanaFeeBps } from "./curve";
import { solanaFilesKv } from "./storage";

/**
 * Bodycount AI's Solana side and its settings. Off unless the server sets
 * BODYCOUNT_SOLANA=enabled (exactly), like the Base mainnet switch; nothing in the repository sets
 * it. With it on:
 *
 * - SOLANA_RPC_URL (secret, https): the Solana RPC, for example a free Helius endpoint.
 * - SOLANA_FEE_WALLET: the owner's Solana wallet. It pays for and owns the setup, and receives
 *   Bodycount AI's 20% of trading fees. Public, not secret.
 * - SOLANA_DBC_CONFIGS: the launch templates, one per trading fee level, made by the owner's setup,
 *   as `100:<address>,200:<address>,…` (basis points, 100 = 1%). Until the 1% one is there, the site
 *   offers the owner the setup and nobody can launch. A level without a template can't be picked;
 *   the setup page offers to make the missing ones. (SOLANA_DBC_CONFIG, the single template of the
 *   first version, had a sniper fee and is no longer read.)
 * - The SOLANA_FILES Workers KV namespace (a binding, not a variable): where a new coin's picture
 *   and metadata file are kept (src/server/solana/storage.ts). Without it, launches are refused.
 */

export type SolanaTemplate = { feeBps: SolanaFeeBps; address: Address };

export type SolanaEnv =
  | { state: "off" }
  | { state: "misconfigured"; problem: "rpc" | "fee_wallet" | "config" }
  | {
      state: "needs_setup";
      rpc: DbcRpc;
      feeWallet: Address;
      /** Fee levels that have no template yet (always including 1%). */
      missingFeeBps: readonly SolanaFeeBps[];
    }
  | {
      state: "ready";
      rpc: DbcRpc;
      feeWallet: Address;
      /** Every template that exists, lowest fee first; the first is always the 1% one. */
      templates: readonly SolanaTemplate[];
      /** Fee levels that have no template yet. */
      missingFeeBps: readonly SolanaFeeBps[];
      canStore: boolean;
    };

/** Parses SOLANA_DBC_CONFIGS. Null when anything in it is malformed or repeated. */
export function parseTemplates(raw: string): SolanaTemplate[] | null {
  const out: SolanaTemplate[] = [];
  for (const part of raw.split(",").map((p) => p.trim())) {
    if (part === "") continue;
    const m = /^(\d+):(\S+)$/.exec(part);
    if (!m) return null;
    const fee = Number(m[1]);
    if (!(SOLANA_FEE_LEVELS_BPS as readonly number[]).includes(fee) || !isSolanaAddress(m[2]))
      return null;
    if (out.some((t) => t.feeBps === fee || t.address === m[2])) return null;
    out.push({ feeBps: fee as SolanaFeeBps, address: m[2] as Address });
  }
  return out;
}

let cached: { key: string; env: SolanaEnv } | null = null;

export function solanaEnv(
  env: NodeJS.ProcessEnv = process.env,
  canStore: boolean = solanaFilesKv() !== null,
): SolanaEnv {
  if (env.BODYCOUNT_SOLANA !== "enabled") return { state: "off" };
  const url = env.SOLANA_RPC_URL ?? "";
  const feeWallet = env.SOLANA_FEE_WALLET ?? "";
  const raw = env.SOLANA_DBC_CONFIGS ?? "";
  const key = `${url}|${feeWallet}|${raw}|${canStore}`;
  if (cached?.key === key) return cached.env;
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  const listed = parseTemplates(raw);
  let out: SolanaEnv;
  // https only; a loopback http RPC is allowed outside production, for the local Solana preview.
  const loopback =
    parsed?.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
    env.NODE_ENV !== "production";
  if (!parsed || (parsed.protocol !== "https:" && !loopback))
    out = { state: "misconfigured", problem: "rpc" };
  else if (!isSolanaAddress(feeWallet)) out = { state: "misconfigured", problem: "fee_wallet" };
  else if (listed === null) out = { state: "misconfigured", problem: "config" };
  else {
    const rpc = createSolanaRpc(url) as unknown as DbcRpc;
    const missingFeeBps = SOLANA_FEE_LEVELS_BPS.filter((f) => !listed.some((t) => t.feeBps === f));
    if (missingFeeBps.includes(100))
      out = { state: "needs_setup", rpc, feeWallet: feeWallet as Address, missingFeeBps };
    else {
      const templates = [...listed].sort((a, b) => a.feeBps - b.feeBps);
      out = {
        state: "ready",
        rpc,
        feeWallet: feeWallet as Address,
        templates,
        missingFeeBps,
        canStore,
      };
    }
  }
  cached = { key, env: out };
  return out;
}

/** The full RPC (sends, blockhashes, statuses), for routes that need more than reads. */
export function solanaFullRpc(env: NodeJS.ProcessEnv = process.env) {
  return createSolanaRpc(env.SOLANA_RPC_URL ?? "");
}
