"use client";

import { parseEthToWei } from "@/lib/trade/quote-view";
import { formatUnits, formatUnitsExact } from "@/lib/wallet/amount";
import { useBalances } from "./use-balances";

/**
 * The balance line under the swap card's "You pay" amount, read through the connected wallet on Base
 * exactly as "Your balance" was (src/lib/wallet/balances.ts: the approved reads only). `token` null
 * means ETH. Nothing is shown when no balance could be read: an unreadable balance is never a zero.
 *
 * MAX (token side only, `onMax`) puts the exact balance read into the amount field. It sends
 * nothing: the amount is then quoted and checked like any typed amount. It is offered only when the
 * token reports 18 decimals (what the panels assume) and the text parses back to the same number.
 * There is no MAX for ETH: spending all of it would leave nothing to pay the network fee.
 */
export function SwapBalance({
  token,
  symbol,
  onMax,
  disabled,
}: {
  token: string | null;
  symbol: string;
  onMax?: (amount: string) => void;
  disabled?: boolean;
}) {
  const { view, refresh } = useBalances(token ? [token] : [], token === null);
  if (view.state === "loading") return <span>Reading balance…</span>;
  if (view.state !== "ready") return null;
  let raw: bigint | null = null;
  let decimals = 18;
  if (token === null) raw = view.data.ethWei;
  else {
    const r = view.data.tokens[0];
    if (r?.status === "held") {
      raw = r.raw;
      decimals = r.decimals;
    } else if (r?.status === "none") raw = BigInt(0);
  }
  if (raw === null) {
    return (
      <span className="text-amber-300">
        Balance could not be read.{" "}
        <button type="button" className="underline" onClick={refresh}>
          Retry
        </button>
      </span>
    );
  }
  const exact = decimals === 18 ? formatUnitsExact(raw, 18) : null;
  const maxText = exact !== null && raw > BigInt(0) && parseEthToWei(exact) === raw ? exact : null;
  return (
    <span className="flex items-center justify-end gap-2">
      <span>
        Balance:{" "}
        <span className="text-zinc-200 tabular-nums">
          {formatUnits(raw, decimals, 6)} {symbol}
        </span>
      </span>
      {onMax && maxText !== null ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onMax(maxText)}
          aria-label={`Use your whole balance of ${formatUnits(raw, decimals, 6)} ${symbol}`}
          className="bg-accent/15 text-pop hover:bg-accent/25 rounded-md px-1.5 py-0.5 text-[11px] font-bold disabled:opacity-50"
        >
          MAX
        </button>
      ) : null}
    </span>
  );
}
