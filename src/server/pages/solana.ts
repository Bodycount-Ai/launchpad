import "server-only";
import type { Address } from "@solana/kit";
import type { LineupCoin } from "@/components/lineup/lineup";
import { sanitizeDisplayText } from "@/lib/sanitize";
import { solanaEnv, type SolanaTemplate } from "@/server/solana/env";
import { solanaCoinLinks, type SolanaCoinLinks } from "@/server/solana/media";
import { loadSolanaCoin, loadSolanaCoins, type SolanaCoinView } from "@/server/solana/service";
import { solanaCoinStore } from "@/server/solana/storage";
import type { PageAccess } from "@/server/security/page-guard";

/** Page data for the Solana side. Names and tickers are on-chain text: always sanitised here. */

export type SolanaRow = {
  mint: string;
  name: string;
  symbol: string;
  imageUrl: string;
  holders: number | null;
  marketCapUsd: number | null;
  marketCapSol: number | null;
  graduated: boolean;
  progressPercent: number;
  launchedAt: number | null;
  creator: string;
  /** The trading fee the launcher picked, in percent; null for a template the site doesn't know. */
  feePercent: number | null;
};

export type SolanaPage =
  | { kind: "off" }
  | { kind: "needs_setup" }
  | { kind: "unavailable" }
  | { kind: "ready"; coins: SolanaRow[] };

function row(c: SolanaCoinView, templates: readonly SolanaTemplate[]): SolanaRow {
  const t = templates.find((x) => x.address === c.config);
  return {
    mint: c.mint,
    name: sanitizeDisplayText(c.name, 40) || "Unnamed coin",
    symbol: sanitizeDisplayText(c.symbol, 12) || "?",
    imageUrl: `/api/sol/image/${c.mint}`,
    holders: c.holders,
    marketCapUsd: c.marketCapUsd,
    marketCapSol: c.marketCapSol,
    graduated: c.graduated,
    progressPercent: c.progressPercent,
    launchedAt: c.launchedAt,
    creator: c.creator,
    feePercent: t ? t.feeBps / 100 : null,
  };
}

/** `access` is the page guard's proof that this request was rate-limited first. */
export async function loadSolanaPage(access: PageAccess): Promise<SolanaPage> {
  void access;
  const env = solanaEnv();
  if (env.state === "off" || env.state === "misconfigured") return { kind: "off" };
  if (env.state === "needs_setup") return { kind: "needs_setup" };
  const r = await loadSolanaCoins(
    env.rpc,
    env.templates.map((t) => t.address),
  );
  if (!r.ok) return { kind: "unavailable" };
  return { kind: "ready", coins: r.value.map((c) => row(c, env.templates)) };
}

export type SolanaCoinPage =
  | { kind: "off" }
  | { kind: "not_found" }
  | { kind: "unavailable" }
  | { kind: "ready"; coin: SolanaRow; links: SolanaCoinLinks | null };

export async function loadSolanaCoinPage(
  access: PageAccess,
  mint: string,
): Promise<SolanaCoinPage> {
  void access;
  const env = solanaEnv();
  if (env.state !== "ready") return { kind: "off" };
  const r = await loadSolanaCoin(
    env.rpc,
    env.templates.map((t) => t.address),
    mint as Address,
  );
  if (!r.ok) return { kind: "unavailable" };
  if (!r.value) return { kind: "not_found" };
  const links = await solanaCoinLinks(r.value, solanaCoinStore());
  return { kind: "ready", coin: row(r.value, env.templates), links };
}

export function toLineupCoin(r: SolanaRow): LineupCoin {
  return {
    address: r.mint,
    name: r.name,
    symbol: r.symbol,
    imageUrl: r.imageUrl,
    holders: r.holders,
    marketCapUsd: r.marketCapUsd,
    change24hPercent: null,
    tax: null,
    warnings: null,
    chain: "solana",
  };
}
