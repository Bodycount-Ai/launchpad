"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  fetchSolanaClaimable,
  formatSol,
  requestSolanaClaim,
  waitForSolanaTx,
  type SolClaimRow,
} from "@/lib/solana-wallet/api";
import { SolanaSendError } from "@/lib/solana-wallet/standard";
import { SolanaWalletButton, useSolanaWallet } from "./solana-wallet";

type RowState = "idle" | "working" | "sent" | "done" | "declined" | "failed" | "unknown";

/**
 * Solana fees on Your cut. Connect the Solana wallet that launched a coin (or the owner's fee
 * wallet) and claim each coin's SOL fees. Each claim pays the same wallet that signs it.
 */
export function SolanaClaimPanel() {
  const { snapshot, store } = useSolanaWallet();
  const account = snapshot.account?.address ?? null;
  const [rows, setRows] = useState<SolClaimRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<Record<string, RowState>>({});
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!account) return;
    let stop = false;
    void fetchSolanaClaimable(account).then((r) => {
      if (stop) return;
      if (r.ok) {
        setRows(r.data);
        setError(null);
      } else {
        setRows(null);
        setError(
          r.error === "not_set_up"
            ? "Solana fees appear here once Bodycount's Solana launches are open."
            : "Solana didn't answer just now. Try again in a moment.",
        );
      }
    });
    return () => {
      stop = true;
    };
  }, [account, reload]);

  async function claim(row: SolClaimRow) {
    if (!account) return;
    const key = `${row.pool}:${row.role}`;
    setState((s) => ({ ...s, [key]: "working" }));
    const res = await requestSolanaClaim(account, row.pool, row.role);
    if (!res.ok) {
      setState((s) => ({ ...s, [key]: "failed" }));
      return;
    }
    let sig: string;
    try {
      sig = await store.signAndSend(res.data.transaction);
    } catch (e) {
      const kind = e instanceof SolanaSendError && e.kind === "rejected" ? "declined" : "unknown";
      setState((s) => ({ ...s, [key]: kind }));
      return;
    }
    setState((s) => ({ ...s, [key]: "sent" }));
    const end = await waitForSolanaTx(sig);
    setState((s) => ({
      ...s,
      [key]: end === "confirmed" ? "done" : end === "failed" ? "failed" : "unknown",
    }));
    if (end === "confirmed") setReload((n) => n + 1);
  }

  return (
    <section className="bg-accent space-y-4 p-5 sm:p-6">
      <h2 className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase">
        Solana fees
      </h2>
      <p className="text-sm text-zinc-50/90">
        Coins dropped on Bodycount AI on Solana pay their creator 80% of the trading fees after
        Meteora&apos;s share, in SOL. Connect the Solana wallet you launched with to claim them.
        Each claim is one wallet confirmation and pays that same wallet.
      </p>
      {!account ? (
        <SolanaWalletButton />
      ) : (
        <div className="space-y-3">
          <SolanaWalletButton />
          {error ? <p className="text-sm font-semibold text-zinc-50">{error}</p> : null}
          {rows === null && !error ? (
            <p className="text-sm text-zinc-50">Reading your Solana fees…</p>
          ) : null}
          {rows !== null && rows.length === 0 ? (
            <p className="text-sm text-zinc-50">
              Nothing to claim for this wallet right now.{" "}
              <Link href="/launch/solana" className="font-semibold underline">
                Drop a coin on Solana
              </Link>{" "}
              to start earning.
            </p>
          ) : null}
          {rows !== null && rows.length > 0 ? (
            <ul className="space-y-2">
              {rows.map((r) => {
                const key = `${r.pool}:${r.role}`;
                const s = state[key] ?? "idle";
                return (
                  <li
                    key={key}
                    className="bg-ink-950 flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3 text-zinc-50"
                  >
                    <span className="min-w-0">
                      <span className="font-display block truncate text-xl tracking-wide uppercase">
                        {r.symbol || r.name || "Coin"}
                      </span>
                      <span className="text-xs text-zinc-300">
                        {r.role === "platform" ? "Bodycount AI's 20%" : "Your creator fees"} ·{" "}
                        {formatSol(r.lamports)} SOL
                      </span>
                    </span>
                    {s === "done" ? (
                      <span className="text-pop text-sm font-semibold">Claimed</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void claim(r)}
                        disabled={s === "working" || s === "sent"}
                        className="bg-accent font-display rounded-lg px-4 py-2 text-lg tracking-wide text-zinc-50 uppercase disabled:opacity-60"
                      >
                        {s === "working"
                          ? "Confirm in wallet…"
                          : s === "sent"
                            ? "Claiming…"
                            : "Claim"}
                      </button>
                    )}
                    {s === "declined" ? (
                      <p className="w-full text-xs text-zinc-300">
                        You declined it. Nothing was sent.
                      </p>
                    ) : s === "failed" ? (
                      <p className="w-full text-xs text-zinc-300">
                        The claim didn&apos;t go through. Only the network fee may have been spent.
                        Try again.
                      </p>
                    ) : s === "unknown" ? (
                      <p className="w-full text-xs text-zinc-300">
                        Bodycount can&apos;t tell yet whether it went through. Check your
                        wallet&apos;s activity before claiming again.
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
    </section>
  );
}
