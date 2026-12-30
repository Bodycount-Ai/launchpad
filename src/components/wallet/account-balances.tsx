"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Unavailable } from "@/components/token/unavailable";
import { formatUnits } from "@/lib/wallet/amount";
import type { BalanceData } from "@/lib/wallet/balances";
import type { KnownToken } from "@/lib/wallet/known-tokens";
import { BalanceNotice } from "./balance-notices";
import { useBalances } from "./use-balances";

const button =
  "bg-ink-800 font-display px-4 py-1.5 text-base tracking-wide text-zinc-50 hover:bg-ink-700";

function Results({
  data,
  known,
  details,
}: {
  data: BalanceData;
  known: Map<string, KnownToken>;
  details: Record<string, ReactNode>;
}) {
  const held = data.tokens.filter((t) => t.status === "held");
  const none = data.tokens.filter((t) => t.status === "none").length;
  const unreadable = data.tokens.filter((t) => t.status === "unreadable");
  const nameOf = (address: string) => known.get(address)?.symbol ?? address;
  return (
    <div className="space-y-6">
      <section
        aria-labelledby="eth-heading"
        className="border-accent bg-ink-900 space-y-2 border-t-4 p-5 sm:p-6"
      >
        <h2
          id="eth-heading"
          className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase"
        >
          ETH on Base
        </h2>
        <p className="font-display text-pop text-5xl leading-none tabular-nums">
          {data.ethWei === null ? (
            <Unavailable title="The wallet's connection did not give a usable answer" />
          ) : (
            `${formatUnits(data.ethWei, 18)} ETH`
          )}
        </p>
        {data.ethWei === null ? (
          <p className="text-muted text-xs">
            The ETH balance could not be read. This is not a zero balance.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="tokens-heading" className="space-y-3">
        <h2
          id="tokens-heading"
          className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase"
        >
          Tokens held (of the {data.tokens.length} checked)
        </h2>
        {held.length === 0 ? (
          <p className="bg-ink-900 rounded-2xl p-5 text-sm text-zinc-300">
            {unreadable.length === data.tokens.length && data.tokens.length > 0
              ? "No token balance could be read."
              : "None of the tokens checked are held by this account."}{" "}
            This is not your full portfolio: only the tokens in the list above are checked.
          </p>
        ) : (
          <ul className="space-y-2">
            {held.map((t) => {
              const token = known.get(t.address);
              return (
                <li
                  key={t.address}
                  className="bg-ink-900 border-ink-800 space-y-1 rounded-2xl border p-3"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <Link
                      href={`/token/${t.address}`}
                      prefetch={false}
                      className="font-display min-w-0 truncate text-xl tracking-wide text-zinc-50 uppercase hover:underline"
                    >
                      {token?.name ?? t.address}{" "}
                      <span className="text-zinc-400">{token?.symbol}</span>
                    </Link>
                    <span className="shrink-0 text-zinc-100 tabular-nums">
                      {t.status === "held" ? formatUnits(t.raw, t.decimals) : null}{" "}
                      <span className="text-zinc-400">{token?.symbol}</span>
                    </span>
                  </div>
                  {details[t.address]}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-muted text-xs">
          Checked {data.tokens.length} tokens: {held.length} held, {none} not held,{" "}
          {unreadable.length} could not be read.
        </p>
        {unreadable.length > 0 ? (
          <p className="text-xs text-amber-300">
            Could not be read (not shown as zero):{" "}
            {unreadable.map((t) => nameOf(t.address)).join(", ")}.
          </p>
        ) : null}
      </section>
    </div>
  );
}

/**
 * The account page's balances: ETH and the tokens of the list the server passed in, read through
 * the connected wallet. It never shows an unread or failed value as zero, and never a USD figure.
 */
export function AccountBalances({
  tokens,
  details,
}: {
  tokens: KnownToken[];
  /** Tax and warning tags per token address, rendered on the server. */
  details: Record<string, ReactNode>;
}) {
  const addresses = tokens.map((t) => t.address);
  const { view, snapshot, controller, refresh } = useBalances(addresses, true);
  const known = new Map(tokens.map((t) => [t.address, t]));
  return (
    <div className="space-y-4">
      <BalanceNotice
        view={view}
        controller={controller}
        switching={snapshot.switching}
        onRefresh={refresh}
      />
      {view.state === "ready" ? (
        <>
          <Results data={view.data} known={known} details={details} />
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
            <button type="button" className={button} onClick={refresh}>
              Refresh
            </button>
            <span>
              Read from your wallet at {new Date(view.data.fetchedAt).toLocaleTimeString()} for{" "}
              <span className="font-mono">
                {view.data.account.slice(0, 6)}…{view.data.account.slice(-4)}
              </span>
              . Not updated automatically.
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}
