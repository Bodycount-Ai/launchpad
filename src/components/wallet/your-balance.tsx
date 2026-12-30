"use client";

import { formatUnits } from "@/lib/wallet/amount";
import { BalanceNotice } from "./balance-notices";
import { useBalances } from "./use-balances";

/**
 * "Your balance" of the token being viewed, read through the connected wallet. An unreadable
 * answer is never shown as zero; only a successful read of zero says 0. No USD value.
 */
export function YourBalance({ address, symbol }: { address: string; symbol: string }) {
  const { view, snapshot, controller, refresh } = useBalances([address], false);
  const reading = view.state === "ready" ? view.data.tokens[0] : undefined;
  return (
    <section
      aria-labelledby="your-balance-heading"
      className="border-ink-800 bg-ink-950/60 space-y-1 rounded-xl border p-3"
    >
      <h2
        id="your-balance-heading"
        className="text-xs font-semibold tracking-wider text-zinc-400 uppercase"
      >
        Your balance
      </h2>
      <BalanceNotice
        view={view}
        controller={controller}
        switching={snapshot.switching}
        onRefresh={refresh}
      />
      {reading ? (
        <p className="text-sm text-zinc-200">
          {reading.status === "held" ? (
            <span className="text-lg text-zinc-50 tabular-nums">
              {formatUnits(reading.raw, reading.decimals)} {symbol}
            </span>
          ) : reading.status === "none" ? (
            <span className="text-lg text-zinc-50 tabular-nums">0 {symbol}</span>
          ) : (
            <span className="text-amber-300">
              Could not be read from your wallet. This is not a zero balance.
            </span>
          )}
        </p>
      ) : null}
      {view.state === "ready" ? (
        <p className="text-muted text-xs">
          As reported by your wallet&apos;s connection to Base; Bodycount cannot verify it. No USD
          value is shown.{" "}
          <button type="button" className="underline" onClick={refresh}>
            Refresh
          </button>
        </p>
      ) : null}
    </section>
  );
}
