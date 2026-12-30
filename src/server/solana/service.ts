import "server-only";
import type { DbcRpc } from "@meteora-ag/dynamic-bonding-curve-sdk";
import type { Address } from "@solana/kit";
import { createCache } from "@/server/cache";
import { countSolanaHolders, getSolanaCoin, listSolanaCoins, type SolanaCoin } from "./reads";

/**
 * Cached Solana reads for the pages. A free RPC plan allows only so many calls, so each figure is
 * read at most once a minute per server instance, and only the newest coins get a body count.
 */

export type SolanaCoinView = SolanaCoin & {
  holders: number | null;
  marketCapUsd: number | null;
};

export type SolanaLoad<T> = { ok: true; value: T } | { ok: false; error: "unavailable" };

/** Body counts are read for this many of the newest coins; older ones show none. */
export const SOLANA_COUNTED_COINS = 40;

const listCache = createCache<SolanaCoin[], "unavailable">({
  maxEntries: 4,
  ttlMs: 30_000,
  staleOnErrorMs: 10 * 60_000,
});
const coinCache = createCache<SolanaCoin | null, "unavailable">({
  maxEntries: 200,
  ttlMs: 30_000,
  staleOnErrorMs: 10 * 60_000,
});
const holderCache = createCache<number, "unavailable">({
  maxEntries: 500,
  ttlMs: 60_000,
  staleOnErrorMs: 30 * 60_000,
});
const priceCache = createCache<number, "unavailable">({
  maxEntries: 1,
  ttlMs: 60_000,
  staleOnErrorMs: 30 * 60_000,
});

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** SOL in US dollars from Coinbase's public spot price (no key). null when it can't be read. */
export async function solPriceUsd(fetcher: Fetch = (i, n) => fetch(i, n)): Promise<number | null> {
  const r = await priceCache.get("sol", async () => {
    try {
      const res = await fetcher("https://api.coinbase.com/v2/prices/SOL-USD/spot", {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
      if (!res.ok) return { ok: false, error: "unavailable" };
      const j = (await res.json()) as { data?: { amount?: unknown; currency?: unknown } };
      const amount = Number(j?.data?.amount);
      if (
        j?.data?.currency !== "USD" ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        amount > 100_000
      )
        return { ok: false, error: "unavailable" };
      return { ok: true, value: amount };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  });
  return r.ok ? r.value : null;
}

async function holdersOf(rpc: DbcRpc, mint: Address): Promise<number | null> {
  const r = await holderCache.get(mint, async () => {
    try {
      return { ok: true, value: await countSolanaHolders(rpc, mint) };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  });
  return r.ok ? r.value : null;
}

async function withFigures(rpc: DbcRpc, coins: SolanaCoin[], usd: number | null) {
  return Promise.all(
    coins.map(async (c, i) => ({
      ...c,
      holders: i < SOLANA_COUNTED_COINS ? await holdersOf(rpc, c.mint) : null,
      marketCapUsd: usd !== null && c.marketCapSol !== null ? c.marketCapSol * usd : null,
    })),
  );
}

/** Every Bodycount coin on Solana, newest first, with body counts and dollar market caps. */
export async function loadSolanaCoins(
  rpc: DbcRpc,
  configs: Address | readonly Address[],
): Promise<SolanaLoad<SolanaCoinView[]>> {
  const key = typeof configs === "string" ? configs : configs.join(",");
  const list = await listCache.get(key, async () => {
    try {
      return { ok: true, value: await listSolanaCoins(rpc, configs) };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  });
  if (!list.ok) return { ok: false, error: "unavailable" };
  const usd = await solPriceUsd();
  return { ok: true, value: await withFigures(rpc, list.value, usd) };
}

/** One coin, only when it is on Bodycount's template; value null when it is not. */
export async function loadSolanaCoin(
  rpc: DbcRpc,
  configs: Address | readonly Address[],
  mint: Address,
): Promise<SolanaLoad<SolanaCoinView | null>> {
  const r = await coinCache.get(mint, async () => {
    try {
      return { ok: true, value: await getSolanaCoin(rpc, configs, mint) };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  });
  if (!r.ok) return { ok: false, error: "unavailable" };
  if (!r.value) return { ok: true, value: null };
  const usd = await solPriceUsd();
  const [view] = await withFigures(rpc, [r.value], usd);
  return { ok: true, value: view ?? null };
}
