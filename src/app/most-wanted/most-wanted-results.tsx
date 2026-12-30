import Link from "next/link";
import { CoinRow, LaunchedHereMark } from "@/components/lineup/coin-row";
import { TaxNote } from "@/components/token/tax-note";
import { Freshness } from "@/components/token/freshness";
import { currentTimeMs } from "@/server/pages/clock";
import {
  loadMostWanted,
  MOST_WANTED_SIZE,
  MOST_WANTED_WINDOW_MS,
} from "@/server/pages/most-wanted";
import { loadSolanaPage, type SolanaRow } from "@/server/pages/solana";
import type { PageAccess } from "@/server/security/page-guard";

/** The data part of Most Wanted. `page.tsx` calls guardPage() first and passes the proof. */
export type BoardChain = "all" | "base" | "solana";

type BoardRow =
  | {
      chain: "base";
      key: string;
      holders: number;
      row: Awaited<ReturnType<typeof baseRows>>[number];
    }
  | { chain: "solana"; key: string; holders: number; row: SolanaRow };

async function baseRows(access: PageAccess, nowMs: number) {
  const r = await loadMostWanted(access, nowMs);
  return r.ok ? r.value.rows : [];
}

/** Solana coins from the last 7 days with a body count, for the board. */
async function solanaRows(access: PageAccess, nowMs: number): Promise<SolanaRow[]> {
  const page = await loadSolanaPage(access);
  if (page.kind !== "ready") return [];
  return page.coins.filter(
    (c) =>
      c.holders !== null &&
      c.holders > 0 &&
      c.launchedAt !== null &&
      nowMs - c.launchedAt * 1000 <= MOST_WANTED_WINDOW_MS,
  );
}

export async function MostWantedResults({
  access,
  chain = "base",
}: {
  access: PageAccess;
  chain?: BoardChain;
}) {
  const nowMs = currentTimeMs();
  if (chain !== "base") return <MixedBoard access={access} chain={chain} nowMs={nowMs} />;
  const result = await loadMostWanted(access, nowMs);
  if (!result.ok) {
    return (
      <p role="alert" className="bg-ink-900 rounded-2xl p-4 text-sm text-zinc-300">
        The coin data didn&apos;t load just now, so Most Wanted can&apos;t be ranked.{" "}
        <Link href="/most-wanted" prefetch={false} className="text-pop font-semibold underline">
          Try again
        </Link>
      </p>
    );
  }
  const { rows, fetchedAt, stale } = result.value;
  if (rows.length === 0) {
    return (
      <p className="bg-ink-900 rounded-2xl p-6 text-base text-zinc-300">
        Quiet week. No coin launched in the last 7 days has a body count yet. Be everyone&apos;s
        first:{" "}
        <Link href="/launch" prefetch={false} className="text-pop font-semibold underline">
          drop one
        </Link>
        .
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <ol aria-label="Most Wanted, highest body count first" className="space-y-2">
        {rows.map(({ token, holders, launchedHere }, i) => (
          <li key={token.address}>
            <CoinRow
              token={token}
              holders={holders}
              rank={i + 1}
              top={i === 0}
              launchedHere={launchedHere}
            />
          </li>
        ))}
      </ol>
      <p className="flex items-center gap-1.5 text-xs text-zinc-400">
        <LaunchedHereMark /> Launched on Bodycount
      </p>
      <p className="text-xs text-zinc-400">
        Body counts are holder counts from Clanker&apos;s public data, for coins on its trending,
        newest and top lists and Bodycount&apos;s own launches.{" "}
        <Freshness updatedAt={new Date(fetchedAt).toISOString()} stale={stale} nowMs={nowMs} />
      </p>
      <TaxNote />
    </div>
  );
}

/** The board with Solana coins in it: Solana only, or Base and Solana ranked together. */
async function MixedBoard({
  access,
  chain,
  nowMs,
}: {
  access: PageAccess;
  chain: "all" | "solana";
  nowMs: number;
}) {
  const [base, sol] = await Promise.all([
    chain === "all" ? baseRows(access, nowMs) : Promise.resolve([]),
    solanaRows(access, nowMs),
  ]);
  const rows: BoardRow[] = [
    ...base.map((r) => ({
      chain: "base" as const,
      key: r.token.address,
      holders: r.holders,
      row: r,
    })),
    ...sol.map((r) => ({ chain: "solana" as const, key: r.mint, holders: r.holders ?? 0, row: r })),
  ]
    .sort((a, b) => b.holders - a.holders)
    .slice(0, MOST_WANTED_SIZE);
  if (rows.length === 0) {
    return (
      <p className="bg-ink-900 rounded-2xl p-6 text-base text-zinc-300">
        Quiet week. No coin launched in the last 7 days has a body count yet. Be everyone&apos;s
        first:{" "}
        <Link
          href={chain === "solana" ? "/launch/solana" : "/launch"}
          prefetch={false}
          className="text-pop font-semibold underline"
        >
          drop one
        </Link>
        .
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <ol aria-label="Most Wanted, highest body count first" className="space-y-2">
        {rows.map((r, i) => (
          <li key={r.key}>
            {r.chain === "base" ? (
              <CoinRow
                token={r.row.token}
                holders={r.row.holders}
                rank={i + 1}
                top={i === 0}
                launchedHere={r.row.launchedHere}
              />
            ) : (
              <CoinRow
                chain="solana"
                token={{
                  address: r.row.mint,
                  name: r.row.name,
                  symbol: r.row.symbol,
                  imageUrl: r.row.imageUrl,
                  tax: null,
                  warnings: null,
                }}
                holders={r.row.holders}
                rank={i + 1}
                top={i === 0}
                launchedHere
              />
            )}
          </li>
        ))}
      </ol>
      <p className="flex items-center gap-1.5 text-xs text-zinc-400">
        <LaunchedHereMark /> Launched on Bodycount
      </p>
      <p className="text-xs text-zinc-400">
        Base body counts are holder counts from Clanker&apos;s public data. Solana body counts are
        read from Solana itself: wallets holding the coin, not counting its pool.
      </p>
      {chain === "all" ? <TaxNote /> : null}
    </div>
  );
}
