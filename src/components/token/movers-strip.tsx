import Link from "next/link";
import { formatPercent, formatPrice } from "@/lib/format";
import type { TokenRow } from "./token-table";

function Item({ row, hidden }: { row: TokenRow; hidden?: boolean }) {
  const { token } = row;
  const change = formatPercent(token.market?.priceChange24hPercent);
  const tone = change.startsWith("+")
    ? "text-emerald-400"
    : change.startsWith("-")
      ? "text-rose-400"
      : "text-zinc-300";
  return (
    <li className="shrink-0">
      <Link
        href={`/token/${token.address}`}
        prefetch={false}
        tabIndex={hidden ? -1 : undefined}
        className="hover:bg-ink-800 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm whitespace-nowrap"
      >
        <span className="max-w-32 truncate font-bold text-zinc-50">{token.symbol}</span>
        <span className="text-zinc-300 tabular-nums">{formatPrice(token.market?.priceUsd)}</span>
        <span className={`font-semibold tabular-nums ${tone}`}>{change}</span>
      </Link>
    </li>
  );
}

/**
 * A moving strip of the tokens already on this page, with price and 24h change: no extra request
 * and no new figures. It scrolls slowly (paused on hover and focus, still when the user asks for
 * reduced motion). Rows without a 24h change are left out of the strip, not shown as zero.
 */
export function MoversStrip({ rows }: { rows: TokenRow[] }) {
  const items = rows.filter((r) => typeof r.token.market?.priceChange24hPercent === "number");
  if (items.length < 3) return null;
  return (
    <section
      aria-label="24h price change of the tokens below"
      className="border-ink-800 bg-ink-900/70 relative -mx-4 overflow-hidden border-y sm:mx-0 sm:rounded-xl sm:border"
    >
      <div className="animate-marquee flex w-max focus-within:[animation-play-state:paused] hover:[animation-play-state:paused] motion-reduce:animate-none">
        <ul className="flex gap-1 p-1">
          {items.map((row) => (
            <Item key={row.token.address} row={row} />
          ))}
        </ul>
        <ul aria-hidden="true" className="flex gap-1 p-1 motion-reduce:hidden">
          {items.map((row) => (
            <Item key={row.token.address} row={row} hidden />
          ))}
        </ul>
      </div>
      <div
        aria-hidden="true"
        className="from-ink-950 pointer-events-none absolute inset-y-0 right-0 w-12 bg-linear-to-l to-transparent"
      />
    </section>
  );
}
