import type { LaunchDraft } from "@/lib/launch/types";

/** Browser calls to this site's own Solana API (same origin only). */

export type SolOutcome<T> = { ok: true; data: T } | { ok: false; error: string; detail?: string };

async function call<T>(path: string, init: RequestInit): Promise<SolOutcome<T>> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, error: "network" };
  }
  let j: { data?: unknown; error?: unknown; detail?: unknown } = {};
  try {
    j = (await res.json()) as typeof j;
  } catch {
    j = {};
  }
  if (!res.ok || j.data === undefined) {
    return {
      ok: false,
      error: typeof j.error === "string" ? j.error : `http_${res.status}`,
      detail: typeof j.detail === "string" ? j.detail : undefined,
    };
  }
  return { ok: true, data: j.data as T };
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export type SolWalletTx = { transaction: string; lastValidBlockHeight: string };

export const requestSolanaLaunch = (
  creator: string,
  draft: LaunchDraft,
  firstBuySol: number,
  feeBps: number,
) =>
  call<SolWalletTx & { mint: string; pool: string; metadataUrl: string }>(
    "/api/sol/launch",
    post({ creator, draft, firstBuySol, feeBps }),
  );

export type SolSetupTx = SolWalletTx & { templates: { feeBps: number; address: string }[] };

export const requestSolanaSetup = (wallet: string, made: number[] = []) =>
  call<{ transaction: SolSetupTx; remaining: number }>("/api/sol/setup", post({ wallet, made }));

export type SolClaimRow = {
  pool: string;
  mint: string;
  name: string;
  symbol: string;
  role: "creator" | "platform";
  lamports: string;
};

export const fetchSolanaClaimable = (wallet: string) =>
  call<SolClaimRow[]>(`/api/sol/claimable?wallet=${encodeURIComponent(wallet)}`, {});

export const requestSolanaClaim = (wallet: string, pool: string, role: SolClaimRow["role"]) =>
  call<SolWalletTx>("/api/sol/claim", post({ wallet, pool, role }));

export const fetchSolanaTx = (signature: string) =>
  call<{ status: "pending" | "confirmed" | "failed" }>(
    `/api/sol/tx?signature=${encodeURIComponent(signature)}`,
    {},
  );

/** Follows a sent transaction until Solana says how it ended (about 2 minutes at most). */
export async function waitForSolanaTx(
  signature: string,
  isStopped: () => boolean = () => false,
): Promise<"confirmed" | "failed" | "unknown"> {
  for (let i = 0; i < 60 && !isStopped(); i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const r = await fetchSolanaTx(signature);
    if (r.ok && r.data.status !== "pending") return r.data.status;
  }
  return "unknown";
}

export function formatSol(lamports: string | bigint): string {
  const n = Number(typeof lamports === "bigint" ? lamports : BigInt(lamports)) / 1e9;
  return n >= 1 ? n.toFixed(3) : n >= 0.001 ? n.toFixed(4) : n > 0 ? "<0.001" : "0";
}
