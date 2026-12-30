import "server-only";

import type { Token } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";
import { DEFAULT_QUERY, loadDiscover } from "./discover";
import { loadLaunches } from "./launches";

/** How many coins Most Wanted lists, and how recent they must be. */
export const MOST_WANTED_SIZE = 25;
export const MOST_WANTED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface MostWantedRow {
  token: Token;
  /** The coin's body count: its holder count as the source reported it. */
  holders: number;
  /** Listed among Bodycount's own launches (Clanker's launch context names "bodycount"). */
  launchedHere: boolean;
}

export interface MostWanted {
  rows: MostWantedRow[];
  /** Oldest fetch time among the lists used, so the page never claims fresher data than it has. */
  fetchedAt: number;
  stale: boolean;
}

/**
 * Most Wanted, with no tracker (owner decision, 28 Dec 2026): coins launched in the last 7 days,
 * ranked by their body count right now. Clanker's list cannot sort by holders, so the candidates
 * are the first page of four lists the site already reads (trending, newest, top market cap and
 * Bodycount's own launches), each cached by the provider. A coin whose holder count or launch time
 * the source did not report is left out rather than guessed. Requires proof of passing the page
 * guard.
 */
export async function loadMostWanted(
  access: PageAccess,
  nowMs: number,
): Promise<{ ok: true; value: MostWanted } | { ok: false }> {
  const [trending, newest, top, here] = await Promise.all([
    loadDiscover(access, DEFAULT_QUERY),
    loadDiscover(access, { ...DEFAULT_QUERY, sortBy: "deployed-at" }),
    loadDiscover(access, { ...DEFAULT_QUERY, sortBy: "market-cap" }),
    loadLaunches(access, 0),
  ]);
  const lists = [trending, newest, top].filter((r) => r.ok);
  if (lists.length === 0 && !here.ok) return { ok: false };

  const hereSet = new Set(here.ok ? here.data.tokens.map((t) => t.address) : []);
  const byAddress = new Map<string, Token>();
  for (const r of lists) for (const { token } of r.data.rows) byAddress.set(token.address, token);
  if (here.ok)
    for (const t of here.data.tokens) if (!byAddress.has(t.address)) byAddress.set(t.address, t);

  const rows: MostWantedRow[] = [];
  for (const token of byAddress.values()) {
    const holders = token.market?.holders;
    if (typeof holders !== "number" || !Number.isFinite(holders) || holders < 0) continue;
    const deployed = token.deployedAt ? Date.parse(token.deployedAt) : NaN;
    if (!Number.isFinite(deployed) || nowMs - deployed > MOST_WANTED_WINDOW_MS || deployed > nowMs)
      continue;
    rows.push({ token, holders, launchedHere: hereSet.has(token.address) });
  }
  rows.sort((a, b) => b.holders - a.holders || a.token.address.localeCompare(b.token.address));

  const used = [...lists, ...(here.ok ? [here] : [])];
  return {
    ok: true,
    value: {
      rows: rows.slice(0, MOST_WANTED_SIZE),
      fetchedAt: Math.min(...used.map((r) => r.fetchedAt)),
      stale: used.some((r) => r.stale),
    },
  };
}
